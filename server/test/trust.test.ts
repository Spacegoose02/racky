import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup } from "./helpers.js";
import { actionFor } from "../src/services/audit.js";

let t: ReturnType<typeof setup>;
let alice: string, bob: string;
let bobId: string;
beforeEach(async () => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
  bobId = (await t.call("GET", "/api/me", { token: bob })).body.user.id;
});
afterEach(() => t.cleanup());

const nbAndNote = async () => {
  const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Family" } })).body;
  const note = (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content: "# Wifi\nThe password is on the fridge." } })).body;
  return { nb, note };
};

describe("roles", () => {
  it("viewers only read; commenters also comment; editors write", async () => {
    const { nb, note } = await nbAndNote();
    const set = (role: string) => t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role } });
    const comment = () => t.call("POST", `/api/notes/${note.id}/comments`, { token: bob, body: { body: "thanks" } });
    const edit = () => t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "# Wifi\nchanged" } });

    await set("viewer");
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: bob })).body.access).toBe("viewer");
    expect((await comment()).status).toBe(403);
    expect((await edit()).status).toBe(403);

    await set("commenter");
    expect((await comment()).status).toBe(201);
    expect((await edit()).status).toBe(403);

    await set("editor");
    expect((await edit()).status).toBe(200);
  });
});

describe("audit log", () => {
  it("names actions from routes", () => {
    expect(actionFor("PATCH", "/api/notes/:id")).toMatchObject({ action: "note.update", targetType: "note", param: "id" });
    expect(actionFor("POST", "/api/notes")).toMatchObject({ action: "note.create" });
    expect(actionFor("POST", "/api/notes/:id/untrash")).toMatchObject({ action: "note.untrash" });
    expect(actionFor("PUT", "/api/notebooks/:id/members/:userId")).toMatchObject({ action: "notebook.member.set" });
    expect(actionFor("DELETE", "/api/notebooks/:id/members/:userId")).toMatchObject({ action: "notebook.member.delete" });
  });

  it("records changes per notebook, merges autosaves, and is owner/admin only", async () => {
    const { nb, note } = await nbAndNote();
    for (const i of [1, 2, 3]) await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: `# Wifi\nv${i}` } });
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${bobId}`, { token: alice, body: { role: "editor" } });
    await t.call("PATCH", `/api/notes/${note.id}`, { token: bob, body: { content: "# Wifi\nbob was here" } });
    await t.call("GET", `/api/notes/${note.id}`, { token: alice }); // reads aren't logged

    const log = (await t.call("GET", `/api/notebooks/${nb.id}/activity`, { token: alice })).body.entries;
    expect(log.map((e: any) => [e.action, e.actorName, e.count])).toEqual([
      ["note.update", "bob", 1],
      ["notebook.member.set", "alice", 1],
      ["note.update", "alice", 3],
      ["note.create", "alice", 1],
      ["notebook.create", "alice", 1],
    ]);
    expect(log[2].summary).toBe("Wifi");
    expect((await t.call("GET", `/api/notebooks/${nb.id}/activity`, { token: bob })).status).toBe(403);
    expect((await t.call("GET", "/api/admin/audit", { token: bob })).status).toBe(403);
  });

  it("logs MCP changes", async () => {
    const { nb } = await nbAndNote();
    const transport = new StreamableHTTPClientTransport(new URL("http://racky.test/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${alice}` } },
      fetch: (url, init) => t.app.request(String(url), init as RequestInit) as Promise<Response>,
    });
    const client = new Client({ name: "test", version: "1" });
    await client.connect(transport);
    await client.callTool({ name: "create_note", arguments: { notebook: nb.slug, content: "# From an agent" } });
    await client.close();
    const log = (await t.call("GET", `/api/notebooks/${nb.id}/activity`, { token: alice })).body.entries;
    expect(log.map((e: any) => e.action)).toContain("mcp.create_note");
  });
});

describe("share links", () => {
  it("lets anyone with the link read, until it expires or is revoked", async () => {
    const { nb, note } = await nbAndNote();
    const made = await t.call("POST", "/api/share-links", { token: alice, body: { noteId: note.id, label: "for grandma" } });
    expect(made.status).toBe(201);
    expect(made.body.token).toMatch(/^rks_/);
    const read = await t.call("GET", `/api/s/${made.body.token}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ kind: "note", note: { title: "Wifi" }, notebook: { title: "Family" } });
    expect(read.body.note.authorId).toBeUndefined();

    const listed = (await t.call("GET", `/api/notes/${note.id}/share-links`, { token: alice })).body.links;
    expect(listed[0]).toMatchObject({ label: "for grandma", uses: 1, active: true });
    expect(listed[0].token).toBeUndefined();

    // bob (no access) can't make or see links
    expect((await t.call("POST", "/api/share-links", { token: bob, body: { noteId: note.id } })).status).toBe(404);

    await t.call("DELETE", `/api/share-links/${made.body.id}`, { token: alice });
    expect((await t.call("GET", `/api/s/${made.body.token}`)).status).toBe(404);

    // expired
    const old = (await t.call("POST", "/api/share-links", { token: alice, body: { notebookId: nb.id, expiresInDays: 1 } })).body;
    t.ctx.db.prepare("UPDATE share_links SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", old.id);
    expect((await t.call("GET", `/api/s/${old.token}`)).status).toBe(410);
    expect((await t.call("GET", "/api/s/rks_nonsense-token-here")).status).toBe(404);
  });

  it("shares a notebook's pages (not private ones) and their attachments", async () => {
    const { nb, note } = await nbAndNote();
    await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content: "# Diary", visibility: "private" } });
    const up = await t.call("POST", `/api/notes/${note.id}/attachments?filename=a.txt`, { token: alice, raw: "hello", headers: { "content-type": "text/plain" } });
    const attId = up.body.id ?? up.body.attachment?.id ?? up.body.attachments?.[0]?.id;
    const link = (await t.call("POST", "/api/share-links", { token: alice, body: { notebookId: nb.id } })).body;
    const r = (await t.call("GET", `/api/s/${link.token}`)).body;
    expect(r.kind).toBe("notebook");
    expect(r.notes.map((n: any) => n.title)).toEqual(["Wifi"]);
    expect((await t.call("GET", `/api/s/${link.token}/wifi`)).body.note.content).toContain("fridge");
    expect((await t.call("GET", `/api/s/${link.token}/diary`)).status).toBe(404);
    expect(attId).toBeTruthy();
    {
      expect((await t.call("GET", `/api/attachments/${attId}`)).status).toBe(404);
      expect((await t.call("GET", `/api/attachments/${attId}?s=${link.token}`)).status).toBe(200);
    }
  });
});

describe("restore from backup", () => {
  it("restores a snapshot in place and keeps a copy of what it replaced", async () => {
    const admin = t.tokenFor("admin");
    t.ctx.db.prepare("UPDATE users SET is_admin = 1 WHERE username = 'admin'").run();
    const { note } = await nbAndNote();
    const snap = await t.call("POST", "/api/admin/backup", { token: admin });
    expect(snap.status).toBe(200);
    await t.call("PATCH", `/api/notes/${note.id}`, { token: alice, body: { content: "# Wifi\nOOPS everything deleted" } });

    const list = (await t.call("GET", "/api/admin/backups", { token: admin })).body.backups;
    expect(list.map((b: any) => b.name)).toContain(snap.body.file);
    expect((await t.call("POST", `/api/admin/backups/${snap.body.file}/restore`, { token: bob })).status).toBe(403);
    expect((await t.call("POST", "/api/admin/backups/..%2Fracky.db/restore", { token: admin })).status).toBeGreaterThanOrEqual(400);

    const r = await t.call("POST", `/api/admin/backups/${snap.body.file}/restore`, { token: admin });
    expect(r.status).toBe(200);
    expect(r.body.safetyCopy).toMatch(/before-restore\.db$/);
    expect((await t.call("GET", `/api/notes/${note.id}`, { token: alice })).body.content).toContain("fridge");
    expect(fs.existsSync(path.join(t.dir, "backups", r.body.safetyCopy))).toBe(true);
    // the restore itself is in the (restored) log
    const log = (await t.call("GET", "/api/admin/audit", { token: admin })).body.entries;
    expect(log[0].action).toBe("admin.backup.restore");
  });
});
