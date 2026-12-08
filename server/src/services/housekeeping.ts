// Daily housekeeping: thin old history, empty old trash, drop old tombstones, let SQLite tune itself.
// Runs once at startup and then once a day (createApp), next to pruneAudit.
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "./context.js";
import { addTombstone } from "./notes.js";

const DAY = 86400_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

/**
 * History older than RACKY_REVISION_KEEP_DAYS keeps one revision per note per day (the day's last).
 * The newest RACKY_REVISION_KEEP_LAST revisions of every note and every conflict revision are always kept.
 */
export function thinHistory(ctx: Ctx, days = ctx.config.revisionKeepDays, keepLast = ctx.config.revisionKeepLast) {
  if (!days || days <= 0) return 0;
  return ctx.db
    .prepare(
      `DELETE FROM note_revisions WHERE id IN (
         SELECT id FROM (
           SELECT id, conflict, created_at,
             ROW_NUMBER() OVER (PARTITION BY note_id ORDER BY version DESC) AS recent,
             ROW_NUMBER() OVER (PARTITION BY note_id, substr(created_at, 1, 10) ORDER BY version DESC) AS in_day
           FROM note_revisions
         ) WHERE recent > ? AND in_day > 1 AND conflict = 0 AND created_at < ?
       )`,
    )
    .run(Math.max(0, Math.floor(keepLast)), iso(days * DAY)).changes;
}

/**
 * Notes in the trash longer than RACKY_TRASH_DAYS are deleted for good: history, comments, links and their
 * attachment files go too. Devices are told through a tombstone. Files a repo source still points at are
 * kept (only unlinked from the note), so the next source sync can reuse them.
 */
export function purgeTrash(ctx: Ctx, days = ctx.config.trashDays) {
  if (!days || days <= 0) return { notes: 0, files: 0 };
  const rows = ctx.db
    .prepare("SELECT id, notebook_id FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 5000")
    .all(iso(days * DAY)) as { id: string; notebook_id: string }[];
  let files = 0;
  for (const n of rows) {
    const atts = ctx.db
      .prepare("SELECT id, storage_path FROM attachments WHERE note_id = ? AND id NOT IN (SELECT attachment_id FROM source_files WHERE attachment_id IS NOT NULL)")
      .all(n.id) as { id: string; storage_path: string }[];
    ctx.db.transaction(() => {
      for (const a of atts) {
        ctx.db.prepare("DELETE FROM attachment_fts WHERE attachment_id = ?").run(a.id);
        ctx.db.prepare("DELETE FROM attachments WHERE id = ?").run(a.id);
      }
      ctx.db.prepare("UPDATE source_files SET note_id = NULL WHERE note_id = ?").run(n.id);
      ctx.db.prepare("DELETE FROM notes WHERE id = ?").run(n.id);
      addTombstone(ctx, n.id, n.notebook_id);
    })();
    // Files after the rows: a crash in between leaves an orphan file, never a row without its file.
    for (const a of atts) {
      const file = path.join(ctx.config.attachmentsDir, a.storage_path);
      if (file.startsWith(ctx.config.attachmentsDir + path.sep)) { fs.rmSync(file, { force: true }); files++; }
    }
  }
  return { notes: rows.length, files };
}

/** Tombstones only matter to devices that haven't synced since; a year is plenty. */
export function pruneTombstones(ctx: Ctx, days = 365) {
  return ctx.db.prepare("DELETE FROM note_tombstones WHERE at < ?").run(iso(days * DAY)).changes;
}

export function housekeeping(ctx: Ctx) {
  if (!ctx.db.open) return null;
  try {
    const revisions = thinHistory(ctx);
    const trash = purgeTrash(ctx);
    pruneTombstones(ctx);
    ctx.db.pragma("optimize");
    if (revisions || trash.notes) console.log(`[racky] housekeeping: ${revisions} old revisions thinned, ${trash.notes} notes purged from trash (${trash.files} files)`);
    return { revisions, trash };
  } catch (e) {
    console.error("[racky] housekeeping failed:", e);
    return null;
  }
}
