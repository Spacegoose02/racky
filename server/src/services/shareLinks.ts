import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, newId, newToken, notFound, now, sha256 } from "../util.js";
import { requireNotebook, type NotebookRow } from "./notebooks.js";
import { noteView, type NoteRow } from "./notes.js";
import { manageableNote } from "./sharing.js";

/**
 * Share links: a secret address (/s/<token>) that lets anyone holding it read one note, or a whole
 * notebook, without an account. Read-only. A link can expire, and can be revoked at any time.
 * Only a hash of the token is stored; the token itself is shown once, when the link is made.
 */

export const LinkCreate = z.object({
  noteId: z.string().optional(),
  notebookId: z.string().optional(),
  label: z.string().trim().max(100).optional(),
  /** Days until it stops working; omit or null for no expiry. */
  expiresInDays: z.number().positive().max(3650).nullable().optional(),
});

interface LinkRow {
  id: string; token_hash: string; notebook_id: string | null; note_id: string | null; label: string | null;
  created_by: string | null; created_at: string; expires_at: string | null; revoked_at: string | null;
  last_used_at: string | null; uses: number;
}

const linkView = (l: LinkRow) => ({
  id: l.id,
  noteId: l.note_id,
  notebookId: l.notebook_id,
  label: l.label,
  createdAt: l.created_at,
  expiresAt: l.expires_at,
  revokedAt: l.revoked_at,
  lastUsedAt: l.last_used_at,
  uses: l.uses,
  active: !l.revoked_at && (!l.expires_at || l.expires_at > now()),
});

function canManage(ctx: Ctx, actor: Actor, l: Pick<LinkRow, "note_id" | "notebook_id">) {
  if (l.note_id) manageableNote(ctx, actor, l.note_id);
  else if (l.notebook_id) {
    requireNotebook(ctx, actor, l.notebook_id, "owner");
    if (actor.scope === "read") throw forbidden("token is read-only");
  } else throw notFound("link");
}

export function createLink(ctx: Ctx, actor: Actor, input: z.infer<typeof LinkCreate>) {
  if (!!input.noteId === !!input.notebookId) throw badRequest("give either noteId or notebookId");
  let notebookId: string | null = null;
  if (input.notebookId) notebookId = requireNotebook(ctx, actor, input.notebookId, "owner").nb.id;
  canManage(ctx, actor, { note_id: input.noteId ?? null, notebook_id: notebookId });
  const encrypted = ctx.db
    .prepare("SELECT 1 FROM notebooks WHERE encryption IS NOT NULL AND id = COALESCE(?, (SELECT notebook_id FROM notes WHERE id = ?))")
    .get(notebookId, input.noteId ?? null);
  if (encrypted) throw badRequest("encrypted notebooks can't be shared by link: the server can't read them to show them");
  const token = "rks_" + newToken().replace(/^rk_/, "");
  const id = newId();
  const expires = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86400_000).toISOString() : null;
  ctx.db
    .prepare(
      `INSERT INTO share_links (id, token_hash, notebook_id, note_id, label, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, sha256(token), notebookId, input.noteId ?? null, input.label || null, actor.user.id, now(), expires);
  return { ...linkView(ctx.db.prepare("SELECT * FROM share_links WHERE id = ?").get(id) as LinkRow), token };
}

export function listLinks(ctx: Ctx, actor: Actor, target: { noteId?: string; notebookId?: string }) {
  let rows: LinkRow[];
  if (target.noteId) {
    manageableNote(ctx, actor, target.noteId);
    rows = ctx.db.prepare("SELECT * FROM share_links WHERE note_id = ? ORDER BY created_at DESC").all(target.noteId) as LinkRow[];
  } else {
    const { nb } = requireNotebook(ctx, actor, target.notebookId!, "owner");
    rows = ctx.db.prepare("SELECT * FROM share_links WHERE notebook_id = ? ORDER BY created_at DESC").all(nb.id) as LinkRow[];
  }
  return { links: rows.map(linkView) };
}

export function revokeLink(ctx: Ctx, actor: Actor, id: string) {
  const l = ctx.db.prepare("SELECT * FROM share_links WHERE id = ?").get(id) as LinkRow | undefined;
  if (!l) throw notFound("link");
  canManage(ctx, actor, l);
  ctx.db.prepare("UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(now(), id);
  return linkView(ctx.db.prepare("SELECT * FROM share_links WHERE id = ?").get(id) as LinkRow);
}

// ---- Reading through a link (no sign-in) ----

function activeLink(ctx: Ctx, token: string, touch = true) {
  if (!/^rks_[\w-]{10,}$/.test(token)) throw notFound("link");
  const l = ctx.db.prepare("SELECT * FROM share_links WHERE token_hash = ?").get(sha256(token)) as LinkRow | undefined;
  if (!l || l.revoked_at) throw notFound("link");
  if (l.expires_at && l.expires_at <= now()) throw new HttpError(410, "expired", "this link has expired");
  if (touch) ctx.db.prepare("UPDATE share_links SET uses = uses + 1, last_used_at = ? WHERE id = ?").run(now(), l.id);
  return l;
}

const nbOf = (ctx: Ctx, id: string) => ctx.db.prepare("SELECT * FROM notebooks WHERE id = ? AND deleted_at IS NULL").get(id) as NotebookRow | undefined;
const liveNote = (ctx: Ctx, id: string) => ctx.db.prepare("SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL").get(id) as NoteRow | undefined;

function sharedNote(ctx: Ctx, n: NoteRow) {
  const { authorId: _a, updatedBy: _u, seq: _s, deletedAt: _d, ...rest } = noteView(ctx, n);
  return rest;
}

export function openLink(ctx: Ctx, token: string) {
  const l = activeLink(ctx, token);
  const info = { label: l.label, expiresAt: l.expires_at };
  if (l.note_id) {
    const n = liveNote(ctx, l.note_id);
    const nb = n && nbOf(ctx, n.notebook_id);
    if (!n || !nb) throw notFound("link");
    return { kind: "note" as const, link: info, notebook: { title: nb.title }, note: sharedNote(ctx, n) };
  }
  const nb = nbOf(ctx, l.notebook_id!);
  if (!nb) throw notFound("link");
  const notes = ctx.db
    .prepare(
      `SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL AND visibility != 'private'
       ORDER BY pinned DESC, COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(nb.id) as NoteRow[];
  return {
    kind: "notebook" as const,
    link: info,
    notebook: { title: nb.title, description: nb.description },
    notes: notes.map((n) => ({ id: n.id, slug: n.slug, title: n.title, kind: n.kind, parentId: n.parent_id, position: n.position, pinned: !!n.pinned, updatedAt: n.updated_at })),
  };
}

export function openLinkNote(ctx: Ctx, token: string, ref: string) {
  const l = activeLink(ctx, token, false);
  if (!l.notebook_id) throw notFound("page");
  const n = ctx.db
    .prepare("SELECT * FROM notes WHERE notebook_id = ? AND (id = ? OR slug = ?) AND deleted_at IS NULL AND visibility != 'private'")
    .get(l.notebook_id, ref, ref) as NoteRow | undefined;
  if (!n) throw notFound("page");
  return { note: sharedNote(ctx, n) };
}

/** Does this link let its holder read this note (for its pictures and files)? */
export function linkCoversNote(ctx: Ctx, token: string | undefined, noteId: string) {
  if (!token) return false;
  try {
    const l = activeLink(ctx, token, false);
    if (l.note_id) return l.note_id === noteId;
    const n = liveNote(ctx, noteId);
    return !!n && n.notebook_id === l.notebook_id && n.visibility !== "private";
  } catch {
    return false;
  }
}
