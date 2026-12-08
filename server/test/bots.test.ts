import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers.js";
import { stopAllBots, telegramTiming } from "../src/services/bots.js";

let t: ReturnType<typeof setup>;
let tok: string;
// The fake chat and Discord servers run on 127.0.0.1, which only an allow-listed host may reach.
beforeEach(() => { t = setup({ RACKY_PUBLIC_URL: "https://notes.example.com", RACKY_ALLOW_PRIVATE_URLS: "127.0.0.1" }); tok = t.tokenFor("alice"); });
afterEach(() => { stopAllBots(); t.cleanup(); });

const note = async (id: string) => (await t.call("GET", `/api/notes/${id}`, { token: tok })).body;
const wait = async (f: () => boolean | Promise<boolean>, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("timed out");
};

/** A tiny fake HTTP API: records requests, answers with `handle`. */
async function fake(handle: (url: string, body: any, raw: Buffer) => { status?: number; json?: unknown; bytes?: Buffer } | Promise<{ status?: number; json?: unknown; bytes?: Buffer }>) {
  const calls: { url: string; body: any; method: string; auth?: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks);
      let body: any = null;
      try { body = raw.length ? JSON.parse(raw.toString()) : null; } catch { body = raw.toString(); }
      calls.push({ url: req.url!, body, method: req.method!, auth: req.headers.authorization });
      const r = await handle(req.url!, body, raw);
      if (r.bytes) res.writeHead(r.status ?? 200, { "content-type": "application/octet-stream" }).end(r.bytes);
      else res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe("chat webhook (Dendrop and others)", () => {
  it("saves JSON messages with files, answers CORS, and files [notebook] messages", async () => {
    const files = await fake(() => ({ bytes: Buffer.from("PNGDATA") }));
    const h = (await t.call("POST", "/api/capture/chat", { token: tok, body: { name: "Dendrop" } })).body;
    expect(h.token).toMatch(/^rkc_/);
    const pre = await t.app.request(h.path, { method: "OPTIONS", headers: { origin: "https://chat.example.com" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    const r = await t.call("POST", h.path, {
      headers: { origin: "https://chat.example.com" },
      body: {
        text: "Remember the wifi password is on the fridge", author: "sam", channel: "general", url: "https://chat.example.com/m/1",
        attachments: [{ filename: "note.txt", contentType: "text/plain", content: Buffer.from("hello").toString("base64") }, { url: `${files.url}/pic.png`, contentType: "image/png" }],
      },
    });
    expect(r.status).toBe(201);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.body.text).toMatch(/^Saved to Racky: Remember the wifi/);
    expect(r.body.url).toBe(`https://notes.example.com/n/${r.body.id}`);
    const n = await note(r.body.id);
    expect(n.kind).toBe("memo");
    expect(n.content).toContain("Remember the wifi password is on the fridge");
    expect(n.content).toMatch(/\[note\.txt\]\(\/api\/attachments\/\w+\)/);
    expect(n.content).toMatch(/!\[pic\.png\]\(\/api\/attachments\/\w+\)/);
    expect(n.content).toContain("*via Dendrop, from sam in #general ([message](https://chat.example.com/m/1))*");
    await files.close();

    await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Ideas", slug: "ideas" } });
    const r2 = await t.call("POST", h.path, { body: { content: "[ideas] a self-watering planter" } });
    const n2 = await note(r2.body.id);
    expect(n2.content.startsWith("a self-watering planter")).toBe(true);
    const ideas = (await t.call("GET", "/api/notebooks/ideas", { token: tok })).body;
    expect(n2.notebookId).toBe(ideas.id ?? ideas.notebook?.id);
  });

  it("won't fetch files from private addresses unless they are allowed", async () => {
    const t2 = setup();
    try {
      const k = t2.tokenFor("alice");
      const files = await fake(() => ({ bytes: Buffer.from("SECRET") }));
      const h = (await t2.call("POST", "/api/capture/chat", { token: k, body: {} })).body;
      const r = await t2.call("POST", h.path, { body: { text: "look", attachments: [{ url: `${files.url}/admin` }, { url: "http://169.254.169.254/latest/meta-data" }] } });
      expect(r.status).toBe(201);
      expect(files.calls).toHaveLength(0);
      const n = (await t2.call("GET", `/api/notes/${r.body.id}`, { token: k })).body;
      expect(n.content).not.toContain("/api/attachments/");
      await files.close();
    } finally {
      t2.cleanup();
    }
  });

  it("takes Mattermost-style forms and plain text, refuses bad tokens and empty messages", async () => {
    const h = (await t.call("POST", "/api/capture/chat", { token: tok, body: {} })).body;
    const form = await t.app.request(h.path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "text=from+mattermost&user_name=bob&channel_name=town-square" });
    expect(form.status).toBe(201);
    expect((await note(((await form.json()) as any).id)).content).toContain("from bob in #town-square");
    const plain = await t.app.request(h.path, { method: "POST", headers: { "content-type": "text/plain" }, body: "plain words" });
    expect(plain.status).toBe(201);
    expect((await t.call("POST", h.path, { body: { text: "  " } })).status).toBe(400);
    expect((await t.call("POST", "/api/capture/chat/rkc_nope", { body: { text: "x" } })).status).toBe(404);
    const rot = (await t.call("POST", `/api/capture/hooks/${h.id}/rotate`, { token: tok })).body;
    expect(rot.path).toMatch(/^\/api\/capture\/chat\/rkc_/);
    expect((await t.call("POST", h.path, { body: { text: "x" } })).status).toBe(404);
    expect((await t.call("POST", rot.path, { body: { text: "x" } })).status).toBe(201);
  });
});

describe("Telegram", () => {
  it("links a chat with /start <code>, saves messages and photos, and ignores strangers", async () => {
    const BOT = "123456789:AAEabcdefghijklmnopqrstuvwxyz012345";
    const queue: any[] = [];
    let nextId = 1;
    const tg = await fake((url, body) => {
      if (url.endsWith("/getMe")) return { json: { ok: true, result: { username: "racky_test_bot" } } };
      if (url.endsWith("/deleteWebhook")) return { json: { ok: true, result: true } };
      if (url.endsWith("/getUpdates")) {
        const out = queue.filter((u) => u.update_id >= (body.offset ?? 0)).slice(0, 1);
        return { json: { ok: true, result: out } };
      }
      if (url.endsWith("/getFile")) return { json: { ok: true, result: { file_path: "photos/p1.jpg" } } };
      if (url.includes("/file/bot")) return { bytes: Buffer.from("JPEGDATA") };
      if (url.endsWith("/sendMessage")) return { json: { ok: true, result: {} } };
      return { status: 404, json: { ok: false, description: "nope" } };
    });
    process.env.RACKY_TELEGRAM_API = tg.url;
    Object.assign(telegramTiming, { pollSeconds: 0, idleMs: 20 });
    try {
      expect((await t.call("POST", "/api/capture/telegram", { token: tok, body: { botToken: "bad" } })).status).toBe(400);
      const h = (await t.call("POST", "/api/capture/telegram", { token: tok, body: { botToken: BOT } })).body;
      expect(h).toMatchObject({ kind: "telegram", name: "Telegram @racky_test_bot" });
      expect(h.config.botToken).toBeUndefined();
      const code = h.config.linkCode;
      expect(code).toMatch(/^[0-9a-f]{8}$/);
      expect((await t.call("POST", "/api/capture/telegram", { token: tok, body: { botToken: BOT } })).status).toBe(409);

      const msg = (chat: number, extra: object) => queue.push({ update_id: nextId++, message: { message_id: nextId, chat: { id: chat, type: "private", first_name: "Al" }, ...extra } });
      const sent = () => tg.calls.filter((c) => c.url.endsWith("/sendMessage")).map((c) => c.body);
      msg(42, { text: "hello?" });
      await wait(() => sent().some((s) => /isn't linked/.test(s.text)));
      msg(42, { text: `/start ${code}` });
      await wait(() => sent().some((s) => /Linked to Racky/.test(s.text)));
      msg(42, { text: "Buy more coffee filters #shopping" });
      await wait(() => sent().some((s) => /^Saved ✓ Buy more coffee/.test(s.text)));
      expect(sent().find((s) => /^Saved/.test(s.text)).text).toContain("https://notes.example.com/n/");
      msg(42, { caption: "Receipt", photo: [{ file_id: "small", file_size: 10 }, { file_id: "big", file_size: 100 }] });
      await wait(() => sent().filter((s) => /^Saved/.test(s.text)).length === 2);
      expect(tg.calls.find((c) => c.url.endsWith("/getFile"))!.body.file_id).toBe("big");
      msg(99, { text: "let me in" });
      await wait(() => sent().some((s) => /someone else/.test(s.text)));

      const list = (await t.call("GET", "/api/notes?full=1", { token: tok })).body.notes;
      const coffee = list.find((n: any) => n.content.includes("coffee filters"));
      expect(coffee.content).toContain("*via Telegram*");
      expect(coffee.tags).toContain("shopping");
      const receipt = list.find((n: any) => n.content.startsWith("Receipt"));
      expect(receipt.content).toMatch(/!\[photo-\d+\.jpg\]\(\/api\/attachments\/\w+\)/);
      expect(list.some((n: any) => n.content.includes("let me in"))).toBe(false);
      const overview = (await t.call("GET", "/api/capture", { token: tok })).body;
      expect(overview.hooks[0].config).toMatchObject({ chatId: 42, chatName: "Al" });
      expect(overview.hooks[0].uses).toBe(2);

      // Relink: a new code, the old chat is forgotten. Deleting stops the bot.
      await t.call("POST", `/api/capture/hooks/${h.id}/relink`, { token: tok });
      const after = (await t.call("GET", "/api/capture", { token: tok })).body.hooks[0].config;
      expect(after.chatId).toBeNull();
      expect(after.linkCode).not.toBe(code);
      expect((await t.call("DELETE", `/api/capture/hooks/${h.id}`, { token: tok })).status).toBe(204);
      const n = tg.calls.length;
      await new Promise((r) => setTimeout(r, 150));
      expect(tg.calls.length - n).toBeLessThanOrEqual(1);
    } finally {
      delete process.env.RACKY_TELEGRAM_API;
      Object.assign(telegramTiming, { pollSeconds: 50, idleMs: 0 });
      await tg.close();
    }
  });
});

describe("Discord", () => {
  it("registers commands, checks signatures, links people and saves notes and messages", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubHex = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("hex");
    const dc = await fake((url) => (url.startsWith("/cdn/") ? { bytes: Buffer.from("FILEDATA") } : { json: [] }));
    process.env.RACKY_DISCORD_API = dc.url;
    try {
      const appId = "123456789012345678";
      const h = (await t.call("POST", "/api/capture/discord", { token: tok, body: { applicationId: appId, publicKey: pubHex, botToken: "x".repeat(70) } })).body;
      expect(h.path).toBe(`/api/capture/discord/${h.id}`);
      const reg = dc.calls.find((c) => c.method === "PUT")!;
      expect(reg.url).toBe(`/applications/${appId}/commands`);
      expect(reg.auth).toBe(`Bot ${"x".repeat(70)}`);
      expect(reg.body.map((c: any) => c.name)).toEqual(["note", "racky-link", "Save to Racky"]);
      expect(h.config.publicKey).toBe(pubHex);
      expect(h.config.botToken).toBeUndefined();

      const send = async (payload: object, signWith = privateKey) => {
        const body = JSON.stringify(payload);
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = sign(null, Buffer.from(ts + body), signWith).toString("hex");
        return t.call("POST", h.path, { raw: body, headers: { "content-type": "application/json", "x-signature-ed25519": sig, "x-signature-timestamp": ts } });
      };
      const user = { id: "555", username: "al" };
      expect((await send({ type: 1 })).body).toEqual({ type: 1 });
      expect((await send({ type: 1 }, generateKeyPairSync("ed25519").privateKey)).status).toBe(401);
      // A correctly signed request replayed ten minutes later is refused.
      const old = String(Math.floor(Date.now() / 1000) - 600);
      const oldBody = JSON.stringify({ type: 1 });
      const oldSig = sign(null, Buffer.from(old + oldBody), privateKey).toString("hex");
      expect((await t.call("POST", h.path, { raw: oldBody, headers: { "content-type": "application/json", "x-signature-ed25519": oldSig, "x-signature-timestamp": old } })).status).toBe(401);
      // The bot token is stored encrypted.
      const stored = (t.ctx.db.prepare("SELECT config FROM capture_hooks WHERE id = ?").get(h.id) as { config: string }).config;
      expect(stored).not.toContain("x".repeat(70));
      expect(JSON.parse(stored).botToken).toMatch(/^enc:v1:/);
      const cmd = (name: string, options: object[] = [], extra: object = {}) => send({ type: 2, token: "itok", application_id: appId, member: { user }, data: { name, type: 1, options, ...extra } });

      expect((await cmd("note", [{ name: "text", value: "hi" }])).body.data.content).toMatch(/Link your account first/);
      expect((await cmd("racky-link", [{ name: "code", value: "wrong" }])).body.data.content).toMatch(/doesn't match/);
      expect((await cmd("racky-link", [{ name: "code", value: h.config.linkCode }])).body.data.content).toMatch(/Linked/);
      const r = await cmd("note", [{ name: "text", value: "Try the new ramen place" }]);
      expect(r.body).toMatchObject({ type: 4, data: { flags: 64 } });
      expect(r.body.data.content).toMatch(/^Saved ✓ Try the new ramen place\nhttps:\/\/notes\.example\.com\/n\//);

      // Right-click > Apps > Save to Racky on a message with a file: deferred, then edited.
      const m = { id: "m1", channel_id: "c1", content: "Server rack plan", author: { username: "kim" }, attachments: [{ url: `${dc.url}/cdn/plan.pdf`, filename: "plan.pdf", content_type: "application/pdf", size: 8 }] };
      const r2 = await send({ type: 2, token: "itok2", application_id: appId, guild_id: "g1", member: { user }, data: { name: "Save to Racky", type: 3, target_id: "m1", resolved: { messages: { m1: m } } } });
      expect(r2.body).toEqual({ type: 5, data: { flags: 64 } });
      await wait(() => dc.calls.some((c) => c.method === "PATCH"));
      const patch = dc.calls.find((c) => c.method === "PATCH")!;
      expect(patch.url).toBe(`/webhooks/${appId}/itok2/messages/@original`);
      expect(patch.body.content).toMatch(/^Saved ✓ Server rack plan/);
      const list = (await t.call("GET", "/api/notes?full=1", { token: tok })).body.notes;
      const saved = list.find((n: any) => n.content.startsWith("Server rack plan"));
      expect(saved.content).toContain("[plan.pdf](/api/attachments/");
      expect(saved.content).toContain("*via Discord, from kim ([message](https://discord.com/channels/g1/c1/m1))*");
    } finally {
      delete process.env.RACKY_DISCORD_API;
      await dc.close();
    }
  });
});
