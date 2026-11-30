import type { Actor, Ctx } from "./context.js";
import { requireNotebook } from "./notebooks.js";
import { requireAdmin } from "./accounts.js";

/**
 * Audit log: who changed what, and when. Every successful change through the API, the apps' sync
 * and MCP is written here, plus sign-ins. A burst of saves to the same note by the same person
 * (autosave while typing) is one entry with a count, so the log stays readable.
 * Old entries are dropped after RACKY_AUDIT_DAYS (default 365).
 */

export interface AuditEntry {
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  notebookId?: string | null;
  /** A notebook id or slug, when that is all the caller has. */
  notebookRef?: string | null;
  summary?: string | null;
  ip?: string | null;
}

const MERGE_MS = 10 * 60_000;

export function audit(ctx: Ctx, actor: Actor | null, e: AuditEntry) {
  try {
    const at = new Date().toISOString();
    const notebookId = e.notebookId ?? notebookOf(ctx, e.targetType, e.targetId) ?? notebookOf(ctx, "notebook", e.notebookRef);
    const recent = ctx.db
      .prepare(
        `SELECT id FROM audit_log WHERE actor_id IS ? AND action = ? AND target_id IS ? AND at >= ? ORDER BY id DESC LIMIT 1`,
      )
      .get(actor?.user.id ?? null, e.action, e.targetId ?? null, new Date(Date.now() - MERGE_MS).toISOString()) as { id: number } | undefined;
    if (recent && e.targetId && /\.update$/.test(e.action)) {
      ctx.db.prepare("UPDATE audit_log SET at = ?, count = count + 1, summary = COALESCE(?, summary) WHERE id = ?").run(at, e.summary ?? null, recent.id);
      return;
    }
    ctx.db
      .prepare(
        `INSERT INTO audit_log (at, actor_id, actor_name, via, action, target_type, target_id, notebook_id, summary, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        at,
        actor?.user.id ?? null,
        actor ? actor.user.display_name || actor.user.username : null,
        actor?.via ?? null,
        e.action,
        e.targetType ?? null,
        e.targetId ?? null,
        notebookId,
        e.summary?.slice(0, 300) ?? null,
        e.ip ?? null,
      );
  } catch (err) {
    // The log must never break the change it records.
    console.error("[racky] audit write failed:", err);
  }
}

function notebookOf(ctx: Ctx, type?: string | null, id?: string | null): string | null {
  if (!id || !type) return null;
  const sql: Record<string, string> = {
    notebook: "SELECT id AS nb FROM notebooks WHERE id = ? OR slug = ?",
    note: "SELECT notebook_id AS nb FROM notes WHERE id = ? OR id = ?",
    comment: "SELECT n.notebook_id AS nb FROM note_comments c JOIN notes n ON n.id = c.note_id WHERE c.id = ? OR c.id = ?",
    attachment: "SELECT n.notebook_id AS nb FROM attachments a JOIN notes n ON n.id = a.note_id WHERE a.id = ? OR a.id = ?",
    view: "SELECT notebook_id AS nb FROM notebook_views WHERE id = ? OR id = ?",
    "share-link": "SELECT COALESCE(l.notebook_id, n.notebook_id) AS nb FROM share_links l LEFT JOIN notes n ON n.id = l.note_id WHERE l.id = ? OR l.id = ?",
  };
  const q = sql[type];
  if (!q) return null;
  return ((ctx.db.prepare(q).get(id, id) as { nb: string } | undefined)?.nb) ?? null;
}

/** Turn an API route into an action name: PATCH /notes/:id -> note.update, POST /notes/:id/untrash -> note.untrash. */
export function actionFor(method: string, pattern: string): { action: string; targetType: string; param: string | null } | null {
  const segs = pattern.replace(/^\/api/, "").split("/").filter(Boolean);
  if (!segs.length) return null;
  const type = singular(segs[0]!);
  const param = segs[1]?.startsWith(":") ? segs[1].slice(1) : null;
  const sub = segs.slice(1).filter((s) => !s.startsWith(":"));
  const verb = ({ POST: "create", PATCH: "update", PUT: "set", DELETE: "delete" } as Record<string, string>)[method];
  if (!verb) return null;
  if (!sub.length) return { action: `${type}.${verb}`, targetType: type, param };
  const last = sub[sub.length - 1]!;
  const action = method === "POST" ? `${type}.${sub.map(singular).join(".")}` : `${type}.${sub.map(singular).join(".")}.${verb === "set" && last.endsWith("s") ? "set" : verb}`;
  return { action, targetType: type, param };
}
const singular = (s: string) => (s === "notes" ? "note" : s === "notebooks" ? "notebook" : s.replace(/ies$/, "y").replace(/s$/, ""));

interface Row {
  id: number; at: string; actor_id: string | null; actor_name: string | null; via: string | null; action: string;
  target_type: string | null; target_id: string | null; notebook_id: string | null; summary: string | null; ip: string | null; count: number;
}
const view = (r: Row, withIp: boolean) => ({
  id: r.id, at: r.at, actorId: r.actor_id, actorName: r.actor_name, via: r.via, action: r.action,
  targetType: r.target_type, targetId: r.target_id, notebookId: r.notebook_id, summary: r.summary, count: r.count,
  ...(withIp ? { ip: r.ip } : {}),
});

/** A notebook's activity, for its owner. */
export function notebookActivity(ctx: Ctx, actor: Actor, nbRef: string, opts: { before?: number; limit?: number } = {}) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "owner");
  const rows = ctx.db
    .prepare(`SELECT * FROM audit_log WHERE notebook_id = ? AND id < ? ORDER BY id DESC LIMIT ?`)
    .all(nb.id, opts.before ?? Number.MAX_SAFE_INTEGER, Math.min(opts.limit ?? 100, 500)) as Row[];
  return { entries: rows.map((r) => view(r, false)), nextBefore: rows.length ? rows[rows.length - 1]!.id : null };
}

/** The whole server's log, for admins. Filter by person or action prefix. */
export function adminAudit(ctx: Ctx, actor: Actor, opts: { before?: number; limit?: number; actorId?: string; action?: string } = {}) {
  requireAdmin(actor);
  const where = ["id < ?"];
  const binds: (string | number)[] = [opts.before ?? Number.MAX_SAFE_INTEGER];
  if (opts.actorId) { where.push("actor_id = ?"); binds.push(opts.actorId); }
  if (opts.action) { where.push("action LIKE ?"); binds.push(opts.action.replace(/[%_]/g, "") + "%"); }
  const rows = ctx.db
    .prepare(`SELECT * FROM audit_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`)
    .all(...binds, Math.min(opts.limit ?? 100, 500)) as Row[];
  return { entries: rows.map((r) => view(r, true)), nextBefore: rows.length ? rows[rows.length - 1]!.id : null };
}

export function pruneAudit(ctx: Ctx, days = Number(process.env.RACKY_AUDIT_DAYS ?? 365)) {
  if (!days || days <= 0) return 0;
  return ctx.db.prepare("DELETE FROM audit_log WHERE at < ?").run(new Date(Date.now() - days * 86400_000).toISOString()).changes;
}
