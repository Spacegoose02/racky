import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, now, slugify } from "../util.js";
import { createNotebook, requireNotebook } from "./notebooks.js";
import { createNote, updateNote } from "./notes.js";
import { saveAttachment } from "./attachments.js";
import { requireAdmin } from "./accounts.js";
import { onenoteToMarkdown, pageResources, resourceId } from "./onenoteHtml.js";
import { reveal, seal } from "../secrets.js";

/**
 * Direct OneNote import through Microsoft Graph.
 *
 * Sign-in uses the OAuth device code flow: Racky shows a short code, the person enters it at
 * microsoft.com/devicelogin and approves read access to their notebooks. No redirect URL is
 * needed, so it works behind any proxy and in the apps. It needs a free Microsoft app
 * registration (client id), set by an admin in Settings or with RACKY_ONENOTE_CLIENT_ID.
 *
 * Each OneNote page becomes a note; images and attached files become attachments. Importing
 * again updates pages that changed in OneNote (the old text stays in history) and skips the rest.
 */

const LOGIN = "https://login.microsoftonline.com/common/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPE = "Notes.Read User.Read offline_access";

// ---- settings ----

export function getSetting(ctx: Ctx, key: string): string | null {
  return (ctx.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
}
function setSetting(ctx: Ctx, key: string, value: string | null) {
  if (value === null || value === "") ctx.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
  else ctx.db.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
const clientId = (ctx: Ctx) => getSetting(ctx, "onenote_client_id") ?? ctx.config.onenoteClientId;

export const SettingsInput = z.object({ onenoteClientId: z.string().trim().regex(/^[0-9a-f-]{36}$/i, "an application (client) id looks like 00000000-0000-0000-0000-000000000000").or(z.literal("")).nullable().optional() });
export function adminSettings(ctx: Ctx, actor: Actor) {
  requireAdmin(actor);
  return { onenoteClientId: getSetting(ctx, "onenote_client_id") ?? "", onenoteClientIdFromEnv: !!ctx.config.onenoteClientId };
}
export function updateAdminSettings(ctx: Ctx, actor: Actor, input: z.infer<typeof SettingsInput>) {
  requireAdmin(actor);
  if (input.onenoteClientId !== undefined) setSetting(ctx, "onenote_client_id", input.onenoteClientId);
  return adminSettings(ctx, actor);
}

// ---- sign-in ----

interface AccountRow { user_id: string; account: string | null; access_token: string | null; refresh_token: string; expires_at: number }
const pending = new Map<string, { deviceCode: string; interval: number; expiresAt: number; next: number }>();

function f(ctx: Ctx) { return ctx.fetch ?? fetch; }
function requireWrite(actor: Actor) { if (actor.scope === "read") throw forbidden("token is read-only"); }
function requireClient(ctx: Ctx) {
  const id = clientId(ctx);
  if (!id) throw new HttpError(409, "not_configured", "OneNote import isn't set up yet. An admin adds a Microsoft app id in Settings.");
  return id;
}

async function form(ctx: Ctx, url: string, body: Record<string, string>) {
  const r = await f(ctx)(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  const j = (await r.json().catch(() => ({}))) as Record<string, any>;
  return { ok: r.ok, j };
}

export async function startSignIn(ctx: Ctx, actor: Actor) {
  requireWrite(actor);
  const client_id = requireClient(ctx);
  const { ok, j } = await form(ctx, `${LOGIN}/devicecode`, { client_id, scope: SCOPE });
  if (!ok) throw new HttpError(502, "microsoft_error", `Microsoft sign-in failed: ${j.error_description ?? j.error ?? "unknown error"}`);
  pending.set(actor.user.id, { deviceCode: j.device_code, interval: Number(j.interval ?? 5), expiresAt: Date.now() + Number(j.expires_in ?? 900) * 1000, next: 0 });
  return { userCode: j.user_code as string, verificationUri: (j.verification_uri ?? "https://microsoft.com/devicelogin") as string, expiresIn: Number(j.expires_in ?? 900), interval: Number(j.interval ?? 5) };
}

/** Called by the page every few seconds while the person signs in. */
export async function pollSignIn(ctx: Ctx, actor: Actor) {
  const p = pending.get(actor.user.id);
  if (!p) return { status: account(ctx, actor.user.id) ? "connected" : "idle" };
  if (Date.now() > p.expiresAt) { pending.delete(actor.user.id); return { status: "expired" }; }
  if (Date.now() < p.next) return { status: "pending" };
  const { ok, j } = await form(ctx, `${LOGIN}/token`, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: requireClient(ctx), device_code: p.deviceCode });
  if (!ok) {
    if (j.error === "authorization_pending") { p.next = Date.now() + p.interval * 1000 - 500; return { status: "pending" }; }
    if (j.error === "slow_down") { p.interval += 5; p.next = Date.now() + p.interval * 1000; return { status: "pending" }; }
    pending.delete(actor.user.id);
    if (j.error === "expired_token") return { status: "expired" };
    if (j.error === "authorization_declined") return { status: "declined" };
    throw new HttpError(502, "microsoft_error", `Microsoft sign-in failed: ${j.error_description ?? j.error}`);
  }
  pending.delete(actor.user.id);
  let name: string | null = null;
  try {
    const me = await f(ctx)(`${GRAPH}/me?$select=displayName,userPrincipalName,mail`, { headers: { Authorization: `Bearer ${j.access_token}` } });
    const m = (await me.json()) as { displayName?: string; userPrincipalName?: string; mail?: string };
    name = m.mail || m.userPrincipalName || m.displayName || null;
  } catch { /* the name is only for display */ }
  ctx.db
    .prepare(
      `INSERT INTO onenote_accounts (user_id, account, access_token, refresh_token, expires_at, created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET account = excluded.account, access_token = excluded.access_token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at`,
    )
    .run(actor.user.id, name, seal(ctx, j.access_token), seal(ctx, j.refresh_token), Date.now() + Number(j.expires_in ?? 3600) * 1000, now());
  return { status: "connected", account: name };
}

const account = (ctx: Ctx, userId: string) => ctx.db.prepare("SELECT * FROM onenote_accounts WHERE user_id = ?").get(userId) as AccountRow | undefined;

export function disconnect(ctx: Ctx, actor: Actor) {
  requireWrite(actor);
  pending.delete(actor.user.id);
  ctx.db.prepare("DELETE FROM onenote_accounts WHERE user_id = ?").run(actor.user.id);
}

export function status(ctx: Ctx, actor: Actor) {
  const a = account(ctx, actor.user.id);
  return { configured: !!clientId(ctx), connected: !!a, account: a?.account ?? null, signingIn: pending.has(actor.user.id), job: jobs.get(actor.user.id) ?? null };
}

async function accessToken(ctx: Ctx, userId: string): Promise<string> {
  const a = account(ctx, userId);
  if (!a) throw new HttpError(409, "not_connected", "Sign in to Microsoft first");
  if (a.access_token && a.expires_at > Date.now() + 60_000) return reveal(ctx, a.access_token);
  const { ok, j } = await form(ctx, `${LOGIN}/token`, { grant_type: "refresh_token", client_id: requireClient(ctx), refresh_token: reveal(ctx, a.refresh_token), scope: SCOPE });
  if (!ok) {
    ctx.db.prepare("DELETE FROM onenote_accounts WHERE user_id = ?").run(userId);
    throw new HttpError(409, "not_connected", "The Microsoft sign-in expired. Sign in again.");
  }
  ctx.db.prepare("UPDATE onenote_accounts SET access_token = ?, refresh_token = ?, expires_at = ? WHERE user_id = ?")
    .run(seal(ctx, j.access_token), j.refresh_token ? seal(ctx, j.refresh_token) : a.refresh_token, Date.now() + Number(j.expires_in ?? 3600) * 1000, userId);
  return j.access_token;
}

/** Graph request with retries for throttling (OneNote allows few requests per minute). */
export const timing = { sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)) };
async function graph(ctx: Ctx, userId: string, pathOrUrl: string): Promise<Response> {
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : GRAPH + pathOrUrl;
  if (!url.startsWith(GRAPH + "/")) throw badRequest("unexpected resource address");
  for (let attempt = 0; ; attempt++) {
    const r = await f(ctx)(url, { headers: { Authorization: `Bearer ${await accessToken(ctx, userId)}` } });
    if ((r.status === 429 || r.status >= 500) && attempt < 5) {
      const wait = Number(r.headers.get("retry-after") ?? 0) * 1000 || 2 ** attempt * 2000;
      await timing.sleep(Math.min(wait, 120_000));
      continue;
    }
    if (r.status === 401 && attempt === 0) { ctx.db.prepare("UPDATE onenote_accounts SET expires_at = 0 WHERE user_id = ?").run(userId); continue; }
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new HttpError(502, "microsoft_error", `OneNote: ${j.error?.message ?? r.statusText ?? r.status}`);
    }
    return r;
  }
}
async function graphAll<T>(ctx: Ctx, userId: string, path: string): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  while (next) {
    const j = (await (await graph(ctx, userId, next)).json()) as { value: T[]; "@odata.nextLink"?: string };
    out.push(...j.value);
    next = j["@odata.nextLink"];
  }
  return out;
}

// ---- browse ----

interface GSection { id: string; displayName: string; lastModifiedDateTime?: string; parentNotebook?: { id: string; displayName: string }; parentSectionGroup?: { id: string; displayName: string } | null }

export async function listNotebooks(ctx: Ctx, actor: Actor) {
  const sections = await graphAll<GSection>(
    ctx,
    actor.user.id,
    "/me/onenote/sections?$select=id,displayName,lastModifiedDateTime&$expand=parentNotebook($select=id,displayName),parentSectionGroup($select=id,displayName)&$top=100",
  );
  const books = new Map<string, { id: string; name: string; sections: { id: string; name: string; group: string | null; modified: string | null }[] }>();
  for (const s of sections) {
    const nb = s.parentNotebook ?? { id: "unknown", displayName: "Notebook" };
    const b = books.get(nb.id) ?? { id: nb.id, name: nb.displayName, sections: [] };
    b.sections.push({ id: s.id, name: s.displayName, group: s.parentSectionGroup?.displayName ?? null, modified: s.lastModifiedDateTime ?? null });
    books.set(nb.id, b);
  }
  const imported = new Set((ctx.db.prepare("SELECT remote_id FROM onenote_items WHERE user_id = ? AND kind = 'notebook'").all(actor.user.id) as { remote_id: string }[]).map((r) => r.remote_id));
  return [...books.values()]
    .map((b) => ({ ...b, imported: imported.has(b.id), sections: b.sections.sort((x, y) => (x.group ?? "").localeCompare(y.group ?? "") || x.name.localeCompare(y.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- import ----

export const ImportInput = z.object({
  sections: z.array(z.object({ id: z.string().min(1), name: z.string(), group: z.string().nullable().optional(), notebookId: z.string(), notebookName: z.string() })).min(1).max(500),
  /** A Racky notebook to put everything in; leave out to get one Racky notebook per OneNote notebook. */
  targetNotebookId: z.string().optional(),
  /** Add a #tag for the section to each page. */
  tagSections: z.boolean().optional(),
});

export interface Job {
  state: "running" | "done" | "error";
  sections: number; sectionsDone: number;
  pages: number; created: number; updated: number; skipped: number; failed: number; attachments: number;
  current: string | null; errors: string[]; startedAt: string; finishedAt: string | null;
}
const jobs = new Map<string, Job>();

export function startImport(ctx: Ctx, actor: Actor, input: z.infer<typeof ImportInput>) {
  requireWrite(actor);
  if (!account(ctx, actor.user.id)) throw new HttpError(409, "not_connected", "Sign in to Microsoft first");
  if (jobs.get(actor.user.id)?.state === "running") throw new HttpError(409, "busy", "An import is already running");
  if (input.targetNotebookId) requireNotebook(ctx, actor, input.targetNotebookId, "write");
  const job: Job = { state: "running", sections: input.sections.length, sectionsDone: 0, pages: 0, created: 0, updated: 0, skipped: 0, failed: 0, attachments: 0, current: null, errors: [], startedAt: now(), finishedAt: null };
  jobs.set(actor.user.id, job);
  const done = runImport(ctx, actor, input, job)
    .then(() => { job.state = "done"; })
    .catch((e) => { job.state = "error"; job.errors.push((e as Error).message); })
    .finally(() => { job.current = null; job.finishedAt = now(); });
  return { job, done };
}

function item(ctx: Ctx, userId: string, kind: string, remoteId: string) {
  return ctx.db.prepare("SELECT local_id, modified FROM onenote_items WHERE user_id = ? AND kind = ? AND remote_id = ?").get(userId, kind, remoteId) as { local_id: string; modified: string | null } | undefined;
}
function remember(ctx: Ctx, userId: string, kind: string, remoteId: string, localId: string, modified: string | null) {
  ctx.db.prepare(
    `INSERT INTO onenote_items (user_id, kind, remote_id, local_id, modified) VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, kind, remote_id) DO UPDATE SET local_id = excluded.local_id, modified = excluded.modified`,
  ).run(userId, kind, remoteId, localId, modified);
}

function targetNotebook(ctx: Ctx, actor: Actor, input: z.infer<typeof ImportInput>, s: z.infer<typeof ImportInput>["sections"][number]) {
  if (input.targetNotebookId) return requireNotebook(ctx, actor, input.targetNotebookId, "write").nb.id;
  const known = item(ctx, actor.user.id, "notebook", s.notebookId);
  if (known) {
    const nb = ctx.db.prepare("SELECT id FROM notebooks WHERE id = ? AND deleted_at IS NULL").get(known.local_id) as { id: string } | undefined;
    if (nb) return nb.id;
  }
  const nb = createNotebook(ctx, actor, { title: s.notebookName, description: "Imported from OneNote" });
  remember(ctx, actor.user.id, "notebook", s.notebookId, nb.id, null);
  return nb.id;
}

interface GPage { id: string; title: string | null; createdDateTime: string; lastModifiedDateTime: string; level?: number; order?: number }

async function runImport(ctx: Ctx, actor: Actor, input: z.infer<typeof ImportInput>, job: Job) {
  const uid = actor.user.id;
  for (const s of input.sections) {
    const nbId = targetNotebook(ctx, actor, input, s);
    job.current = `${s.notebookName} › ${s.name}`;
    const pages = await graphAll<GPage>(ctx, uid, `/me/onenote/sections/${encodeURIComponent(s.id)}/pages?$select=id,title,createdDateTime,lastModifiedDateTime,level,order&$top=100`);
    job.pages += pages.length;
    const tag = input.tagSections !== false ? slugify([s.group, s.name].filter(Boolean).join(" ")) : null;
    for (const p of pages) {
      job.current = `${s.notebookName} › ${s.name} › ${p.title || "Untitled"}`;
      try {
        const seen = item(ctx, uid, "page", p.id);
        const live = seen && (ctx.db.prepare("SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL").get(seen.local_id) as { id: string } | undefined);
        if (live && seen.modified === p.lastModifiedDateTime) { job.skipped++; continue; }
        const html = await (await graph(ctx, uid, `/me/onenote/pages/${encodeURIComponent(p.id)}/content`)).text();

        const urls = new Map<string, string>();
        for (const res of pageResources(html)) {
          const rid = resourceId(res.url)!;
          const known = item(ctx, uid, "resource", rid);
          const att = known && (ctx.db.prepare("SELECT id FROM attachments WHERE id = ?").get(known.local_id) as { id: string } | undefined);
          if (att) { urls.set(res.url, `/api/attachments/${att.id}`); continue; }
          const r = await graph(ctx, uid, res.url);
          const saved = await saveAttachment(ctx, actor, { filename: res.filename, mime: r.headers.get("content-type") || res.mime, body: r.body });
          remember(ctx, uid, "resource", rid, saved.id, null);
          urls.set(res.url, saved.url);
          job.attachments++;
        }

        const { title: htmlTitle, markdown } = onenoteToMarkdown(html, urls);
        const title = (p.title || htmlTitle || "Untitled").trim();
        const body = markdown.replace(new RegExp(`^#\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\n+`), "");
        const content = `# ${title}\n\n${body}${tag ? `\n\n#${tag}` : ""}\n`;
        if (live) {
          updateNote(ctx, actor, live.id, { content, title }, "import");
          job.updated++;
          remember(ctx, uid, "page", p.id, live.id, p.lastModifiedDateTime);
        } else {
          const n = createNote(ctx, actor, { notebookId: nbId, content, title, kind: "note" }, "import");
          ctx.db.prepare("UPDATE notes SET created_at = ? WHERE id = ?").run(p.createdDateTime, n.id);
          job.created++;
          remember(ctx, uid, "page", p.id, n.id, p.lastModifiedDateTime);
        }
      } catch (e) {
        job.failed++;
        if (job.errors.length < 20) job.errors.push(`${p.title || "Untitled"}: ${(e as Error).message}`);
        if (e instanceof HttpError && e.code === "not_connected") throw e;
      }
    }
    job.sectionsDone++;
  }
}
