import { z } from "zod";
import type { Actor, Ctx, User } from "./context.js";
import { requireNote } from "./notes.js";
import { canComment } from "./notebooks.js";
import { badRequest, forbidden, isCipher, newId, notFound, now } from "../util.js";

/**
 * Comments on notes, one level of replies, and @mentions.
 *
 * Anyone who can read a note can comment on it (viewers too), except with a read-only token.
 * You can edit or delete your own comments; the note's editors and owner can delete any and
 * resolve threads. "@username" in a comment, or newly written into a note, notifies that person
 * if they can read the note. Comment threads notify the note's author and earlier commenters.
 */

interface CommentRow {
  id: string; note_id: string; author_id: string; parent_id: string | null; body: string; quote: string | null;
  created_at: string; updated_at: string; resolved_at: string | null; resolved_by: string | null;
}

export const CommentInput = z.object({
  body: z.string().trim().min(1).max(20_000),
  parentId: z.string().nullable().optional(),
  quote: z.string().max(1000).nullable().optional(),
});
export const CommentUpdate = z.object({
  body: z.string().trim().min(1).max(20_000).optional(),
  resolved: z.boolean().optional(),
});

const person = (ctx: Ctx, id: string | null) => {
  if (!id) return null;
  const u = ctx.db.prepare("SELECT id, username, display_name FROM users WHERE id = ?").get(id) as Pick<User, "id" | "username" | "display_name"> | undefined;
  return u ? { id: u.id, username: u.username, displayName: u.display_name } : null;
};

function view(ctx: Ctx, r: CommentRow, actor: Actor | null, canModerate: boolean) {
  const mine = actor?.user.id === r.author_id;
  return {
    id: r.id, noteId: r.note_id, parentId: r.parent_id, body: r.body, quote: r.quote,
    author: person(ctx, r.author_id), createdAt: r.created_at, updatedAt: r.updated_at,
    resolvedAt: r.resolved_at, resolvedBy: person(ctx, r.resolved_by),
    canEdit: mine && actor?.scope !== "read", canDelete: (mine || canModerate) && actor?.scope !== "read",
  };
}

const moderates = (role: string) => role === "owner" || role === "editor";

export function listComments(ctx: Ctx, actor: Actor | null, noteId: string) {
  const { note, role } = requireNote(ctx, actor, noteId, "read");
  const rows = ctx.db.prepare("SELECT * FROM note_comments WHERE note_id = ? ORDER BY created_at, id").all(note.id) as CommentRow[];
  return rows.map((r) => view(ctx, r, actor, moderates(role)));
}

function getRow(ctx: Ctx, id: string) {
  const r = ctx.db.prepare("SELECT * FROM note_comments WHERE id = ?").get(id) as CommentRow | undefined;
  if (!r) throw notFound("comment");
  return r;
}

export function addComment(ctx: Ctx, actor: Actor, noteId: string, input: z.infer<typeof CommentInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { note, role } = requireNote(ctx, actor, noteId, "read");
  if (!canComment(role)) throw forbidden("you can read this note but not comment on it");
  if (isCipher(note.content)) throw badRequest("comments aren't available in encrypted notebooks (they would not be encrypted)");
  let parentId: string | null = null;
  if (input.parentId) {
    const parent = getRow(ctx, input.parentId);
    if (parent.note_id !== note.id) throw notFound("comment");
    parentId = parent.parent_id ?? parent.id; // replies stay one level deep
  }
  const id = newId();
  const ts = now();
  ctx.db.transaction(() => {
    ctx.db
      .prepare("INSERT INTO note_comments (id, note_id, author_id, parent_id, body, quote, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(id, note.id, actor.user.id, parentId, input.body, input.quote?.trim() || null, ts, ts);
    // Re-opening a resolved thread when someone replies.
    if (parentId) ctx.db.prepare("UPDATE note_comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?").run(parentId);

    const told = new Set<string>([actor.user.id]);
    for (const uid of mentionedUsers(ctx, input.body)) {
      if (told.has(uid) || !canRead(ctx, uid, note.id)) continue;
      notify(ctx, { userId: uid, kind: "mention", noteId: note.id, commentId: id, actorId: actor.user.id, excerpt: input.body });
      told.add(uid);
    }
    // The thread's people, then the note's author.
    const thread = parentId
      ? (ctx.db.prepare("SELECT DISTINCT author_id FROM note_comments WHERE id = ? OR parent_id = ?").all(parentId, parentId) as { author_id: string }[]).map((r) => r.author_id)
      : [];
    for (const uid of thread) {
      if (told.has(uid) || !canRead(ctx, uid, note.id)) continue;
      notify(ctx, { userId: uid, kind: "reply", noteId: note.id, commentId: id, actorId: actor.user.id, excerpt: input.body });
      told.add(uid);
    }
    if (!told.has(note.author_id) && canRead(ctx, note.author_id, note.id)) {
      notify(ctx, { userId: note.author_id, kind: "comment", noteId: note.id, commentId: id, actorId: actor.user.id, excerpt: input.body });
    }
  })();
  return view(ctx, getRow(ctx, id), actor, moderates(role));
}

export function updateComment(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof CommentUpdate>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const row = getRow(ctx, id);
  const { role } = requireNote(ctx, actor, row.note_id, "read");
  if (patch.body !== undefined) {
    if (row.author_id !== actor.user.id) throw forbidden("you can only edit your own comments");
    const before = new Set(mentionedUsers(ctx, row.body));
    ctx.db.prepare("UPDATE note_comments SET body = ?, updated_at = ? WHERE id = ?").run(patch.body, now(), id);
    for (const uid of mentionedUsers(ctx, patch.body)) {
      if (before.has(uid) || uid === actor.user.id || !canRead(ctx, uid, row.note_id)) continue;
      notify(ctx, { userId: uid, kind: "mention", noteId: row.note_id, commentId: id, actorId: actor.user.id, excerpt: patch.body });
    }
  }
  if (patch.resolved !== undefined) {
    // The comment's author, or anyone who can edit the note, can resolve a thread.
    if (row.author_id !== actor.user.id && !moderates(role)) throw forbidden("only editors can resolve comments");
    const top = row.parent_id ?? row.id;
    ctx.db
      .prepare("UPDATE note_comments SET resolved_at = ?, resolved_by = ? WHERE id = ?")
      .run(patch.resolved ? now() : null, patch.resolved ? actor.user.id : null, top);
  }
  return view(ctx, getRow(ctx, id), actor, moderates(role));
}

export function deleteComment(ctx: Ctx, actor: Actor, id: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const row = getRow(ctx, id);
  const { role } = requireNote(ctx, actor, row.note_id, "read");
  if (row.author_id !== actor.user.id && !moderates(role)) throw forbidden("you can only delete your own comments");
  ctx.db.prepare("DELETE FROM note_comments WHERE id = ?").run(id);
}

/** Open (unresolved) comment threads per note, for badges. */
export function commentCount(ctx: Ctx, noteId: string) {
  return (ctx.db.prepare("SELECT COUNT(*) AS n FROM note_comments WHERE note_id = ? AND parent_id IS NULL AND resolved_at IS NULL").get(noteId) as { n: number }).n;
}

// ---- Mentions ----

/** @username (letters, digits, . _ -), not inside code or email addresses. */
export function extractMentions(text: string): string[] {
  const stripped = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  const out = new Set<string>();
  for (const m of stripped.matchAll(/(^|[^\w.@/])@([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})/g)) out.add(m[2]!.replace(/[._-]+$/, "").toLowerCase());
  return [...out];
}

function mentionedUsers(ctx: Ctx, text: string): string[] {
  const names = extractMentions(text);
  if (!names.length) return [];
  const rows = ctx.db
    .prepare(`SELECT id FROM users WHERE disabled_at IS NULL AND username COLLATE NOCASE IN (${names.map(() => "?").join(",")})`)
    .all(...names) as { id: string }[];
  return rows.map((r) => r.id);
}

function canRead(ctx: Ctx, userId: string, noteId: string) {
  const user = ctx.db.prepare("SELECT * FROM users WHERE id = ? AND disabled_at IS NULL").get(userId) as User | undefined;
  if (!user) return false;
  try {
    requireNote(ctx, { user, scope: "read", via: "token" }, noteId, "read");
    return true;
  } catch {
    return false;
  }
}

/** Called when a note is saved: tell people newly @mentioned in it. */
export function notifyNoteMentions(ctx: Ctx, actor: Actor, noteId: string, before: string, after: string) {
  const fresh = extractMentions(after).filter((n) => !extractMentions(before).includes(n));
  if (!fresh.length) return;
  for (const uid of mentionedUsers(ctx, fresh.map((n) => "@" + n).join(" "))) {
    if (uid === actor.user.id || !canRead(ctx, uid, noteId)) continue;
    const line = after.split("\n").find((l) => fresh.some((n) => l.toLowerCase().includes("@" + n))) ?? "";
    notify(ctx, { userId: uid, kind: "mention", noteId, commentId: null, actorId: actor.user.id, excerpt: line });
  }
}

// ---- Inbox ----

function notify(ctx: Ctx, n: { userId: string; kind: "mention" | "comment" | "reply"; noteId: string; commentId: string | null; actorId: string; excerpt: string }) {
  ctx.db
    .prepare("INSERT INTO notifications (id, user_id, kind, note_id, comment_id, actor_id, excerpt, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(newId(), n.userId, n.kind, n.noteId, n.commentId, n.actorId, n.excerpt.replace(/\s+/g, " ").trim().slice(0, 280), now());
}

export function listNotifications(ctx: Ctx, actor: Actor, opts: { unread?: boolean; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = ctx.db
    .prepare(
      `SELECT x.*, n.title AS note_title FROM notifications x LEFT JOIN notes n ON n.id = x.note_id
       WHERE x.user_id = ? ${opts.unread ? "AND x.read_at IS NULL" : ""} AND (n.id IS NULL OR n.deleted_at IS NULL)
       ORDER BY x.created_at DESC, x.id DESC LIMIT ?`,
    )
    .all(actor.user.id, limit) as {
      id: string; kind: string; note_id: string | null; comment_id: string | null; actor_id: string | null; excerpt: string; created_at: string; read_at: string | null; note_title: string | null;
    }[];
  return {
    notifications: rows
      .filter((r) => !r.note_id || canRead(ctx, actor.user.id, r.note_id)) // access may have been taken away since
      .map((r) => ({
        id: r.id, kind: r.kind, noteId: r.note_id, noteTitle: r.note_title, commentId: r.comment_id,
        actor: person(ctx, r.actor_id), excerpt: r.excerpt, createdAt: r.created_at, readAt: r.read_at,
      })),
    unread: unreadCount(ctx, actor),
  };
}

export function unreadCount(ctx: Ctx, actor: Actor) {
  return (ctx.db
    .prepare("SELECT COUNT(*) AS n FROM notifications x LEFT JOIN notes n ON n.id = x.note_id WHERE x.user_id = ? AND x.read_at IS NULL AND (n.id IS NULL OR n.deleted_at IS NULL)")
    .get(actor.user.id) as { n: number }).n;
}

export const MarkRead = z.object({ ids: z.array(z.string()).max(500).optional(), all: z.boolean().optional() });

export function markRead(ctx: Ctx, actor: Actor, input: z.infer<typeof MarkRead>) {
  const ts = now();
  if (input.all) ctx.db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(ts, actor.user.id);
  else {
    const upd = ctx.db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL");
    for (const id of input.ids ?? []) upd.run(ts, id, actor.user.id);
  }
  return { unread: unreadCount(ctx, actor) };
}
