import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

describe("stream paging", () => {
  it("pages through pinned notes and equal timestamps without repeats or gaps", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Paging" } })).body;
    const ids: string[] = [];
    for (let i = 0; i < 13; i++) {
      const n = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: `note ${i}`, pinned: i % 4 === 0 } })).body;
      ids.push(n.id);
    }
    // Many notes share one timestamp (bulk imports, syncs): ties must not be skipped.
    t.ctx.db.prepare("UPDATE notes SET updated_at = '2026-12-01T10:00:00.000Z' WHERE notebook_id = ?").run(nb.id);
    t.ctx.db.prepare("UPDATE notes SET updated_at = '2026-12-02T10:00:00.000Z' WHERE id IN (?, ?)").run(ids[1], ids[4]);

    const seen: { id: string; pinned: boolean }[] = [];
    let before: string | null | undefined;
    for (let page = 0; page < 10; page++) {
      const r = (await t.call("GET", `/api/notes?notebook=${nb.id}&limit=3${before ? `&before=${encodeURIComponent(before)}` : ""}`, { token: tok })).body;
      seen.push(...r.notes);
      before = r.nextCursor;
      if (!before) break;
    }
    expect(seen.map((n) => n.id).sort()).toEqual([...ids].sort());
    expect(new Set(seen.map((n) => n.id)).size).toBe(13);
    // pinned first, then newest
    const firstUnpinned = seen.findIndex((n) => !n.pinned);
    expect(seen.slice(firstUnpinned).every((n) => !n.pinned)).toBe(true);
    expect(seen[firstUnpinned]!.id).toBe(ids[1]!);
  });

  it("still accepts a plain timestamp from older clients", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Old" } })).body;
    const a = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "old" } })).body;
    t.ctx.db.prepare("UPDATE notes SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(a.id);
    await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "new" } });
    const r = (await t.call("GET", `/api/notes?notebook=${nb.id}&before=2021-01-01T00:00:00.000Z`, { token: tok })).body;
    expect(r.notes.map((n: { id: string }) => n.id)).toEqual([a.id]);
  });
});
