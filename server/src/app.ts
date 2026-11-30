import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Ctx } from "./services/context.js";
import { identify, requireActor, type Env } from "./auth.js";
import { HttpError, badRequest } from "./util.js";
import { publicUser } from "./services/users.js";
import { createToken, listTokens, revokeToken } from "./services/tokens.js";
import * as NB from "./services/notebooks.js";
import * as N from "./services/notes.js";
import * as A from "./services/attachments.js";
import { pullChanges } from "./services/sync.js";
import { publicNotebook, publicNoteBySlug } from "./services/publicPages.js";
import { runBackup } from "./backup.js";

export const VERSION = "0.1.0";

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

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.code, message: err.message }, err.status as 400);
    console.error("[racky]", err);
    return c.json({ error: "internal", message: "internal server error" }, 500);
  });

  app.use("*", identify(ctx));

  app.get("/api/health", (c) => c.json({ ok: true, version: VERSION }));

  // ---- Public pages (no sign-in) ----
  app.get("/api/public/:nb", (c) => c.json(publicNotebook(ctx, c.req.param("nb"))));
  app.get("/api/public/:nb/:note", (c) => c.json(publicNoteBySlug(ctx, c.req.param("nb"), c.req.param("note"))));

  // Attachments allow anonymous reads when the note is public, so they sit before requireActor.
  app.get("/api/attachments/:id", (c) => {
    const { a, file } = A.requireAttachment(ctx, c.get("actor"), c.req.param("id"), "read");
    if (!fs.existsSync(file)) throw new HttpError(410, "gone", "file missing on disk");
    const inline = /^(image|video|audio)\//.test(a.mime) || a.mime === "application/pdf";
    const headers: Record<string, string> = {
      "Content-Type": a.mime,
      "Content-Disposition": `${inline && c.req.query("download") === undefined ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      ETag: `"${a.sha256}"`,
      "X-Content-Type-Options": "nosniff",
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
  const actor = (c: { get: (k: "actor") => unknown }) => c.get("actor") as NonNullable<Env["Variables"]["actor"]>;

  api.get("/me", (c) => c.json({ user: publicUser(actor(c).user), via: actor(c).via, scope: actor(c).scope }));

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
  api.get("/notebooks", (c) => c.json({ notebooks: NB.listNotebooks(ctx, actor(c)) }));
  api.post("/notebooks", async (c) => c.json(NB.createNotebook(ctx, actor(c), await json(c.req.raw, NB.NotebookCreate)), 201));
  api.get("/notebooks/:id", (c) => c.json(NB.getNotebook(ctx, actor(c), c.req.param("id"))));
  api.patch("/notebooks/:id", async (c) =>
    c.json(NB.updateNotebook(ctx, actor(c), c.req.param("id"), await json(c.req.raw, NB.NotebookUpdate))),
  );
  api.delete("/notebooks/:id", (c) => {
    NB.deleteNotebook(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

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
    const filename = c.req.query("filename") ?? c.req.header("x-filename");
    if (!filename) throw badRequest("pass ?filename=");
    const len = c.req.header("content-length");
    const att = await A.saveAttachment(ctx, actor(c), {
      noteId,
      filename: decodeURIComponent(filename),
      mime: c.req.header("content-type"),
      body: c.req.raw.body,
      declaredSize: len ? Number(len) : undefined,
    });
    return c.json(att, 201);
  };
  api.post("/notes/:id/attachments", (c) => upload(c.req.param("id"))(c));
  api.post("/attachments", (c) => upload(null)(c)); // unattached upload, e.g. pasted before the note is saved
  api.delete("/attachments/:id", (c) => {
    A.deleteAttachment(ctx, actor(c), c.req.param("id"));
    return c.body(null, 204);
  });

  // Search & tags
  api.get("/search", (c) =>
    c.json(N.searchNotes(ctx, actor(c), c.req.query("q") ?? "", { notebookId: c.req.query("notebook"), limit: Number(c.req.query("limit") ?? 30) })),
  );
  api.get("/tags", (c) => c.json({ tags: N.listTags(ctx, actor(c)) }));

  // Offline sync (pull). Push = normal note endpoints with baseVersion.
  api.get("/sync", (c) => c.json(pullChanges(ctx, actor(c), Number(c.req.query("since") ?? 0), Number(c.req.query("limit") ?? 500))));

  // Admin
  api.post("/admin/backup", async (c) => {
    if (!actor(c).user.is_admin || actor(c).scope === "read") throw new HttpError(403, "forbidden", "admins only");
    return c.json({ file: path.basename(await runBackup(ctx)) });
  });

  app.route("/api", api);
  app.all("/api/*", (c) => c.json({ error: "not_found", message: "no such endpoint" }, 404));

  // ---- Web app ----
  const webDir = ctx.config.webDir;
  if (webDir && fs.existsSync(path.join(webDir, "index.html"))) {
    const root = path.relative(process.cwd(), webDir) || ".";
    app.use("/*", serveStatic({ root }));
    const index = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
    app.get("*", (c) => c.html(index)); // client-side routing, incl. notes.sgiu.net/<notebook>/<note>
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

function sourceOf(h: string | undefined): N.Source {
  return (["web", "sync", "mcp", "import"] as const).find((s) => s === h) ?? "api";
}
