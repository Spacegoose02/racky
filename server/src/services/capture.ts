import { z } from "zod";
import PostalMime from "postal-mime";
import type { Actor, Ctx, User } from "./context.js";
import { HttpError, badRequest, forbidden, newId, newToken, notFound, now, sha256 } from "../util.js";
import { createNotebook, requireNotebook } from "./notebooks.js";
import { createNote, type NoteView } from "./notes.js";
import { saveAttachment } from "./attachments.js";
import { frontMatter } from "./markdown.js";
import { htmlToMarkdown } from "./onenoteHtml.js";
import { getUser } from "./users.js";
import { SECRET_SETTINGS, reveal, seal } from "../secrets.js";

/**
 * Capture: getting things into Racky from outside it.
 * - Web clipper (browser extension or bookmarklet) -> POST /api/clip
 * - Email-to-note: a secret inbound URL that mail services (Cloudflare Email Routing, Mailgun,
 *   Postmark, SendGrid) post each email to -> POST /api/capture/email/<token>
 * - Telegram and Discord bots (capture hooks of kind telegram / discord, see bots.ts)
 * Everything lands in the person's capture notebook unless a hook or request names another.
 */

// ---- Capture notebook ----

const PREF = "capture_notebook";
const getPref = (ctx: Ctx, userId: string) =>
  (ctx.db.prepare("SELECT value FROM user_prefs WHERE user_id = ? AND key = ?").get(userId, PREF) as { value: string } | undefined)?.value ?? null;
function setPref(ctx: Ctx, userId: string, value: string | null) {
  if (value === null) ctx.db.prepare("DELETE FROM user_prefs WHERE user_id = ? AND key = ?").run(userId, PREF);
  else ctx.db.prepare("INSERT INTO user_prefs (user_id, key, value) VALUES (?,?,?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value").run(userId, PREF, value);
}

/** Where captured notes go: the chosen notebook, else an "Inbox" notebook made on first use. */
export function captureNotebook(ctx: Ctx, actor: Actor, preferred?: string | null): string {
  if (preferred) return requireNotebook(ctx, actor, preferred, "write").nb.id;
  const saved = getPref(ctx, actor.user.id);
  if (saved) {
    try { return requireNotebook(ctx, actor, saved, "write").nb.id; } catch { /* gone or no longer writable */ }
  }
  if (actor.scope === "read") throw forbidden("token is read-only");
  const nb = createNotebook(ctx, actor, { title: "Inbox", slug: `inbox-${actor.user.username}`, description: "Clips, emails and messages sent to Racky.", visibility: "private" });
  setPref(ctx, actor.user.id, nb.id);
  return nb.id;
}

export const CapturePrefs = z.object({ notebookId: z.string().nullable() });
export function setCapturePrefs(ctx: Ctx, actor: Actor, input: z.infer<typeof CapturePrefs>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  setPref(ctx, actor.user.id, input.notebookId ? requireNotebook(ctx, actor, input.notebookId, "write").nb.id : null);
  return captureOverview(ctx, actor);
}

// ---- Hooks (email addresses, bots) ----

export type HookKind = "email" | "telegram" | "discord" | "chat";
export interface HookRow {
  id: string; user_id: string; kind: HookKind; name: string; token_hash: string | null; notebook_id: string | null;
  config: string; created_at: string; last_used_at: string | null; uses: number; last_error: string | null;
}
export interface EmailConfig { allowedSenders: string[] }

export const hookView = (h: HookRow) => {
  const config = JSON.parse(h.config) as Record<string, unknown>;
  // Bot tokens and signing keys never go back to the browser.
  const safe = Object.fromEntries(Object.entries(config).filter(([k]) => !/token|secret|key/i.test(k) || k === "publicKey"));
  return {
    id: h.id, kind: h.kind, name: h.name, notebookId: h.notebook_id, config: safe,
    createdAt: h.created_at, lastUsedAt: h.last_used_at, uses: h.uses, lastError: h.last_error,
  };
};
export type HookView = ReturnType<typeof hookView>;

export function rawHook(ctx: Ctx, id: string) {
  return ctx.db.prepare("SELECT * FROM capture_hooks WHERE id = ?").get(id) as HookRow | undefined;
}
function ownHook(ctx: Ctx, actor: Actor, id: string) {
  const h = rawHook(ctx, id);
  if (!h || h.user_id !== actor.user.id) throw notFound("capture hook");
  return h;
}

export function captureOverview(ctx: Ctx, actor: Actor) {
  const hooks = ctx.db.prepare("SELECT * FROM capture_hooks WHERE user_id = ? ORDER BY created_at").all(actor.user.id) as HookRow[];
  return { notebookId: getPref(ctx, actor.user.id), hooks: hooks.map(hookView), transcription: transcriptionEnabled(ctx) };
}

const Senders = z.array(z.string().trim().toLowerCase().max(200).regex(/^[^\s@]*@[^\s@]+$/, "a sender is an address (me@example.com) or a domain (@example.com)")).max(50);

export const EmailHookCreate = z.object({
  name: z.string().trim().max(100).optional(),
  notebookId: z.string().nullable().optional(),
  allowedSenders: Senders.optional(),
});
export const HookUpdate = z.object({
  name: z.string().trim().max(100).optional(),
  notebookId: z.string().nullable().optional(),
  allowedSenders: Senders.optional(),
});

/** A new inbound email address (a secret URL). The token is shown once. */
export function createEmailHook(ctx: Ctx, actor: Actor, input: z.infer<typeof EmailHookCreate>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const notebookId = input.notebookId ? requireNotebook(ctx, actor, input.notebookId, "write").nb.id : null;
  const token = "rkm_" + newToken().replace(/^rk_/, "");
  const id = newId();
  const senders = input.allowedSenders ?? (actor.user.email ? [actor.user.email.toLowerCase()] : []);
  ctx.db
    .prepare("INSERT INTO capture_hooks (id, user_id, kind, name, token_hash, notebook_id, config, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, actor.user.id, "email", input.name || "Email", sha256(token), notebookId, JSON.stringify({ allowedSenders: senders } satisfies EmailConfig), now());
  return { ...hookView(rawHook(ctx, id)!), token, path: `/api/capture/email/${token}` };
}

/** A fresh secret for an email hook (the old URL stops working). */
export function rotateHook(ctx: Ctx, actor: Actor, id: string) {
  const h = ownHook(ctx, actor, id);
  if (h.kind !== "email" && h.kind !== "chat") throw badRequest("only email and chat addresses have a secret URL");
  const prefix = h.kind === "email" ? "rkm_" : "rkc_";
  const token = prefix + newToken().replace(/^rk_/, "");
  ctx.db.prepare("UPDATE capture_hooks SET token_hash = ? WHERE id = ?").run(sha256(token), id);
  return { ...hookView(rawHook(ctx, id)!), token, path: `/api/capture/${h.kind}/${token}` };
}

export function updateHook(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof HookUpdate>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const h = ownHook(ctx, actor, id);
  if (patch.name !== undefined) ctx.db.prepare("UPDATE capture_hooks SET name = ? WHERE id = ?").run(patch.name || h.kind, id);
  if (patch.notebookId !== undefined) {
    const nb = patch.notebookId ? requireNotebook(ctx, actor, patch.notebookId, "write").nb.id : null;
    ctx.db.prepare("UPDATE capture_hooks SET notebook_id = ? WHERE id = ?").run(nb, id);
  }
  if (patch.allowedSenders !== undefined) {
    if (h.kind !== "email") throw badRequest("allowedSenders is for email addresses");
    const config = { ...JSON.parse(h.config), allowedSenders: patch.allowedSenders };
    ctx.db.prepare("UPDATE capture_hooks SET config = ? WHERE id = ?").run(JSON.stringify(config), id);
  }
  return hookView(rawHook(ctx, id)!);
}

export function deleteHook(ctx: Ctx, actor: Actor, id: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  ownHook(ctx, actor, id);
  ctx.db.prepare("DELETE FROM capture_hooks WHERE id = ?").run(id);
  hookListeners.forEach((f) => f(id));
}
/** Bots stop polling when their hook goes away. */
export const hookListeners = new Set<(deletedId: string) => void>();

export function markHookUsed(ctx: Ctx, id: string, error: string | null = null) {
  if (!ctx.db.open) return;
  if (error) ctx.db.prepare("UPDATE capture_hooks SET last_error = ? WHERE id = ?").run(error.slice(0, 300), id);
  else ctx.db.prepare("UPDATE capture_hooks SET last_used_at = ?, uses = uses + 1, last_error = NULL WHERE id = ?").run(now(), id);
}

/** The person a hook belongs to, acting with write access. Disabled accounts can't capture. */
export function hookActor(ctx: Ctx, h: HookRow): Actor {
  const user: User | undefined = getUser(ctx, h.user_id);
  if (!user || user.disabled_at) throw forbidden("this account can't receive notes");
  return { user, scope: "write", via: "token" };
}

// ---- Helpers shared by clipper, email and bots ----

const today = () => new Date().toISOString().slice(0, 10);
const tagLine = (tags: string[] | undefined) => {
  const t = (tags ?? []).map((x) => x.trim().replace(/^#/, "").replace(/\s+/g, "-")).filter((x) => /^[\p{L}\p{N}_/-]+$/u.test(x));
  return t.length ? "\n\n" + t.map((x) => `#${x}`).join(" ") : "";
};
const heading = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300);

/** A file that arrived with a capture, saved as an attachment (claimed by the note that links it). */
export async function saveBytes(ctx: Ctx, actor: Actor, filename: string, mime: string, bytes: Uint8Array) {
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
  return saveAttachment(ctx, actor, { filename, mime, body, declaredSize: bytes.byteLength });
}
export const fileLink = (a: { id: string; filename: string; mime: string }) => {
  const name = a.filename.replace(/[[\]]/g, "");
  return /^image\//.test(a.mime) ? `![${name}](/api/attachments/${a.id})` : `[${name}](/api/attachments/${a.id})`;
};

// ---- Web clipper ----

export const ClipInput = z.object({
  url: z.string().trim().url().max(4000),
  title: z.string().max(500).optional(),
  /** "page": the readable part of the page; "selection": what was selected; "bookmark": just the link. */
  mode: z.enum(["page", "selection", "bookmark"]).default("page"),
  html: z.string().max(15_000_000).optional(),
  text: z.string().max(2_000_000).optional(),
  comment: z.string().max(20_000).optional(),
  notebookId: z.string().optional(),
  tags: z.array(z.string().max(100)).max(30).optional(),
});

export function clip(ctx: Ctx, actor: Actor, input: z.infer<typeof ClipInput>): NoteView {
  if (!/^https?:/i.test(input.url)) throw badRequest("only http and https pages can be clipped");
  const notebookId = captureNotebook(ctx, actor, input.notebookId);
  let title = heading(input.title ?? "");
  let body = "";
  if (input.mode !== "bookmark") {
    if (input.html) {
      const r = htmlToMarkdown(input.html, { baseUrl: input.url, page: input.mode === "page" });
      body = r.markdown;
      if (!title) title = heading(r.title);
    } else if (input.text) {
      body = input.text.trim();
    }
    if (input.mode === "selection" && body) body = body.split("\n").map((l) => (l ? "> " + l : ">")).join("\n");
  }
  if (!title) title = new URL(input.url).hostname;
  // Drop a first heading that repeats the title.
  body = body.replace(/^#{1,2}\s+(.+)\n*/, (m, h: string) => (h.replace(/[*_`\\]/g, "").trim() === title ? "" : m));
  const fm = frontMatter({ source: input.url, clipped: today(), type: input.mode === "bookmark" ? "bookmark" : "clip" });
  const parts = [`# ${title}`];
  if (input.comment?.trim()) parts.push(input.comment.trim());
  if (input.mode === "bookmark" || !body) parts.push(`<${input.url}>`);
  if (body) parts.push(body);
  const content = fm + parts.join("\n\n") + tagLine(input.tags) + "\n";
  return createNote(ctx, actor, { notebookId, content, title, kind: input.mode === "bookmark" ? "memo" : "note" }, "capture");
}

// ---- Email ----

interface Mail {
  from: string; fromAddress: string; subject: string; text: string; html: string;
  attachments: { filename: string; mime: string; bytes: Uint8Array; cid?: string | null; inline?: boolean }[];
}

const MAX_MAIL = 30 * 1024 * 1024;
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const addr = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();

async function parseRaw(raw: string | ArrayBuffer | Uint8Array): Promise<Mail> {
  const m = await PostalMime.parse(raw as ArrayBuffer);
  const from = m.from ? (m.from.name ? `${m.from.name} <${m.from.address ?? ""}>` : m.from.address ?? "") : "";
  return {
    from, fromAddress: (m.from?.address ?? "").toLowerCase(), subject: m.subject ?? "", text: m.text ?? "", html: m.html ?? "",
    attachments: m.attachments.map((a) => ({
      filename: a.filename || "attachment", mime: a.mimeType || "application/octet-stream",
      bytes: typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content as ArrayBuffer),
      cid: a.contentId?.replace(/^<|>$/g, "") ?? null, inline: a.disposition === "inline",
    })),
  };
}

/** Reads what a mail service posted: raw MIME, Postmark/generic JSON, or Mailgun/SendGrid forms. */
export async function readInboundMail(req: Request): Promise<Mail> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_MAIL) throw new HttpError(413, "too_large", "email too large (30 MB max)");
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("json")) {
    const j = (await req.json().catch(() => { throw badRequest("body must be JSON"); })) as Record<string, any>;
    if (typeof j.raw === "string") return parseRaw(j.raw);
    const from = String(j.From ?? j.from ?? j.sender ?? "");
    const atts = (j.Attachments ?? j.attachments ?? []) as Record<string, any>[];
    return {
      from, fromAddress: addr(String(j.FromFull?.Email ?? from)), subject: String(j.Subject ?? j.subject ?? ""),
      text: String(j.TextBody ?? j.text ?? ""), html: String(j.HtmlBody ?? j.html ?? ""),
      attachments: atts.filter((a) => typeof (a.Content ?? a.content) === "string").map((a) => ({
        filename: String(a.Name ?? a.filename ?? "attachment"), mime: String(a.ContentType ?? a.contentType ?? "application/octet-stream"),
        bytes: b64(String(a.Content ?? a.content)), cid: (a.ContentID ?? a.cid ?? null)?.replace(/^cid:|^<|>$/g, "") ?? null,
      })),
    };
  }
  if (type.includes("multipart/form-data") || type.includes("application/x-www-form-urlencoded")) {
    const f = await req.formData();
    const s = (k: string) => { const v = f.get(k); return typeof v === "string" ? v : ""; };
    if (s("email")) return parseRaw(s("email")); // SendGrid "post the raw, full MIME message"
    const attachments: Mail["attachments"] = [];
    for (const [k, v] of f.entries()) {
      if (typeof v === "string" || !/^attachment/i.test(k)) continue;
      attachments.push({ filename: v.name || "attachment", mime: v.type || "application/octet-stream", bytes: new Uint8Array(await v.arrayBuffer()) });
    }
    const from = s("from") || s("From") || s("sender");
    return {
      from, fromAddress: addr(s("sender") || from), subject: s("subject") || s("Subject"),
      text: s("stripped-text") || s("body-plain") || s("text"), html: s("stripped-html") || s("body-html") || s("html"), attachments,
    };
  }
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_MAIL) throw new HttpError(413, "too_large", "email too large (30 MB max)");
  if (!buf.byteLength) throw badRequest("empty email");
  return parseRaw(buf);
}

const senderAllowed = (cfg: EmailConfig, from: string) =>
  !cfg.allowedSenders.length || cfg.allowedSenders.some((s) => (s.startsWith("@") ? from.endsWith(s) : from === s));

/** An email posted to a hook's secret URL becomes a note. */
export async function receiveEmail(ctx: Ctx, token: string, req: Request) {
  const h = ctx.db.prepare("SELECT * FROM capture_hooks WHERE token_hash = ? AND kind = 'email'").get(sha256(token)) as HookRow | undefined;
  if (!h) throw notFound("address");
  const actor = hookActor(ctx, h);
  const mail = await readInboundMail(req);
  const cfg = JSON.parse(h.config) as EmailConfig;
  if (!senderAllowed(cfg, mail.fromAddress)) {
    markHookUsed(ctx, h.id, `refused mail from ${mail.fromAddress || "an unknown sender"}`);
    throw forbidden("sender not allowed for this address");
  }
  // "[notebook] Subject" files the note in that notebook, if you can write there.
  let subject = mail.subject.trim();
  let target = h.notebook_id;
  const pick = subject.match(/^\[([\w-]+)\]\s*/);
  if (pick) {
    try { target = requireNotebook(ctx, actor, pick[1]!, "write").nb.id; subject = subject.slice(pick[0].length); } catch { /* not a notebook: keep it */ }
  }
  const notebookId = captureNotebook(ctx, actor, target);

  const saved = [];
  for (const a of mail.attachments.slice(0, 50)) {
    if (!a.bytes.byteLength) continue;
    saved.push({ ...a, att: await saveBytes(ctx, actor, a.filename, a.mime, a.bytes) });
  }
  let body = "";
  const used = new Set<string>();
  if (mail.html.trim()) {
    const resources = new Map<string, string>();
    for (const s of saved) if (s.cid) resources.set(`cid:${s.cid}`, `/api/attachments/${s.att.id}`);
    body = htmlToMarkdown(mail.html, { resources }).markdown;
    for (const s of saved) if (body.includes(`/api/attachments/${s.att.id}`)) used.add(s.att.id);
  }
  if (!body) body = mail.text.trim();
  const files = saved.filter((s) => !used.has(s.att.id)).map((s) => `- ${fileLink(s.att)}`);
  const title = heading(subject) || `Email from ${mail.fromAddress || "unknown sender"}`;
  const content =
    frontMatter({ from: mail.from || mail.fromAddress, received: new Date().toISOString().slice(0, 16).replace("T", " "), type: "email" }) +
    `# ${title}\n\n${body}${files.length ? `\n\n**Attachments**\n\n${files.join("\n")}` : ""}\n`;
  const note = createNote(ctx, actor, { notebookId, content, title }, "capture");
  markHookUsed(ctx, h.id);
  return { note, actor };
}

// ---- Transcription (voice notes, audio files, Telegram voice messages) ----

/**
 * Any OpenAI-compatible speech-to-text endpoint: OpenAI itself, Groq, or a local server such as
 * Speaches / faster-whisper-server / LocalAI. Admins set it in Settings; env vars are the fallback.
 */
/** An admin setting. API keys (SECRET_SETTINGS) are stored encrypted and come back decrypted. */
export const setting = (ctx: Ctx, key: string) => {
  const v = (ctx.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  return SECRET_SETTINGS.has(key) ? reveal(ctx, v) : v;
};
export function putSetting(ctx: Ctx, key: string, value: string | null) {
  if (value === null || value === "") ctx.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
  else
    ctx.db
      .prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, SECRET_SETTINGS.has(key) ? seal(ctx, value) : value);
}

export function transcriptionConfig(ctx: Ctx) {
  const url = setting(ctx, "transcribe_url") ?? process.env.RACKY_TRANSCRIBE_URL ?? "";
  const key = setting(ctx, "transcribe_key") ?? process.env.RACKY_TRANSCRIBE_KEY ?? "";
  const model = setting(ctx, "transcribe_model") ?? process.env.RACKY_TRANSCRIBE_MODEL ?? "whisper-1";
  const language = setting(ctx, "transcribe_language") ?? process.env.RACKY_TRANSCRIBE_LANGUAGE ?? "";
  return { url: url.replace(/\/+$/, ""), key, model, language };
}
export const transcriptionEnabled = (ctx: Ctx) => !!transcriptionConfig(ctx).url;

export function transcriptionSettings(ctx: Ctx) {
  const c = transcriptionConfig(ctx);
  return { url: c.url, model: c.model, language: c.language, hasKey: !!c.key, enabled: !!c.url };
}

export const TranscriptionInput = z.object({
  url: z.string().trim().max(500).refine((u) => u === "" || /^https?:\/\//.test(u), "use an http(s) address, e.g. https://api.openai.com/v1").optional(),
  key: z.string().trim().max(500).nullable().optional(),
  model: z.string().trim().max(100).optional(),
  language: z.string().trim().max(10).optional(),
});
export function updateTranscription(ctx: Ctx, input: z.infer<typeof TranscriptionInput>) {
  if (input.url !== undefined) putSetting(ctx, "transcribe_url", input.url);
  if (input.key !== undefined) putSetting(ctx, "transcribe_key", input.key);
  if (input.model !== undefined) putSetting(ctx, "transcribe_model", input.model);
  if (input.language !== undefined) putSetting(ctx, "transcribe_language", input.language);
  return transcriptionSettings(ctx);
}

export const AUDIO = /^(audio\/|video\/webm|video\/ogg|video\/mp4)/i;
export const isAudio = (a: { mime: string; filename: string }) => AUDIO.test(a.mime) || /\.(mp3|m4a|wav|ogg|oga|opus|weba|webm|flac|aac)$/i.test(a.filename);

/** Speech to text through the configured endpoint. Throws when none is set up. */
export async function transcribeBytes(ctx: Ctx, bytes: Uint8Array, filename: string, mime: string): Promise<string> {
  const c = transcriptionConfig(ctx);
  if (!c.url) throw new HttpError(409, "not_configured", "transcription is not set up (Settings > Capture, admins)");
  if (bytes.byteLength > 25 * 1024 * 1024) throw new HttpError(413, "too_large", "audio over 25 MB can't be transcribed");
  const form = new FormData();
  form.set("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime || "application/octet-stream" }), filename || "audio.webm");
  form.set("model", c.model || "whisper-1");
  form.set("response_format", "json");
  if (c.language) form.set("language", c.language);
  const res = await fetch(`${c.url}/audio/transcriptions`, {
    method: "POST",
    headers: c.key ? { authorization: `Bearer ${c.key}` } : {},
    body: form,
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(502, "transcription_failed", `transcription service said ${res.status}: ${text.slice(0, 200)}`);
  try {
    const j = JSON.parse(text) as { text?: string };
    return (j.text ?? "").trim();
  } catch {
    return text.trim();
  }
}
