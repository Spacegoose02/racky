import { z } from "zod";
import type { Actor, Ctx, User } from "./context.js";
import { badRequest, forbidden, notFound, now } from "../util.js";
import { getUser } from "./users.js";
import { requireNotebook, type NotebookRow } from "./notebooks.js";
import { liveHooks } from "./liveHooks.js";

/**
 * Sharing with other Racky users:
 *  - a notebook with members (viewer = read, commenter = read and comment, editor = read and write); only the owner manages them
 *  - a single note with people (viewer, commenter or editor); the notebook owner or the note's author manages them
 * Shared things count as changed (seq bump) so the people's apps pick them up on the next sync.
 */

export const ShareInput = z.object({ role: z.enum(["viewer", "commenter", "editor"]) });
type Role = "viewer" | "commenter" | "editor";

const person = (u: Pick<User, "id" | "username" | "display_name">) => ({ id: u.id, username: u.username, displayName: u.display_name });

function nextSeq(ctx: Ctx) {
  ctx.db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'change_seq'").run();
  return (ctx.db.prepare("SELECT value FROM counters WHERE name = 'change_seq'").get() as { value: number }).value;
}
/** Make a notebook and its notes show up in the next sync of everyone who can now read them. */
function touchNotebook(ctx: Ctx, notebookId: string) {
  const seq = nextSeq(ctx);
  ctx.db.prepare("UPDATE notebooks SET seq = ? WHERE id = ?").run(seq, notebookId);
  ctx.db.prepare("UPDATE notes SET seq = ? WHERE notebook_id = ?").run(seq, notebookId);
}
function touchNote(ctx: Ctx, noteId: string) {
  ctx.db.prepare("UPDATE notes SET seq = ? WHERE id = ?").run(nextSeq(ctx), noteId);
}

function target(ctx: Ctx, userId: string) {
  const u = getUser(ctx, userId);
  if (!u || u.disabled_at) throw notFound("user");
  return u;
}

// ---------- notebooks ----------
export function notebookMembers(ctx: Ctx, actor: Actor, notebookId: string) {
  const { nb } = requireNotebook(ctx, actor, notebookId, "read");
  const owner = getUser(ctx, nb.owner_id)!;
  const rows = ctx.db
    .prepare(
      `SELECT u.id, u.username, u.display_name, m.role FROM notebook_members m JOIN users u ON u.id = m.user_id
       WHERE m.notebook_id = ? ORDER BY u.username COLLATE NOCASE`,
    )
    .all(nb.id) as (Pick<User, "id" | "username" | "display_name"> & { role: Role })[];
  return { owner: person(owner), members: rows.map((r) => ({ ...person(r), role: r.role })) };
}

export function setNotebookMember(ctx: Ctx, actor: Actor, notebookId: string, userId: string, role: Role) {
  const { nb } = requireNotebook(ctx, actor, notebookId, "owner");
  const u = target(ctx, userId);
  if (u.id === nb.owner_id) throw badRequest("the owner already has full access");
  ctx.db
    .prepare(
      `INSERT INTO notebook_members (notebook_id, user_id, role, created_at) VALUES (?,?,?,?)
       ON CONFLICT(notebook_id, user_id) DO UPDATE SET role = excluded.role`,
    )
    .run(nb.id, u.id, role, now());
  liveHooks.closeUser(u.id); // open editors reconnect with the new role
  if (nb.visibility === "private") ctx.db.prepare("UPDATE notebooks SET visibility = 'shared' WHERE id = ?").run(nb.id);
  touchNotebook(ctx, nb.id);
  return notebookMembers(ctx, actor, nb.id);
}

/** The owner removes someone, or a member leaves. */
export function removeNotebookMember(ctx: Ctx, actor: Actor, notebookId: string, userId: string) {
  const { nb, role } = requireNotebook(ctx, actor, notebookId, "read");
  if (role !== "owner" && userId !== actor.user.id) throw forbidden("only the owner can remove people");
  if (actor.scope === "read") throw forbidden("token is read-only");
  const r = ctx.db.prepare("DELETE FROM notebook_members WHERE notebook_id = ? AND user_id = ?").run(nb.id, userId);
  if (!r.changes) throw notFound("member");
  liveHooks.closeUser(userId);
  const left = (ctx.db.prepare("SELECT COUNT(*) AS n FROM notebook_members WHERE notebook_id = ?").get(nb.id) as { n: number }).n;
  if (!left && nb.visibility === "shared") ctx.db.prepare("UPDATE notebooks SET visibility = 'private' WHERE id = ?").run(nb.id);
  touchNotebook(ctx, nb.id);
}

// ---------- single notes ----------
interface NoteBits { id: string; notebook_id: string; author_id: string; deleted_at: string | null }

/** Who may manage a note's shares: the notebook owner or the note's author (with write access). */
export function manageableNote(ctx: Ctx, actor: Actor, noteId: string) {
  const n = ctx.db.prepare("SELECT id, notebook_id, author_id, deleted_at FROM notes WHERE id = ?").get(noteId) as NoteBits | undefined;
  if (!n || n.deleted_at) throw notFound("note");
  const nb = ctx.db.prepare("SELECT * FROM notebooks WHERE id = ?").get(n.notebook_id) as NotebookRow;
  const isOwner = nb.owner_id === actor.user.id;
  const isAuthor = n.author_id === actor.user.id && !!noteAccess(ctx, actor, noteId);
  if (!isOwner && !isAuthor) {
    if (noteAccess(ctx, actor, noteId)) throw forbidden("only the notebook owner or the note's author can share it");
    throw notFound("note");
  }
  if (actor.scope === "read") throw forbidden("token is read-only");
  return n;
}

/** The role someone has on a note through a direct share, if any. */
export function noteShareRole(ctx: Ctx, userId: string, noteId: string): Role | null {
  const r = ctx.db.prepare("SELECT role FROM note_shares WHERE note_id = ? AND user_id = ?").get(noteId, userId) as { role: Role } | undefined;
  return r?.role ?? null;
}

function noteAccess(ctx: Ctx, actor: Actor, noteId: string) {
  try {
    const n = ctx.db.prepare("SELECT notebook_id FROM notes WHERE id = ?").get(noteId) as { notebook_id: string };
    return requireNotebook(ctx, actor, n.notebook_id, "read").role;
  } catch {
    return noteShareRole(ctx, actor.user.id, noteId);
  }
}

export function noteShares(ctx: Ctx, actor: Actor, noteId: string) {
  if (!noteAccess(ctx, actor, noteId)) throw notFound("note");
  const rows = ctx.db
    .prepare(
      `SELECT u.id, u.username, u.display_name, s.role FROM note_shares s JOIN users u ON u.id = s.user_id
       WHERE s.note_id = ? ORDER BY u.username COLLATE NOCASE`,
    )
    .all(noteId) as (Pick<User, "id" | "username" | "display_name"> & { role: Role })[];
  return rows.map((r) => ({ ...person(r), role: r.role }));
}

export function setNoteShare(ctx: Ctx, actor: Actor, noteId: string, userId: string, role: Role) {
  const n = manageableNote(ctx, actor, noteId);
  const u = target(ctx, userId);
  if (u.id === actor.user.id) throw badRequest("you already have access");
  ctx.db
    .prepare(
      `INSERT INTO note_shares (note_id, user_id, role, created_at) VALUES (?,?,?,?)
       ON CONFLICT(note_id, user_id) DO UPDATE SET role = excluded.role`,
    )
    .run(n.id, u.id, role, now());
  liveHooks.closeUser(u.id, n.id);
  touchNote(ctx, n.id);
  return noteShares(ctx, actor, n.id);
}

export function removeNoteShare(ctx: Ctx, actor: Actor, noteId: string, userId: string) {
  // The person it was shared with may remove themselves.
  if (userId !== actor.user.id) manageableNote(ctx, actor, noteId);
  const r = ctx.db.prepare("DELETE FROM note_shares WHERE note_id = ? AND user_id = ?").run(noteId, userId);
  if (!r.changes) throw notFound("share");
  liveHooks.closeUser(userId, noteId);
  touchNote(ctx, noteId);
}
