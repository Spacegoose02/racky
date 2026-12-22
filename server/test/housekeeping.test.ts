import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { purgeTrash, thinHistory } from "../src/services/housekeeping.js";
import { upsertUser } from "../src/services/users.js";

let t: ReturnType<typeof setup>;
let alice: string;
let bob: string;
beforeEach(() => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
});
afterEach(() => t.cleanup());

const web = { "x-racky-source": "web" };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
async function nbWithNote(content = "# Plan\nfirst") {
  const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Shared" } })).body;
  const note = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content } })).body;
  return { nb, note };
}
const history = async (id: string, token = alice) => (await t.call("GET", `/api/notes/${id}/history`, { token })).body.revisions as { version: number; conflict: boolean }[];
const versions = async (id: string) => (await history(id)).map((r) => r.version);

describe("revision coalescing", () => {
  it("folds quick edits by one person from one source into one revision", async () => {
    const { note } = await nbWithNote();
    for (const text of ["# Plan\na", "# Plan\nab", "# Plan\nabc"]) await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: text }, headers: web });
    expect(await versions(note.id)).toEqual([4, 1]); // the first version is always kept
    const latest = (await t.call("GET", `/api/notes/${note.id}/history/4`, { token: alice })).body;
    expect(latest.content).toBe("# Plan\nabc");
    // A different source starts a new revision
    await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: "# Plan\nfrom api" } });
    expect(await versions(note.id)).toEqual([5, 4, 1]);
  });

  it("never merges across editors, conflicts or the time window", async () => {
    const { nb, note } = await nbWithNote();
    const bobId = upsertUser(t.ctx, "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: "a1" }, headers: web });
    await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "b1" }, headers: web });
    expect(await versions(note.id)).toEqual([3, 2, 1]);
    // stale baseVersion = conflict: kept on its own, and the next edit doesn't fold into it
    const c = await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "b2", baseVersion: 2 }, headers: web });
    expect(c.body.conflict).toBe(true);
    await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "b3" }, headers: web });
    const h = await history(note.id);
    expect(h.map((r) => r.version)).toEqual([5, 4, 3, 2, 1]);
    expect(h.find((r) => r.version === 4)!.conflict).toBe(true);
    // older than the window: a new revision
    t.ctx.db.prepare("UPDATE note_revisions SET started_at = ? WHERE note_id = ? AND version = 5").run(ago(10), note.id);
    await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "b4" }, headers: web });
    expect(await versions(note.id)).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("keeps every write by agents and scripts, even seconds apart under one account", async () => {
    const { note } = await nbWithNote("original");
    const put = (content: string, source?: string) =>
      t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content }, headers: source ? { "x-racky-source": source } : {} });
    for (const s of ["mcp", undefined, "sync", "import"]) {
      await put(`first by ${s}`, s);
      await put(`second by ${s}`, s);
    }
    expect(await versions(note.id)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect((await t.call("GET", `/api/notes/${note.id}/history/2`, { token: alice })).body.content).toBe("first by mcp");
  });

  it("can be turned off", async () => {
    t.ctx.config.revisionMergeMinutes = 0;
    const { note } = await nbWithNote();
    for (const text of ["a", "ab", "abc"]) await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: text }, headers: web });
    expect(await versions(note.id)).toEqual([4, 3, 2, 1]);
  });
});

describe("history retention", () => {
  it("thins old history to one revision a day, keeping the newest and conflicts", async () => {
    const { note } = await nbWithNote();
    const ins = t.ctx.db.prepare("INSERT INTO note_revisions (note_id, version, title, content, edited_by, source, conflict, created_at) VALUES (?,?,?,?,?,?,?,?)");
    const day = (d: number, h: number) => new Date(Date.UTC(2020, 0, d, h)).toISOString();
    let v = 10;
    for (const d of [1, 2]) for (const h of [8, 12, 16]) ins.run(note.id, v++, "t", `d${d}h${h}`, null, "web", 0, day(d, h));
    ins.run(note.id, v++, "t", "conflict", null, "web", 1, day(3, 8));
    ins.run(note.id, v++, "t", "d3h9", null, "web", 0, day(3, 9));
    ins.run(note.id, v++, "t", "d3h10", null, "web", 0, day(3, 10));
    const removed = thinHistory(t.ctx, 30, 2);
    // kept: version 1 (today), the 2 newest (d3h9, d3h10), the conflict, the last of day 1 and day 2
    const left = (t.ctx.db.prepare("SELECT content FROM note_revisions WHERE note_id = ? ORDER BY version").all(note.id) as { content: string }[]).map((r) => r.content);
    expect(left).toEqual(["# Plan\nfirst", "d1h16", "d2h16", "conflict", "d3h9", "d3h10"]);
    expect(removed).toBe(4);
    expect(thinHistory(t.ctx, 0, 2)).toBe(0);
  });
});

describe("trash purge and tombstones", () => {
  it("deletes notes trashed long ago with their files, and tells devices", async () => {
    const { nb, note } = await nbWithNote();
    const bobId = upsertUser(t.ctx, "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });
    const up = await t.call("POST", `/api/notes/${note.id}/attachments?filename=a.txt`, { token: alice, raw: "hello file", headers: { "content-type": "text/plain" } });
    expect(up.status).toBe(201);
    const row = t.ctx.db.prepare("SELECT storage_path FROM attachments WHERE id = ?").get(up.body.id) as { storage_path: string };
    const file = path.join(t.ctx.config.attachmentsDir, row.storage_path);
    expect(fs.existsSync(file)).toBe(true);
    const cursor = (await t.call("GET", "/api/sync?since=0", { token: bob })).body.cursor;

    await t.call("DELETE", `/api/notes/${note.id}`, { token: alice });
    const recent = await nbWithNote("# Recent");
    await t.call("DELETE", `/api/notes/${recent.note.id}`, { token: alice });
    expect(purgeTrash(t.ctx).notes).toBe(0); // nothing old enough yet
    t.ctx.db.prepare("UPDATE notes SET deleted_at = ? WHERE id = ?").run(ago(31 * 1440), note.id);
    expect(purgeTrash(t.ctx)).toEqual({ notes: 1, files: 1 });
    expect(fs.existsSync(file)).toBe(false);
    expect(t.ctx.db.prepare("SELECT COUNT(*) AS n FROM note_revisions WHERE note_id = ?").get(note.id)).toEqual({ n: 0 });
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: alice })).status).toBe(404);
    expect((await t.call("GET", `/api/notes/${recent.note.id}`, { token: alice })).status).toBe(404); // still in trash
    expect((await t.call("GET", "/api/notes?trash=1", { token: alice })).body.notes.map((n: { id: string }) => n.id)).toEqual([recent.note.id]);

    const s = (await t.call("GET", `/api/sync?since=${cursor}`, { token: bob })).body;
    expect(s.gone).toEqual([note.id]);
    // strangers learn nothing
    expect((await t.call("GET", `/api/sync?since=${cursor}`, { token: t.tokenFor("carol") })).body.gone).toEqual([]);
    t.ctx.config.trashDays = 0;
    expect(purgeTrash(t.ctx).notes).toBe(0);
  });
});

describe("devices drop what they can't read any more", () => {
  it("sends a moved note as gone to members of the old notebook only", async () => {
    const { nb, note } = await nbWithNote();
    const bobId = upsertUser(t.ctx, "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    const first = (await t.call("GET", "/api/sync?since=0", { token: bob })).body;
    expect(first.notes.map((n: { id: string }) => n.id)).toContain(note.id);

    const mine = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Private" } })).body;
    expect((await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { notebookId: mine.id } })).status).toBe(200);
    const s = (await t.call("GET", `/api/sync?since=${first.cursor}`, { token: bob })).body;
    expect(s.gone).toEqual([note.id]);
    expect(s.notes).toEqual([]);
    // alice can still read it, so it's not gone for her
    expect((await t.call("GET", `/api/sync?since=${first.cursor}`, { token: alice })).body.gone).toEqual([]);

    // moved back: readable again, arrives as a normal note
    await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { notebookId: nb.id } });
    const back = (await t.call("GET", `/api/sync?since=${s.cursor}`, { token: bob })).body;
    expect(back.gone).toEqual([]);
    expect(back.notes.map((n: { id: string }) => n.id)).toEqual([note.id]);
  });

  it("lists what a person can still read on the last page, so unshared notebooks and notes are dropped", async () => {
    const { nb, note } = await nbWithNote();
    const bobId = upsertUser(t.ctx, "bob").id;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "viewer" } });
    const lone = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Solo" } })).body.id, content: "lone" } })).body;
    await t.call("PUT", `/api/notes/${lone.id}/shares/${bobId}`, { token: alice, body: { role: "viewer" } });
    let s = (await t.call("GET", "/api/sync?since=0", { token: bob })).body;
    expect(s.access.notebooks).toContain(nb.id);
    expect(s.access.sharedNotes).toEqual([lone.id]);
    await t.call("DELETE", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice });
    await t.call("DELETE", `/api/notes/${lone.id}/shares/${bobId}`, { token: alice });
    s = (await t.call("GET", `/api/sync?since=${s.cursor}`, { token: bob })).body;
    expect(s.access.notebooks).not.toContain(nb.id);
    expect(s.access.sharedNotes).toEqual([]);
    expect(s.notes.map((n: { id: string }) => n.id)).not.toContain(note.id);
  });
});
