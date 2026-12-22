import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { setup } from "./helpers.js";
import { attachLive, liveRoomCount, liveTiming } from "../src/services/live.js";
import { appendNote } from "../src/services/notes.js";
import { upsertUser } from "../src/services/users.js";

let t: ReturnType<typeof setup>;
let server: Server;
let live: ReturnType<typeof attachLive>;
let base: string;
let alice: string, bob: string;
const providers: WebsocketProvider[] = [];

beforeEach(async () => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
  liveTiming.idleMs = 50;
  liveTiming.maxMs = 300;
  server = createAdaptorServer({ fetch: t.app.fetch }) as Server;
  live = attachLive(t.ctx, server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  for (const p of providers.splice(0)) p.destroy();
  live.close();
  await new Promise<void>((r) => server.close(() => r()));
  t.cleanup();
});

const wait = async (f: () => boolean | Promise<boolean>, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error("timed out");
};

async function note(content = "# Plan\nfirst line") {
  const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Shared" } })).body;
  const n = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content } })).body;
  return { nb, n };
}

/** An editor: a Yjs document connected the way the web app does it. */
async function open(token: string, noteId: string, doc = new Y.Doc()) {
  const r = await t.call("POST", `/api/notes/${noteId}/live`, { token });
  expect(r.status).toBe(200);
  const p = new WebsocketProvider(base + "/api/live", noteId, doc, {
    params: { ticket: r.body.ticket }, WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket, disableBc: true,
  });
  providers.push(p);
  await wait(() => p.synced);
  return { doc, text: doc.getText("content"), p, canWrite: r.body.canWrite as boolean };
}

const content = async (id: string) => (await t.call("GET", `/api/notes/${id}`, { token: alice })).body.content as string;

describe("live editing", () => {
  it("lets two people type at once, keeps both, and saves into the note", async () => {
    const { n } = await note();
    const a = await open(alice, n.id);
    const b = await open(alice, n.id);
    expect(a.text.toString()).toBe("# Plan\nfirst line");
    expect(a.canWrite).toBe(true);
    // Both type at the same moment, in different places.
    a.text.insert(0, "Hi! ");
    b.text.insert(b.text.length, "\nsecond line");
    const want = "Hi! # Plan\nfirst line\nsecond line";
    await wait(() => a.text.toString() === want && b.text.toString() === want);
    await wait(async () => (await content(n.id)) === want);
    const hist = (await t.call("GET", `/api/notes/${n.id}/history`, { token: alice })).body.revisions;
    expect(hist[0]).toMatchObject({ source: "live", conflict: false });
  });

  it("shows changes to viewers but ignores their edits", async () => {
    const { nb, n } = await note();
    const bobId = upsertUser(t.ctx, "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });
    const a = await open(alice, n.id);
    const v = await open(bob, n.id);
    expect(v.canWrite).toBe(false);
    v.text.insert(0, "vandal ");
    a.text.insert(a.text.length, "!");
    await wait(() => v.text.toString().endsWith("first line!"));
    await new Promise((r) => setTimeout(r, 200));
    expect(a.text.toString()).toBe("# Plan\nfirst line!");
    await wait(async () => (await content(n.id)) === "# Plan\nfirst line!");
  });

  it("brings edits made through the API into open editors", async () => {
    const { n } = await note();
    const a = await open(alice, n.id);
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "# Plan\nfirst line\nfrom a script" } });
    await wait(() => a.text.toString() === "# Plan\nfirst line\nfrom a script");
  });

  it("keeps text that isn't saved yet when something else writes to the note", async () => {
    const { n } = await note();
    liveTiming.idleMs = liveTiming.maxMs = 60_000; // nothing below is saved by the timer
    const actor = { user: upsertUser(t.ctx, "alice"), scope: "write", via: "token" } as const;
    const a = await open(alice, n.id);
    const b = await open(alice, n.id);
    const type = async (s: string) => { a.text.insert(a.text.length, s); await wait(() => b.text.toString() === a.text.toString()); };

    // Adding to the end keeps what was just typed, in the note and in the editor.
    await type("\ntyped one");
    appendNote(t.ctx, actor, n.id, "from an agent", "mcp");
    const want = "# Plan\nfirst line\ntyped one\n\nfrom an agent";
    expect(await content(n.id)).toBe(want);
    await wait(() => a.text.toString() === want);

    // Changing a property keeps it too.
    await type("\ntyped two");
    expect((await t.call("PATCH", `/api/notes/${n.id}/props`, { token: alice, body: { set: { status: "done" } } })).status).toBe(200);
    expect(await content(n.id)).toContain("typed two");

    // Replacing the whole text wins, as everywhere in Racky, but what was typed is in history.
    await wait(() => a.text.toString().includes("status: done"));
    await type("\ntyped three");
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "replaced" } });
    await wait(() => a.text.toString() === "replaced");
    const revs = (await t.call("GET", `/api/notes/${n.id}/history`, { token: alice })).body.revisions;
    const old = await t.call("GET", `/api/notes/${n.id}/history/${revs[1].version}`, { token: alice });
    expect(old.body).toMatchObject({ source: "live" });
    expect(old.body.content).toContain("typed three");
  });

  it("merges an editor that reconnects after everyone left, without doubling the text", async () => {
    const { n } = await note();
    const a = await open(alice, n.id);
    a.text.insert(a.text.length, " edited");
    await wait(async () => (await content(n.id)) === "# Plan\nfirst line edited");
    a.p.disconnect();
    await wait(() => liveRoomCount() === 0);
    // Someone changes the note while nobody has it open.
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "# Plan!\nfirst line edited" } });
    // The same editor comes back with its old document, plus a brand-new editor.
    a.p.connect();
    await wait(() => a.p.synced);
    const b = await open(alice, n.id);
    await wait(() => a.text.toString() === "# Plan!\nfirst line edited" && b.text.toString() === a.text.toString());
  });

  it("refuses a missing or wrong ticket, and people without access", async () => {
    const { n } = await note();
    const status = (url: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(url);
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        ws.on("open", () => { ws.close(); resolve(101); });
        ws.on("error", () => resolve(-1));
      });
    expect(await status(`${base}/api/live/${n.id}`)).toBe(401);
    expect(await status(`${base}/api/live/${n.id}?ticket=nope`)).toBe(401);
    expect((await t.call("POST", `/api/notes/${n.id}/live`, { token: bob })).status).toBe(404);
    const ok = (await t.call("POST", `/api/notes/${n.id}/live`, { token: alice })).body.ticket;
    expect(await status(`${base}/api/live/someothernote?ticket=${ok}`)).toBe(401);
    expect(await status(`${base}/api/live/${n.id}?ticket=${ok}`)).toBe(101);
  });
});

describe("live editing access changes", () => {
  it("drops a member's connection when they are removed, and ignores viewers' presence", async () => {
    const { nb, n } = await note();
    const bobId = (await t.call("GET", "/api/me", { token: bob })).body.user.id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });
    const a = await open(alice, n.id);
    const b = await open(bob, n.id);
    expect(b.canWrite).toBe(false);
    // A viewer's awareness (cursor, name) isn't passed on to others.
    b.p.awareness.setLocalStateField("user", { name: "bob" });
    a.p.awareness.setLocalStateField("user", { name: "alice" });
    await wait(() => b.p.awareness.getStates().size >= 2);
    await new Promise((r) => setTimeout(r, 100));
    expect([...a.p.awareness.getStates().values()].some((s) => s.user?.name === "bob")).toBe(false);

    let closed = false;
    b.p.on("connection-close", () => { closed = true; });
    await t.call("DELETE", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice });
    await wait(() => closed);
    // Reconnecting with the old ticket fails: access is checked again.
    await new Promise((r) => setTimeout(r, 300));
    expect(b.p.synced).toBe(false);
  });
});
