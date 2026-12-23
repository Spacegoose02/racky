import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { extractTags, toFtsQueryForTest } from "./unitShim.js";

let t: ReturnType<typeof setup>;
let alice: string;
let bob: string;
beforeEach(() => {
  t = setup();
  alice = t.tokenFor("alice");
  bob = t.tokenFor("bob");
});
afterEach(() => t.cleanup());

async function notebook(token: string, title = "Main", extra: object = {}) {
  const r = await t.call("POST", "/api/notebooks", { token, body: { title, ...extra } });
  expect(r.status).toBe(201);
  return r.body;
}
async function note(token: string, notebookId: string, content: string, extra: object = {}) {
  const r = await t.call("POST", "/api/notes", { token, body: { notebookId, content, ...extra } });
  expect(r.status).toBe(201);
  return r.body;
}

describe("auth", () => {
  it("health is open, api needs auth", async () => {
    expect((await t.call("GET", "/api/health")).body.ok).toBe(true);
    expect((await t.call("GET", "/api/me")).status).toBe(401);
    expect((await t.call("GET", "/api/me", { token: "rk_nope" })).status).toBe(401);
  });
  it("accepts tokens and Tinyauth proxy headers", async () => {
    expect((await t.call("GET", "/api/me", { token: alice })).body.user.username).toBe("alice");
    const r = await t.call("GET", "/api/me", { user: "carol", headers: { "remote-email": "c@example.com" } });
    expect(r.body.user).toMatchObject({ username: "carol", email: "c@example.com" });
    expect(r.body.via).toBe("proxy");
  });
  it("ignores proxy headers unless trusted", async () => {
    const t2 = setup({ RACKY_TRUST_PROXY_HEADERS: "false" });
    expect((await t2.call("GET", "/api/me", { user: "mallory" })).status).toBe(401);
    t2.cleanup();
  });
  it("first user is admin", async () => {
    expect((await t.call("GET", "/api/me", { token: alice })).body.user.isAdmin).toBe(true);
    expect((await t.call("GET", "/api/me", { token: bob })).body.user.isAdmin).toBe(false);
  });
  it("read-only tokens cannot write", async () => {
    const ro = t.tokenFor("alice", "read");
    expect((await t.call("POST", "/api/notebooks", { token: ro, body: { title: "x" } })).status).toBe(403);
    expect((await t.call("GET", "/api/notebooks", { token: ro })).status).toBe(200);
  });
  it("tokens can be listed and revoked", async () => {
    const created = await t.call("POST", "/api/tokens", { token: alice, body: { name: "claude", scope: "read" } });
    expect(created.body.token).toMatch(/^rk_/);
    const list = await t.call("GET", "/api/tokens", { token: alice });
    expect(list.body.tokens.some((x: any) => x.name === "claude" && !x.token)).toBe(true);
    await t.call("DELETE", `/api/tokens/${created.body.id}`, { token: alice });
    expect((await t.call("GET", "/api/me", { token: created.body.token })).status).toBe(401);
  });
});

describe("password sign-in", () => {
  it("is off unless a password is set", async () => {
    expect((await t.call("GET", "/api/auth")).body.passwordLogin).toBe(false);
    expect((await t.call("POST", "/api/login", { body: { username: "admin", password: "x" } })).status).toBe(404);
  });
  it("logs in with a cookie session and logs out", async () => {
    const s = setup({ RACKY_ADMIN_PASSWORD: "hunter2hunter2", RACKY_TRUST_PROXY_HEADERS: "false" });
    expect((await s.call("POST", "/api/login", { body: { username: "admin", password: "nope" } })).status).toBe(401);
    const ok = await s.call("POST", "/api/login", { body: { username: "Admin", password: "hunter2hunter2" } });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect(ok.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    const me = await s.call("GET", "/api/me", { headers: { cookie } });
    expect(me.body).toMatchObject({ via: "session", user: { username: "admin", isAdmin: true } });
    await s.call("POST", "/api/logout", { headers: { cookie } });
    expect((await s.call("GET", "/api/me", { headers: { cookie } })).status).toBe(401);
    s.cleanup();
  });
  it("gives apps a token for the password", async () => {
    const s = setup({ RACKY_ADMIN_PASSWORD: "hunter2hunter2", RACKY_TRUST_PROXY_HEADERS: "false" });
    expect((await s.call("POST", "/api/login/app", { body: { username: "admin", password: "nope" } })).status).toBe(401);
    const ok = await s.call("POST", "/api/login/app", { body: { username: "admin", password: "hunter2hunter2", device: "Laptop" } });
    expect(ok.status).toBe(201);
    expect(ok.headers.get("set-cookie")).toBeNull();
    expect(ok.body.token).toMatch(/^rk_/);
    expect((await s.call("GET", "/api/me", { token: ok.body.token })).body.user.username).toBe("admin");
    expect((await s.call("GET", "/api/tokens", { token: ok.body.token })).body.tokens[0].name).toBe("App: Laptop");
    s.cleanup();
  });
  it("allows CORS only for the app origins", async () => {
    const pre = await t.call("OPTIONS", "/api/notes", { headers: { origin: "http://tauri.localhost", "access-control-request-method": "PATCH" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://tauri.localhost");
    const r = await t.call("GET", "/api/me", { token: alice, headers: { origin: "tauri://localhost" } });
    expect(r.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    const evil = await t.call("GET", "/api/me", { token: alice, headers: { origin: "https://evil.example" } });
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("slows down guessing", async () => {
    const s = setup({ RACKY_ADMIN_PASSWORD: "right-password" });
    for (let i = 0; i < 5; i++) await s.call("POST", "/api/login", { body: { username: "admin", password: "wrong" } });
    expect((await s.call("POST", "/api/login", { body: { username: "admin", password: "right-password" } })).status).toBe(429);
    s.cleanup();
  });
});

describe("notebooks", () => {
  it("creates unique slugs and rejects reserved ones", async () => {
    const a = await notebook(alice, "Binge Bandit");
    const b = await notebook(alice, "Binge Bandit");
    expect(a.slug).toBe("binge-bandit");
    expect(b.slug).toBe("binge-bandit-2");
    expect((await t.call("POST", "/api/notebooks", { token: alice, body: { title: "x", slug: "api" } })).status).toBe(400);
    expect((await t.call("GET", "/api/notebooks/binge-bandit", { token: alice })).body.id).toBe(a.id);
  });
  it("keeps users' private notebooks apart", async () => {
    const a = await notebook(alice);
    expect((await t.call("GET", `/api/notebooks/${a.id}`, { token: bob })).status).toBe(404);
    expect((await t.call("POST", "/api/notes", { token: bob, body: { notebookId: a.id, content: "hi" } })).status).toBe(404);
    expect((await t.call("GET", "/api/notebooks", { token: bob })).body.notebooks).toHaveLength(0);
  });
});

describe("notes", () => {
  it("derives title and nested tags from markdown", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "# Server setup\nDocker on #unraid for #work/racky\n```\n#notatag\n```");
    expect(n.title).toBe("Server setup");
    expect(n.tags).toEqual(["unraid", "work/racky"]);
    const byParent = await t.call("GET", "/api/notes?tag=work", { token: alice });
    expect(byParent.body.notes.map((x: any) => x.id)).toEqual([n.id]);
    const tags = await t.call("GET", "/api/tags", { token: alice });
    expect(tags.body.tags).toEqual([{ tag: "unraid", count: 1 }, { tag: "work/racky", count: 1 }]);
  });

  it("last write wins, flags the conflict, and keeps the loser in history", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "v1");
    const laptop = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "from laptop", baseVersion: 1 } });
    expect(laptop.body.conflict).toBe(false);
    const phone = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "from phone", baseVersion: 1 } });
    expect(phone.body.conflict).toBe(true);
    expect(phone.body.note.content).toBe("from phone");
    expect(phone.body.note.version).toBe(3);

    const hist = await t.call("GET", `/api/notes/${n.id}/history`, { token: alice });
    expect(hist.body.revisions.map((r: any) => r.version)).toEqual([3, 2, 1]);
    expect(hist.body.revisions[0].conflict).toBe(true);

    const restored = await t.call("POST", `/api/notes/${n.id}/history/2/restore`, { token: alice });
    expect(restored.body.content).toBe("from laptop");
    expect(restored.body.version).toBe(4);
  });

  it("pin changes do not create a new version", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "hello");
    const r = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { pinned: true } });
    expect(r.body.note).toMatchObject({ pinned: true, version: 1 });
  });

  it("trash and untrash", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "bye");
    await t.call("DELETE", `/api/notes/${n.id}`, { token: alice });
    expect((await t.call("GET", `/api/notes/${n.id}`, { token: alice })).status).toBe(404);
    expect((await t.call("GET", "/api/notes?trash=true", { token: alice })).body.notes).toHaveLength(1);
    expect((await t.call("POST", `/api/notes/${n.id}/untrash`, { token: alice })).body.content).toBe("bye");
  });

  it("keeps client-generated ids for offline-created notes", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "offline", { id: "device-abc-123" });
    expect(n.id).toBe("device-abc-123");
  });

  it("paginates", async () => {
    const nb = await notebook(alice);
    for (let i = 0; i < 5; i++) {
      await note(alice, nb.id, `n${i}`);
      await new Promise((r) => setTimeout(r, 3));
    }
    const p1 = await t.call("GET", "/api/notes?limit=3", { token: alice });
    expect(p1.body.notes).toHaveLength(3);
    const p2 = await t.call("GET", `/api/notes?limit=3&before=${encodeURIComponent(p1.body.nextCursor)}`, { token: alice });
    expect(p2.body.notes).toHaveLength(2);
    expect(p2.body.nextCursor).toBeNull();
  });
});

describe("addresses and pasted files", () => {
  it("restores a deleted notebook with the notes deleted along with it", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: alice, body: { title: "Homelab" } })).body;
    const add = async (content: string) => (await t.call("POST", "/api/notes", { token: alice, body: { notebookId: nb.id, content } })).body;
    const kept = await add("# Kept"), old = await add("# Trashed before");
    await t.call("DELETE", `/api/notes/${old.id}`, { token: alice });
    await new Promise((r) => setTimeout(r, 5)); // deleted at another moment than the notebook
    const since = (await t.call("GET", "/api/sync", { token: alice })).body.cursor;
    await t.call("DELETE", `/api/notebooks/${nb.id}`, { token: alice });
    expect((await t.call("GET", "/api/notebooks", { token: alice })).body.notebooks).toEqual([]);

    const trash = (await t.call("GET", "/api/notebooks?trash=true", { token: alice })).body.notebooks;
    expect(trash).toMatchObject([{ id: nb.id, title: "Homelab", noteCount: 1 }]);
    // Only its owner sees it or can bring it back, and not with a read-only token.
    expect((await t.call("GET", "/api/notebooks?trash=true", { token: bob })).body.notebooks).toEqual([]);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/restore`, { token: bob })).status).toBe(404);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/restore`, { token: t.tokenFor("alice", "read") })).status).toBe(403);

    const r = await t.call("POST", `/api/notebooks/${nb.id}/restore`, { token: alice });
    expect(r.body).toMatchObject({ id: nb.id, slug: nb.slug, deletedAt: null });
    const notes = async (q: string) => (await t.call("GET", `/api/notes?notebook=${nb.id}${q}`, { token: alice })).body.notes.map((n: any) => n.id);
    expect(await notes("")).toEqual([kept.id]);
    expect(await notes("&trash=true")).toEqual([old.id]);
    expect((await t.call("GET", "/api/notebooks?trash=true", { token: alice })).body.notebooks).toEqual([]);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/restore`, { token: alice })).status).toBe(404);
    // Devices hear that both are back.
    const sync = (await t.call("GET", `/api/sync?since=${since}`, { token: alice })).body;
    expect(sync.notebooks).toMatchObject([{ id: nb.id, deletedAt: null }]);
    expect(sync.notes).toMatchObject([{ id: kept.id, deletedAt: null }]);
  });

  it("keeps a % in an uploaded file's name", async () => {
    const up = (q: string, headers = {}) => t.call("POST", `/api/attachments${q}`, { token: alice, raw: "img", headers: { "content-type": "image/png", ...headers } });
    for (const name of ["50% off.png", "a%20b.png", "müsli 100%.png"]) {
      const r = await up(`?filename=${encodeURIComponent(name)}`);
      expect([r.status, r.body.filename]).toEqual([201, name]);
      expect((await t.call("GET", `/api/attachments/${r.body.id}`, { token: alice })).status).toBe(200);
    }
    expect((await up("", { "x-filename": "50% off.png" })).body.filename).toBe("50% off.png");
    expect((await up("", { "x-filename": "m%C3%BCsli.png" })).body.filename).toBe("müsli.png");
  });

  it("slug follows the title in the web editor until the note is public", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "# Draft\nx");
    expect(n.slug).toBe("draft");
    const web = { "x-racky-source": "web" };
    const r = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, headers: web, body: { content: "# Install guide\nx" } });
    expect(r.body.note.slug).toBe("install-guide");
    const api = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "# Renamed by script\nx" } });
    expect(api.body.note.slug).toBe("install-guide");
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "# Install guide\nx" } });
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { visibility: "public" } });
    const r2 = await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, headers: web, body: { content: "# Install guide v2\nx" } });
    expect(r2.body.note.slug).toBe("install-guide");
  });
  it("files pasted before saving belong to the note that links them", async () => {
    const nb = await notebook(alice, "Docs", { visibility: "public" });
    const up = await t.call("POST", "/api/attachments?filename=shot.png", { token: alice, raw: "img", headers: { "content-type": "image/png" } });
    expect((await t.call("GET", up.body.url)).status).toBe(404);
    const n = await note(alice, nb.id, `# Shot\n![shot](${up.body.url})`);
    expect((await t.call("GET", up.body.url)).status).toBe(200);
    expect((await t.call("GET", `/api/notes/${n.id}/attachments`, { token: alice })).body.attachments).toHaveLength(1);
    // someone else can't claim your upload by linking it
    const up2 = await t.call("POST", "/api/attachments?filename=a.png", { token: alice, raw: "x" });
    const bobNb = await notebook(bob, "B", { visibility: "public" });
    await note(bob, bobNb.id, `![x](${up2.body.url})`);
    expect((await t.call("GET", up2.body.url)).status).toBe(404);
  });
});

describe("agent files", () => {
  it("gets and puts plain markdown by notebook/slug", async () => {
    await notebook(alice, "Racky");
    const put = await t.call("PUT", "/api/notebooks/racky/files/claude-md?title=CLAUDE.md", { token: alice, raw: "# CLAUDE.md\nBe brief." });
    expect(put.status).toBe(201);
    const get = await t.call("GET", "/api/notebooks/racky/files/claude-md", { token: alice });
    expect(get.body).toBe("# CLAUDE.md\nBe brief.");
    expect(get.headers.get("x-racky-version")).toBe("1");
    const again = await t.call("PUT", "/api/notebooks/racky/files/claude-md", { token: alice, raw: "v2", headers: { "if-match": '"v1"' } });
    expect(again.body).toMatchObject({ version: 2, created: false, conflict: false });
    const stale = await t.call("PUT", "/api/notebooks/racky/files/claude-md", { token: alice, raw: "v3", headers: { "if-match": '"v1"' } });
    expect(stale.body).toMatchObject({ conflict: true });
    expect((await t.call("GET", "/api/notebooks/racky/files/claude-md", { token: bob })).status).toBe(404);
  });
});

describe("search", () => {
  it("finds words and prefixes, only in readable notebooks", async () => {
    const nb = await notebook(alice);
    await note(alice, nb.id, "Installing BingeBandit with docker compose");
    await note(alice, nb.id, "Shopping list: eggs");
    const bobNb = await notebook(bob, "Bob");
    await note(bob, bobNb.id, "docker secrets of bob");
    const r = await t.call("GET", "/api/search?q=dock", { token: alice });
    expect(r.body.results).toHaveLength(1);
    expect(r.body.results[0].snippet).toContain("<mark>");
    expect((await t.call("GET", '/api/search?q=")(*', { token: alice })).body.results).toEqual([]);
  });
  it("updates the index on edit", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "apple");
    await t.call("PATCH", `/api/notes/${n.id}`, { token: alice, body: { content: "banana" } });
    expect((await t.call("GET", "/api/search?q=apple", { token: alice })).body.results).toHaveLength(0);
    expect((await t.call("GET", "/api/search?q=banana", { token: alice })).body.results).toHaveLength(1);
  });
});

describe("attachments", () => {
  it("streams uploads, downloads with ranges, enforces the limit", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "pic");
    const up = await t.call("POST", `/api/notes/${n.id}/attachments?filename=hello.txt`, {
      token: alice,
      raw: "hello world",
      headers: { "content-type": "text/plain" },
    });
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ filename: "hello.txt", size: 11, mime: "text/plain" });
    const dl = await t.call("GET", up.body.url, { token: alice });
    expect(dl.body).toBe("hello world");
    const part = await t.call("GET", up.body.url, { token: alice, headers: { range: "bytes=6-" } });
    expect(part.status).toBe(206);
    expect(part.body).toBe("world");
    expect((await t.call("GET", up.body.url, { token: bob })).status).toBe(404);
    expect((await t.call("GET", up.body.url)).status).toBe(404);

    const small = setup({ RACKY_MAX_UPLOAD_BYTES: "5" });
    const tok = small.tokenFor("a");
    const nb2 = (await small.call("POST", "/api/notebooks", { token: tok, body: { title: "x" } })).body;
    const n2 = (await small.call("POST", "/api/notes", { token: tok, body: { notebookId: nb2.id, content: "x" } })).body;
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("0123456789")); c.close(); } });
    const big = await small.call("POST", `/api/notes/${n2.id}/attachments?filename=big.bin`, { token: tok, raw: stream });
    expect(big.status).toBe(413);
    small.cleanup();
  });
  it("sanitizes file names", async () => {
    const nb = await notebook(alice);
    const n = await note(alice, nb.id, "x");
    const up = await t.call("POST", `/api/notes/${n.id}/attachments?filename=${encodeURIComponent("..\\..\\evil<>.zip")}`, { token: alice, raw: "z" });
    expect(up.body.filename).toBe("evil__.zip");
  });
});

describe("public pages", () => {
  it("serves public notebooks and public notes anonymously", async () => {
    const guides = await notebook(alice, "BingeBandit", { visibility: "public" });
    const g = await note(alice, guides.id, "# Install guide\nsteps");
    await note(alice, guides.id, "secret", { visibility: "private" });
    const priv = await notebook(alice, "Private");
    const shared = await note(alice, priv.id, "# Shared one", { visibility: "public" });
    await note(alice, priv.id, "# Hidden");

    const list = await t.call("GET", "/api/public/bingebandit");
    expect(list.body.notes.map((n: any) => n.title)).toEqual(["Install guide"]);
    expect(list.body.notebook.ownerId).toBeUndefined();
    expect((await t.call("GET", `/api/public/bingebandit/${g.slug}`)).body.note.content).toContain("steps");
    expect((await t.call("GET", "/api/public/private")).status).toBe(404);
    expect((await t.call("GET", `/api/public/private/${shared.slug}`)).status).toBe(200);
    expect((await t.call("GET", "/api/public/private/hidden")).status).toBe(404);

    const up = await t.call("POST", `/api/notes/${g.id}/attachments?filename=a.png`, { token: alice, raw: "png", headers: { "content-type": "image/png" } });
    expect((await t.call("GET", up.body.url)).status).toBe(200);
  });
});

describe("sync", () => {
  it("pulls changes after a cursor, including deletions", async () => {
    const nb = await notebook(alice);
    const n1 = await note(alice, nb.id, "one");
    const first = await t.call("GET", "/api/sync?since=0", { token: alice });
    expect(first.body.notebooks).toHaveLength(1);
    expect(first.body.notes).toHaveLength(1);
    const cursor = first.body.cursor;

    await note(alice, nb.id, "two");
    await t.call("DELETE", `/api/notes/${n1.id}`, { token: alice });
    const next = await t.call("GET", `/api/sync?since=${cursor}`, { token: alice });
    expect(next.body.notebooks).toHaveLength(0);
    expect(next.body.notes).toHaveLength(2);
    expect(next.body.notes.find((x: any) => x.id === n1.id).deletedAt).toBeTruthy();
    expect((await t.call("GET", `/api/sync?since=0`, { token: bob })).body.notes).toHaveLength(0);
  });
  it("pages without skipping", async () => {
    const nb = await notebook(alice);
    for (let i = 0; i < 7; i++) await note(alice, nb.id, `n${i}`);
    const seen = new Set<string>();
    let since = 0;
    for (let guard = 0; guard < 20; guard++) {
      const r = await t.call("GET", `/api/sync?since=${since}&limit=3`, { token: alice });
      r.body.notes.forEach((n: any) => seen.add(n.id));
      since = r.body.cursor;
      if (!r.body.more) break;
    }
    expect(seen.size).toBe(7);
  });
});

describe("unit", () => {
  it("extractTags ignores headings, links and numbers", () => {
    expect(extractTags("# Heading\n#a #1 see https://x.com/#frag [l](http://y/#z) (#b)")).toEqual(["a", "b"]);
  });
  it("builds safe FTS queries", () => {
    expect(toFtsQueryForTest('he said "drop" OR*')).toBe('"he"* "said"* "drop"* "OR"*');
  });
});
