import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { decryptFile, encryptFile, encryptFor, lock, maybeDecrypt, newEncryption, rekey, setKey, unlock } from "../../web/src/crypto";

// crypto.ts remembers keys in localStorage; a tiny stand-in for Node.
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null } });

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

async function encryptedNotebook(pass = "correct horse battery") {
  const { encryption, key } = await newEncryption(pass);
  const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Vault", encryption } })).body;
  await setKey(nb.id, key);
  const write = async (text: string) => ({ content: await encryptFor(nb.id, text), title: await encryptFor(nb.id, text.split("\n")[0]!) });
  return { nb, encryption, write };
}

describe("changing an encrypted notebook's passphrase", () => {
  it("re-encrypts notes and history atomically under the new passphrase", async () => {
    const { nb, encryption, write } = await encryptedNotebook();
    const a = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, ...(await write("Secret one")) } })).body;
    await t.call("PATCH", `/api/notes/${a.id}`, { token: tok, body: await write("Secret one, edited") });
    const b = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, ...(await write("Secret two")) } })).body;
    await t.call("DELETE", `/api/notes/${b.id}`, { token: tok }); // trashed notes are re-encrypted too

    const current = (await t.call("GET", `/api/notebooks/${nb.id}/encrypted`, { token: tok })).body;
    expect(current.notes).toHaveLength(2);
    expect(current.revisions.length).toBeGreaterThanOrEqual(2);
    const { key, body } = await rekey(nb.id, current, "a much better passphrase");
    const r = await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body });
    expect(r.status).toBe(200);

    // The old passphrase no longer opens it; the new one does, and every text reads the same.
    lock(nb.id);
    const after = (await t.call("GET", `/api/notebooks/${nb.id}`, { token: tok })).body;
    expect(after.encryption.salt).not.toBe(encryption.salt);
    expect(await unlock(nb.id, after.encryption, "correct horse battery")).toBe(false);
    expect(await unlock(nb.id, after.encryption, "a much better passphrase")).toBe(true);
    const note = (await t.call("GET", `/api/notes/${a.id}`, { token: tok })).body;
    expect(await maybeDecrypt(note.content)).toBe("Secret one, edited");
    const hist = (await t.call("GET", `/api/notes/${a.id}/history`, { token: tok })).body.revisions;
    for (const h of hist) {
      const rev = (await t.call("GET", `/api/notes/${a.id}/history/${h.version}`, { token: tok })).body;
      expect(await maybeDecrypt(rev.content)).toMatch(/^Secret one/);
    }
    void key;
  });

  it("refuses partial, stale or readable updates", async () => {
    const { nb, write } = await encryptedNotebook();
    const a = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, ...(await write("Hello")) } })).body;
    const current = (await t.call("GET", `/api/notebooks/${nb.id}/encrypted`, { token: tok })).body;
    const { body } = await rekey(nb.id, current, "another long passphrase");
    // edited in the meantime: nothing changes
    await t.call("PATCH", `/api/notes/${a.id}`, { token: tok, body: await write("Hello again") });
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body })).status).toBe(409);
    // missing a note
    const fresh = (await t.call("GET", `/api/notebooks/${nb.id}/encrypted`, { token: tok })).body;
    const good = (await rekey(nb.id, fresh, "another long passphrase")).body;
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body: { ...good, notes: [] } })).status).toBe(409);
    // plain text
    const plain = { ...good, notes: good.notes.map((n) => ({ ...n, content: "readable" })) };
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body: plain })).status).toBe(400);
    // only the owner
    const bob = t.tokenFor("bob");
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: bob, body: good })).status).toBe(404);
    // the good one still works, once
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body: good })).status).toBe(200);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/rekey`, { token: tok, body: good })).status).toBe(409);
  });
});

describe("files in encrypted notebooks", () => {
  it("takes only files encrypted in the browser, and hides their name", async () => {
    const { nb, write } = await encryptedNotebook();
    const n = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, ...(await write("With a file")) } })).body;
    const plain = await t.call("POST", `/api/notes/${n.id}/attachments?filename=plan.txt`, { token: tok, raw: "top secret plan", headers: { "content-type": "text/plain" } });
    expect(plain.status).toBe(400);

    const original = new Blob(["top secret plan"], { type: "text/plain" });
    const { blob, fragment } = await encryptFile(original);
    const up = await t.call("POST", `/api/notes/${n.id}/attachments?filename=plan.txt`, { token: tok, raw: blob, headers: { "content-type": "text/plain" } });
    expect(up.status).toBe(201);
    expect(up.body.filename).toBe("encrypted");
    expect(up.body.mime).toBe("application/octet-stream");

    const res = await t.app.request(`/api/attachments/${up.body.id}`, { headers: { authorization: `Bearer ${tok}` } });
    const stored = await res.blob();
    expect(await stored.text()).not.toContain("top secret");
    const key = Object.fromEntries(new URLSearchParams(fragment));
    const back = await decryptFile(stored, { key: key.e2e!, type: key.t ?? "" });
    expect(await back.text()).toBe("top secret plan");
    expect(back.type).toBe("text/plain");
  });
});
