import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { extractMentions } from "../src/services/comments.js";

let t: ReturnType<typeof setup>;
let alice: string, bob: string, carol: string;
let bobId: string;
beforeEach(async () => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
  carol = t.tokenFor("carol");
  bobId = (await t.call("GET", "/api/me", { token: bob })).body.user.id;
});
afterEach(() => t.cleanup());

const inbox = async (tok: string) => (await t.call("GET", "/api/notifications", { token: tok })).body;

describe("comments and mentions", () => {
  it("finds @mentions outside code and emails", () => {
    expect(extractMentions("hi @Bob and @carol. mail me@example.com `@nope` @dave_")).toEqual(["bob", "carol", "dave"]);
  });

  it("lets commenters comment, reply and resolve, and notifies the right people", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Guides" } })).body;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "commenter" } });
    const note = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content: "# Setup\n\nStep one." } })).body;

    // bob (a commenter) comments: alice, the author, hears about it
    const c1 = await t.call("POST", `/api/notes/${note.id}/comments`, { token: bob, body: { body: "Step one is unclear", quote: "Step one." } });
    expect(c1.status).toBe(201);
    expect(c1.body.author.username).toBe("bob");
    let a = await inbox(alice);
    expect(a.unread).toBe(1);
    expect(a.notifications[0]).toMatchObject({ kind: "comment", noteTitle: "Setup", actor: { username: "bob" } });

    // carol can't see the note, so can't comment, and a mention of her does nothing
    expect((await t.call("POST", `/api/notes/${note.id}/comments`, { token: carol, body: { body: "hi" } })).status).toBe(404);
    const reply = (await t.call("POST", `/api/notes/${note.id}/comments`, { token: alice, body: { body: "Fixed, thanks @bob (cc @carol)", parentId: c1.body.id } })).body;
    expect(reply.parentId).toBe(c1.body.id);
    expect((await inbox(carol)).notifications).toEqual([]);
    const b = await inbox(bob);
    expect(b.notifications.map((n: any) => n.kind)).toEqual(["mention"]); // one notice, not mention + reply

    // replies to replies stay one level deep
    const deep = (await t.call("POST", `/api/notes/${note.id}/comments`, { token: bob, body: { body: "great", parentId: reply.id } })).body;
    expect(deep.parentId).toBe(c1.body.id);

    // resolve: bob wrote the thread, so he can; carol can't even see it
    expect((await t.call("PATCH", `/api/comments/${c1.body.id}`, { token: bob, body: { resolved: true } })).body.resolvedAt).toBeTruthy();
    const list = (await t.call("GET", `/api/notes/${note.id}/comments`, { token: alice })).body.comments;
    expect(list).toHaveLength(3);
    expect(list[0].resolvedBy.username).toBe("bob");
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: alice })).body.openComments).toBe(0);

    // edit only your own; alice (owner) may delete bob's; bob may not delete alice's
    expect((await t.call("PATCH", `/api/comments/${reply.id}`, { token: bob, body: { body: "hacked" } })).status).toBe(403);
    expect((await t.call("DELETE", `/api/comments/${reply.id}`, { token: bob })).status).toBe(403);
    expect((await t.call("DELETE", `/api/comments/${deep.id}`, { token: alice })).status).toBe(204);

    // read-only tokens can't comment
    const ro = t.tokenFor("bob", "read");
    expect((await t.call("POST", `/api/notes/${note.id}/comments`, { token: ro, body: { body: "x" } })).status).toBe(403);

    // mark read
    a = await inbox(alice);
    expect(a.unread).toBeGreaterThan(0);
    expect((await t.call("POST", "/api/notifications/read", { token: alice, body: { all: true } })).body.unread).toBe(0);
    expect((await t.call("GET", "/api/notifications/count", { token: alice })).body.unread).toBe(0);
  });

  it("notifies people newly @mentioned in a note they can read", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Team" } })).body;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    const note = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content: "# Plan\n\n@bob please check" } })).body;
    expect((await inbox(bob)).notifications.map((n: any) => [n.kind, n.excerpt])).toEqual([["mention", "@bob please check"]]);
    // saving again with the same mention doesn't repeat it; a new one for carol (no access) is ignored
    await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: "# Plan\n\n@bob please check\n\n@carol too" } });
    expect((await inbox(bob)).notifications).toHaveLength(1);
    expect((await inbox(carol)).notifications).toHaveLength(0);
    // a deleted note's notices disappear
    await t.call("DELETE", `/api/notes/${note.id}`, { token: alice });
    expect((await inbox(bob)).unread).toBe(0);
  });
});

describe("reserved notebook addresses", () => {
  it("gives a notebook called Inbox another address, but refuses the slug itself", async () => {
    const r = await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Inbox" } });
    expect(r.status).toBe(201);
    expect(r.body.slug).toBe("inbox-notes");
    expect((await t.call("POST", "/api/notebooks", { token: alice, body: { title: "x", slug: "today" } })).status).toBe(400);
  });
});
