import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { setFrontMatter, noteProps } from "../src/services/database.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

describe("front matter", () => {
  it("adds, changes and removes keys, keeping the rest as written", () => {
    expect(setFrontMatter("# Plan\nbody", { status: "Doing" })).toBe("---\nstatus: Doing\n---\n\n# Plan\nbody");
    const md = "---\n# keep me\nstatus: Todo\ntags:\n  - a\n  - b\ndue: 2026-12-01\n---\n# Plan\n";
    const out = setFrontMatter(md, { status: "Done", owner: "@bob", due: null, labels: ["x", "y z"] });
    expect(out).toBe("---\n# keep me\nstatus: Done\ntags:\n  - a\n  - b\nowner: \"@bob\"\nlabels: [x, y z]\n---\n# Plan\n");
    expect(noteProps(out)).toEqual({ status: "Done", owner: "@bob", labels: ["x", "y z"] });
    expect(setFrontMatter("---\nstatus: Done\n---\n# Plan", { status: null })).toBe("# Plan");
    expect(setFrontMatter("x", { note: "a: b" })).toContain('note: "a: b"');
  });
});

describe("database views", () => {
  it("reads properties from front matter, guesses types, and edits them", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Projects" } })).body;
    const mk = (content: string) => t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content } }).then((r) => r.body);
    const a = await mk("---\nstatus: Todo\ndue: 2026-12-01\nestimate: 3\n---\n# Website");
    await mk("---\nstatus: Doing\ndue: 2026-12-05\nestimate: 5\ndone: false\n---\n# Backups");
    await mk("# No props");
    await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "a memo", kind: "memo" } });
    expect(a.title).toBe("Website"); // front matter is not the title

    let db = (await t.call("GET", `/api/notebooks/${nb.id}/database`, { token: tok })).body;
    expect(db.rows).toHaveLength(3);
    const types = Object.fromEntries(db.props.map((p: any) => [p.key, p.type]));
    expect(types).toEqual({ status: "select", due: "date", estimate: "number", done: "checkbox" });
    expect(db.props.find((p: any) => p.key === "status").options).toEqual(["Doing", "Todo"]);

    // declare the schema: select choices in a set order
    const put = await t.call("PUT", `/api/notebooks/${nb.id}/props`, {
      token: tok, body: { props: [{ key: "status", type: "select", options: ["Todo", "Doing", "Done"] }, { key: "due", type: "date" }] },
    });
    expect(put.status).toBe(200);
    expect((await t.call("PUT", `/api/notebooks/${nb.id}/props`, { token: tok, body: { props: [{ key: "tags", type: "text" }] } })).status).toBe(400);
    db = (await t.call("GET", `/api/notebooks/${nb.id}/database`, { token: tok })).body;
    expect(db.props.map((p: any) => [p.key, !!p.guessed])).toEqual([["status", false], ["due", false], ["estimate", true], ["done", true]]);

    // set a property: rewrites the front matter as a normal edit
    const r = await t.call("PATCH", `/api/notes/${a.id}/props`, { token: tok, body: { set: { status: "Done", due: null } } });
    expect(r.status).toBe(200);
    expect(r.body.note.content).toBe("---\nstatus: Done\nestimate: 3\n---\n# Website");
    expect(r.body.note.version).toBe(2);
    expect(r.body.props).toEqual({ status: "Done", estimate: "3" });
    expect((await t.call("PATCH", `/api/notes/${a.id}/props`, { token: tok, body: { set: { id: "x" } } })).status).toBe(400);

    // search by property
    const s = async (q: string) => (await t.call("GET", `/api/search?q=${encodeURIComponent(q)}`, { token: tok })).body.results.map((n: any) => n.title).sort();
    expect(await s("status=done")).toEqual(["Website"]);
    expect(await s("-status=done notebook:projects")).toEqual(["Backups", "No props", "a memo"]);
    expect(await s("due=")).toEqual(["Backups"]);
  });

  it("saves views per notebook; readers can't change them", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Tasks" } })).body;
    const v = await t.call("POST", `/api/notebooks/${nb.id}/views`, { token: tok, body: { name: "Board", layout: "board", config: { groupBy: "status" } } });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ name: "Board", layout: "board", config: { groupBy: "status" } });
    expect((await t.call("POST", `/api/notebooks/${nb.id}/views`, { token: tok, body: { name: "x", layout: "gantt" } })).status).toBe(400);
    const up = await t.call("PATCH", `/api/views/${v.body.id}`, { token: tok, body: { name: "Kanban", config: { groupBy: "owner" } } });
    expect(up.body).toMatchObject({ name: "Kanban", layout: "board", config: { groupBy: "owner" } });
    const bob = t.tokenFor("bob");
    expect((await t.call("PATCH", `/api/views/${v.body.id}`, { token: bob, body: { name: "mine" } })).status).toBe(404);
    expect((await t.call("GET", `/api/notebooks/${nb.id}/database`, { token: tok })).body.views).toHaveLength(1);
    expect((await t.call("DELETE", `/api/views/${v.body.id}`, { token: tok })).status).toBe(204);
  });
});
