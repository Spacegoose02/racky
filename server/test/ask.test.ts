import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers.js";
import { excerpt, keywords } from "../src/services/ask.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); /* first user, so admin */ });
afterEach(() => t.cleanup());

/** A fake model server that answers every POST with the given server-sent events. */
async function fakeSse(events: (body: any) => string[]) {
  const calls: { url: string; body: any; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
      calls.push({ url: req.url!, body, headers: req.headers });
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of events(body)) res.write(e);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** What Claude streams back: one sentence that cites document 0 (or the given one). */
function claudeEvents(opts: { doc?: number; stop?: string } = {}) {
  return () => [
    sse("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }),
    sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Your router password is on the sticker" } }),
    sse("content_block_stop", { type: "content_block_stop", index: 0 }),
    sse("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "", citations: [] } }),
    sse("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "citations_delta", citation: { type: "char_location", cited_text: "Wifi: on the sticker under the router", document_index: opts.doc ?? 0, document_title: "Home network", start_char_index: 0, end_char_index: 37, file_id: null } } }),
    sse("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " under the router." } }),
    sse("content_block_stop", { type: "content_block_stop", index: 1 }),
    sse("message_delta", { type: "message_delta", delta: { stop_reason: opts.stop ?? "end_turn", stop_sequence: null }, usage: { output_tokens: 12 } }),
    sse("message_stop", { type: "message_stop" }),
  ];
}

/** Parse the SSE text Racky sends back into a list of events. */
const parse = (text: string) =>
  text.split("\n\n").filter((b) => b.trim()).map((b) => {
    const data = b.split("\n").find((l) => l.startsWith("data:"))!.slice(5).trim();
    return JSON.parse(data);
  });

async function seed() {
  const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Home" } })).body;
  const a = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, title: "Home network", content: "Wifi: on the sticker under the router.\nGuest network is called Racoon." } })).body;
  const b = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, title: "Groceries", content: "Oat milk, batteries" } })).body;
  return { nb, a, b };
}

describe("finding notes to answer from", () => {
  it("picks out the words worth searching for", () => {
    expect(keywords("What is the wifi password for my router?")).toEqual(["wifi", "password", "router"]);
    expect(keywords("Tell me about Bob's birthday in 2024")).toEqual(["bob", "birthday", "2024"]);
  });

  it("cuts long notes down to the parts around the search words", () => {
    const long = "intro ".repeat(300) + "filler ".repeat(3000) + " the boiler code is 4471 " + "filler ".repeat(3000);
    const ex = excerpt(long, ["boiler"], 5000);
    expect(ex.length).toBeLessThan(5200);
    expect(ex).toContain("boiler code is 4471");
    expect(ex.startsWith("intro")).toBe(true);
  });

  it("only finds notes the person can read, and never encrypted ones", async () => {
    const { a } = await seed();
    const bob = t.tokenFor("bob");
    const mine = await t.call("POST", "/api/ask/sources", { token: tok, body: { question: "where is the wifi password?" } });
    expect(mine.body.sources.map((s: any) => s.noteId)).toEqual([a.id]);
    expect(mine.body.sources[0]).not.toHaveProperty("text");
    const theirs = await t.call("POST", "/api/ask/sources", { token: bob, body: { question: "where is the wifi password?" } });
    expect(theirs.body.sources).toEqual([]);
  });
});

describe("asking Claude", () => {
  let fake: Awaited<ReturnType<typeof fakeSse>>;
  afterEach(() => fake?.close());

  it("is off until an admin sets it up, and the key never comes back", async () => {
    expect((await t.call("GET", "/api/ask", { token: tok })).body.enabled).toBe(false);
    expect((await t.call("POST", "/api/ask", { token: tok, body: { question: "hi" } })).status).toBe(409);
    expect((await t.call("PUT", "/api/admin/ai", { token: t.tokenFor("bob"), body: { provider: "anthropic", key: "x" } })).status).toBe(403);
    const s = await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "sk-ant-test" } });
    expect(s.body).toMatchObject({ enabled: true, hasKey: true, provider: "anthropic", model: "claude-opus-5-5" });
    expect(JSON.stringify(s.body)).not.toContain("sk-ant-test");
    expect((await t.call("GET", "/api/admin/ai", { token: tok })).body.enabled).toBe(true);
  });

  it("sends the matching notes as cited documents and streams the answer with citations", async () => {
    const { a } = await seed();
    fake = await fakeSse(claudeEvents());
    await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "sk-ant-test", url: fake.url, effort: "low" } });
    const r = await t.call("POST", "/api/ask", { token: tok, body: { question: "Where's the wifi password?" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const evs = parse(r.body);
    expect(evs[0]).toMatchObject({ type: "sources", sources: [{ n: 1, noteId: a.id, title: "Home network" }] });
    const text = evs.filter((e) => e.type === "text").map((e) => e.text).join("");
    expect(text).toBe("Your router password is on the sticker under the router.");
    expect(evs.find((e) => e.type === "cite")).toEqual({ type: "cite", n: 1, quote: "Wifi: on the sticker under the router" });
    // The cite comes right after the sentence it backs.
    const order = evs.map((e) => e.type);
    expect(order.lastIndexOf("text")).toBeLessThan(order.indexOf("cite"));
    expect(evs[evs.length - 1]).toMatchObject({ type: "done", stopReason: "end_turn" });

    const req = fake.calls[0]!;
    expect(req.url).toContain("/v1/messages");
    expect(String(req.headers["x-api-key"] ?? req.headers.authorization)).toContain("sk-ant-test");
    expect(req.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(req.body).toMatchObject({ model: "claude-opus-5-5", stream: true, fallbacks: "default", output_config: { effort: "low" } });
    expect(req.body.thinking).toBeUndefined();
    const doc = req.body.messages[0].content[0];
    expect(doc).toMatchObject({ type: "document", title: "Home network", citations: { enabled: true }, source: { type: "text", media_type: "text/plain" } });
    expect(doc.source.data).toContain("sticker under the router");
    expect(req.body.messages[0].content.at(-1)).toEqual({ type: "text", text: "Where's the wifi password?" });
    // Notes that didn't match stay home.
    expect(JSON.stringify(req.body)).not.toContain("Oat milk");
  });

  it("keeps the conversation for follow-ups", async () => {
    await seed();
    fake = await fakeSse(claudeEvents());
    await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "k", url: fake.url } });
    await t.call("POST", "/api/ask", {
      token: tok,
      body: { question: "and the guest one?", history: [{ role: "user", content: "wifi password?" }, { role: "assistant", content: "On the sticker." }] },
    });
    const msgs = fake.calls[0]!.body.messages;
    expect(msgs.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
    // "and the guest one?" alone matches nothing useful; the earlier question finds the note.
    expect(JSON.stringify(msgs[2])).toContain("Guest network is called Racoon");
  });

  it("says so when the model declines", async () => {
    await seed();
    fake = await fakeSse(claudeEvents({ stop: "refusal" }));
    await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "k", url: fake.url } });
    const evs = parse((await t.call("POST", "/api/ask", { token: tok, body: { question: "wifi?" } })).body);
    expect(evs.at(-1)).toMatchObject({ type: "error", code: "refused" });
  });

  it("explains a bad key instead of failing silently", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "bad", url } });
    const evs = parse((await t.call("POST", "/api/ask", { token: tok, body: { question: "wifi?" } })).body);
    expect(evs.at(-1)).toMatchObject({ type: "error", code: "auth" });
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe("asking a local model (OpenAI-compatible)", () => {
  let fake: Awaited<ReturnType<typeof fakeSse>>;
  afterEach(() => fake?.close());

  it("turns [n] markers into citations, even when split across chunks", async () => {
    const { a } = await seed();
    const chunk = (content: string, finish: string | null = null) => `data: ${JSON.stringify({ model: "llama3.1", choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;
    fake = await fakeSse(() => [chunk("It's on the sticker "), chunk("[", null), chunk("1] and"), chunk(" [7] stays text."), chunk("", "stop"), "data: [DONE]\n\n"]);
    await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "openai", url: `${fake.url}/v1`, model: "llama3.1" } });
    const evs = parse((await t.call("POST", "/api/ask", { token: tok, body: { question: "wifi password" } })).body);
    expect(evs[0].sources[0].noteId).toBe(a.id);
    const flat = evs.filter((e) => e.type === "text" || e.type === "cite").map((e) => (e.type === "cite" ? `{${e.n}}` : e.text)).join("");
    expect(flat).toBe("It's on the sticker {1} and [7] stays text.");
    expect(evs.at(-1)).toMatchObject({ type: "done", stopReason: "stop", model: "llama3.1" });
    const req = fake.calls[0]!;
    expect(req.url).toBe("/v1/chat/completions");
    expect(req.headers.authorization).toBeUndefined();
    expect(req.body.messages[0].role).toBe("system");
    expect(req.body.messages.at(-1).content).toContain('<document n="1" title="Home network">');
  });
});
