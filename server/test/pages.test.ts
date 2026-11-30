import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const post = async (body: Record<string, unknown>) => (await t.call("POST", "/api/notes", { token: tok, body })).body;

describe("nested pages", () => {
  it("nests pages, builds the tree and breadcrumbs, and refuses loops", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Guides" } })).body;
    const other = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Other" } })).body;
    const top = await post({ notebookId: nb.id, content: "# Setup" });
    const mid = await post({ notebookId: nb.id, content: "# Docker", parentId: top.id, position: 2 });
    const leaf = await post({ notebookId: nb.id, content: "# Compose file", parentId: mid.id });
    const first = await post({ notebookId: nb.id, content: "# Unraid", parentId: top.id, position: 1 });
    await post({ notebookId: nb.id, content: "a memo", kind: "memo" });
    expect(mid.parentId).toBe(top.id);

    const tree = (await t.call("GET", `/api/notebooks/${nb.id}/tree`, { token: tok })).body.pages;
    expect(tree.map((p: any) => [p.title, p.parentId])).toEqual([
      ["Unraid", top.id], ["Docker", top.id], ["Compose file", mid.id], ["Setup", null],
    ]);

    const got = (await t.call("GET", `/api/notes/${leaf.id}`, { token: tok })).body;
    expect(got.ancestors.map((a: any) => a.title)).toEqual(["Setup", "Docker"]);

    // loops and other notebooks are refused
    expect((await t.call("PATCH", `/api/notes/${top.id}`, { token: tok, body: { parentId: leaf.id } })).status).toBe(400);
    expect((await t.call("PATCH", `/api/notes/${top.id}`, { token: tok, body: { parentId: top.id } })).status).toBe(400);
    expect((await t.call("POST", "/api/notes", { token: tok, body: { notebookId: other.id, content: "x", parentId: top.id } })).status).toBe(400);

    // move a page up a level, then move its parent to another notebook: children stay behind at the top
    expect((await t.call("PATCH", `/api/notes/${leaf.id}`, { token: tok, body: { parentId: top.id } })).body.note.parentId).toBe(top.id);
    const moved = (await t.call("PATCH", `/api/notes/${top.id}`, { token: tok, body: { notebookId: other.id } })).body.note;
    expect(moved.parentId).toBeNull();
    const after = (await t.call("GET", `/api/notebooks/${nb.id}/tree`, { token: tok })).body.pages;
    expect(after.every((p: any) => p.parentId === null || p.parentId === mid.id)).toBe(true);
    expect((await t.call("GET", `/api/notes/${first.id}`, { token: tok })).body.parentId).toBeNull();

    // deleting a parent shows its children at the top level
    await t.call("DELETE", `/api/notes/${mid.id}`, { token: tok });
    expect((await t.call("GET", `/api/notebooks/${nb.id}/tree`, { token: tok })).body.pages.every((p: any) => p.parentId === null)).toBe(true);
  });
});
