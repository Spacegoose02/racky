import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers.js";
import { indexFiles } from "../src/services/fileText.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const note = async (id: string) => (await t.call("GET", `/api/notes/${id}`, { token: tok })).body;

describe("web clipper", () => {
  const page = `<!doctype html><html><head><title>Ignored tab title</title><meta property="og:title" content="How raccoons wash food"></head>
  <body><nav><a href="/">Home</a> | <a href="/blog">Blog</a></nav><header>Site header</header>
  <article><h1>How raccoons wash food</h1><p>Raccoons <strong>dunk</strong> their food in water. ${"They feel it with their paws. ".repeat(10)}</p>
  <img src="/img/coon.jpg" alt="A raccoon"><pre><code class="language-js">wash(food)</code></pre>
  <ul><li>First <a href="/more">read more</a></li><li>Second</li></ul></article>
  <footer>© someone</footer><script>alert(1)</script></body></html>`;

  it("clips the readable part of a page into the Inbox with its source", async () => {
    const r = await t.call("POST", "/api/clip", { token: tok, body: { url: "https://example.com/blog/coons", html: page, tags: ["animals", "read later"] } });
    expect(r.status).toBe(201);
    const n = await note(r.body.id);
    expect(n.title).toBe("How raccoons wash food");
    expect(n.content).toContain('source: "https://example.com/blog/coons"');
    expect(n.content).toContain("Raccoons **dunk** their food");
    expect(n.content).toContain("![A raccoon](https://example.com/img/coon.jpg)");
    expect(n.content).toContain("```js\nwash(food)\n```");
    expect(n.content).toContain("[read more](https://example.com/more)");
    expect(n.content).not.toMatch(/Site header|Blog\]|alert|© someone/);
    expect(n.content.match(/How raccoons wash food/g)).toHaveLength(1); // heading not repeated
    expect(n.tags).toEqual(expect.arrayContaining(["animals", "read-later"]));
    const nbs = (await t.call("GET", "/api/notebooks", { token: tok })).body.notebooks ?? (await t.call("GET", "/api/notebooks", { token: tok })).body;
    const inbox = nbs.find((x: any) => x.id === n.notebookId);
    expect(inbox.title).toBe("Inbox");
    // Second clip goes to the same Inbox.
    const r2 = await t.call("POST", "/api/clip", { token: tok, body: { url: "https://example.com/x", mode: "bookmark", title: "Later" } });
    const b = await note(r2.body.id);
    expect(b.notebookId).toBe(n.notebookId);
    expect(b.kind).toBe("memo");
    expect(b.content).toContain("<https://example.com/x>");
  });

  it("quotes a selection, takes a chosen notebook and refuses read-only tokens", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Research" } })).body;
    const r = await t.call("POST", "/api/clip", {
      token: tok,
      body: { url: "https://ex.org/a", title: "A quote", mode: "selection", text: "line one\nline two", comment: "Worth keeping", notebookId: nb.id },
    });
    const n = await note(r.body.id);
    expect(n.notebookId).toBe(nb.id);
    expect(n.content).toContain("# A quote\n\nWorth keeping");
    expect(n.content).toContain("> line one\n> line two");
    const ro = t.tokenFor("alice", "read");
    expect((await t.call("POST", "/api/clip", { token: ro, body: { url: "https://ex.org/b" } })).status).toBe(403);
    expect((await t.call("POST", "/api/clip", { token: tok, body: { url: "javascript:alert(1)" } })).status).toBe(400);
  });

  it("uses the capture notebook chosen in settings", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Clips" } })).body;
    expect((await t.call("PUT", "/api/capture/prefs", { token: tok, body: { notebookId: nb.id } })).body.notebookId).toBe(nb.id);
    const r = await t.call("POST", "/api/clip", { token: tok, body: { url: "https://ex.org/c", mode: "bookmark" } });
    expect((await note(r.body.id)).notebookId).toBe(nb.id);
  });
});

const mime = (opts: { from?: string; subject?: string } = {}) =>
  [
    `From: ${opts.from ?? "Alice <alice@example.com>"}`,
    "To: notes@example.com",
    `Subject: ${opts.subject ?? "Router settings #homelab"}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    'Content-Type: multipart/related; boundary="b2"',
    "",
    "--b2",
    "Content-Type: text/html; charset=utf-8",
    "",
    '<p>The <b>admin</b> page is at 192.168.1.1</p><img src="cid:pic1" alt="screenshot">',
    "--b2",
    "Content-Type: image/png",
    "Content-ID: <pic1>",
    "Content-Transfer-Encoding: base64",
    "Content-Disposition: inline; filename=shot.png",
    "",
    Buffer.from("fakepng").toString("base64"),
    "--b2--",
    "--b1",
    "Content-Type: text/plain; name=notes.txt",
    "Content-Disposition: attachment; filename=notes.txt",
    "",
    "WAN is DHCP",
    "--b1--",
    "",
  ].join("\r\n");

describe("email to note", () => {
  async function address(body: Record<string, unknown> = {}) {
    const r = await t.call("POST", "/api/capture/email", { token: tok, body });
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^rkm_/);
    return r.body;
  }

  it("turns a raw MIME email into a note with its pictures and files", async () => {
    const h = await address();
    const r = await t.call("POST", h.path, { raw: mime(), headers: { "content-type": "message/rfc822" } });
    expect(r.status).toBe(201);
    const n = await note(r.body.id);
    expect(n.title).toBe("Router settings #homelab");
    expect(n.content).toContain('from: "Alice <alice@example.com>"');
    expect(n.content).toContain("The **admin** page is at 192.168.1.1");
    expect(n.content).toMatch(/!\[screenshot\]\(\/api\/attachments\/[0-9a-f]{24}\)/);
    expect(n.content).toMatch(/\*\*Attachments\*\*\n\n- \[notes\.txt\]\(\/api\/attachments\/[0-9a-f]{24}\)/);
    const got = (await t.call("GET", `/api/notes/${n.id}/attachments`, { token: tok })).body;
    const files = Array.isArray(got) ? got : got.attachments;
    expect(files.map((f: any) => f.filename).sort()).toEqual(["notes.txt", "shot.png"]);
    const overview = (await t.call("GET", "/api/capture", { token: tok })).body;
    expect(overview.hooks[0]).toMatchObject({ kind: "email", uses: 1 });
    expect(JSON.stringify(overview)).not.toContain(h.token);
  });

  it("reads Postmark JSON and Mailgun forms, and files [notebook] subjects", async () => {
    const h = await address();
    await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Receipts", slug: "receipts" } });
    const pm = await t.call("POST", h.path, {
      body: { From: "alice@example.com", Subject: "[receipts] Lunch", TextBody: "12.50 at the cafe", Attachments: [{ Name: "r.txt", Content: Buffer.from("receipt").toString("base64"), ContentType: "text/plain" }] },
    });
    expect(pm.status).toBe(201);
    const n = await note(pm.body.id);
    expect(n.title).toBe("Lunch");
    expect(n.content).toContain("12.50 at the cafe");
    const nb = (await t.call("GET", `/api/notebooks/receipts`, { token: tok })).body;
    expect(n.notebookId).toBe(nb.id ?? nb.notebook?.id);

    const form = new FormData();
    form.set("sender", "alice@example.com");
    form.set("subject", "From Mailgun");
    form.set("body-plain", "plain body");
    form.set("attachment-1", new Blob(["hello"], { type: "text/plain" }), "hello.txt");
    const mg = await t.app.request(h.path, { method: "POST", body: form });
    expect(mg.status).toBe(201);
    const m = await note(((await mg.json()) as any).id);
    expect(m.content).toContain("plain body");
    expect(m.content).toContain("[hello.txt](/api/attachments/");
  });

  it("refuses unknown senders, old secrets and deleted addresses", async () => {
    const h = await address({ allowedSenders: ["alice@example.com", "@work.example"] });
    expect((await t.call("POST", h.path, { body: { from: "eve@evil.example", subject: "hi", text: "x" } })).status).toBe(403);
    expect((await t.call("POST", h.path, { body: { from: "Bob <bob@work.example>", subject: "ok", text: "x" } })).status).toBe(201);
    const overview = (await t.call("GET", "/api/capture", { token: tok })).body;
    expect(overview.hooks[0].lastError).toBeNull(); // cleared by the good one
    const rot = (await t.call("POST", `/api/capture/hooks/${h.id}/rotate`, { token: tok })).body;
    expect((await t.call("POST", h.path, { body: { from: "alice@example.com", text: "x" } })).status).toBe(404);
    expect((await t.call("POST", rot.path, { body: { from: "alice@example.com", text: "x" } })).status).toBe(201);
    const upd = await t.call("PATCH", `/api/capture/hooks/${h.id}`, { token: tok, body: { allowedSenders: [] } });
    expect(upd.body.config.allowedSenders).toEqual([]);
    const bob = t.tokenFor("bob");
    expect((await t.call("DELETE", `/api/capture/hooks/${h.id}`, { token: bob })).status).toBe(404);
    expect((await t.call("DELETE", `/api/capture/hooks/${h.id}`, { token: tok })).status).toBe(204);
    expect((await t.call("POST", rot.path, { body: { from: "alice@example.com", text: "x" } })).status).toBe(404);
  });
});

describe("voice notes", () => {
  let server: http.Server;
  let calls: { auth?: string; body: string }[];
  beforeEach(async () => {
    calls = [];
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        calls.push({ auth: req.headers.authorization, body });
        if (req.url !== "/v1/audio/transcriptions") { res.writeHead(404).end(); return; }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: " Buy oat milk and batteries. " }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it("transcribes a recording through the configured service, once, and makes it searchable", async () => {
    const admin = tok; // alice is the first user, so admin
    const up = await t.call("POST", "/api/attachments?filename=voice.webm", { token: tok, raw: "OggS-fake-audio", headers: { "content-type": "audio/webm" } });
    expect(up.status).toBe(201);
    expect((await t.call("POST", `/api/attachments/${up.body.id}/transcribe`, { token: tok })).status).toBe(409); // not set up yet
    expect((await t.call("PUT", "/api/admin/transcription", { token: t.tokenFor("bob"), body: { url: "http://x" } })).status).toBe(403);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const s = await t.call("PUT", "/api/admin/transcription", { token: admin, body: { url, key: "sk-test", model: "whisper-1" } });
    expect(s.body).toMatchObject({ enabled: true, hasKey: true, url });
    expect(JSON.stringify(s.body)).not.toContain("sk-test");
    const tr = await t.call("POST", `/api/attachments/${up.body.id}/transcribe`, { token: tok });
    expect(tr.status).toBe(200);
    expect(tr.body.text).toBe("Buy oat milk and batteries.");
    await indexFiles(t.ctx);
    const again = await t.call("POST", `/api/attachments/${up.body.id}/transcribe`, { token: tok });
    expect(again.body.text).toBe("Buy oat milk and batteries.");
    expect(calls.filter((c) => c.body.includes("OggS-fake-audio"))).toHaveLength(1);
    expect(calls[0]!.auth).toBe("Bearer sk-test");
    expect(calls[0]!.body).toContain('name="model"');

    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Voice" } })).body;
    const n = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: `# Voice note\n\n![voice.webm](/api/attachments/${up.body.id})` } })).body;
    const hits = (await t.call("GET", "/api/search?q=batteries", { token: tok })).body.results;
    expect(hits.map((h: any) => h.id)).toContain(n.id);
    expect((await t.call("GET", "/api/capture", { token: tok })).body.transcription).toBe(true);
  });

  it("refuses files that aren't audio", async () => {
    const up = await t.call("POST", "/api/attachments?filename=a.txt", { token: tok, raw: "hello", headers: { "content-type": "text/plain" } });
    expect((await t.call("POST", `/api/attachments/${up.body.id}/transcribe`, { token: tok })).status).toBe(400);
  });
});
