import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "./services/context.js";
import Database from "better-sqlite3";
import { backupDb, openDb } from "./db.js";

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

const BACKUP_NAME = /^racky-[\w-]+\.db$/;
const backupDir = (ctx: Ctx) => path.join(ctx.config.dataDir, "backups");

/** Database snapshots on disk, newest first. */
export function listBackups(ctx: Ctx) {
  const dir = backupDir(ctx);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => BACKUP_NAME.test(f))
    .map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString(), beforeRestore: name.endsWith("-before-restore.db") };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Put a snapshot back as the live database, in place, without a restart. The current database is
 * snapshotted first (racky-...-before-restore.db), so a restore can itself be undone.
 * Attachments are files and are not touched: files added after the snapshot stay on disk unused.
 */
export async function restoreBackup(ctx: Ctx, name: string) {
  if (!BACKUP_NAME.test(name)) throw new Error("bad backup name");
  const src = path.join(backupDir(ctx), name);
  if (!fs.existsSync(src)) throw new Error("no such backup");
  // Check it before touching anything.
  const probe = new Database(src, { readonly: true, fileMustExist: true });
  try {
    const ok = probe.pragma("integrity_check", { simple: true });
    if (ok !== "ok") throw new Error(`backup failed its integrity check: ${ok}`);
    if (!probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notes'").get()) throw new Error("not a Racky database");
    const v = probe.pragma("user_version", { simple: true }) as number;
    const live = ctx.db.pragma("user_version", { simple: true }) as number;
    if (v > live) throw new Error("that backup is from a newer Racky; upgrade first");
  } finally {
    probe.close();
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safety = path.join(backupDir(ctx), `racky-${stamp}-before-restore.db`);
  await backupDb(ctx.db, safety);

  const dbPath = ctx.config.dbPath;
  ctx.db.close();
  try {
    for (const ext of ["-wal", "-shm"]) fs.rmSync(dbPath + ext, { force: true });
    fs.copyFileSync(src, dbPath);
    ctx.db = openDb(dbPath); // runs any newer migrations on the restored copy
  } catch (e) {
    // Put the pre-restore copy back so the server keeps working.
    fs.copyFileSync(safety, dbPath);
    ctx.db = openDb(dbPath);
    throw e;
  }
  return { restored: name, safetyCopy: path.basename(safety) };
}
