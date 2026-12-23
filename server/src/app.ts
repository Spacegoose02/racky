import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Ctx } from "./services/context.js";
import { clientIp, identify, requireActor, type Env } from "./auth.js";
import { HttpError, badRequest } from "./util.js";
import { publicUser } from "./services/users.js";
import { createToken, listTokens, revokeToken } from "./services/tokens.js";
import * as NB from "./services/notebooks.js";
import * as SIDE from "./services/sidebar.js";
import * as N from "./services/notes.js";
import * as A from "./services/attachments.js";
import { pullChanges } from "./services/sync.js";
import { publicNotebook, publicNoteBySlug } from "./services/publicPages.js";
import { importFromLink, LinkImportInput } from "./services/linkImport.js";
import { listBackups, restoreBackup, runBackup } from "./backup.js";
import { VERSION } from "./version.js";
import { handleMcp } from "./mcp.js";
import * as SRC from "./services/sources.js";
import * as RS from "./services/repoSites.js";
import * as RB from "./services/raccboard.js";
import { exportNotebook, importIntoNotebook } from "./services/transfer.js";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_COOKIE, createSession, endSession } from "./services/sessions.js";
import * as ACC from "./services/accounts.js";
import * as SH from "./services/sharing.js";
import * as LK from "./services/links.js";
import * as ON from "./services/onenote.js";
import * as S from "./services/search.js";
import * as T from "./services/templates.js";
import * as CM from "./services/comments.js";
import * as FT from "./services/fileText.js";
import * as SITE from "./services/sites.js";
import * as DB from "./services/database.js";
import * as AU from "./services/audit.js";
import * as SL from "./services/shareLinks.js";
import * as CAP from "./services/capture.js";
import * as BOT from "./services/bots.js";
import * as ASK from "./services/ask.js";
import * as ORG from "./services/organize.js";
import * as LIVE from "./services/live.js";
import * as HK from "./services/housekeeping.js";
import { previewFor, withPreview } from "./services/linkPreview.js";
import * as E2E from "./services/e2e.js";
import { seedDemo } from "./demo.js";
import { streamSSE } from "hono/streaming";
import { encryptStoredSecrets } from "./secrets.js";
import { readCapped } from "./net.js";
import { compression, precompressed } from "./compress.js";

export { VERSION };

async function json<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("body must be JSON");
  }
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, "invalid", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

const qBool = (v: string | undefined) => (v === undefined ? undefined : v === "true" || v === "1");

export function createApp(ctx: Ctx) {
  const app = new Hono<Env>();
  ACC.bootstrapAdmin(ctx);
  encryptStoredSecrets(ctx); // secrets saved before encryption existed
  // Uploads no note ever claimed, once a day.
  A.cleanupUnattached(ctx);
  setInterval(() => A.cleanupUnattached(ctx), 86400_000).unref();
  LK.backfillLinks(ctx);
  LK.backfillProps(ctx);
  // Read text out of attachments that don't have it yet (new install, or tools added since).
  setTimeout(() => void FT.indexFiles(ctx), 3000).unref();
  // Drop audit entries older than RACKY_AUDIT_DAYS, once a day.
  // Also once a day: thin old history, empty old trash (services/housekeeping.ts).
  AU.pruneAudit(ctx);
  setTimeout(() => HK.housekeeping(ctx), 10_000).unref();
  setInterval(() => { AU.pruneAudit(ctx); HK.housekeeping(ctx); }, 86400_000).unref();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.code, message: err.message }, err.status as 400);
    console.error("[racky]", err);
    return c.json({ error: "internal", message: "internal server error" }, 500);
  });

  app.use("*", compression());

  // The desktop and Android apps call the API from their own origin with an API token
  // (never cookies), so only those origins get CORS.
  const APP_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (!origin || !APP_ORIGINS.has(origin)) return next();
    const h = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Racky-Source",
      "Access-Control-Expose-Headers": "Content-Disposition",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    if (c.req.method === "OPTIONS") return c.body(null, 204, h);
    await next();
    for (const [k, v] of Object.entries(h)) c.res.headers.set(k, v);
  });

  // A custom doc-site domain (docs.example.com) serves one public notebook and nothing else:
  // no sign-in, no private API, no MCP. Its requests are anonymous even if a cookie turns up.
  const siteHost = (c: Context<Env>) => SITE.siteForHost(ctx, c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host"));
  const ident = identify(ctx);
  app.use("*", async (c, next) => {
    const slug = siteHost(c);
    if (!slug) return ident(c, next);
    c.set("actor", null);
    const p = new URL(c.req.url).pathname;
    const allowed =
      c.req.method === "GET" &&
      (p === "/api/health" || p.startsWith("/api/attachments/") || p === `/api/public/${slug}` || p.startsWith(`/api/public/${slug}/`));
    if (p.startsWith("/api/") || p === "/mcp") {
      if (!allowed) return c.json({ error: "not_found", message: "this address only serves a public site" }, 404);
    }
    return next();
  });

  app.get("/api/health", (c) => c.json({ ok: true, version: VERSION }));

  // ---- Built-in sign-in (only when RACKY_ADMIN_PASSWORD is set) ----
  app.get("/api/auth", (c) => c.json({ passwordLogin: ACC.anyPasswords(ctx), proxyLogin: ctx.config.trustProxyHeaders }));
  // Wrong passwords: 5 from one IP = a 1 minute pause; 10 for one username (from anywhere) = 15 minutes.
  const failures = new Map<string, { n: number; until: number }>();
  const LIMITS = { ip: { max: 5, ms: 60_000 }, user: { max: 10, ms: 15 * 60_000 } };
  const locked = (key: string) => (failures.get(key)?.until ?? 0) > Date.now();
  const fail = (key: string, lim: { max: number; ms: number }) => {
    const prev = failures.get(key);
    const n = (prev && prev.until && prev.until <= Date.now() ? 0 : prev?.n ?? 0) + 1; // a served lockout starts over
    failures.delete(key); // re-insert, so the Map stays oldest first
    failures.set(key, { n, until: n >= lim.max ? Date.now() + lim.ms : 0 });
    while (failures.size > 10_000) failures.delete(failures.keys().next().value!);
  };
  const passwordLogin = async (c: Context<Env>) => {
    if (!ACC.anyPasswords(ctx)) throw new HttpError(404, "not_found", "no accounts have passwords yet");
    const ip = clientIp(ctx, c);
    if (locked(`ip:${ip}`)) throw new HttpError(429, "slow_down", "too many attempts, wait a minute");
    const body = await json(c.req.raw, z.object({ username: z.string().max(200), password: z.string().max(500), device: z.string().max(100).optional() }));
    const userKey = `user:${body.username.trim().toLowerCase()}`;
    if (locked(userKey)) throw new HttpError(429, "slow_down", "too many wrong passwords for this account, try again in 15 minutes");
    const user = ACC.checkPassword(ctx, body.username, body.password);
    if (!user) {
      AU.audit(ctx, null, { action: "signin.failed", summary: body.username.slice(0, 100), ip });
      fail(`ip:${ip}`, LIMITS.ip);
      fail(userKey, LIMITS.user);
      throw new HttpError(401, "unauthorized", "wrong username or password");
    }
    failures.delete(`ip:${ip}`);
    failures.delete(userKey);
    AU.audit(ctx, { user, scope: "write", via: "session" }, { action: body.device ? "signin.app" : "signin", targetType: "user", targetId: user.id, summary: body.device ?? null, ip });
    return { user, device: body.device };
  };
  /** Apps sign in with the password once and keep an API token (revocable in Settings). */
  app.post("/api/login/app", async (c) => {
    const { user, device } = await passwordLogin(c);
    const t = createToken(ctx, user.id, `App: ${device?.trim() || "device"}`, "write");
    return c.json({ user: publicUser(user), token: t.token }, 201);
  });
  app.post("/api/login", async (c) => {
    const { user } = await passwordLogin(c);
    const s = createSession(ctx, user.id);
    setCookie(c, SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: s.maxAge, secure: ctx.config.secureCookies });
    return c.json({ user: publicUser(user) });
  });
  app.post("/api/logout", (c) => {
    const t = getCookie(c, SESSION_COOKIE);
    if (t) endSession(ctx, t);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  // ---- Public pages (no sign-in) ----
  app.get("/api/public/:nb", (c) => c.json(publicNotebook(ctx, c.req.param("nb"), c.get("actor"))));
  app.get("/api/public/:nb/search", (c) => c.json(SITE.siteSearch(ctx, c.req.param("nb"), c.req.query("q") ?? "", c.req.query("v") || undefined, c.get("actor"))));
  app.get("/api/public/:nb/v/:label", (c) => c.json(SITE.publicVersion(ctx, c.req.param("nb"), c.req.param("label"))));
  app.get("/api/public/:nb/v/:label/:note", (c) =>
    c.json(SITE.publicVersionNote(ctx, c.req.param("nb"), c.req.param("label"), c.req.param("note"))),
  );
  app.get("/api/public/:nb/:note", (c) => c.json(publicNoteBySlug(ctx, c.req.param("nb"), c.req.param("note"), c.get("actor"))));

  // ---- Share links (no sign-in): /s/<token> ----
  app.get("/api/s/:token", (c) => c.json(SL.openLink(ctx, c.req.param("token"))));
  app.get("/api/s/:token/:note", (c) => c.json(SL.openLinkNote(ctx, c.req.param("token"), c.req.param("note"))));

  // ---- Email-to-note (no sign-in: the secret in the URL is the key) ----
  app.post("/api/capture/email/:token", async (c) => {
    const { note, actor: who } = await CAP.receiveEmail(ctx, c.req.param("token"), c.req.raw);
    AU.audit(ctx, who, { action: "capture.email", targetType: "note", targetId: note.id, notebookId: note.notebookId, summary: note.title });
    return c.json({ ok: true, id: note.id }, 201);
  });

  // Chat apps (Dendrop's "Save to Racky", Mattermost/Slack outgoing webhooks, scripts). Browsers may call it from
  // the chat app's own page, so it answers CORS for any origin: no cookies are involved, the secret is in the URL.
  const anyOrigin = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" };
  app.options("/api/capture/chat/:token", (c) => c.body(null, 204, anyOrigin));
  app.post("/api/capture/chat/:token", async (c) => {
    const { note, reply } = await BOT.receiveChat(ctx, c.req.param("token"), c.req.raw);
    AU.audit(ctx, null, { action: "capture.chat", targetType: "note", targetId: note.id, notebookId: note.notebookId, summary: note.title });
    return c.json(reply, 201, anyOrigin);
  });
  // Discord interactions (signed by Discord with the app's public key).
  app.post("/api/capture/discord/:id", async (c) => c.json(await BOT.receiveDiscord(ctx, c.req.param("id"), c.req.raw)));

  // Attachments allow anonymous reads when the note is public, so they sit before requireActor.
  app.get("/api/attachments/:id", (c) => {
    // ?s=<share link token>: pictures and files inside a note opened through a share link.
    const viaLink = (id: string) => {
      const row = ctx.db.prepare("SELECT note_id FROM attachments WHERE id = ?").get(id) as { note_id: string | null } | undefined;
      return !!row?.note_id && SL.linkCoversNote(ctx, c.req.query("s"), row.note_id);
    };
    let got: ReturnType<typeof A.requireAttachment>;
    try {
      got = A.requireAttachment(ctx, c.get("actor"), c.req.param("id"), "read");
    } catch (e) {
      if (!viaLink(c.req.param("id"))) throw e;
      got = A.requireAttachment(ctx, null, c.req.param("id"), "read", true);
    }
    const { a, file } = got;
    if (!fs.existsSync(file)) throw new HttpError(410, "gone", "file missing on disk");
    // Only types a browser can't run script from are shown inline; everything else (SVG, HTML, ...) downloads.
    const inline = INLINE_TYPES.has(a.mime.toLowerCase()) || /^(video|audio)\//i.test(a.mime);
    const headers: Record<string, string> = {
      "Content-Type": a.mime,
      "Content-Disposition": `${inline && c.req.query("download") === undefined ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      ETag: `"${a.sha256}"`,
      "X-Content-Type-Options": "nosniff",
      // Chrome's PDF viewer refuses sandboxed documents, so PDFs (and only PDFs) go without "sandbox".
      "Content-Security-Policy": `default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'${a.mime.toLowerCase() === "application/pdf" ? "" : "; sandbox"}`,
    };
    const range = c.req.header("range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : a.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : a.size - 1;
      start = Math.max(0, start);
      end = Math.min(end, a.size - 1);
      if (start > end) return c.body(null, 416, { "Content-Range": `bytes */${a.size}` });
      const stream = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
      return c.body(stream, 206, { ...headers, "Content-Range": `bytes ${start}-${end}/${a.size}`, "Content-Length": String(end - start + 1) });
    }
    const stream = Readable.toWeb(fs.createReadStream(file)) as ReadableStream;
    return c.body(stream, 200, { ...headers, "Content-Length": String(a.size) });
  });

  // ---- Everything below needs a signed-in user or API token ----
  const api = new Hono<Env>();
  api.use("*", requireActor);
  // Read-only tokens can only read: a second line of defence behind each function's own check. The few POSTs
  // that only read (asking a question, opening a live view) are allowed.
  const READ_ONLY_POSTS = [/^\/api\/ask$/, /^\/api\/ask\/sources$/, /^\/api\/notes\/[^/]+\/live$/];
  api.use("*", async (c, next) => {
    const m = c.req.method;
    if (c.get("actor")?.scope === "read" && m !== "GET" && m !== "HEAD" && m !== "OPTIONS" && !(m === "POST" && READ_ONLY_POSTS.some((r) => r.test(c.req.path))))
      throw new HttpError(403, "forbidden", "token is read-only");
    await next();
  });
  // Audit every successful change made through the API (and the apps' sync, which uses it).
  const QUIET = new Set(["notification.read", "me.pref.set", "me.pref.update"]);
  api.use("*", async (c, next) => {
    await next();
    const m = c.req.method;
    if (m === "GET" || m === "HEAD" || m === "OPTIONS" || c.res.status >= 400) return;
    const route = [...c.req.matchedRoutes].reverse().find((r) => r.method !== "ALL")?.path;
    const what = route && AU.actionFor(m, route);
    if (!what || QUIET.has(what.action)) return;
    let targetId = what.param ? c.req.param(what.param) ?? null : null;
    let summary: string | null = null;
    let notebookId: string | null = null;
    try {
      if (c.res.headers.get("content-type")?.includes("json")) {
        const b = (await c.res.clone().json()) as Record<string, any>;
        const obj = b?.note ?? b;
        if (!targetId && typeof obj?.id === "string") targetId = obj.id;
        summary = typeof obj?.title === "string" ? obj.title : typeof obj?.name === "string" ? obj.name : typeof obj?.label === "string" ? obj.label : null;
        if (typeof obj?.notebookId === "string") notebookId = obj.notebookId;
      }
    } catch { /* not JSON */ }
    AU.audit(ctx, actor(c), { action: what.action, targetType: what.targetType, targetId, notebookId, summary, ip: clientIp(ctx, c) });
  });
  const actor = (c: { get: (k: "actor") => unknown }) => c.get("actor") as NonNullable<Env["Variables"]["actor"]>;

  api.get("/me", (c) => c.json({ user: publicUser(actor(c).user), via: actor(c).via, scope: actor(c).scope }));

  // Your account: password, Tinyauth link, people you can share with.
  api.get("/me/account", (c) => c.json(ACC.accountView(actor(c).user)));
  api.put("/me/password", async (c) => {
    ACC.changeOwnPassword(ctx, actor(c), await json(c.req.raw, ACC.PasswordChange), c.get("sessionToken"));
    return c.body(null, 204);
  });
  api.post("/me/signout-everywhere", (c) => {
    const r = ACC.signOutEverywhere(ctx, actor(c));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json(r);
  });
  api.post("/me/link", async (c) => {
    if (actor(c).via !== "proxy") throw new HttpError(400, "bad_request", "open Racky through Tinyauth to link that sign-in");
    const name = c.req.header(ctx.config.proxyUserHeader)!.trim();
    return c.json(ACC.linkToAccount(ctx, actor(c), name, await json(c.req.raw, ACC.LinkInput)));
  });
  api.get("/users", (c) => c.json({ users: ACC.directory(ctx) }));

  // Admin: user management (create, edit, disable, reset password, link Tinyauth, merge)
  api.get("/admin/users", (c) => c.json({ users: ACC.listAccounts(ctx, actor(c)) }));
  api.post("/admin/users", async (c) => c.json(ACC.adminCreateAccount(ctx, actor(c), await json(c.req.raw, ACC.AccountCreate)), 201));
  api.patch("/admin/users/:id", async (c) => c.json(ACC.adminUpdateAccount(ctx, actor(c), c.req.param("id"), await json(c.req.raw, ACC.AccountUpdate))));
  api.post("/admin/users/:id/merge", async (c) => {
    const { intoId } = await json(c.req.raw, ACC.MergeInput);
    return c.json(ACC.adminMerge(ctx, actor(c), c.req.param("id"), intoId));
  });

  // Sharing with other users
  api.get("/notebooks/:id/members", (c) => c.json(SH.notebookMembers(ctx, actor(c), c.req.param("id"))));
  api.put("/notebooks/:id/members/:userId", async (c) => {
    const { role } = await json(c.req.raw, SH.ShareInput);
    return c.json(SH.setNotebookMember(ctx, actor(c), c.req.param("id"), c.req.param("userId"), role));
  });
  api.delete("/notebooks/:id/members/:userId", (c) => {
    SH.removeNotebookMember(ctx, actor(c), c.req.param("id"), c.req.param("userId"));
    return c.body(null, 204);
  });
  api.get("/notes/:id/shares", (c) => c.json({ shares: SH.noteShares(ctx, actor(c), c.req.param("id")) }));
  api.put("/notes/:id/shares/:userId", async (c) => {
    const { role } = await json(c.req.raw, SH.ShareInput);
    return c.json({ shares: SH.setNoteShare(ctx, actor(c), c.req.param("id"), c.req.param("userId"), role) });
  });
  api.delete("/notes/:id/shares/:userId", (c) => {
    SH.removeNoteShare(ctx, actor(c), c.req.param("id"), c.req.param("userId"));
    return c.body(null, 204);
  });

  // API tokens, for apps, agents, MCP and scripts.
  api.get("/tokens", (c) => c.json({ tokens: listTokens(ctx, actor(c).user.id) }));
  api.post("/tokens", async (c) => {
    if (actor(c).scope === "read") throw new HttpError(403, "forbidden", "token is read-only");
    const body = await json(c.req.raw, z.object({ name: z.string().trim().min(1).max(100), scope: z.enum(["read", "write"]).optional() }));
    return c.json(createToken(ctx, actor(c).user.id, body.name, body.scope), 201);
  });
  api.delete("/tokens/:id", (c) => {
    revokeToken(ctx, actor(c).user.id, c.req.param("id"));
    return c.body(null, 204);
  });

  // Notebooks
  api.get("/notebooks", (c) => qBool(c.req.query("trash")) ? c.json({ notebooks: NB.listDeletedNotebooks(ctx, actor(c)) }) : c.json({ notebooks: SIDE.withSidebar(ctx, actor(c), NB.listNotebooks(ctx, actor(c))) }));
  api.put("/notebooks/:id/sidebar", async (c) => c.json(SIDE.setSidebar(ctx, actor(c), c.req.param("id"), await json(c.req.raw, SIDE.SidebarInput))));
  api.post("/notebooks", async (c) => c.json(NB.createNotebook(ctx, actor(c), await json(c.req.raw, NB.NotebookCreateFull)), 201));
  api.get("/notebooks/:id", (c) => c.json(NB.getNotebook(ctx, actor(c), c.req.param("id"))));
  api.patch("/notebooks/:id", async (c) =>
    c.json(NB.updateNotebook(ctx, actor(c), c.req.param("id"), await json(c.req.raw, NB.NotebookUpdate))),
  );
  api.delete("/notebooks/:id", (c) => {
    NB.deleteNotebook(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

  api.post("/notebooks/:id/restore", (c) => c.json(NB.restoreNotebook(ctx, actor(c), c.req.param("id"))));

  // Export / import a notebook (zip of markdown + attachments).
  api.get("/notebooks/:id/activity", (c) =>
    c.json(AU.notebookActivity(ctx, actor(c), c.req.param("id"), { before: Number(c.req.query("before")) || undefined, limit: Number(c.req.query("limit")) || undefined })),
  );
  api.get("/admin/audit", (c) =>
    c.json(AU.adminAudit(ctx, actor(c), {
      before: Number(c.req.query("before")) || undefined, limit: Number(c.req.query("limit")) || undefined,
      actorId: c.req.query("actor") || undefined, action: c.req.query("action") || undefined,
    })),
  );
  api.get("/notes/:id/share-links", (c) => c.json(SL.listLinks(ctx, actor(c), { noteId: c.req.param("id") })));
  api.get("/notebooks/:id/share-links", (c) => c.json(SL.listLinks(ctx, actor(c), { notebookId: c.req.param("id") })));
  api.post("/share-links", async (c) => c.json(SL.createLink(ctx, actor(c), await json(c.req.raw, SL.LinkCreate)), 201));
  api.delete("/share-links/:id", (c) => c.json(SL.revokeLink(ctx, actor(c), c.req.param("id"))));
  api.get("/notebooks/:id/database", (c) => c.json(DB.database(ctx, actor(c), c.req.param("id"))));
  api.put("/notebooks/:id/props", async (c) => c.json(DB.setProps(ctx, actor(c), c.req.param("id"), await json(c.req.raw, DB.PropsPut))));
  api.post("/notebooks/:id/views", async (c) => c.json(DB.createView(ctx, actor(c), c.req.param("id"), await json(c.req.raw, DB.ViewCreate)), 201));
  api.patch("/views/:id", async (c) => c.json(DB.updateView(ctx, actor(c), c.req.param("id"), await json(c.req.raw, DB.ViewUpdate))));
  api.delete("/views/:id", (c) => {
    DB.deleteView(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });
  api.patch("/notes/:id/props", async (c) => c.json(DB.patchNoteProps(ctx, actor(c), c.req.param("id"), await json(c.req.raw, DB.PropsPatch))));
  api.get("/notebooks/:id/site", (c) => c.json(SITE.getSite(ctx, actor(c), c.req.param("id"))));
  api.patch("/notebooks/:id/site", async (c) =>
    c.json(SITE.updateSite(ctx, actor(c), c.req.param("id"), await json(c.req.raw, SITE.SiteUpdate), [c.req.header("host"), c.req.header("x-forwarded-host")?.split(",")[0]])),
  );
  api.post("/notebooks/:id/versions", async (c) =>
    c.json(SITE.publishVersion(ctx, actor(c), c.req.param("id"), await json(c.req.raw, SITE.VersionCreate)), 201),
  );
  api.delete("/notebooks/:id/versions/:label", (c) => {
    SITE.deleteVersion(ctx, actor(c), c.req.param("id"), c.req.param("label"));
    return c.body(null, 204);
  });
  api.get("/notebooks/:id/tree", (c) => c.json({ pages: NB.notebookTree(ctx, actor(c), c.req.param("id")) }));
  api.put("/notebooks/:id/order", async (c) => {
    N.reorderPages(ctx, actor(c), c.req.param("id"), await json(c.req.raw, N.PageOrder));
    return c.json({ pages: NB.notebookTree(ctx, actor(c), c.req.param("id")) });
  });
  // Organize with AI: propose a layout for a guide's sub-pages (changes nothing), then apply the reviewed plan.
  api.post("/notebooks/:id/organize", async (c) =>
    c.json(await ORG.proposeOrganize(ctx, actor(c), c.req.param("id"), await json(c.req.raw, ORG.OrganizeRequest))),
  );
  api.post("/notebooks/:id/organize/apply", async (c) => {
    const r = ORG.applyOrganize(ctx, actor(c), c.req.param("id"), await json(c.req.raw, ORG.OrganizeApply));
    return c.json({ ...r, pages: NB.notebookTree(ctx, actor(c), c.req.param("id")) });
  });
  api.get("/notebooks/:id/export", (c) => {
    const { filename, stream } = exportNotebook(ctx, actor(c), c.req.param("id"));
    return c.body(stream, 200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"` });
  });
  api.post("/notebooks/:id/import", async (c) => {
    const filename = c.req.query("filename") ?? "import.zip";
    // Imports are unpacked in memory, so they have their own, smaller limit (RACKY_MAX_IMPORT_BYTES).
    const max = ctx.config.maxImportBytes;
    const tooBig = () => new HttpError(413, "too_large", `max import is ${max} bytes`);
    if (Number(c.req.header("content-length") ?? 0) > max) throw tooBig();
    const data = await readCapped(c.req.raw.body, max, tooBig);
    // ?loose=1: the zip holds files picked together (the app's multi-file import), so pictures and PDFs become notes too.
    return c.json(await importIntoNotebook(ctx, actor(c), c.req.param("id"), filename, data, { loose: c.req.query("loose") === "1", pdf: c.req.query("pdf") === "file" ? "file" : "pages" }));
  });

  // Import from a link: a GitHub/Forgejo file, folder or repo, or a page or notebook on another Racky (services/linkImport.ts).
  api.post("/notebooks/:id/import-link", async (c) =>
    c.json(await importFromLink(ctx, actor(c), c.req.param("id"), await json(c.req.raw, LinkImportInput))),
  );

  // Repo doc sources (GitHub / Forgejo)
  api.get("/sources", (c) => c.json({ sources: SRC.listSources(ctx, actor(c)) }));
  api.post("/sources", async (c) => c.json(SRC.createSource(ctx, actor(c), await json(c.req.raw, SRC.SourceInput)), 201));
  api.patch("/sources/:id", async (c) => c.json(SRC.updateSource(ctx, actor(c), c.req.param("id"), await json(c.req.raw, SRC.SourceUpdate))));
  api.delete("/sources/:id", (c) => {
    SRC.deleteSource(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });
  api.post("/sources/:id/sync", async (c) => c.json(await SRC.syncSource(ctx, actor(c), c.req.param("id"))));

  // Repos as doc sites: one notebook per repo with a landing page, and watched accounts for new repos.
  api.get("/sites", (c) => c.json({ sites: RS.listDocsSites(ctx, actor(c)) }));
  api.post("/sites", async (c) => {
    const { notebook, source } = RS.createDocsSite(ctx, actor(c), await json(c.req.raw, RS.DocsSiteInput));
    return c.json({ notebook, source }, 201);
  });
  api.get("/watches", (c) => c.json({ watches: RS.listWatches(ctx, actor(c)) }));
  api.post("/watches", async (c) => c.json(await RS.createWatch(ctx, actor(c), await json(c.req.raw, RS.WatchInput)), 201));
  api.post("/watches/:id/check", async (c) => c.json(await RS.checkWatch(ctx, actor(c), c.req.param("id"))));
  api.delete("/watches/:id", (c) => {
    RS.deleteWatch(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

  // Raccboard (kanban) integration
  // Links written into Raccboard cards: RACKY_PUBLIC_URL when set (the request's Host header can be anything).
  const origin = (c: Context<Env>) => ctx.config.publicUrl ?? new URL(c.req.url).origin;
  api.get("/raccboard", (c) => c.json(RB.status(ctx, actor(c))));
  api.put("/raccboard", async (c) => c.json(await RB.connect(ctx, actor(c), await json(c.req.raw, RB.ConnectInput))));
  api.delete("/raccboard", (c) => {
    RB.disconnect(ctx, actor(c));
    return c.body(null, 204);
  });
  api.get("/raccboard/boards", async (c) => c.json({ boards: await RB.boards(ctx, actor(c)) }));
  api.get("/raccboard/boards/:id", async (c) => c.json(await RB.boardLists(ctx, actor(c), RB.parseId(c.req.param("id")))));
  api.get("/raccboard/search", async (c) => c.json({ cards: await RB.searchCards(ctx, actor(c), c.req.query("q") ?? "") }));
  api.get("/notes/:id/cards", async (c) => c.json({ cards: await RB.linkedCards(ctx, actor(c), c.req.param("id")) }));
  api.post("/notes/:id/cards", async (c) =>
    c.json({ cards: await RB.linkCard(ctx, actor(c), c.req.param("id"), await json(c.req.raw, RB.LinkInput), origin(c)) }, 201),
  );
  api.delete("/notes/:id/cards/:cardId", async (c) => {
    await RB.unlinkCard(ctx, actor(c), c.req.param("id"), RB.parseId(c.req.param("cardId")), origin(c));
    return c.body(null, 204);
  });

  // Agent files as plain markdown, for scripts and git hooks:
  //   curl -H "Authorization: Bearer $T" $RACKY/api/notebooks/racky/files/agents-md > AGENTS.md
  //   curl -X PUT -H "Authorization: Bearer $T" --data-binary @AGENTS.md $RACKY/api/notebooks/racky/files/agents-md
  api.get("/notebooks/:nb/files/:slug", (c) => {
    const n = N.getNote(ctx, actor(c), N.resolveNoteRef(ctx, actor(c), `${c.req.param("nb")}/${c.req.param("slug")}`));
    return c.body(n.content ?? "", 200, { "Content-Type": "text/markdown; charset=utf-8", ETag: `"v${n.version}"`, "X-Racky-Version": String(n.version) });
  });
  api.put("/notebooks/:nb/files/:slug", async (c) => {
    const content = await c.req.text();
    const ifMatch = c.req.header("if-match")?.match(/^"?v?(\d+)"?$/);
    const r = N.upsertNote(
      ctx,
      actor(c),
      { notebookId: c.req.param("nb"), slug: c.req.param("slug"), content, title: c.req.query("title"), baseVersion: ifMatch ? Number(ifMatch[1]) : undefined },
      sourceOf(c.req.header("x-racky-source")),
    );
    return c.json({ id: r.note.id, version: r.note.version, created: r.created, conflict: r.conflict }, r.created ? 201 : 200);
  });

  // Admin settings and OneNote import
  api.get("/admin/settings", (c) => c.json(ON.adminSettings(ctx, actor(c))));
  api.put("/admin/settings", async (c) => c.json(ON.updateAdminSettings(ctx, actor(c), await json(c.req.raw, ON.SettingsInput))));
  api.get("/onenote", (c) => c.json(ON.status(ctx, actor(c))));
  api.post("/onenote/signin", async (c) => c.json(await ON.startSignIn(ctx, actor(c))));
  api.post("/onenote/signin/poll", async (c) => c.json(await ON.pollSignIn(ctx, actor(c))));
  api.delete("/onenote", (c) => { ON.disconnect(ctx, actor(c)); return c.body(null, 204); });
  api.get("/onenote/notebooks", async (c) => c.json({ notebooks: await ON.listNotebooks(ctx, actor(c)) }));
  api.post("/onenote/import", async (c) => c.json({ job: ON.startImport(ctx, actor(c), await json(c.req.raw, ON.ImportInput)).job }, 202));

  // Knowledge base
  api.get("/graph", (c) => c.json(LK.graph(ctx, actor(c), { notebookId: c.req.query("notebook") ? NB.requireNotebook(ctx, actor(c), c.req.query("notebook")!, "read").nb.id : undefined })));
  api.get("/kb", (c) => c.json(LK.overview(ctx, actor(c))));
  api.get("/resolve", (c) => c.json({ note: LK.resolveTitle(ctx, actor(c), c.req.query("title") ?? "", c.req.query("from") || undefined) }));
  api.get("/notes/:id/links", (c) => c.json(LK.noteLinks(ctx, actor(c), N.getNote(ctx, actor(c), c.req.param("id")))));

  // Notes
  api.get("/notes", (c) => {
    const q = c.req.query();
    return c.json(
      N.listNotes(ctx, actor(c), {
        notebookId: q.notebook,
        tag: q.tag,
        pinned: qBool(q.pinned),
        kind: q.kind,
        trash: qBool(q.trash),
        limit: q.limit ? Number(q.limit) : undefined,
        before: q.before,
        full: qBool(q.full),
        sharedWithMe: qBool(q.shared),
      }),
    );
  });
  api.post("/notes", async (c) => {
    const body = await json(c.req.raw, N.NoteCreate);
    return c.json(N.createNote(ctx, actor(c), body, sourceOf(c.req.header("x-racky-source"))), 201);
  });
  api.get("/notes/:id", (c) => c.json(N.getNote(ctx, actor(c), c.req.param("id"))));
  api.patch("/notes/:id", async (c) => {
    const body = await json(c.req.raw, N.NoteUpdate);
    return c.json(N.updateNote(ctx, actor(c), c.req.param("id"), body, sourceOf(c.req.header("x-racky-source"))));
  });
  api.delete("/notes/:id", (c) => {
    N.deleteNote(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });
  api.post("/notes/:id/untrash", (c) => c.json(N.restoreFromTrash(ctx, actor(c), c.req.param("id"))));
  api.get("/notes/:id/history", (c) => c.json({ revisions: N.listHistory(ctx, actor(c), c.req.param("id")) }));
  api.get("/notes/:id/history/:version", (c) =>
    c.json(N.getRevision(ctx, actor(c), c.req.param("id"), Number(c.req.param("version")))),
  );
  api.post("/notes/:id/history/:version/restore", (c) =>
    c.json(N.restoreRevision(ctx, actor(c), c.req.param("id"), Number(c.req.param("version")))),
  );

  // Attachments: send the raw file as the request body (no multipart), so 1 GB uploads stream to disk.
  //   POST /api/notes/:id/attachments?filename=photo.png   Content-Type: image/png
  api.get("/notes/:id/attachments", (c) => c.json({ attachments: A.listAttachments(ctx, actor(c), c.req.param("id")) }));
  const upload = (noteId: string | null) => async (c: Context<Env>) => {
    // The query is already decoded. A header can only hold plain characters, so there a name may come percent-encoded.
    const filename = c.req.query("filename") ?? tryDecode(c.req.header("x-filename"));
    if (!filename) throw badRequest("pass ?filename=");
    const len = c.req.header("content-length");
    const att = await A.saveAttachment(ctx, actor(c), {
      noteId,
      filename,
      mime: c.req.header("content-type"),
      body: c.req.raw.body,
      declaredSize: len ? Number(len) : undefined,
    });
    return c.json(att, 201);
  };
  api.post("/notes/:id/attachments", (c) => upload(c.req.param("id"))(c));
  api.post("/attachments", (c) => upload(null)(c)); // unattached upload, e.g. pasted before the note is saved
  api.get("/attachments/:id/text", (c) => {
    A.requireAttachment(ctx, actor(c), c.req.param("id"), "read");
    return c.json(FT.attachmentText(ctx, c.req.param("id")));
  });
  api.post("/attachments/:id/transcribe", async (c) => {
    const { a } = A.requireAttachment(ctx, actor(c), c.req.param("id"), "write");
    return c.json(await FT.transcribeAttachment(ctx, a));
  });

  // ---- Capture: web clipper, email addresses, bots, transcription ----
  api.get("/capture", (c) => c.json(CAP.captureOverview(ctx, actor(c))));
  api.put("/capture/prefs", async (c) => c.json(CAP.setCapturePrefs(ctx, actor(c), await json(c.req.raw, CAP.CapturePrefs))));
  api.post("/capture/email", async (c) => c.json(CAP.createEmailHook(ctx, actor(c), await json(c.req.raw, CAP.EmailHookCreate)), 201));
  api.post("/capture/chat", async (c) => c.json(BOT.createChatHook(ctx, actor(c), await json(c.req.raw, BOT.ChatHookCreate), CAP.hookView), 201));
  api.post("/capture/telegram", async (c) => c.json(await BOT.createTelegramHook(ctx, actor(c), await json(c.req.raw, BOT.TelegramCreate), CAP.hookView), 201));
  api.post("/capture/discord", async (c) => c.json(await BOT.createDiscordHook(ctx, actor(c), await json(c.req.raw, BOT.DiscordCreate), CAP.hookView), 201));
  api.post("/capture/hooks/:id/relink", (c) => {
    BOT.relink(ctx, actor(c), c.req.param("id"));
    return c.json(CAP.captureOverview(ctx, actor(c)).hooks.find((h) => h.id === c.req.param("id")));
  });
  api.post("/capture/hooks/:id/rotate", (c) => c.json(CAP.rotateHook(ctx, actor(c), c.req.param("id"))));
  api.patch("/capture/hooks/:id", async (c) => c.json(CAP.updateHook(ctx, actor(c), c.req.param("id"), await json(c.req.raw, CAP.HookUpdate))));
  api.delete("/capture/hooks/:id", (c) => {
    CAP.deleteHook(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });
  api.post("/clip", async (c) => c.json(CAP.clip(ctx, actor(c), await json(c.req.raw, CAP.ClipInput)), 201));
  api.get("/admin/transcription", (c) => {
    ACC.requireAdmin(actor(c));
    return c.json(CAP.transcriptionSettings(ctx));
  });
  api.put("/admin/transcription", async (c) => {
    ACC.requireAdmin(actor(c));
    const before = CAP.transcriptionEnabled(ctx);
    const r = CAP.updateTranscription(ctx, await json(c.req.raw, CAP.TranscriptionInput));
    if (r.enabled && !before) {
      // Audio that was skipped before now gets a transcript, in the background.
      FT.reindexFiles(ctx, "none-or-error");
      void FT.indexFiles(ctx);
    }
    return c.json(r);
  });

  // Live editing: a ticket for the websocket at /api/live/<noteId> (see services/live.ts and index.ts).
  // End-to-end encrypted notebooks: the owner's browser re-encrypts everything under a new passphrase.
  api.get("/notebooks/:id/encrypted", (c) => c.json(E2E.encryptedText(ctx, actor(c), c.req.param("id"))));
  api.post("/notebooks/:id/rekey", async (c) => c.json(E2E.rekeyNotebook(ctx, actor(c), c.req.param("id"), await json(c.req.raw, E2E.Rekey))));

  api.post("/notes/:id/live", (c) => c.json(LIVE.createTicket(ctx, actor(c), c.req.param("id"))));

  // ---- Ask your notes (AI answers with citations) ----
  api.get("/ask", (c) => c.json({ enabled: ASK.aiEnabled(ctx), provider: ASK.aiConfig(ctx).provider, model: ASK.aiConfig(ctx).model }));
  api.post("/ask/sources", async (c) => {
    const input = await json(c.req.raw, ASK.AskInput);
    return c.json({ sources: ASK.findSources(ctx, actor(c), input.question, { notebookId: input.notebookId, noteIds: input.noteIds }).map(ASK.sourceView) });
  });
  api.post("/ask", async (c) => {
    const input = await json(c.req.raw, ASK.AskInput);
    if (!ASK.aiEnabled(ctx)) throw new HttpError(409, "not_configured", "Ask isn't set up yet. An admin can turn it on in Settings > AI.");
    if (input.notebookId) NB.requireNotebook(ctx, actor(c), input.notebookId, "read");
    const who = actor(c);
    // Server-sent events: sources, then text and cite as the answer streams, then done (or error).
    return streamSSE(c, async (stream) => {
      const ac = new AbortController();
      stream.onAbort(() => ac.abort());
      try {
        for await (const ev of ASK.ask(ctx, who, input, ac.signal)) {
          await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
          if (ac.signal.aborted) break;
        }
      } catch (e) {
        const err = e instanceof HttpError ? { code: e.code, message: e.message } : { code: "error", message: e instanceof Error ? e.message : String(e) };
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", ...err }) });
      }
    });
  });
  // Demo notebooks (Settings > Admin > Demo content).
  api.post("/admin/demo", async (c) => {
    ACC.requireAdmin(actor(c));
    const body = await json(c.req.raw, z.object({ publicSite: z.boolean().optional(), repoDocs: z.boolean().optional() }));
    const r = await seedDemo(ctx, actor(c), body);
    return c.json({ made: r.made, skipped: r.skipped }, 201);
  });
  api.get("/admin/ai", (c) => {
    ACC.requireAdmin(actor(c));
    return c.json(ASK.aiSettings(ctx));
  });
  api.put("/admin/ai", async (c) => {
    ACC.requireAdmin(actor(c));
    return c.json(ASK.updateAi(ctx, await json(c.req.raw, ASK.AiInput)));
  });

  api.get("/admin/files", async (c) => {
    ACC.requireAdmin(actor(c));
    return c.json({ tools: await FT.detectTools(), ...FT.fileTextStatus(ctx) });
  });
  api.post("/admin/files/reindex", async (c) => {
    ACC.requireAdmin(actor(c));
    const body = (await c.req.json().catch(() => ({}))) as { all?: boolean };
    FT.reindexFiles(ctx, body.all ? "all" : "none-or-error");
    void FT.indexFiles(ctx);
    return c.json({ ok: true });
  });
  api.delete("/attachments/:id", (c) => {
    A.deleteAttachment(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

  // Search & tags
  api.get("/search", (c) =>
    c.json(S.smartSearch(ctx, actor(c), c.req.query("q") ?? "", { notebookId: c.req.query("notebook"), limit: Number(c.req.query("limit") ?? 30) })),
  );
  api.get("/searches", (c) => c.json({ searches: S.listSaved(ctx, actor(c)) }));
  api.post("/searches", async (c) => c.json(S.createSaved(ctx, actor(c), await json(c.req.raw, S.SavedSearchInput)), 201));
  api.patch("/searches/:id", async (c) => c.json(S.updateSaved(ctx, actor(c), c.req.param("id"), await json(c.req.raw, S.SavedSearchUpdate))));
  api.delete("/searches/:id", (c) => {
    S.deleteSaved(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

  // Comments, @mentions and the inbox
  api.get("/notes/:id/comments", (c) => c.json({ comments: CM.listComments(ctx, actor(c), c.req.param("id")) }));
  api.post("/notes/:id/comments", async (c) => c.json(CM.addComment(ctx, actor(c), c.req.param("id"), await json(c.req.raw, CM.CommentInput)), 201));
  api.patch("/comments/:id", async (c) => c.json(CM.updateComment(ctx, actor(c), c.req.param("id"), await json(c.req.raw, CM.CommentUpdate))));
  api.delete("/comments/:id", (c) => {
    CM.deleteComment(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });
  api.get("/notifications", (c) =>
    c.json(CM.listNotifications(ctx, actor(c), { unread: c.req.query("unread") === "1" || c.req.query("unread") === "true", limit: Number(c.req.query("limit") ?? 50) })),
  );
  api.get("/notifications/count", (c) => c.json({ unread: CM.unreadCount(ctx, actor(c)) }));
  api.post("/notifications/read", async (c) => c.json(CM.markRead(ctx, actor(c), await json(c.req.raw, CM.MarkRead))));

  // Templates, daily notes and personal preferences
  api.get("/templates", (c) => c.json({ templates: T.listTemplates(ctx, actor(c)) }));
  api.post("/notes/from-template", async (c) => c.json(T.noteFromTemplate(ctx, actor(c), await json(c.req.raw, T.FromTemplate)), 201));
  api.get("/daily", (c) => {
    const date = c.req.query("date");
    if (date) {
      if (!T.DateStr.safeParse(date).success) throw badRequest("date must be YYYY-MM-DD");
      return c.json(T.dailyNote(ctx, actor(c), { date }, false));
    }
    return c.json(T.dailyDays(ctx, actor(c), c.req.query("month")));
  });
  api.post("/daily", async (c) => {
    const r = T.dailyNote(ctx, actor(c), await json(c.req.raw, T.DailyInput));
    return c.json(r, r.created ? 201 : 200);
  });
  api.get("/me/prefs", (c) => c.json(T.getPrefs(ctx, actor(c))));
  api.put("/me/prefs", async (c) => c.json(T.updatePrefs(ctx, actor(c), await json(c.req.raw, T.PrefsInput))));
  api.get("/tags", (c) => c.json({ tags: N.listTags(ctx, actor(c)) }));

  // Offline sync (pull). Push = normal note endpoints with baseVersion.
  api.get("/sync", (c) => c.json(pullChanges(ctx, actor(c), Number(c.req.query("since") ?? 0), Number(c.req.query("limit") ?? 500))));

  // Admin
  const adminOnly = (c: Context<Env>) => {
    if (!actor(c).user.is_admin || actor(c).scope === "read") throw new HttpError(403, "forbidden", "admins only");
  };
  api.post("/admin/backup", async (c) => {
    adminOnly(c);
    return c.json({ file: path.basename(await runBackup(ctx)) });
  });
  api.get("/admin/backups", (c) => {
    adminOnly(c);
    return c.json({ backups: listBackups(ctx) });
  });
  api.post("/admin/backups/:name/restore", async (c) => {
    adminOnly(c);
    try {
      return c.json(await restoreBackup(ctx, c.req.param("name")));
    } catch (e) {
      throw new HttpError(400, "restore_failed", (e as Error).message);
    }
  });

  app.route("/api", api);

  // MCP (Model Context Protocol) for AI agents: Streamable HTTP, stateless, Bearer token auth.
  app.all("/mcp", requireActor, (c) => handleMcp(ctx, c.get("actor")!, c.req.raw));
  app.all("/api/*", (c) => c.json({ error: "not_found", message: "no such endpoint" }, 404));

  // ---- Web app ----
  // Browser hardening for the app's pages and files (the API answers JSON and sets its own headers).
  // frame-src lists the sites notes can embed (blocks.ts); everything else is same-origin.
  const CSP = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data: https:",
    "media-src 'self' blob: https:", "font-src 'self' data:", "connect-src 'self' ws: wss:",
    "frame-src 'self' blob: https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com https://open.spotify.com https://www.figma.com",
    "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
  ].join("; ");
  app.use("*", async (c, next) => {
    await next();
    const p = c.req.path;
    if (p.startsWith("/api/") || p === "/mcp") return;
    const h = c.res.headers;
    if (!h.has("Content-Security-Policy")) h.set("Content-Security-Policy", CSP);
    h.set("X-Frame-Options", "DENY");
    h.set("X-Content-Type-Options", "nosniff");
    h.set("Referrer-Policy", "strict-origin-when-cross-origin");
    if (ctx.config.secureCookies) h.set("Strict-Transport-Security", "max-age=31536000");
  });
  const webDir = ctx.config.webDir;
  if (webDir && fs.existsSync(path.join(webDir, "index.html"))) {
    const index = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
    app.get("*", (c) => {
      const rel = path.normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^([/\\])+/, "");
      const file = path.join(webDir, rel);
      if (rel && file.startsWith(webDir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
        const immutable = rel.startsWith("assets" + path.sep) || rel.startsWith("assets/");
        const pre = precompressed(file, c.req.header("accept-encoding"));
        return c.body(Readable.toWeb(fs.createReadStream(pre?.path ?? file)) as ReadableStream, 200, {
          "Content-Type": type,
          "Cache-Control": immutable ? "public, max-age=31536000, immutable" : rel === "sw.js" ? "no-cache" : "public, max-age=300",
          Vary: "Accept-Encoding",
          ...(pre ? { "Content-Encoding": pre.encoding, "Content-Length": String(fs.statSync(pre.path).size) } : {}),
        });
      }
      // Client-side routing, incl. notes.sgiu.net/<notebook>/<note>.
      // On a doc-site domain the page is told which notebook it is, so "/" is that site's home.
      const site = siteHost(c);
      let html = site ? index.replace("<head>", `<head><meta name="racky-site" content="${escapeAttr(site)}">`) : index;
      // Public pages get a real title and link-preview tags (services/linkPreview.ts).
      const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host") || "localhost";
      const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(c.req.url).protocol.replace(":", "");
      const origin = !site && ctx.config.publicUrl ? ctx.config.publicUrl : `${proto}://${host}`;
      html = withPreview(html, previewFor(ctx, new URL(c.req.url).pathname, origin, site));
      return c.html(html, 200, { "Cache-Control": "no-cache" });
    });
  } else {
    app.get("/", (c) =>
      c.html(`<!doctype html><meta charset="utf-8"><title>Racky</title>
<body style="font-family:system-ui;background:#14201a;color:#e8efe9;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1>🦝 Racky</h1><p>The server is running. The web app has not been built yet.</p>
<p><a style="color:#8fd19e" href="/api/health">/api/health</a></p></div>`),
    );
  }

  return app;
}

/** Attachment types shown in the browser (plus video/* and audio/*); everything else downloads. */
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "application/pdf"]);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
};

function tryDecode(s: string | undefined) {
  try {
    return s && decodeURIComponent(s);
  } catch {
    return s; // a plain name with a % in it
  }
}

function sourceOf(h: string | undefined): N.Source {
  return (["web", "sync", "mcp", "import"] as const).find((s) => s === h) ?? "api";
}

const escapeAttr = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
