import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "../../web/src/api";
import type { Net } from "../../web/src/offline";

vi.stubGlobal("navigator", { onLine: true });
const O = await import("../../web/src/offline");

const note = (id: string): Note => ({
  id, notebookId: "nb", slug: id, title: id, content: "old", tags: [], pinned: false, kind: "note", visibility: "inherit", version: 1,
  authorId: "u", updatedBy: "u", createdAt: "2026-01-01", updatedAt: "2026-01-01", deletedAt: null, parentId: null, position: null,
} as unknown as Note);
const fails = (status: number) => Object.assign(new Error(`status ${status}`), { status });

let sent: string[];
let failing: Map<string, number>;
const step = (what: string, id: string) => {
  const status = failing.get(id);
  if (status) throw fails(status);
  sent.push(`${what} ${id}`);
};
const net = {
  sync: async () => ({ notebooks: [], notes: [], cursor: 1, more: false }),
  createNote: async (b: { id: string }) => { step("create", b.id); return note(b.id); },
  updateNote: async (id: string, b: { content?: string }) => { step(`update:${b.content}`, id); return { note: { ...note(id), content: b.content }, conflict: false }; },
  deleteNote: async (id: string) => step("delete", id),
  untrash: async (id: string) => { step("untrash", id); return note(id); },
  file: async () => new Blob(),
} as unknown as Net;

describe("offline changes", () => {
  beforeEach(async () => {
    await O.clearOffline();
    sent = [];
    failing = new Map();
    await O.remember([note("a"), note("b")]);
  });

  it.each([401, 429, 500, 503])("are kept and sent again after the server answered %i", async (status) => {
    await O.updateLocal("a", { content: "typed offline" });
    failing.set("a", status);
    await O.syncNow(net);
    expect(sent).toEqual([]);
    expect(O.offlineStatus.get()).toMatchObject({ pending: 1 });
    expect((await O.offlineRead.note("a"))!.content).toBe("typed offline");
    failing.clear();
    await O.syncNow(net);
    expect(sent).toEqual(["update:typed offline a"]);
    expect(O.offlineStatus.get()).toMatchObject({ pending: 0, error: null });
  });

  it("don't hold up other notes when the server fails on one", async () => {
    const parent = await O.createLocal({ notebookId: "nb", content: "# Parent" }, "u");
    const child = await O.createLocal({ notebookId: "nb", content: "# Child", parentId: parent.id }, "u");
    await O.updateLocal("b", { content: "b2" });
    failing.set(parent.id, 500);
    await O.syncNow(net);
    // The page under it waits for its parent, or the server would refuse it.
    expect(sent).toEqual(["update:b2 b"]);
    expect(O.offlineStatus.get().pending).toBe(2);
    expect(O.offlineStatus.get().error).toMatch(/kept on this device/);
    failing.clear();
    await O.syncNow(net);
    expect(sent.slice(1)).toEqual([`create ${parent.id}`, `create ${child.id}`]);
  });

  it("are dropped, with a notice, when the server refuses them for good", async () => {
    const notices: string[] = [];
    const off = O.offlineStatus.onNotice((m) => notices.push(m));
    await O.updateLocal("a", { content: "no access" });
    failing.set("a", 403);
    await O.syncNow(net);
    off();
    expect(notices).toHaveLength(1);
    expect(O.offlineStatus.get().pending).toBe(0);
  });
});
