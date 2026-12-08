import { createPublicKey, verify as verifySig, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, newId, newToken, notFound, now, sha256 } from "../util.js";
import { requireNotebook } from "./notebooks.js";
import { readCapped, safeFetch } from "../net.js";
import { revealConfig, sealConfig } from "../secrets.js";
import { createNote, updateNote, type NoteView } from "./notes.js";
import {
  captureNotebook, fileLink, hookActor, hookListeners, markHookUsed, rawHook, saveBytes, isAudio,
  transcribeBytes, transcriptionEnabled, type HookRow, type HookView,
} from "./capture.js";

/**
 * Chat capture: Telegram (a bot you make with @BotFather, polled, so it works without a public address),
 * Discord (an app's slash command and "Save to Racky" message action, over the interactions webhook),
 * and a plain chat webhook any app can post to (Dendrop, Mattermost/Slack-style outgoing webhooks, scripts).
 * Each hook files notes for the one person who made it.
 */

const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 20;
const linkCode = () => randomBytes(4).toString("hex");
const noteUrl = (ctx: Ctx, id: string) => (ctx.config.publicUrl ? `${ctx.config.publicUrl}/n/${id}` : null);

export interface InFile { filename: string; mime: string; bytes: Uint8Array }
export interface InMessage { text: string; files: InFile[]; via: string; from?: string | null; link?: string | null }

/** A chat message becomes a memo: its text, its files, and the words of any voice message. */
export async function saveMessage(ctx: Ctx, h: HookRow, msg: InMessage): Promise<NoteView> {
  const actor = hookActor(ctx, h);
  let text = msg.text.trim();
  // "[notebook] text" files it in that notebook, as with email.
  let target = h.notebook_id;
  const pick = text.match(/^\[([\w-]+)\]\s*/);
  if (pick) {
    try { target = requireNotebook(ctx, actor, pick[1]!, "write").nb.id; text = text.slice(pick[0].length); } catch { /* not a notebook */ }
  }
  const notebookId = captureNotebook(ctx, actor, target);
  const parts: string[] = [];
  if (text) parts.push(text);
  for (const f of msg.files.slice(0, MAX_FILES)) {
    const att = await saveBytes(ctx, actor, f.filename, f.mime, f.bytes);
    parts.push(isAudio(att) ? `![${att.filename}](/api/attachments/${att.id})` : fileLink(att));
    if (isAudio(att) && transcriptionEnabled(ctx) && f.bytes.byteLength <= MAX_FILE) {
      try {
        const words = await transcribeBytes(ctx, f.bytes, f.filename, f.mime);
        if (words) parts.push(words);
      } catch (e) {
        console.warn("[racky] transcription failed:", (e as Error).message);
      }
    }
  }
  if (!parts.length) throw badRequest("empty message");
  const footer = `*via ${msg.via}${msg.from ? `, from ${msg.from}` : ""}${msg.link ? ` ([message](${msg.link}))` : ""}*`;
  const note = createNote(ctx, actor, { notebookId, content: parts.join("\n\n") + "\n\n" + footer + "\n", kind: "memo" }, "capture");
  markHookUsed(ctx, h.id);
  return note;
}

/**
 * Fetches a file a message links to, reading at most 25 MB. Addresses that came from a message (chat
 * webhooks, Discord) are checked so they can't reach the server's own network; Telegram's own file
 * server (set by the admin) isn't.
 */
async function download(ctx: Ctx, url: string, opts: { trusted?: boolean } = {}): Promise<Uint8Array> {
  const init = { signal: AbortSignal.timeout(60_000) };
  const res = opts.trusted ? await fetch(url, init) : await safeFetch({ ...ctx, fetch: undefined }, url, init);
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE) throw new Error("file over 25 MB");
  return readCapped(res.body, MAX_FILE, () => new Error("file over 25 MB"));
}

function insertHook(ctx: Ctx, actor: Actor, kind: HookRow["kind"], name: string, notebookId: string | null, config: object, tokenHash: string | null = null) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const nb = notebookId ? requireNotebook(ctx, actor, notebookId, "write").nb.id : null;
  const id = newId();
  ctx.db
    .prepare("INSERT INTO capture_hooks (id, user_id, kind, name, token_hash, notebook_id, config, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, actor.user.id, kind, name, tokenHash, nb, JSON.stringify(sealConfig(ctx, config)), now());
  return rawHook(ctx, id)!;
}
// Bot tokens are stored encrypted (see secrets.ts).
const cfg = <T extends object>(ctx: Ctx, h: HookRow) => revealConfig(ctx, JSON.parse(h.config) as T);
const setCfg = (ctx: Ctx, id: string, c: object) => ctx.db.prepare("UPDATE capture_hooks SET config = ? WHERE id = ?").run(JSON.stringify(sealConfig(ctx, c)), id);

// ---- Chat webhook (Dendrop and anything else) ----

export const ChatHookCreate = z.object({ name: z.string().trim().max(100).optional(), notebookId: z.string().nullable().optional() });

export function createChatHook(ctx: Ctx, actor: Actor, input: z.infer<typeof ChatHookCreate>, view: (h: HookRow) => HookView) {
  const token = "rkc_" + newToken().replace(/^rk_/, "");
  const h = insertHook(ctx, actor, "chat", input.name || "Chat webhook", input.notebookId ?? null, {}, sha256(token));
  return { ...view(h), token, path: `/api/capture/chat/${token}` };
}

const ChatFile = z.object({
  filename: z.string().max(300).optional(),
  name: z.string().max(300).optional(),
  contentType: z.string().max(200).optional(),
  mime: z.string().max(200).optional(),
  content: z.string().max(40_000_000).optional(), // base64
  url: z.string().url().max(4000).optional(),
});
const ChatBody = z.object({
  text: z.string().max(200_000).optional(),
  content: z.string().max(200_000).optional(),
  message: z.string().max(200_000).optional(),
  author: z.string().max(200).optional(),
  user_name: z.string().max(200).optional(),
  channel: z.string().max(200).optional(),
  channel_name: z.string().max(200).optional(),
  url: z.string().max(4000).optional(),
  attachments: z.array(ChatFile).max(MAX_FILES).optional(),
  files: z.array(ChatFile).max(MAX_FILES).optional(),
});

/**
 * POST /api/capture/chat/<token>. JSON `{ text, author?, channel?, url?, attachments?: [{ filename, contentType,
 * content (base64) | url }] }`, or a Slack/Mattermost-style outgoing-webhook form (`text`, `user_name`,
 * `channel_name`). Answers `{ ok, id, title, text }`: chat apps that show a webhook's reply show `text`.
 */
export async function receiveChat(ctx: Ctx, token: string, req: Request) {
  const h = ctx.db.prepare("SELECT * FROM capture_hooks WHERE token_hash = ? AND kind = 'chat'").get(sha256(token)) as HookRow | undefined;
  if (!h) throw notFound("address");
  const type = req.headers.get("content-type") ?? "";
  let raw: unknown;
  if (type.includes("json")) raw = await req.json().catch(() => { throw badRequest("body must be JSON"); });
  else if (type.includes("form")) raw = Object.fromEntries([...(await req.formData()).entries()].filter(([, v]) => typeof v === "string"));
  else raw = { text: await req.text() };
  const r = ChatBody.safeParse(raw);
  if (!r.success) throw new HttpError(400, "invalid", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const b = r.data;
  const files: InFile[] = [];
  for (const f of [...(b.attachments ?? []), ...(b.files ?? [])]) {
    const filename = f.filename || f.name || (f.url ? decodeURIComponent(new URL(f.url).pathname.split("/").pop() || "file") : "file");
    const mime = f.contentType || f.mime || "application/octet-stream";
    try {
      if (f.content) files.push({ filename, mime, bytes: new Uint8Array(Buffer.from(f.content, "base64")) });
      else if (f.url && /^https?:/i.test(f.url)) files.push({ filename, mime, bytes: await download(ctx, f.url) });
    } catch (e) {
      markHookUsed(ctx, h.id, `couldn't get ${filename}: ${(e as Error).message}`);
    }
  }
  const author = b.author || b.user_name || null;
  const channel = b.channel || b.channel_name || null;
  const note = await saveMessage(ctx, h, {
    text: b.text ?? b.content ?? b.message ?? "", files, via: h.name || "chat", from: [author, channel && `#${channel.replace(/^#/, "")}`].filter(Boolean).join(" in ") || null,
    link: b.url && /^https?:/i.test(b.url) ? b.url : null,
  });
  const link = noteUrl(ctx, note.id);
  return { note, reply: { ok: true, id: note.id, title: note.title, url: link, text: `Saved to Racky: ${note.title}${link ? ` (${link})` : ""}` } };
}

// ---- Telegram ----

const TG = () => (process.env.RACKY_TELEGRAM_API ?? "https://api.telegram.org").replace(/\/$/, "");
interface TgConfig { botToken: string; botName: string; linkCode: string; chatId: number | null; chatName: string | null; offset: number }

async function tg<T>(token: string, method: string, body: object = {}, timeoutMs = 30_000): Promise<T> {
  const res = await fetch(`${TG()}/bot${token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!j.ok) throw new HttpError(res.status === 401 || res.status === 404 ? 400 : 502, "telegram", `Telegram: ${j.description ?? res.status}`);
  return j.result as T;
}

export const TelegramCreate = z.object({
  botToken: z.string().trim().regex(/^\d+:[\w-]{30,}$/, "a bot token from @BotFather looks like 123456789:AAE..."),
  notebookId: z.string().nullable().optional(),
});

export async function createTelegramHook(ctx: Ctx, actor: Actor, input: z.infer<typeof TelegramCreate>, view: (h: HookRow) => HookView) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const taken = (ctx.db.prepare("SELECT config FROM capture_hooks WHERE kind = 'telegram'").all() as { config: string }[])
    .some((r) => revealConfig(ctx, JSON.parse(r.config) as TgConfig).botToken === input.botToken);
  if (taken) throw new HttpError(409, "conflict", "that bot is already connected");
  const me = await tg<{ username: string }>(input.botToken, "getMe");
  await tg(input.botToken, "deleteWebhook", { drop_pending_updates: true }).catch(() => {});
  const config: TgConfig = { botToken: input.botToken, botName: me.username, linkCode: linkCode(), chatId: null, chatName: null, offset: 0 };
  const h = insertHook(ctx, actor, "telegram", `Telegram @${me.username}`, input.notebookId ?? null, config);
  startTelegram(ctx, h.id);
  return view(h);
}

const pollers = new Map<string, AbortController>();

/** Long-polls one bot until its hook is deleted or the server stops. */
export function startTelegram(ctx: Ctx, hookId: string) {
  if (pollers.has(hookId)) return;
  const stop = new AbortController();
  pollers.set(hookId, stop);
  void (async () => {
    let backoff = 1000;
    while (!stop.signal.aborted && ctx.db.open) {
      const h = rawHook(ctx, hookId);
      if (!h) break;
      const c = cfg<TgConfig>(ctx, h);
      try {
        const updates = await tg<TgUpdate[]>(c.botToken, "getUpdates", { offset: c.offset, timeout: telegramTiming.pollSeconds, allowed_updates: ["message"] }, telegramTiming.pollSeconds * 1000 + 15_000);
        for (const u of updates) {
          if (stop.signal.aborted || !ctx.db.open) return;
          const fresh = rawHook(ctx, hookId);
          if (!fresh) return;
          setCfg(ctx, hookId, { ...cfg<TgConfig>(ctx, fresh), offset: u.update_id + 1 });
          if (u.message) await handleTelegram(ctx, rawHook(ctx, hookId)!, u.message).catch((e) => markHookUsed(ctx, hookId, (e as Error).message));
        }
        backoff = 1000;
        if (!updates.length) await telegramTiming.sleep(telegramTiming.idleMs);
      } catch (e) {
        if (stop.signal.aborted || !ctx.db.open) break;
        markHookUsed(ctx, hookId, (e as Error).message);
        await telegramTiming.sleep(backoff);
        backoff = Math.min(backoff * 2, 5 * 60_000);
      }
    }
    pollers.delete(hookId);
  })();
}
/** Tests make polling fast. */
export const telegramTiming = { pollSeconds: 50, idleMs: 0, sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)) };
export function stopTelegram(hookId: string) {
  pollers.get(hookId)?.abort();
  pollers.delete(hookId);
}
export function stopAllBots() {
  for (const id of [...pollers.keys()]) stopTelegram(id);
}

interface TgFile { file_id: string; file_size?: number; file_name?: string; mime_type?: string }
interface TgMessage {
  message_id: number; chat: { id: number; type: string; title?: string; username?: string; first_name?: string };
  from?: { first_name?: string; username?: string }; text?: string; caption?: string;
  photo?: TgFile[]; document?: TgFile; voice?: TgFile; audio?: TgFile; video?: TgFile; video_note?: TgFile;
}
interface TgUpdate { update_id: number; message?: TgMessage }

async function handleTelegram(ctx: Ctx, h: HookRow, m: TgMessage) {
  const c = cfg<TgConfig>(ctx, h);
  const say = (text: string) => tg(c.botToken, "sendMessage", { chat_id: m.chat.id, text, reply_to_message_id: m.message_id, disable_web_page_preview: true }).catch(() => {});
  const text = (m.text ?? m.caption ?? "").trim();
  if (c.chatId === null) {
    const code = text.match(/^\/start(?:@\w+)?\s+(\S+)/)?.[1];
    if (code && code === c.linkCode) {
      const chatName = m.chat.title ?? m.chat.username ?? m.chat.first_name ?? String(m.chat.id);
      setCfg(ctx, h.id, { ...c, chatId: m.chat.id, chatName });
      await say("Linked to Racky ✓ Send me anything (text, photos, files, voice messages) and it becomes a note.");
    } else {
      await say("This bot isn't linked yet. In Racky, open Settings > Capture > Telegram and send the /start command shown there.");
    }
    return;
  }
  if (m.chat.id !== c.chatId) {
    await say("This bot saves notes for someone else.");
    return;
  }
  if (/^\/start\b/.test(text)) { await say("Already linked ✓"); return; }
  const files: InFile[] = [];
  const want: { f: TgFile; name: string; mime: string }[] = [];
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  if (m.photo?.length) want.push({ f: m.photo[m.photo.length - 1]!, name: `photo-${stamp}.jpg`, mime: "image/jpeg" });
  if (m.document) want.push({ f: m.document, name: m.document.file_name ?? "file", mime: m.document.mime_type ?? "application/octet-stream" });
  if (m.voice) want.push({ f: m.voice, name: `voice-${stamp}.ogg`, mime: m.voice.mime_type ?? "audio/ogg" });
  if (m.audio) want.push({ f: m.audio, name: m.audio.file_name ?? `audio-${stamp}.mp3`, mime: m.audio.mime_type ?? "audio/mpeg" });
  if (m.video) want.push({ f: m.video, name: m.video.file_name ?? `video-${stamp}.mp4`, mime: m.video.mime_type ?? "video/mp4" });
  if (m.video_note) want.push({ f: m.video_note, name: `video-${stamp}.mp4`, mime: "video/mp4" });
  for (const w of want) {
    if ((w.f.file_size ?? 0) > 20 * 1024 * 1024) { await say(`${w.name} is over 20 MB, which bots can't download.`); continue; }
    const info = await tg<{ file_path: string }>(c.botToken, "getFile", { file_id: w.f.file_id });
    files.push({ filename: w.name, mime: w.mime, bytes: await download(ctx, `${TG()}/file/bot${c.botToken}/${info.file_path}`, { trusted: true }) });
  }
  if (!text && !files.length) return;
  const from = m.chat.type === "private" ? null : m.from?.first_name ?? m.from?.username ?? null;
  const note = await saveMessage(ctx, h, { text, files, via: "Telegram", from });
  const link = noteUrl(ctx, note.id);
  await say(`Saved ✓ ${note.title}${link ? `\n${link}` : ""}`);
}

export function relinkTelegram(ctx: Ctx, h: HookRow) {
  const c = cfg<TgConfig>(ctx, h);
  setCfg(ctx, h.id, { ...c, chatId: null, chatName: null, linkCode: linkCode() });
}

// ---- Discord ----

const DISCORD = () => (process.env.RACKY_DISCORD_API ?? "https://discord.com/api/v10").replace(/\/$/, "");
interface DcConfig { applicationId: string; publicKey: string; botToken: string; linkCode: string; userIds: string[] }

export const DiscordCreate = z.object({
  applicationId: z.string().trim().regex(/^\d{15,22}$/, "the Application ID is a long number"),
  publicKey: z.string().trim().regex(/^[0-9a-f]{64}$/i, "the Public Key is 64 hex characters"),
  botToken: z.string().trim().min(50).max(200),
  notebookId: z.string().nullable().optional(),
});

const COMMANDS = [
  { name: "note", type: 1, description: "Save a note to Racky", options: [
    { type: 3, name: "text", description: "What to save", required: false },
    { type: 11, name: "file", description: "A file to attach", required: false },
  ] },
  { name: "racky-link", type: 1, description: "Link your Discord account to Racky", options: [{ type: 3, name: "code", description: "The code from Racky's settings", required: true }] },
  { name: "Save to Racky", type: 3 },
];

async function discord<T>(c: Pick<DcConfig, "botToken">, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(DISCORD() + path, {
    method,
    headers: { authorization: `Bot ${c.botToken}`, "content-type": "application/json", "user-agent": "Racky (self-hosted notes)" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status === 401 ? 400 : 502, "discord", `Discord said ${res.status}: ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function createDiscordHook(ctx: Ctx, actor: Actor, input: z.infer<typeof DiscordCreate>, view: (h: HookRow) => HookView) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  publicKeyObject(input.publicKey); // fails early on a bad key
  await discord(input, "PUT", `/applications/${input.applicationId}/commands`, COMMANDS);
  const config: DcConfig = { applicationId: input.applicationId, publicKey: input.publicKey.toLowerCase(), botToken: input.botToken, linkCode: linkCode(), userIds: [] };
  const h = insertHook(ctx, actor, "discord", "Discord", input.notebookId ?? null, config);
  return { ...view(h), path: `/api/capture/discord/${h.id}` };
}

const keys = new Map<string, ReturnType<typeof createPublicKey>>();
function publicKeyObject(hex: string) {
  let k = keys.get(hex);
  if (!k) {
    k = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(hex, "hex")]), format: "der", type: "spki" });
    keys.set(hex, k);
  }
  return k;
}

interface DcAttachment { url: string; filename: string; content_type?: string; size?: number }
interface Interaction {
  type: number; token: string; application_id: string;
  member?: { user: { id: string; username: string } }; user?: { id: string; username: string };
  data?: {
    name: string; type: number; target_id?: string;
    options?: { name: string; value: string }[];
    resolved?: { messages?: Record<string, { id: string; content: string; channel_id: string; author: { username: string }; attachments: DcAttachment[] }>; attachments?: Record<string, DcAttachment> };
  };
  guild_id?: string; channel_id?: string;
}

const ephemeral = (content: string) => ({ type: 4, data: { content, flags: 64 } });

/** Discord's interactions endpoint: verify the signature, then run /note, /racky-link or "Save to Racky". */
export async function receiveDiscord(ctx: Ctx, hookId: string, req: Request): Promise<object> {
  const h = rawHook(ctx, hookId);
  if (!h || h.kind !== "discord") throw notFound("hook");
  const c = cfg<DcConfig>(ctx, h);
  const body = await req.text();
  const sig = req.headers.get("x-signature-ed25519") ?? "";
  const ts = req.headers.get("x-signature-timestamp") ?? "";
  const ok = /^[0-9a-f]{128}$/i.test(sig) && verifySig(null, Buffer.from(ts + body), publicKeyObject(c.publicKey), Buffer.from(sig, "hex"));
  if (!ok) throw new HttpError(401, "unauthorized", "invalid request signature");
  // A signed request replayed later is refused: Discord sends it within seconds.
  if (!/^\d{1,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new HttpError(401, "unauthorized", "request timestamp too old");
  const i = JSON.parse(body) as Interaction;
  if (i.type === 1) return { type: 1 }; // PING
  if (i.type !== 2 || !i.data) return ephemeral("Racky doesn't handle that yet.");
  const user = i.member?.user ?? i.user;
  if (!user) return ephemeral("Unknown user.");
  const opt = (n: string) => i.data!.options?.find((o) => o.name === n)?.value;

  if (i.data.name === "racky-link") {
    if (opt("code") !== c.linkCode) return ephemeral("That code doesn't match. Copy it from Racky: Settings > Capture > Discord.");
    if (!c.userIds.includes(user.id)) setCfg(ctx, h.id, { ...c, userIds: [...c.userIds, user.id] });
    return ephemeral("Linked to Racky ✓ Use /note, or right-click a message > Apps > Save to Racky.");
  }
  if (!c.userIds.includes(user.id)) return ephemeral("Link your account first: /racky-link with the code from Racky's Settings > Capture > Discord.");

  let msg: { text: string; atts: DcAttachment[]; from: string | null; link: string | null };
  if (i.data.type === 3) {
    const m = i.data.resolved?.messages?.[i.data.target_id ?? ""];
    if (!m) return ephemeral("Couldn't read that message.");
    msg = {
      text: m.content, atts: m.attachments ?? [], from: m.author?.username ?? null,
      link: `https://discord.com/channels/${i.guild_id ?? "@me"}/${m.channel_id}/${m.id}`,
    };
  } else {
    const fileId = opt("file");
    const att = fileId ? i.data.resolved?.attachments?.[fileId] : undefined;
    msg = { text: opt("text") ?? "", atts: att ? [att] : [], from: null, link: null };
  }
  if (!msg.text.trim() && !msg.atts.length) return ephemeral("Nothing to save.");

  const run = async () => {
    const files: InFile[] = [];
    for (const a of msg.atts.slice(0, MAX_FILES)) {
      if ((a.size ?? 0) > MAX_FILE) continue;
      files.push({ filename: a.filename, mime: a.content_type ?? "application/octet-stream", bytes: await download(ctx, a.url) });
    }
    const note = await saveMessage(ctx, h, { text: msg.text, files, via: "Discord", from: msg.from, link: msg.link });
    const link = noteUrl(ctx, note.id);
    return `Saved ✓ ${note.title}${link ? `\n${link}` : ""}`;
  };
  // Discord waits 3 seconds for an answer. Files take longer: answer "thinking…" and edit it when done.
  if (!msg.atts.length) {
    try { return ephemeral(await run()); } catch (e) { markHookUsed(ctx, h.id, (e as Error).message); return ephemeral(`Not saved: ${(e as Error).message}`); }
  }
  void run()
    .catch((e) => { markHookUsed(ctx, h.id, (e as Error).message); return `Not saved: ${(e as Error).message}`; })
    .then((content) => discord(c, "PATCH", `/webhooks/${c.applicationId}/${i.token}/messages/@original`, { content }).catch(() => {}));
  return { type: 5, data: { flags: 64 } };
}

export function relinkDiscord(ctx: Ctx, h: HookRow) {
  const c = cfg<DcConfig>(ctx, h);
  setCfg(ctx, h.id, { ...c, userIds: [], linkCode: linkCode() });
}

/** Start every Telegram bot (server start). */
export function startBots(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT id FROM capture_hooks WHERE kind = 'telegram'").all() as { id: string }[];
  for (const r of rows) startTelegram(ctx, r.id);
  hookListeners.add((id) => stopTelegram(id));
}

/** A new link code (and forget linked chats/people), for when a phone or account changes. */
export function relink(ctx: Ctx, actor: Actor, id: string) {
  const h = rawHook(ctx, id);
  if (!h || h.user_id !== actor.user.id) throw notFound("capture hook");
  if (h.kind === "telegram") relinkTelegram(ctx, h);
  else if (h.kind === "discord") relinkDiscord(ctx, h);
  else throw badRequest("only bots have link codes");
}
