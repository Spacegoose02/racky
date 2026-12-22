import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { appendNote } from "../src/services/notes.js";
import { upsertUser } from "../src/services/users.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const encryption = { v: 1, kdf: "PBKDF2-SHA256", iter: 600000, salt: "c2FsdHNhbHRzYWx0c2FsdA==", check: "racky-e2e:v1:x:Y2hlY2s=" };
const C = (s: string) => `racky-e2e:v1:nb:${Buffer.from(s).toString("base64")}`;

describe("end-to-end encrypted notebooks", () => {
  it("stores only ciphertext and keeps it out of search, links and sharing", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Private", encryption } })).body;
    expect(nb.encryption).toMatchObject({ v: 1, iter: 600000 });
    expect((await t.call("POST", "/api/notebooks", { token: tok, body: { title: "x", visibility: "public", encryption } })).status).toBe(400);
    expect((await t.call("PATCH", `/api/notebooks/${nb.id}`, { token: tok, body: { visibility: "public" } })).status).toBe(400);

    // plaintext is refused, so nothing is ever stored readable by mistake
    expect((await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "# secret #tag" } })).status).toBe(400);
    const n = await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: C("# Bank\npin 1234"), title: C("Bank") } });
    expect(n.status).toBe(201);
    expect(n.body.title).toBe(C("Bank"));
    expect(n.body.slug).toMatch(/^note-/);
    expect(n.body.tags).toEqual([]);
    expect((await t.call("PATCH", `/api/notes/${n.body.id}`, { token: tok, body: { content: "plain" } })).status).toBe(400);
    expect(() => appendNote(t.ctx, { user: upsertUser(t.ctx, "alice"), scope: "write", via: "token" }, n.body.id, "plain", "mcp")).toThrow(/encrypted/);
    expect((await t.call("PATCH", `/api/notes/${n.body.id}`, { token: tok, body: { content: C("v2"), title: C("Bank 2") } })).body.note.version).toBe(2);
    expect((await t.call("PATCH", `/api/notes/${n.body.id}`, { token: tok, body: { visibility: "public" } })).status).toBe(400);

    // lists send encrypted notes whole (no half-cut excerpt)
    const list = (await t.call("GET", `/api/notes?notebook=${nb.id}`, { token: tok })).body.notes;
    expect(list[0].content).toBe(C("v2"));

    // no search, no comments, no files, no share links, no moving out
    expect((await t.call("GET", "/api/search?q=notebook:private", { token: tok })).body.results).toEqual([]);
    expect((await t.call("POST", `/api/notes/${n.body.id}/comments`, { token: tok, body: { body: "hi" } })).status).toBe(400);
    expect((await t.call("POST", `/api/notes/${n.body.id}/attachments?filename=a.txt`, { token: tok, raw: "x", headers: { "content-type": "text/plain" } })).status).toBe(400);
    expect((await t.call("POST", "/api/share-links", { token: tok, body: { noteId: n.body.id } })).status).toBe(400);
    const plain = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Plain" } })).body;
    expect((await t.call("PATCH", `/api/notes/${n.body.id}`, { token: tok, body: { notebookId: plain.id } })).status).toBe(400);
    // and ciphertext can't be put in a normal notebook
    expect((await t.call("POST", "/api/notes", { token: tok, body: { notebookId: plain.id, content: C("x") } })).status).toBe(400);
  });
});
