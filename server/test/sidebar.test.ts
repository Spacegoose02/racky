import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { upsertUser } from "../src/services/users.js";

let t: ReturnType<typeof setup>;
let alice: string;
let bob: string;
let bobId: string;
beforeEach(() => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
  bobId = upsertUser(t.ctx, "bob").id;
});
afterEach(() => t.cleanup());

const mk = async (title: string) => (await t.call("POST", "/api/notebooks", { token: alice, body: { title } })).body;
const list = async (token: string) => (await t.call("GET", "/api/notebooks", { token })).body.notebooks as any[];
const place = async (token: string, id: string) => (await list(token)).find((n) => n.id === id);

describe("sidebar sections", () => {
  it("puts repo docs under Guides and everything else under Notebooks", async () => {
    const notes = await mk("Notes");
    const docs = await mk("Wavelength");
    await t.call("POST", "/api/sources", { token: alice, body: { url: "https://github.com/goose/wavelength", notebookId: docs.id } });
    expect(await place(alice, notes.id)).toMatchObject({ section: "notebooks", sidebarPinned: false });
    expect(await place(alice, docs.id)).toMatchObject({ section: "guides", sidebarPinned: false });
  });

  it("moves and pins per person, and null goes back to automatic", async () => {
    const nb = await mk("Family");
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });

    const r = await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: bob, body: { section: "guides", pinned: true } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ section: "guides", sidebarPinned: true });
    expect(await place(bob, nb.id)).toMatchObject({ section: "guides", sidebarPinned: true });
    // Alice's sidebar is untouched
    expect(await place(alice, nb.id)).toMatchObject({ section: "notebooks", sidebarPinned: false });

    // pinning alone keeps the section
    await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: bob, body: { pinned: false } });
    expect(await place(bob, nb.id)).toMatchObject({ section: "guides", sidebarPinned: false });
    await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: bob, body: { section: null } });
    expect(await place(bob, nb.id)).toMatchObject({ section: "notebooks", sidebarPinned: false });
    expect(t.ctx.db.prepare("SELECT COUNT(*) AS n FROM notebook_sidebar").get()).toEqual({ n: 0 });
  });

  it("needs read access and a write token, and reaches the apps through sync", async () => {
    const nb = await mk("Private");
    expect((await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: bob, body: { pinned: true } })).status).toBe(404);
    const ro = t.tokenFor("alice", "read");
    expect((await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: ro, body: { pinned: true } })).status).toBe(403);
    expect((await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: alice, body: { section: "other" } })).status).toBe(400);

    const before = (await t.call("GET", "/api/sync?since=0", { token: alice })).body.cursor;
    await t.call("PUT", `/api/notebooks/${nb.id}/sidebar`, { token: alice, body: { section: "guides", pinned: true } });
    const s = (await t.call("GET", `/api/sync?since=${before}`, { token: alice })).body;
    expect(s.notebooks).toEqual([expect.objectContaining({ id: nb.id, section: "guides", sidebarPinned: true })]);
  });
});
