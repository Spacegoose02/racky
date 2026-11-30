import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "./services/context.js";
import { backupDb } from "./db.js";

/**
 * Database snapshots go to <dataDir>/backups. Attachments are plain files under
 * <dataDir>/attachments and are covered by backing up the whole /data folder
 * (for example with the Unraid Appdata Backup plugin).
 */
export async function runBackup(ctx: Ctx, keep = Number(process.env.RACKY_BACKUP_KEEP ?? 14)) {
  const dir = path.join(ctx.config.dataDir, "backups");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `racky-${stamp}.db`);
  await backupDb(ctx.db, file);
  const old = fs
    .readdirSync(dir)
    .filter((f) => /^racky-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(Math.max(keep, 1));
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return file;
}

export function scheduleBackups(ctx: Ctx) {
  const hours = Number(process.env.RACKY_BACKUP_INTERVAL_HOURS ?? 24);
  if (!hours || hours <= 0) return null;
  const t = setInterval(() => {
    runBackup(ctx).catch((e) => console.error("[racky] backup failed:", e));
  }, hours * 3600_000);
  t.unref();
  return t;
}
