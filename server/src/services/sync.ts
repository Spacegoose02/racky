import type { Actor, Ctx } from "./context.js";
import { READABLE_NOTEBOOKS_SQL, readableBinds, notebookView, roleFor, type NotebookRow } from "./notebooks.js";
import { noteView, type NoteRow } from "./notes.js";

/**
 * Pull changes for offline devices. Every write bumps a global, monotonic `seq`;
 * a device stores the `cursor` it last saw and asks for everything after it.
 * Deleted items come back with deletedAt set (tombstones) so devices can remove them.
 * Pushing changes uses the normal create/update endpoints with baseVersion (last write wins).
 */
export function pullChanges(ctx: Ctx, actor: Actor, since: number, limit = 500) {
  limit = Math.min(Math.max(limit, 1), 2000);
  const notebooks = ctx.db
    .prepare(
      `SELECT * FROM notebooks WHERE seq > ? AND (
         owner_id = ? OR id IN (SELECT notebook_id FROM notebook_members WHERE user_id = ?)
       ) ORDER BY seq LIMIT ?`,
    )
    .all(since, ...readableBinds(actor), limit) as NotebookRow[];
  const notes = ctx.db
    .prepare(
      `SELECT * FROM notes WHERE seq > ? AND (notebook_id IN (${READABLE_NOTEBOOKS_SQL})
         OR notebook_id IN (SELECT id FROM notebooks WHERE deleted_at IS NOT NULL AND owner_id = ?))
       ORDER BY seq LIMIT ?`,
    )
    .all(since, ...readableBinds(actor), actor.user.id, limit) as NoteRow[];

  // Only advance the cursor as far as both lists are complete, so nothing is skipped.
  const nbMore = notebooks.length === limit;
  const noteMore = notes.length === limit;
  const maxSeq = (ctx.db.prepare("SELECT value FROM counters WHERE name = 'change_seq'").get() as { value: number }).value;
  let cursor = maxSeq;
  if (nbMore) cursor = Math.min(cursor, notebooks[notebooks.length - 1]!.seq);
  if (noteMore) cursor = Math.min(cursor, notes[notes.length - 1]!.seq);

  return {
    notebooks: notebooks.filter((n) => n.seq <= cursor).map((n) => notebookView(n, roleFor(ctx, actor, n))),
    notes: notes.filter((n) => n.seq <= cursor).map((n) => noteView(ctx, n)),
    cursor,
    more: nbMore || noteMore,
  };
}
