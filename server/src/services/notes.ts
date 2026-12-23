import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { nextSeq } from "../db.js";
import { badRequest, deriveTitle, extractTags, forbidden, isCipher, newId, notFound, now, slugify } from "../util.js";
import { READABLE_NOTE_SQL, readableNoteBinds, requireNotebook, roleFor, type NotebookRow } from "./notebooks.js";
import { noteShareRole } from "./sharing.js";
import { setLinks } from "./links.js";
import { indexProps } from "./database.js";
import { smartSearch } from "./search.js";
import { commentCount, notifyNoteMentions } from "./comments.js";
import { forbidden as forbiddenErr } from "../util.js";

export interface NoteRow {
  id: string;
  notebook_id: string;
  author_id: string;
  slug: string;
  /** 1 when the address was chosen rather than made from the title: it then stays put when the title changes. */
  slug_fixed: number;
  title: string;
  content: string;
  pinned: number;
  kind: "note" | "memo" | "guide";
  visibility: "inherit" | "private" | "public";
  version: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  deleted_at: string | null;
  seq: number;
  parent_id: string | null;
  position: number | null;
}

export type Source = "api" | "web" | "sync" | "mcp" | "restore" | "import" | "capture" | "live";

/**
 * Filled in by live.ts. `changed` runs after a note's text changed (not for encrypted notes), to pass API/app edits
 * to open editors. `flush` saves what people have typed in an open editor but the server hasn't stored yet; it runs
 * before any other write, so that text is part of the note (and its history) instead of being overwritten unseen.
 */
export const noteHooks: {
  changed?: (ctx: Ctx, noteId: string, content: string, source: Source) => void;
  flush?: (ctx: Ctx, noteId: string) => void;
} = {};

export interface NoteView {
  id: string; notebookId: string; slug: string; title: string; content?: string; excerpt?: string; tags: string[];
  pinned: boolean; kind: NoteRow["kind"]; visibility: NoteRow["visibility"]; version: number; authorId: string;
  updatedBy: string | null; createdAt: string; updatedAt: string; deletedAt: string | null; seq: number;
  /** The page this one sits under (same notebook), and its order among its siblings. */
  parentId: string | null; position: number | null;
}

export function noteView(ctx: Ctx, n: NoteRow, opts: { content?: boolean } = {}): NoteView {
  const tags = (ctx.db.prepare("SELECT tag FROM note_tags WHERE note_id = ? ORDER BY tag").all(n.id) as { tag: string }[]).map(
    (t) => t.tag,
  );
  return {
    id: n.id,
    notebookId: n.notebook_id,
    slug: n.slug,
    title: n.title,
    // An encrypted note can't be cut short (the browser couldn't decrypt half of it): lists get it whole.
    ...(opts.content === false && !isCipher(n.content) ? { excerpt: n.content.slice(0, 280) } : { content: n.content }),
    tags,
    pinned: !!n.pinned,
    kind: n.kind,
    visibility: n.visibility,
    version: n.version,
    authorId: n.author_id,
    updatedBy: n.updated_by,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    deletedAt: n.deleted_at,
    seq: n.seq,
    parentId: n.parent_id ?? null,
    position: n.position ?? null,
  };
}

export const NoteCreate = z.object({
  notebookId: z.string().min(1),
  content: z.string().max(10_000_000).default(""),
  title: z.string().trim().max(300).optional(),
  slug: z.string().trim().max(80).optional(),
  pinned: z.boolean().optional(),
  kind: z.enum(["note", "memo", "guide"]).optional(),
  visibility: z.enum(["inherit", "private", "public"]).optional(),
  /** Client-generated id, so offline-created notes keep their id when synced. */
  id: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
  parentId: z.string().nullable().optional(),
  position: z.number().finite().nullable().optional(),
});

export const NoteUpdate = z.object({
  content: z.string().max(10_000_000).optional(),
  title: z.string().trim().max(300).optional(),
  slug: z.string().trim().max(80).optional(),
  pinned: z.boolean().optional(),
  kind: z.enum(["note", "memo", "guide"]).optional(),
  visibility: z.enum(["inherit", "private", "public"]).optional(),
  notebookId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  position: z.number().finite().nullable().optional(),
  /** The version the client edited from. If it is stale the edit still wins (last write wins), and conflict=true is returned. */
  baseVersion: z.number().int().positive().optional(),
});

export function rawNote(ctx: Ctx, id: string): NoteRow | undefined {
  return ctx.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as NoteRow | undefined;
}

export function requireNote(ctx: Ctx, actor: Actor | null, id: string, need: "read" | "write", allowDeleted = false) {
  if (need === "write") noteHooks.flush?.(ctx, id);
  const note = rawNote(ctx, id);
  if (!note || (note.deleted_at && !allowDeleted)) throw notFound("note");
  const nbRow = ctx.db.prepare("SELECT * FROM notebooks WHERE id = ?").get(note.notebook_id) as NotebookRow;
  // Shared directly with this person (no access to the notebook itself)?
  if (actor && !roleFor(ctx, actor, nbRow)) {
    const shared = noteShareRole(ctx, actor.user.id, note.id);
    if (!shared || nbRow.deleted_at) throw notFound("note");
    if (need === "write" && actor.scope === "read") throw forbiddenErr("token is read-only");
    if (need === "write" && shared !== "editor") throw forbiddenErr("read-only access to this note");
    return { note, nb: nbRow, role: shared };
  }
  const { nb, role } = requireNotebook(ctx, actor, note.notebook_id, need);
  // A note marked private in a public notebook is hidden from non-members.
  if (note.visibility === "private" && role === "viewer" && nb.visibility === "public") {
    const isMember = actor && ctx.db.prepare("SELECT 1 FROM notebook_members WHERE notebook_id = ? AND user_id = ?").get(nb.id, actor.user.id);
    if (!isMember) throw notFound("note");
  }
  return { note, nb, role };
}

function uniqueNoteSlug(ctx: Ctx, notebookId: string, wanted: string, exceptId?: string) {
  const base = slugify(wanted);
  let slug = base;
  for (let i = 2; ; i++) {
    const hit = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ?").get(notebookId, slug) as
      | { id: string }
      | undefined;
    if (!hit || hit.id === exceptId) return slug;
    slug = `${base}-${i}`;
  }
}

/** Check a parent page: same notebook, not deleted, and not the note itself or one of its sub-pages. */
function checkParent(ctx: Ctx, notebookId: string, parentId: string | null | undefined, selfId?: string): string | null {
  if (!parentId) return null;
  const p = rawNote(ctx, parentId);
  if (!p || p.deleted_at || p.notebook_id !== notebookId) throw badRequest("the parent page must be in the same notebook");
  for (let cur: NoteRow | undefined = p, depth = 0; cur; cur = cur.parent_id ? rawNote(ctx, cur.parent_id) : undefined, depth++) {
    if (cur.id === selfId) throw badRequest("a page can't be put under itself or one of its sub-pages");
    if (depth > 50) throw badRequest("pages are nested too deeply");
  }
  return p.id;
}

export const PageOrder = z.object({
  parentId: z.string().nullable(),
  ids: z.array(z.string()).min(1).max(2000),
});

/**
 * Put pages in the given order under one parent (null = top level), e.g. after a drag in the page tree.
 * Pages listed get positions 0, 1, 2...; a page coming from another parent is moved under this one.
 * Only the order changes, so updated_at stays put (the stream isn't reshuffled); seq moves so devices sync it.
 */
export function reorderPages(ctx: Ctx, actor: Actor, notebookIdOrSlug: string, input: z.infer<typeof PageOrder>) {
  const { nb } = requireNotebook(ctx, actor, notebookIdOrSlug, "write");
  if (new Set(input.ids).size !== input.ids.length) throw badRequest("a page is listed twice");
  const parentId = checkParent(ctx, nb.id, input.parentId);
  const rows = input.ids.map((id) => {
    const n = rawNote(ctx, id);
    if (!n || n.deleted_at || n.notebook_id !== nb.id || n.kind === "memo") throw badRequest("every page must be in this notebook");
    // Moving under a new parent: refuse loops (a page under itself or its own sub-page).
    if ((n.parent_id ?? null) !== parentId) checkParent(ctx, nb.id, parentId, n.id);
    return n;
  });
  ctx.db.transaction(() => {
    const upd = ctx.db.prepare("UPDATE notes SET parent_id = ?, position = ?, seq = ? WHERE id = ?");
    rows.forEach((n, i) => {
      if ((n.parent_id ?? null) !== parentId || n.position !== i) upd.run(parentId, i, nextSeq(ctx.db), n.id);
    });
  })();
}

/** The pages above a note, top first (for breadcrumbs). */
export function ancestors(ctx: Ctx, note: { parent_id: string | null }) {
  const out: { id: string; title: string; slug: string }[] = [];
  const seen = new Set<string>();
  for (let id = note.parent_id; id && !seen.has(id) && out.length < 50; ) {
    seen.add(id);
    const p = rawNote(ctx, id);
    if (!p || p.deleted_at) break;
    out.unshift({ id: p.id, title: p.title, slug: p.slug });
    id = p.parent_id;
  }
  return out;
}

function setTags(ctx: Ctx, noteId: string, content: string) {
  ctx.db.prepare("DELETE FROM note_tags WHERE note_id = ?").run(noteId);
  const ins = ctx.db.prepare("INSERT INTO note_tags (note_id, tag) VALUES (?, ?)");
  for (const t of extractTags(content)) ins.run(noteId, t);
}

/**
 * Files pasted into a note before it was saved are uploaded unattached. Once the note
 * references them (/api/attachments/<id>), they belong to it, so they share its visibility.
 */
function claimAttachments(ctx: Ctx, noteId: string, userId: string, content: string) {
  const ids = [...content.matchAll(/\/api\/attachments\/([0-9a-f]{24})/g)].map((m) => m[1]!);
  const upd = ctx.db.prepare("UPDATE attachments SET note_id = ? WHERE id = ? AND note_id IS NULL AND owner_id = ?");
  for (const id of new Set(ids)) upd.run(noteId, id, userId);
}

const MERGED_SOURCES = new Set<Source>(["live", "web"]);

/**
 * Store a revision. Quick follow-up edits (same person, same source, nothing in between, within
 * RACKY_REVISION_MERGE_MINUTES of the revision's first edit) update the latest revision instead of
 * adding one: live editing saves every few seconds, which would otherwise fill history with
 * near-copies. Only the editor's own saves (live, web) are merged: agents, scripts, imports and synced
 * devices send finished text, often several of them under one account, so each of their writes is kept.
 * Conflicts, restores and the first version are never merged, so history keeps
 * every losing text and the original.
 */
function addRevision(ctx: Ctx, n: { id: string; version: number; title: string; content: string }, userId: string, source: Source, conflict = false) {
  const ts = now();
  const windowMs = (ctx.config.revisionMergeMinutes ?? 0) * 60_000;
  if (!conflict && windowMs > 0 && MERGED_SOURCES.has(source)) {
    const last = ctx.db
      .prepare("SELECT id, version, edited_by, source, conflict, created_at, started_at FROM note_revisions WHERE note_id = ? ORDER BY version DESC LIMIT 1")
      .get(n.id) as { id: number; version: number; edited_by: string | null; source: string; conflict: number; created_at: string; started_at: string | null } | undefined;
    if (
      last && last.version > 1 && last.version === n.version - 1 && !last.conflict &&
      last.edited_by === userId && last.source === source &&
      Date.now() - Date.parse(last.started_at ?? last.created_at) < windowMs
    ) {
      ctx.db
        .prepare("UPDATE note_revisions SET version = ?, title = ?, content = ?, created_at = ?, started_at = ? WHERE id = ?")
        .run(n.version, n.title, n.content, ts, last.started_at ?? last.created_at, last.id);
      return;
    }
  }
  ctx.db
    .prepare(
      "INSERT INTO note_revisions (note_id, version, title, content, edited_by, source, conflict, created_at, started_at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(n.id, n.version, n.title, n.content, userId, source, conflict ? 1 : 0, ts, ts);
}

/** Devices that can read `notebookId` learn on their next sync that this note left it (see sync.ts). */
export function addTombstone(ctx: Ctx, noteId: string, notebookId: string) {
  ctx.db
    .prepare("INSERT INTO note_tombstones (note_id, notebook_id, seq, at) VALUES (?,?,?,?) ON CONFLICT(note_id, notebook_id) DO UPDATE SET seq = excluded.seq, at = excluded.at")
    .run(noteId, notebookId, nextSeq(ctx.db), now());
}

/**
 * End-to-end encrypted notebooks only take text the browser already encrypted. The server can't read it,
 * so it doesn't look inside: no tags, links, properties or mentions, and the address is made from the id.
 */
function checkEncrypted(nb: NotebookRow, content: string, title: string | undefined, visibility?: string) {
  if (!nb.encryption) {
    if (isCipher(content)) throw badRequest("encrypted text can only go in an encrypted notebook");
    return false;
  }
  if (content !== "" && !isCipher(content))
    throw badRequest("this notebook is end-to-end encrypted: open it in the Racky app or web app and unlock it to write here");
  if (title && !isCipher(title)) throw badRequest("in an encrypted notebook the title must be encrypted too");
  if (visibility === "public") throw badRequest("a note in an encrypted notebook can't be public");
  return true;
}

/** Agents and imports find their notes by address, so whatever they write keeps it. */
const FIXED_SLUG_SOURCES = new Set<Source>(["mcp", "import"]);

/** A trashed note gives its address up to a new note that asks for exactly that one. It can still be restored. */
function freeTrashedSlug(ctx: Ctx, notebookId: string, wanted: string) {
  const slug = slugify(wanted);
  const old = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NOT NULL").get(notebookId, slug) as { id: string } | undefined;
  if (!old) return;
  ctx.db
    .prepare("UPDATE notes SET slug = ?, seq = ? WHERE id = ?")
    .run(uniqueNoteSlug(ctx, notebookId, `${slug.slice(0, 72)}-trashed`), nextSeq(ctx.db), old.id);
}

export function createNote(ctx: Ctx, actor: Actor, input: z.infer<typeof NoteCreate>, source: Source = "api") {
  const { nb } = requireNotebook(ctx, actor, input.notebookId, "write");
  const id = input.id ?? newId();
  if (input.id && rawNote(ctx, input.id)) throw badRequest("a note with that id already exists");
  const enc = checkEncrypted(nb, input.content, input.title, input.visibility);
  const title = input.title || (enc ? "Encrypted note" : deriveTitle(input.content));
  const parentId = checkParent(ctx, nb.id, input.parentId);
  const ts = now();
  const ownSlug = enc ? undefined : input.slug;
  ctx.db.transaction(() => {
    if (ownSlug) freeTrashedSlug(ctx, nb.id, ownSlug);
    ctx.db
      .prepare(
        `INSERT INTO notes (id, notebook_id, author_id, slug, title, content, pinned, kind, visibility, version,
           created_at, updated_at, updated_by, seq, parent_id, position, slug_fixed) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        nb.id,
        actor.user.id,
        uniqueNoteSlug(ctx, nb.id, enc ? `note-${id.slice(-10)}` : ownSlug || title),
        title,
        input.content,
        input.pinned ? 1 : 0,
        input.kind ?? "note",
        input.visibility ?? "inherit",
        ts,
        ts,
        actor.user.id,
        nextSeq(ctx.db),
        parentId,
        input.position ?? null,
        ownSlug || FIXED_SLUG_SOURCES.has(source) ? 1 : 0,
      );
    if (!enc) {
      setTags(ctx, id, input.content);
      claimAttachments(ctx, id, actor.user.id, input.content);
      setLinks(ctx, id, input.content);
      indexProps(ctx, id, input.content);
    }
    addRevision(ctx, { id, version: 1, title, content: input.content }, actor.user.id, source);
    if (!enc) notifyNoteMentions(ctx, actor, id, "", input.content);
  })();
  return noteView(ctx, rawNote(ctx, id)!);
}

/** Find a note by "<notebook>/<note-slug>" (or a plain note id). */
export function resolveNoteRef(ctx: Ctx, actor: Actor | null, ref: string): string {
  const m = ref.match(/^\/?([^/]+)\/([^/]+)$/);
  if (!m) return ref;
  const { nb } = requireNotebook(ctx, actor, m[1]!, "read");
  const row = ctx.db
    .prepare("SELECT id FROM notes WHERE notebook_id = ? AND (slug = ? OR id = ?) AND deleted_at IS NULL")
    .get(nb.id, slugify(m[2]!), m[2]!) as { id: string } | undefined;
  if (!row) throw notFound("note");
  return row.id;
}

/**
 * Create or replace the note with this slug in a notebook. This is how agents keep shared
 * files like AGENTS.md or CLAUDE.md in Racky: same address every time, full history kept.
 */
export function upsertNote(
  ctx: Ctx,
  actor: Actor,
  input: { notebookId: string; slug: string; content: string; title?: string; kind?: NoteRow["kind"]; baseVersion?: number },
  source: Source = "api",
) {
  const { nb } = requireNotebook(ctx, actor, input.notebookId, "write");
  const slug = slugify(input.slug);
  const existing = ctx.db
    .prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL")
    .get(nb.id, slug) as { id: string } | undefined;
  if (existing) {
    ctx.db.prepare("UPDATE notes SET slug_fixed = 1 WHERE id = ?").run(existing.id); // it was asked for by address
    const r = updateNote(ctx, actor, existing.id, { content: input.content, title: input.title, kind: input.kind, baseVersion: input.baseVersion }, source);
    return { ...r, created: false };
  }
  const note = createNote(ctx, actor, { notebookId: nb.id, slug, content: input.content, title: input.title, kind: input.kind }, source);
  return { note, conflict: false, created: true };
}

export function getNote(ctx: Ctx, actor: Actor | null, id: string) {
  const { note, role } = requireNote(ctx, actor, id, "read");
  // "access" tells the UI whether it may edit (viewer = read only).
  return { ...noteView(ctx, note), access: role, ancestors: ancestors(ctx, note), openComments: commentCount(ctx, note.id) };
}

/**
 * Update a note. Conflict rule: the most recent write received by the server wins.
 * Every content change is stored as a revision, so the losing version can be restored from history.
 */
export function updateNote(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof NoteUpdate>, source: Source = "api") {
  const { note, nb: curNb } = requireNote(ctx, actor, id, "write");
  let notebookId = note.notebook_id;
  if (patch.notebookId && patch.notebookId !== note.notebook_id) {
    notebookId = requireNotebook(ctx, actor, patch.notebookId, "write").nb.id;
  }
  const moved = notebookId !== note.notebook_id;
  const target = moved ? (ctx.db.prepare("SELECT * FROM notebooks WHERE id = ?").get(notebookId) as NotebookRow) : curNb;
  if (moved && !!target.encryption !== !!curNb.encryption)
    throw badRequest("notes can't move between an encrypted notebook and a normal one (copy the text instead)");
  if (moved && target.encryption && target.id !== curNb.id) throw badRequest("each encrypted notebook has its own key; notes can't move between them");
  // Moving to another notebook takes the page out of its parent; its sub-pages stay behind at the top level.
  const parentId = patch.parentId !== undefined ? checkParent(ctx, notebookId, patch.parentId, note.id) : moved ? null : note.parent_id;
  const position = patch.position !== undefined ? patch.position : note.position;
  const conflict = patch.baseVersion !== undefined && patch.baseVersion !== note.version;
  const content = patch.content ?? note.content;
  const enc = checkEncrypted(target, content, patch.title, patch.visibility);
  const title = enc
    ? patch.title || note.title
    : patch.title !== undefined ? patch.title || deriveTitle(content) : patch.content !== undefined && note.title === deriveTitle(note.content) ? deriveTitle(content) : note.title;
  const textChanged = content !== note.content || title !== note.title;
  const version = textChanged ? note.version + 1 : note.version;
  // In the web editor the address follows the title while it is still the automatic one and
  // nobody outside can have linked to it yet (note not public). Otherwise it stays put.
  const wasPublic = note.visibility === "public" || (note.visibility === "inherit" && curNb.visibility === "public");
  const autoSlug = note.slug.replace(/-\d+$/, "") === slugify(note.title);
  // Only while typing in the web editor: API, MCP and file writes keep their address stable.
  const followTitle = !enc && (source === "web" || source === "live") && patch.slug === undefined && title !== note.title && autoSlug && !note.slug_fixed && !wasPublic;
  const slugFixed = note.slug_fixed || patch.slug || FIXED_SLUG_SOURCES.has(source) ? 1 : 0;
  const slug =
    patch.slug !== undefined || notebookId !== note.notebook_id || followTitle
      ? uniqueNoteSlug(ctx, notebookId, patch.slug || (followTitle ? title : note.slug), note.id)
      : note.slug;

  ctx.db.transaction(() => {
    ctx.db
      .prepare(
        `UPDATE notes SET notebook_id = ?, slug = ?, slug_fixed = ?, title = ?, content = ?, pinned = ?, kind = ?, visibility = ?,
           version = ?, updated_at = ?, updated_by = ?, seq = ?, parent_id = ?, position = ? WHERE id = ?`,
      )
      .run(
        notebookId,
        slug,
        slugFixed,
        title,
        content,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : note.pinned,
        patch.kind ?? note.kind,
        patch.visibility ?? note.visibility,
        version,
        now(),
        actor.user.id,
        nextSeq(ctx.db),
        parentId,
        position,
        note.id,
      );
    if (moved) {
      // People who could read the old notebook but not the new one must drop it from their devices.
      addTombstone(ctx, note.id, note.notebook_id);
      const kids = ctx.db.prepare("SELECT id FROM notes WHERE parent_id = ?").all(note.id) as { id: string }[];
      const upd = ctx.db.prepare("UPDATE notes SET parent_id = NULL, seq = ? WHERE id = ?");
      for (const k of kids) upd.run(nextSeq(ctx.db), k.id);
    }
    if (textChanged) {
      if (!enc) {
        setTags(ctx, note.id, content);
        claimAttachments(ctx, note.id, actor.user.id, content);
        setLinks(ctx, note.id, content);
        indexProps(ctx, note.id, content);
      }
      addRevision(ctx, { id: note.id, version, title, content }, actor.user.id, source, conflict);
      if (!enc && content !== note.content) notifyNoteMentions(ctx, actor, note.id, note.content, content);
    }
  })();
  if (textChanged && !enc && content !== note.content) noteHooks.changed?.(ctx, note.id, content, source);
  return { note: noteView(ctx, rawNote(ctx, note.id)!), conflict };
}

/** Add text to the end of a note, after whatever is there right now (including text still being typed in an open editor). */
export function appendNote(ctx: Ctx, actor: Actor, id: string, text: string, source: Source = "api") {
  const { note, nb } = requireNote(ctx, actor, id, "write");
  // Plain text after the encrypted text would make the whole note unreadable.
  if (nb.encryption) throw badRequest("this notebook is end-to-end encrypted: open it in the Racky app or web app and unlock it to write here");
  const body = note.content.replace(/\s*$/, "");
  return updateNote(ctx, actor, note.id, { content: body ? `${body}\n\n${text}` : text }, source);
}

export function deleteNote(ctx: Ctx, actor: Actor, id: string) {
  const { note } = requireNote(ctx, actor, id, "write");
  const ts = now();
  ctx.db.prepare("UPDATE notes SET deleted_at = ?, updated_at = ?, updated_by = ?, seq = ? WHERE id = ?").run(ts, ts, actor.user.id, nextSeq(ctx.db), note.id);
}

export function restoreFromTrash(ctx: Ctx, actor: Actor, id: string) {
  const { note } = requireNote(ctx, actor, id, "write", true);
  ctx.db.prepare("UPDATE notes SET deleted_at = NULL, updated_at = ?, seq = ? WHERE id = ?").run(now(), nextSeq(ctx.db), note.id);
  return getNote(ctx, actor, id);
}

export interface ListFilter {
  notebookId?: string;
  tag?: string;
  pinned?: boolean;
  kind?: string;
  trash?: boolean;
  limit?: number;
  /**
   * Pagination cursor: the `nextCursor` of the previous page ("<pinned>|<updatedAt>|<id>"). A plain ISO
   * timestamp (older clients) still works: notes updated before it.
   */
  before?: string;
  /** Include full content instead of a 280-char excerpt (memo stream). */
  full?: boolean;
  /** Only notes other people shared with you directly. */
  sharedWithMe?: boolean;
}

export function listNotes(ctx: Ctx, actor: Actor, f: ListFilter) {
  const where: string[] = [READABLE_NOTE_SQL()];
  const binds: unknown[] = [...readableNoteBinds(actor)];
  if (f.sharedWithMe) {
    where.push("n.id IN (SELECT note_id FROM note_shares WHERE user_id = ?)");
    binds.push(actor.user.id);
  }
  where.push(f.trash ? "n.deleted_at IS NOT NULL" : "n.deleted_at IS NULL");
  if (f.notebookId) {
    const { nb } = requireNotebook(ctx, actor, f.notebookId, "read");
    where.push("n.notebook_id = ?");
    binds.push(nb.id);
  }
  if (f.tag) {
    // "#work" also matches nested "#work/racky"
    where.push("n.id IN (SELECT note_id FROM note_tags WHERE tag = ? OR tag LIKE ? ESCAPE '\\')");
    const t = f.tag.toLowerCase().replace(/^#/, "");
    binds.push(t, t.replace(/[\\%_]/g, (c) => "\\" + c) + "/%");
  }
  if (f.pinned !== undefined) {
    where.push("n.pinned = ?");
    binds.push(f.pinned ? 1 : 0);
  }
  if (f.kind) {
    where.push("n.kind = ?");
    binds.push(f.kind);
  }
  const cur = parseCursor(f.before);
  if (cur) {
    // Same order as ORDER BY below, with the id as tie-breaker: no repeats, nothing skipped.
    where.push("(n.pinned < ? OR (n.pinned = ? AND (n.updated_at < ? OR (n.updated_at = ? AND n.id < ?))))");
    binds.push(cur.pinned, cur.pinned, cur.updatedAt, cur.updatedAt, cur.id);
  } else if (f.before) {
    where.push("n.updated_at < ?");
    binds.push(f.before);
  }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const rows = ctx.db
    .prepare(`SELECT n.* FROM notes n WHERE ${where.join(" AND ")} ORDER BY n.pinned DESC, n.updated_at DESC, n.id DESC LIMIT ?`)
    .all(...binds, limit + 1) as NoteRow[];
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    notes: page.map((r) => noteView(ctx, r, { content: !!f.full })),
    nextCursor: more ? noteCursor(page[page.length - 1]!) : null,
  };
}

/** The stream's page cursor: position of the last note in "pinned first, newest first, then id" order. */
export const noteCursor = (n: { pinned: number | boolean; updated_at: string; id: string }) => `${n.pinned ? 1 : 0}|${n.updated_at}|${n.id}`;
function parseCursor(s: string | undefined) {
  const m = s?.match(/^([01])\|([^|]+)\|([A-Za-z0-9_-]+)$/);
  return m ? { pinned: Number(m[1]), updatedAt: m[2]!, id: m[3]! } : null;
}

/** Turn free text into a safe FTS5 query: every word must match, as a prefix. */
export function toFtsQuery(q: string): string | null {
  const terms = q.match(/[\p{L}\p{N}_]+/gu);
  if (!terms?.length) return null;
  return terms.slice(0, 20).map((t) => `"${t}"*`).join(" ");
}

/** Search with the smart query syntax (see services/search.ts). Plain words work as before. */
export function searchNotes(ctx: Ctx, actor: Actor, q: string, opts: { notebookId?: string; limit?: number } = {}) {
  return { results: smartSearch(ctx, actor, q, opts).results };
}

export function listTags(ctx: Ctx, actor: Actor) {
  return ctx.db
    .prepare(
      `SELECT t.tag, COUNT(*) AS count FROM note_tags t JOIN notes n ON n.id = t.note_id
       WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}
       GROUP BY t.tag ORDER BY t.tag`,
    )
    .all(...readableNoteBinds(actor)) as { tag: string; count: number }[];
}

interface RevisionRow {
  id: number;
  note_id: string;
  version: number;
  title: string;
  content: string;
  edited_by: string | null;
  source: string;
  conflict: number;
  created_at: string;
}

const revisionView = (r: RevisionRow, withContent: boolean) => ({
  version: r.version,
  title: r.title,
  ...(withContent ? { content: r.content } : { size: r.content.length }),
  editedBy: r.edited_by,
  source: r.source,
  conflict: !!r.conflict,
  createdAt: r.created_at,
});

export function listHistory(ctx: Ctx, actor: Actor, id: string) {
  requireNote(ctx, actor, id, "read", true);
  const rows = ctx.db.prepare("SELECT * FROM note_revisions WHERE note_id = ? ORDER BY version DESC").all(id) as RevisionRow[];
  return rows.map((r) => revisionView(r, false));
}

export function getRevision(ctx: Ctx, actor: Actor, id: string, version: number) {
  requireNote(ctx, actor, id, "read", true);
  const r = ctx.db.prepare("SELECT * FROM note_revisions WHERE note_id = ? AND version = ?").get(id, version) as RevisionRow | undefined;
  if (!r) throw notFound("revision");
  return revisionView(r, true);
}

/** Restoring creates a new version with the old text; nothing in history is ever overwritten. */
export function restoreRevision(ctx: Ctx, actor: Actor, id: string, version: number) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  requireNote(ctx, actor, id, "write");
  const rev = ctx.db.prepare("SELECT title, content FROM note_revisions WHERE note_id = ? AND version = ?").get(id, version) as
    | { title: string; content: string }
    | undefined;
  if (!rev) throw notFound("revision");
  return updateNote(ctx, actor, id, { title: rev.title, content: rev.content }, "restore").note;
}
