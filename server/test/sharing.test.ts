import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let alice: string, bob: string, carol: string;
let bobId: string, carolId: string;
beforeEach(async () => {
  t = setup();
  alice = t.tokenFor("alice"); bob = t.tokenFor("bob"); carol = t.tokenFor("carol");
  const users = (await t.call("GET", "/api/users", { token: alice })).body.users;
  bobId = users.find((u: any) => u.username === "bob").id;
  carolId = users.find((u: any) => u.username === "carol").id;
});
afterEach(() => t.cleanup());

async function nbWithNote(title = "Family", content = "# Groceries\nmilk #home") {
  const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title } })).body;
  const note = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content } })).body;
  return { nb, note };
}

describe("sharing notebooks", () => {
  it("gives viewers read access and editors write access", async () => {
    const { nb, note } = await nbWithNote();
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: bob })).status).toBe(404);
    const r = await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });
    expect(r.body.members).toEqual([expect.objectContaining({ username: "bob", role: "viewer" })]);
    expect((await t.call("GET", `/api/notebooks/${nb.id}`, { token: alice })).body.visibility).toBe("shared");
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: bob })).body.access).toBe("viewer");
    expect((await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "x" } })).status).toBe(403);
    expect((await t.call("GET", "/api/notebooks", { token: bob })).body.notebooks.map((n: any) => [n.title, n.role])).toEqual([["Family", "viewer"]]);
    expect((await t.call("GET", "/api/search?q=milk", { token: bob })).body.results).toHaveLength(1);

    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    expect((await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "# Groceries\nmilk, eggs" } })).status).toBe(200);
    expect((await t.call("POST", "/api/notes", { token: bob, body: { notebookId: nb.id, content: "bob's note" } })).status).toBe(201);
    // members can't manage members
    expect((await t.call("PUT", `/api/notebooks/${nb.id}/members/${carolId}`, { token: bob, body: { role: "viewer" } })).status).toBe(403);
  });

  it("shows up in the new member's sync and drops out after removal", async () => {
    const { nb, note } = await nbWithNote();
    const first = (await t.call("GET", "/api/sync?since=0", { token: bob })).body;
    expect(first.notes).toHaveLength(0);
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    const second = (await t.call("GET", `/api/sync?since=${first.cursor}`, { token: bob })).body;
    expect(second.notes.map((n: any) => n.id)).toEqual([note.id]);
    expect(second.access.notebooks).toContain(nb.id);
    // a member can leave
    expect((await t.call("DELETE", `/api/notebooks/${nb.id}/members/${bobId}`, { token: bob })).status).toBe(204);
    const third = (await t.call("GET", `/api/sync?since=${second.cursor}`, { token: bob })).body;
    expect(third.access.notebooks).not.toContain(nb.id);
    expect((await t.call("GET", `/api/notebooks/${nb.id}`, { token: alice })).body.visibility).toBe("private");
  });
});

describe("sharing single notes", () => {
  it("shares one note without the notebook", async () => {
    const { nb, note } = await nbWithNote("Private");
    await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content: "secret" } });
    const r = await t.call("PUT", `/api/notes/${note.id}/shares/${carolId}`, { token: alice, body: { role: "viewer" } });
    expect(r.body.shares).toEqual([expect.objectContaining({ username: "carol", role: "viewer" })]);
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: carol })).body).toMatchObject({ title: "Groceries", access: "viewer" });
    expect((await t.call("GET", `/api/notebooks/${nb.id}`, { token: carol })).status).toBe(404);
    const shared = (await t.call("GET", "/api/notes?shared=1", { token: carol })).body.notes;
    expect(shared.map((n: any) => n.title)).toEqual(["Groceries"]);
    expect((await t.call("GET", "/api/notes", { token: carol })).body.notes).toHaveLength(1); // not "secret"
    expect((await t.call("PATCH", `/api/notes/${note.id}`, { token: carol, body: { content: "x" } })).status).toBe(403);
    await t.call("PUT", `/api/notes/${note.id}/shares/${carolId}`, { token: alice, body: { role: "editor" } });
    expect((await t.call("PATCH", `/api/notes/${note.id}`, { token: carol, body: { content: "# Groceries\nall gone" } })).status).toBe(200);
    // carol can't re-share alice's note, but can drop it
    expect((await t.call("PUT", `/api/notes/${note.id}/shares/${bobId}`, { token: carol, body: { role: "viewer" } })).status).toBe(403);
    expect((await t.call("DELETE", `/api/notes/${note.id}/shares/${carolId}`, { token: carol })).status).toBe(204);
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: carol })).status).toBe(404);
  });
  it("syncs directly shared notes", async () => {
    const { note } = await nbWithNote();
    await t.call("PUT", `/api/notes/${note.id}/shares/${carolId}`, { token: alice, body: { role: "viewer" } });
    const s = (await t.call("GET", "/api/sync?since=0", { token: carol })).body;
    expect(s.notes.map((n: any) => n.id)).toEqual([note.id]);
    expect(s.access.sharedNotes).toEqual([note.id]);
  });
});
