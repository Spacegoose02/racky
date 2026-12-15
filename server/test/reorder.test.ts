import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const post = async (body: Record<string, unknown>) => (await t.call("POST", "/api/notes", { token: tok, body })).body;
const order = (nbId: string, body: Record<string, unknown>, token = tok) => t.call("PUT", `/api/notebooks/${nbId}/order`, { token, body });

describe("reordering pages", () => {
  it("puts sub-pages in the given order without touching updatedAt", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "IT Admin Toolbox" } })).body;
    const top = await post({ notebookId: nb.id, content: "# Toolbox" });
    const a = await post({ notebookId: nb.id, content: "# Active Directory", parentId: top.id });
    const b = await post({ notebookId: nb.id, content: "# Backups", parentId: top.id });
    const c = await post({ notebookId: nb.id, content: "# Certificates", parentId: top.id });
    const before = (await t.call("GET", `/api/notes/${b.id}`, { token: tok })).body;

    const r = await order(nb.id, { parentId: top.id, ids: [c.id, a.id, b.id] });
    expect(r.status).toBe(200);
    expect(r.body.pages.filter((p: any) => p.parentId === top.id).map((p: any) => p.title)).toEqual(["Certificates", "Active Directory", "Backups"]);
    const after = (await t.call("GET", `/api/notes/${b.id}`, { token: tok })).body;
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.version).toBe(before.version);

    // dropping a page into another parent moves it there, in place
    const r2 = await order(nb.id, { parentId: null, ids: [a.id, top.id] });
    expect(r2.body.pages.filter((p: any) => p.parentId === null).map((p: any) => p.title)).toEqual(["Active Directory", "Toolbox"]);
    expect(r2.body.pages.filter((p: any) => p.parentId === top.id).map((p: any) => p.title)).toEqual(["Certificates", "Backups"]);
  });

  it("refuses loops, other notebooks, duplicates and read-only people", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Guides" } })).body;
    const other = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Other" } })).body;
    const top = await post({ notebookId: nb.id, content: "# Top" });
    const kid = await post({ notebookId: nb.id, content: "# Kid", parentId: top.id });
    const elsewhere = await post({ notebookId: other.id, content: "# Elsewhere" });
    expect((await order(nb.id, { parentId: kid.id, ids: [top.id] })).status).toBe(400);
    expect((await order(nb.id, { parentId: null, ids: [elsewhere.id] })).status).toBe(400);
    expect((await order(nb.id, { parentId: null, ids: [top.id, top.id] })).status).toBe(400);

    const bob = t.tokenFor("bob");
    const users = (await t.call("GET", "/api/users", { token: tok })).body.users;
    const bobId = users.find((u: any) => u.username === "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: tok, body: { role: "viewer" } });
    expect((await order(nb.id, { parentId: null, ids: [top.id] }, bob)).status).toBe(403);
  });
});

// The page tree's drop logic lives in the web app; it is plain TypeScript, so it is tested here too.
import { placeDrop } from "../../web/src/pageOrder";

describe("dropping a page in the tree", () => {
  const pg = (id: string, parentId: string | null = null) => ({ id, title: id, slug: id, kind: "note", pinned: false, parentId, position: null, updatedAt: "" });
  const pages = [pg("top"), pg("a", "top"), pg("b", "top"), pg("c", "top"), pg("other")];
  it("places before, after and inside", () => {
    expect(placeDrop(pages, "c", "a", "before")).toEqual({ parentId: "top", ids: ["c", "a", "b"] });
    expect(placeDrop(pages, "a", "c", "after")).toEqual({ parentId: "top", ids: ["b", "c", "a"] });
    expect(placeDrop(pages, "other", "top", "inside")).toEqual({ parentId: "top", ids: ["a", "b", "c", "other"] });
    expect(placeDrop(pages, "b", "other", "after")).toEqual({ parentId: null, ids: ["top", "other", "b"] });
  });
  it("won't drop a page into itself or its own sub-pages", () => {
    expect(placeDrop(pages, "top", "a", "inside")).toBeNull();
    expect(placeDrop(pages, "top", "top", "before")).toBeNull();
  });
});
