import type { Actor, Ctx } from "./context.js";
import { READABLE_NOTEBOOKS_SQL, READABLE_NOTE_SQL, readableBinds, readableNoteBinds, notebookView, roleFor, type NotebookRow } from "./notebooks.js";
import { noteView, type NoteRow } from "./notes.js";
import { withSidebar } from "./sidebar.js";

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
      `SELECT * FROM notes n WHERE seq > ? AND (${READABLE_NOTE_SQL()}
         OR notebook_id IN (SELECT id FROM notebooks WHERE deleted_at IS NOT NULL AND owner_id = ?))
       ORDER BY seq LIMIT ?`,
    )
    .all(since, ...readableNoteBinds(actor), actor.user.id, limit) as NoteRow[];

  // Only advance the cursor as far as both lists are complete, so nothing is skipped.
  const nbMore = notebooks.length === limit;
  const noteMore = notes.length === limit;
  const maxSeq = (ctx.db.prepare("SELECT value FROM counters WHERE name = 'change_seq'").get() as { value: number }).value;
  let cursor = maxSeq;
  if (nbMore) cursor = Math.min(cursor, notebooks[notebooks.length - 1]!.seq);
  if (noteMore) cursor = Math.min(cursor, notes[notes.length - 1]!.seq);

  const more = nbMore || noteMore;
  // Notes that left a notebook this person can read (purged from the trash, or moved somewhere they
  // can't follow) and that they can't read any more: devices drop these ids.
  const gone = (ctx.db
    .prepare(
      `SELECT t.note_id AS id FROM note_tombstones t WHERE t.seq > ? AND t.seq <= ?
         AND t.notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ? OR id IN (SELECT notebook_id FROM notebook_members WHERE user_id = ?))
         AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = t.note_id AND ${READABLE_NOTE_SQL()})`,
    )
    .all(since, cursor, ...readableBinds(actor), ...readableNoteBinds(actor)) as { id: string }[]).map((r) => r.id);
  return {
    notebooks: withSidebar(ctx, actor, notebooks.filter((n) => n.seq <= cursor).map((n) => notebookView(n, roleFor(ctx, actor, n)))),
    notes: notes.filter((n) => n.seq <= cursor).map((n) => noteView(ctx, n)),
    gone,
    cursor,
    more,
    // On the last page: everything this person can read now, so devices can drop what was unshared.
    ...(more ? {} : { access: currentAccess(ctx, actor) }),
  };
}

function currentAccess(ctx: Ctx, actor: Actor) {
  const ids = (sql: string, binds: unknown[]) => (ctx.db.prepare(sql).all(...binds) as { id: string }[]).map((r) => r.id);
  return {
    notebooks: ids(READABLE_NOTEBOOKS_SQL, readableBinds(actor)),
    sharedNotes: ids("SELECT note_id AS id FROM note_shares WHERE user_id = ?", [actor.user.id]),
  };
}
