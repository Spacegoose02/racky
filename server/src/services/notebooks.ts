import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { nextSeq } from "../db.js";
import { badRequest, forbidden, isReservedSlug, newId, notFound, now, slugify } from "../util.js";

export interface NotebookRow {
  id: string;
  owner_id: string;
  slug: string;
  title: string;
  description: string;
  visibility: "private" | "shared" | "public";
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  seq: number;
  encryption: string | null;
}

export type Role = "owner" | "editor" | "commenter" | "viewer";
/** Owners and editors change things; commenters and viewers read (commenters can also comment). */
export const canWrite = (r: Role | null | undefined) => r === "owner" || r === "editor";
export const canComment = (r: Role | null | undefined) => r === "owner" || r === "editor" || r === "commenter";

export const notebookView = (n: NotebookRow, role?: Role | null) => ({
  id: n.id,
  slug: n.slug,
  title: n.title,
  description: n.description,
  visibility: n.visibility,
  ownerId: n.owner_id,
  createdAt: n.created_at,
  updatedAt: n.updated_at,
  deletedAt: n.deleted_at,
  seq: n.seq,
  encryption: n.encryption ? (JSON.parse(n.encryption) as z.infer<typeof Encryption>) : null,
  ...(role ? { role } : {}),
});

export const NotebookCreate = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(5000).optional(),
  visibility: z.enum(["private", "shared", "public"]).optional(),
});
/**
 * How a browser checks a passphrase for an end-to-end encrypted notebook: PBKDF2-SHA256 with this salt and
 * iteration count gives an AES-GCM key; `check` is a known text encrypted with it. The key never reaches the server.
 */
export const Encryption = z.object({
  v: z.literal(1),
  kdf: z.literal("PBKDF2-SHA256"),
  iter: z.number().int().min(100_000).max(10_000_000),
  salt: z.string().regex(/^[A-Za-z0-9+/=]{16,64}$/),
  check: z.string().startsWith("racky-e2e:v1:").max(400),
});
export const NotebookCreateFull = NotebookCreate.extend({ encryption: Encryption.optional() });
export const NotebookUpdate = NotebookCreate.partial();

/**
 * SQL fragment selecting ids of notebooks the user can read: owned or shared with them.
 * Admins do not get to read other people's private notebooks. Binds: userId, userId.
 */
export const READABLE_NOTEBOOKS_SQL = `
  SELECT id FROM notebooks WHERE deleted_at IS NULL AND (
    owner_id = ? OR id IN (SELECT notebook_id FROM notebook_members WHERE user_id = ?)
  )`;
export const readableBinds = (a: Actor) => [a.user.id, a.user.id];
/** Notes someone can read: in a readable notebook, or shared with them directly. Use with readableNoteBinds. */
export const READABLE_NOTE_SQL = (alias = "n") =>
  `(${alias}.notebook_id IN (${READABLE_NOTEBOOKS_SQL}) OR ${alias}.id IN (SELECT note_id FROM note_shares WHERE user_id = ?))`;
export const readableNoteBinds = (a: Actor) => [a.user.id, a.user.id, a.user.id];

export function roleFor(ctx: Ctx, actor: Actor | null, nb: NotebookRow): Role | null {
  if (actor) {
    if (nb.owner_id === actor.user.id) return "owner";
    const m = ctx.db
      .prepare("SELECT role FROM notebook_members WHERE notebook_id = ? AND user_id = ?")
      .get(nb.id, actor.user.id) as { role: Role } | undefined;
    if (m) return m.role;
  }
  if (nb.visibility === "public") return "viewer";
  return null;
}

function findRaw(ctx: Ctx, idOrSlug: string): NotebookRow | undefined {
  return ctx.db
    .prepare("SELECT * FROM notebooks WHERE (id = ? OR slug = ?) AND deleted_at IS NULL")
    .get(idOrSlug, idOrSlug) as NotebookRow | undefined;
}

export function requireNotebook(ctx: Ctx, actor: Actor | null, idOrSlug: string, need: "read" | "write" | "owner") {
  const nb = findRaw(ctx, idOrSlug);
  if (!nb) throw notFound("notebook");
  const role = roleFor(ctx, actor, nb);
  if (!role) throw notFound("notebook"); // don't leak existence
  if (need !== "read" && actor?.scope === "read") throw forbidden("token is read-only");
  if (need === "write" && !canWrite(role)) throw forbidden("read-only access to this notebook");
  if (need === "owner" && role !== "owner") throw forbidden("only the owner can do that");
  return { nb, role };
}

function uniqueSlug(ctx: Ctx, wanted: string, exceptId?: string, fromTitle = false): string {
  let base = slugify(wanted);
  if (isReservedSlug(base)) {
    // A notebook called "Inbox" or "Daily" is fine; its address just can't be one of Racky's own pages.
    if (!fromTitle) throw badRequest(`"${base}" is a reserved name`);
    base = `${base}-notes`;
  }
  let slug = base;
  for (let i = 2; ; i++) {
    const hit = ctx.db.prepare("SELECT id FROM notebooks WHERE slug = ?").get(slug) as { id: string } | undefined;
    if (!hit || hit.id === exceptId) return slug;
    slug = `${base}-${i}`;
  }
}

export function listNotebooks(ctx: Ctx, actor: Actor) {
  const rows = ctx.db
    .prepare(`SELECT * FROM notebooks WHERE id IN (${READABLE_NOTEBOOKS_SQL}) ORDER BY title COLLATE NOCASE`)
    .all(...readableBinds(actor)) as NotebookRow[];
  return rows.map((r) => notebookView(r, roleFor(ctx, actor, r)));
}

export function createNotebook(ctx: Ctx, actor: Actor, input: z.infer<typeof NotebookCreateFull>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  if (input.encryption && input.visibility === "public") throw badRequest("an encrypted notebook can't be public");
  const id = newId();
  const ts = now();
  const slug = uniqueSlug(ctx, input.slug ?? input.title, undefined, input.slug === undefined);
  ctx.db
    .prepare(
      `INSERT INTO notebooks (id, owner_id, slug, title, description, visibility, created_at, updated_at, seq, encryption)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, actor.user.id, slug, input.title, input.description ?? "", input.visibility ?? "private", ts, ts, nextSeq(ctx.db),
      input.encryption ? JSON.stringify(input.encryption) : null);
  return getNotebook(ctx, actor, id);
}

export function getNotebook(ctx: Ctx, actor: Actor | null, idOrSlug: string) {
  const { nb, role } = requireNotebook(ctx, actor, idOrSlug, "read");
  return notebookView(nb, role);
}

export function updateNotebook(ctx: Ctx, actor: Actor, idOrSlug: string, patch: z.infer<typeof NotebookUpdate>) {
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "owner");
  if (nb.encryption && patch.visibility === "public") throw badRequest("an encrypted notebook can't be public");
  const slug = patch.slug !== undefined ? uniqueSlug(ctx, patch.slug, nb.id) : nb.slug;
  ctx.db
    .prepare(
      `UPDATE notebooks SET slug = ?, title = ?, description = ?, visibility = ?, updated_at = ?, seq = ? WHERE id = ?`,
    )
    .run(
      slug,
      patch.title ?? nb.title,
      patch.description ?? nb.description,
      // With people added it is at least "shared"; "private" would hide that others can see it.
      patch.visibility === "private" && ctx.db.prepare("SELECT 1 FROM notebook_members WHERE notebook_id = ?").get(nb.id) ? "shared" : patch.visibility ?? nb.visibility,
      now(),
      nextSeq(ctx.db),
      nb.id,
    );
  return getNotebook(ctx, actor, nb.id);
}

/** Soft delete: the notebook and its notes go to the trash (tombstones are synced to devices). */
export function deleteNotebook(ctx: Ctx, actor: Actor, idOrSlug: string) {
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "owner");
  const ts = now();
  ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE notebooks SET deleted_at = ?, updated_at = ?, seq = ? WHERE id = ?").run(ts, ts, nextSeq(ctx.db), nb.id);
    const notes = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND deleted_at IS NULL").all(nb.id) as { id: string }[];
    for (const n of notes) {
      ctx.db.prepare("UPDATE notes SET deleted_at = ?, seq = ? WHERE id = ?").run(ts, nextSeq(ctx.db), n.id);
    }
  })();
}

/**
 * Notebooks this person deleted, newest first, with how many notes come back with each. Once the trash has been
 * emptied of their notes (RACKY_TRASH_DAYS) there is nothing left to bring back, so they aren't listed.
 */
export function listDeletedNotebooks(ctx: Ctx, actor: Actor) {
  const days = ctx.config.trashDays;
  const since = days > 0 ? new Date(Date.now() - days * 86400_000).toISOString() : "";
  const rows = ctx.db
    .prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM notes n WHERE n.notebook_id = b.id AND n.deleted_at = b.deleted_at) AS note_count
       FROM notebooks b WHERE b.owner_id = ? AND b.deleted_at IS NOT NULL AND b.deleted_at >= ? ORDER BY b.deleted_at DESC`,
    )
    .all(actor.user.id, since) as (NotebookRow & { note_count: number })[];
  return rows.map((r) => ({ ...notebookView(r, "owner"), noteCount: r.note_count }));
}

/** Bring a deleted notebook back with the notes that went with it. Notes trashed before that stay in the trash. */
export function restoreNotebook(ctx: Ctx, actor: Actor, id: string) {
  const nb = ctx.db.prepare("SELECT * FROM notebooks WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL").get(id, actor.user.id) as NotebookRow | undefined;
  if (!nb) throw notFound("deleted notebook");
  if (actor.scope === "read") throw forbidden("token is read-only");
  ctx.db.transaction(() => {
    ctx.db.prepare("UPDATE notebooks SET deleted_at = NULL, updated_at = ?, seq = ? WHERE id = ?").run(now(), nextSeq(ctx.db), nb.id);
    // deleteNotebook gives its notes the notebook's own deleted_at; that is how they are told apart.
    const notes = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND deleted_at = ?").all(nb.id, nb.deleted_at) as { id: string }[];
    const upd = ctx.db.prepare("UPDATE notes SET deleted_at = NULL, seq = ? WHERE id = ?");
    for (const n of notes) upd.run(nextSeq(ctx.db), n.id);
  })();
  return getNotebook(ctx, actor, nb.id);
}

/** Pages (everything but memos) of a notebook with their nesting, for the page tree. */
export function notebookTree(ctx: Ctx, actor: Actor | null, idOrSlug: string) {
  const { nb, role } = requireNotebook(ctx, actor, idOrSlug, "read");
  const member = actor && (nb.owner_id === actor.user.id || ctx.db.prepare("SELECT 1 FROM notebook_members WHERE notebook_id = ? AND user_id = ?").get(nb.id, actor.user.id));
  const rows = ctx.db
    .prepare(
      `SELECT id, title, slug, kind, pinned, parent_id, position, updated_at, visibility FROM notes
       WHERE notebook_id = ? AND deleted_at IS NULL AND kind != 'memo'
       ORDER BY COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(nb.id) as { id: string; title: string; slug: string; kind: string; pinned: number; parent_id: string | null; position: number | null; updated_at: string; visibility: string }[];
  const visible = rows.filter((r) => member || role !== "viewer" || r.visibility !== "private");
  const ids = new Set(visible.map((r) => r.id));
  return visible.map((r) => ({
    id: r.id, title: r.title, slug: r.slug, kind: r.kind, pinned: !!r.pinned,
    // A parent that is hidden or deleted shows the page at the top level instead.
    parentId: r.parent_id && ids.has(r.parent_id) ? r.parent_id : null,
    position: r.position, updatedAt: r.updated_at,
  }));
}
