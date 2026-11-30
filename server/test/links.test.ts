import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { extractLinks } from "../src/services/links.js";

let t: ReturnType<typeof setup>;
let alice: string, bob: string;
beforeEach(() => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
});
afterEach(() => t.cleanup());

const post = async (token: string, notebookId: string, content: string) =>
  (await t.call("POST", "/api/notes", { token, body: { notebookId, content } })).body;

describe("extractLinks", () => {
  it("finds wiki titles and id links, ignoring code", () => {
    const r = extractLinks(
      "See [[Garden Plan]] and [[recipes/Pancakes|my pancakes]] and [[Garden plan#beds]].\n`[[Not this]]`\n```\n[[Nor this]]\n```\n[x](/n/0123456789abcdef01234567) [y](https://notes.sgiu.net/#/n/abcdefabcdefabcdefabcdef)",
    );
    expect(r.titles).toEqual(["Garden plan", "recipes/Pancakes"]);
    expect(r.ids).toEqual(["0123456789abcdef01234567", "abcdefabcdefabcdefabcdef"]);
  });
});

describe("knowledge base", () => {
  it("links notes by title, shows backlinks, and connects notes created later", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Home" } })).body;
    const garden = await post(alice, nb.id, "# Garden Plan\nTomatoes go in bed 2.");
    const hub = await post(alice, nb.id, "# Home hub\n- [[Garden plan]]\n- [[Compost]]");

    let links = (await t.call("GET", `/api/notes/${hub.id}/links`, { token: alice })).body;
    expect(links.outgoing.map((l: any) => [l.title, l.note?.id ?? null])).toEqual([["Compost", null], ["Garden plan", garden.id]]);
    expect((await t.call("GET", `/api/notes/${garden.id}/links`, { token: alice })).body.backlinks.map((n: any) => n.id)).toEqual([hub.id]);

    // the wanted note appears in the overview, then links up once it's written
    let kb = (await t.call("GET", "/api/kb", { token: alice })).body;
    expect(kb.wanted).toEqual([{ title: "Compost", count: 1 }]);
    expect(kb.mostLinked[0]).toMatchObject({ id: garden.id, links: 1 });
    expect(kb.notebooks.find((b: any) => b.id === nb.id).notes.map((n: any) => n.title)).toEqual(["Garden Plan", "Home hub"]);

    const compost = await post(alice, nb.id, "# Compost\nBrowns and greens. Back to [the hub](/n/" + hub.id + ")");
    links = (await t.call("GET", `/api/notes/${hub.id}/links`, { token: alice })).body;
    expect(links.outgoing.find((l: any) => l.title === "Compost").note.id).toBe(compost.id);
    expect(links.backlinks.map((n: any) => n.id)).toEqual([compost.id]);
    expect((await t.call("GET", "/api/kb", { token: alice })).body.wanted).toEqual([]);

    expect((await t.call("GET", "/api/resolve?title=garden-plan", { token: alice })).body.note.id).toBe(garden.id);
    expect((await t.call("GET", `/api/resolve?title=${encodeURIComponent(nb.slug + "/Compost")}`, { token: alice })).body.note.id).toBe(compost.id);

    // editing a link away removes the backlink
    await t.call("PATCH", `/api/notes/${hub.id}`, { token: alice, body: { content: "# Home hub\n- [[Compost]]" } });
    expect((await t.call("GET", `/api/notes/${garden.id}/links`, { token: alice })).body.backlinks).toEqual([]);
  });

  it("only shows links to notes the reader can see", async () => {
    const mine = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Private" } })).body;
    const secret = await post(alice, mine.id, "# Secret plan\nshh");
    const bobs = (await t.call("POST", "/api/notebooks", { token: bob, body: { title: "Bob" } })).body;
    const bobNote = await post(bob, bobs.id, "# Bob notes\nsee [[Secret plan]] and [x](/n/" + secret.id + ")");
    const links = (await t.call("GET", `/api/notes/${bobNote.id}/links`, { token: bob })).body;
    expect(links.outgoing).toEqual([{ title: "Secret plan", note: null }]);
    // alice doesn't see bob's private note as a backlink
    expect((await t.call("GET", `/api/notes/${secret.id}/links`, { token: alice })).body.backlinks).toEqual([]);
    expect((await t.call("GET", "/api/resolve?title=Secret%20plan", { token: bob })).body.note).toBeNull();
    expect((await t.call("GET", "/api/kb", { token: bob })).body.notebooks.map((b: any) => b.title)).toEqual(["Bob"]);
  });
});
