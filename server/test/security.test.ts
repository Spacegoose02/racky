import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import { setup } from "./helpers.js";
import { isPrivateAddress, checkUrlShape, safeFetch } from "../src/net.js";
import { encryptStoredSecrets, reveal, seal } from "../src/secrets.js";
import { cleanupUnattached } from "../src/services/attachments.js";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const login = (username: string, password: string, headers: Record<string, string> = {}) =>
  t.call("POST", "/api/login", { body: { username, password }, headers });

describe("attachments (H1)", () => {
  beforeEach(() => { t = setup(); });

  it("shows only safe types inline and sandboxes every file", async () => {
    const tok = t.tokenFor("alice");
    const up = async (name: string, mime: string, body: string) =>
      (await t.call("POST", `/api/attachments?filename=${name}`, { token: tok, raw: body, headers: { "content-type": mime } })).body;
    const svg = await up("x.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = await up("x.html", "text/html", "<script>alert(1)</script>");
    const png = await up("x.png", "image/png", "PNG");
    const pdf = await up("x.pdf", "application/pdf", "%PDF");
    const get = (id: string) => t.app.request(`/api/attachments/${id}`, { headers: { authorization: `Bearer ${tok}` } });
    for (const a of [svg, html]) {
      const r = await get(a.id);
      expect(r.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(r.headers.get("content-security-policy")).toContain("sandbox");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    }
    const p = await get(png.id);
    expect(p.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(p.headers.get("content-security-policy")).toBe("default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    const d = await get(pdf.id);
    expect(d.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(d.headers.get("content-security-policy")).not.toContain("sandbox");
  });
});

describe("sign-in rate limits (H2)", () => {
  beforeEach(() => { t = setup({ RACKY_ADMIN_PASSWORD: "admin-password-1" }); });

  it("can't be dodged by changing X-Forwarded-For, and locks a username after 10 misses", async () => {
    // One proxy hop: the client's own (spoofable) entries on the left don't change who it is.
    for (let i = 0; i < 5; i++) expect((await login("admin", "wrong", { "x-forwarded-for": `9.9.9.${i}, 203.0.113.7` })).status).toBe(401);
    expect((await login("admin", "admin-password-1", { "x-forwarded-for": "1.2.3.4, 203.0.113.7" })).status).toBe(429);
    // Other addresses still get in, until the account itself has had 10 misses.
    expect((await login("admin", "admin-password-1", { "x-forwarded-for": "203.0.113.8" })).status).toBe(200);
    for (let i = 0; i < 10; i++) await login("admin", "wrong", { "x-forwarded-for": `198.51.100.${i}` });
    const r = await login("admin", "admin-password-1", { "x-forwarded-for": "198.51.100.200" });
    expect(r.status).toBe(429);
    expect(r.body.message).toMatch(/15 minutes/);
  });
});

describe("proxy identity (H3)", () => {
  it("trusts Remote-User only with the proxy secret, while direct password sign-in keeps working", async () => {
    t = setup({ RACKY_ADMIN_PASSWORD: "admin-password-1" });
    const admin = t.tokenFor("admin");
    expect((await t.call("GET", "/api/me", { user: "admin" })).body.user.username).toBe("admin");
    // Straight to the port, forging the header: anonymous.
    expect((await t.call("GET", "/api/me", { user: "admin", direct: true })).status).toBe(401);
    expect((await t.call("GET", "/api/me", { user: "admin", direct: true, headers: { "x-racky-proxy-secret": "guess" } })).status).toBe(401);
    // Password and token sign-in still work directly.
    const r = await t.call("POST", "/api/login/app", { body: { username: "admin", password: "admin-password-1", device: "pc" }, direct: true });
    expect(r.status).toBe(201);
    expect((await t.call("GET", "/api/me", { token: admin, direct: true })).status).toBe(200);
  });

  it("without a secret keeps the old behaviour but never links by email, and doesn't create users by default", async () => {
    t = setup({ RACKY_PROXY_SECRET: "", RACKY_PROXY_CREATE_USERS: "", RACKY_ADMIN_PASSWORD: "admin-password-1" });
    const admin = t.tokenFor("admin");
    await t.call("POST", "/api/admin/users", { token: admin, body: { username: "sam", password: "sam-pass-11", email: "sam@example.com" } });
    expect((await t.call("GET", "/api/me", { user: "sam" })).body.user.username).toBe("sam");
    const byEmail = await t.call("GET", "/api/me", { headers: { "remote-user": "mallory", "remote-email": "sam@example.com" } });
    expect(byEmail.status).toBe(403);
    expect(byEmail.body.error).toBe("no_account");
  });
});

describe("outgoing requests (M1)", () => {
  it("recognises private addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe", "::"])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "140.82.112.3", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuses private addresses for sources, watches and Raccboard, unless allowed", async () => {
    t = setup();
    const tok = t.tokenFor("alice");
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs" } })).body;
    const src = (url: string) => t.call("POST", "/api/sources", { token: tok, body: { url, notebookId: nb.id } });
    expect((await src("http://127.0.0.1/owner/repo")).status).toBe(400);
    expect((await src("http://localhost:3000/owner/repo")).status).toBe(400);
    expect((await src("http://[::ffff:10.0.0.1]/owner/repo")).status).toBe(400);
    expect((await src("file:///etc/owner/repo")).status).toBe(400);
    expect((await t.call("POST", "/api/watches", { token: tok, body: { url: "http://192.168.1.10/someone" } })).status).toBe(400);
    expect((await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "http://169.254.169.254", token: "rb_secret_token" } })).status).toBe(400);

    const ok = setup({ RACKY_ALLOW_PRIVATE_URLS: "git.lan, 192.168.1.10" });
    try {
      expect(checkUrlShape(ok.ctx, "http://192.168.1.10/owner/repo").hostname).toBe("192.168.1.10");
      expect(checkUrlShape(ok.ctx, "http://git.lan/owner/repo").hostname).toBe("git.lan");
    } finally {
      ok.cleanup();
    }
  });

  it("checks every redirect and drops the token when the origin changes", async () => {
    t = setup();
    const seen: { url: string; auth: string | null }[] = [];
    t.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (url.startsWith("https://a.example/start")) return new Response(null, { status: 302, headers: { location: "https://b.example/next" } });
      if (url.startsWith("https://b.example/next")) return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/meta" } });
      return new Response("ok");
    }) as typeof fetch;
    await expect(safeFetch(t.ctx, "https://a.example/start", { headers: { Authorization: "token s3cret" } })).rejects.toThrow(/private address/);
    expect(seen.map((s) => s.url)).toEqual(["https://a.example/start", "https://b.example/next"]);
    expect(seen[1]!.auth).toBeNull();
  });
});

describe("web app headers (M2)", () => {
  let web: string;
  beforeEach(() => {
    web = fs.mkdtempSync(path.join(os.tmpdir(), "racky-web-"));
    fs.writeFileSync(path.join(web, "index.html"), '<!doctype html><html><head><script src="/theme-init.js"></script></head><body></body></html>');
    fs.writeFileSync(path.join(web, "theme-init.js"), "1");
    t = setup({ RACKY_WEB_DIR: web, RACKY_PUBLIC_URL: "https://notes.example.com" });
  });
  afterEach(() => fs.rmSync(web, { recursive: true, force: true }));

  it("sends CSP and friends with the app, and tells a doc-site page its notebook in a meta tag", async () => {
    const r = await t.app.request("/some/page");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(r.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect((await t.app.request("/theme-init.js")).headers.get("x-frame-options")).toBe("DENY");
    expect((await t.app.request("/api/health")).headers.get("x-frame-options")).toBeNull();

    const tok = t.tokenFor("alice");
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs", visibility: "public" } })).body;
    await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "# Hi" } });
    await t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: tok, body: { domain: "docs.example.org" } });
    const html = await (await t.app.request("/", { headers: { host: "docs.example.org" } })).text();
    expect(html).toContain('<meta name="racky-site" content="docs">');
    expect(html).not.toMatch(/<script>/);
  });
});

describe("doc-site domains (M3)", () => {
  beforeEach(() => { t = setup({ RACKY_PUBLIC_URL: "https://notes.example.com" }); });

  it("only admins set domains, and never IPs, localhost or Racky's own host", async () => {
    const admin = t.tokenFor("alice");
    const bob = t.tokenFor("bob");
    const nb = (await t.call("POST", "/api/notebooks", { token: bob, body: { title: "Bob docs", visibility: "public" } })).body;
    const set = (tok: string, domain: string | null, host?: string) =>
      t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: tok, body: { domain }, headers: host ? { host } : {} });
    expect((await set(bob, "docs.example.org")).status).toBe(403);
    // An admin who can manage the notebook:
    const own = (await t.call("POST", "/api/notebooks", { token: admin, body: { title: "Admin docs", visibility: "public" } })).body;
    const aset = (domain: string, host?: string) => t.call("PATCH", `/api/notebooks/${own.id}/site`, { token: admin, body: { domain }, headers: host ? { host } : {} });
    expect((await aset("10.0.0.5")).status).toBe(400);
    expect((await aset("localhost")).status).toBe(400);
    expect((await aset("app.localhost")).status).toBe(400);
    expect((await aset("notes.example.com")).status).toBe(400);
    expect((await aset("racky.home.arpa", "racky.home.arpa:8095")).status).toBe(400);
    expect((await aset("docs.example.org")).status).toBe(200);
    // The owner may still remove a domain.
    expect((await set(bob, null)).status).toBe(200);
  });
});

describe("stored secrets (M4)", () => {
  beforeEach(() => { t = setup(); });

  it("encrypts with a key file, reads old plain values, and migrates them", async () => {
    const s = seal(t.ctx, "ghp_secret");
    expect(s).toMatch(/^enc:v1:/);
    expect(seal(t.ctx, s)).toBe(s);
    expect(reveal(t.ctx, s)).toBe("ghp_secret");
    expect(reveal(t.ctx, "plain")).toBe("plain");
    expect(fs.existsSync(path.join(t.dir, "secret.key"))).toBe(true);
    if (process.platform !== "win32") expect(fs.statSync(path.join(t.dir, "secret.key")).mode & 0o777).toBe(0o600);

    const tok = t.tokenFor("alice");
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs" } })).body;
    const src = (await t.call("POST", "/api/sources", { token: tok, body: { url: "https://github.com/o/r", notebookId: nb.id, token: "ghp_abc" } })).body;
    const row = () => (t.ctx.db.prepare("SELECT token FROM sources WHERE id = ?").get(src.id) as { token: string }).token;
    expect(row()).toMatch(/^enc:v1:/);
    expect(reveal(t.ctx, row())).toBe("ghp_abc");

    const admin = tok; // alice is the first user, so an admin
    await t.call("PUT", "/api/admin/ai", { token: admin, body: { provider: "anthropic", key: "sk-ant-123" } });
    const ai = t.ctx.db.prepare("SELECT value FROM app_settings WHERE key = 'ai_key'").get() as { value: string };
    expect(ai.value).toMatch(/^enc:v1:/);
    expect((await t.call("GET", "/api/admin/ai", { token: admin })).body.hasKey).toBe(true);

    // Values from before encryption are encrypted at startup.
    t.ctx.db.prepare("UPDATE sources SET token = 'legacy-token' WHERE id = ?").run(src.id);
    t.ctx.db.prepare("UPDATE app_settings SET value = 'legacy-key' WHERE key = 'ai_key'").run();
    expect(encryptStoredSecrets(t.ctx)).toBe(2);
    expect(reveal(t.ctx, row())).toBe("legacy-token");
    expect(encryptStoredSecrets(t.ctx)).toBe(0);
  });

  it("uses RACKY_SECRET_KEY when set", () => {
    const k = setup({ RACKY_SECRET_KEY: "ab".repeat(32) });
    try {
      expect(reveal(k.ctx, seal(k.ctx, "x"))).toBe("x");
      expect(fs.existsSync(path.join(k.dir, "secret.key"))).toBe(false);
    } finally {
      k.cleanup();
    }
  });
});

describe("sessions (M5)", () => {
  beforeEach(() => { t = setup({ RACKY_ADMIN_PASSWORD: "admin-password-1" }); });

  const cookieOf = (r: { headers: Headers }) => r.headers.get("set-cookie")!.split(";")[0]!;

  it("a password change signs out other browsers but not this one", async () => {
    const a = cookieOf(await login("admin", "admin-password-1"));
    const b = cookieOf(await login("admin", "admin-password-1"));
    const r = await t.call("PUT", "/api/me/password", { headers: { cookie: a }, body: { current: "admin-password-1", password: "new-password-9" }, direct: true });
    expect(r.status).toBe(204);
    expect((await t.call("GET", "/api/me", { headers: { cookie: a }, direct: true })).status).toBe(200);
    expect((await t.call("GET", "/api/me", { headers: { cookie: b }, direct: true })).status).toBe(401);
  });

  it("sign out everywhere ends every session and token", async () => {
    const a = cookieOf(await login("admin", "admin-password-1"));
    const app = (await t.call("POST", "/api/login/app", { body: { username: "admin", password: "admin-password-1", device: "phone" } })).body.token;
    const r = await t.call("POST", "/api/me/signout-everywhere", { headers: { cookie: a }, direct: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sessions: 1, tokens: 1 });
    expect((await t.call("GET", "/api/me", { headers: { cookie: a }, direct: true })).status).toBe(401);
    expect((await t.call("GET", "/api/me", { token: app })).status).toBe(401);
  });
});

describe("read-only tokens (L2)", () => {
  beforeEach(() => { t = setup(); });

  it("can only read, plus asking and opening a live view", async () => {
    const w = t.tokenFor("alice");
    const r = t.tokenFor("alice", "read");
    const nb = (await t.call("POST", "/api/notebooks", { token: w, body: { title: "N" } })).body;
    const n = (await t.call("POST", "/api/notes", { token: w, body: { notebookId: nb.id, content: "# A" } })).body;
    expect((await t.call("PUT", "/api/me/prefs", { token: r, body: {} })).status).toBe(403);
    expect((await t.call("POST", "/api/notifications/read", { token: r, body: { all: true } })).status).toBe(403);
    expect((await t.call("POST", "/api/searches", { token: r, body: { name: "x", query: "y" } })).status).toBe(403);
    expect((await t.call("POST", `/api/notes/${n.id}/live`, { token: r })).status).toBe(200);
    expect((await t.call("POST", "/api/ask/sources", { token: r, body: { question: "what" } })).status).toBe(200);
    expect((await t.call("GET", "/api/notes", { token: r })).status).toBe(200);
  });
});

describe("limits and cleanup (L5)", () => {
  it("caps notebook imports and zip bombs", async () => {
    t = setup({ RACKY_MAX_IMPORT_BYTES: "1000" });
    const tok = t.tokenFor("alice");
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Imp" } })).body;
    const big = await t.call("POST", `/api/notebooks/${nb.id}/import?filename=a.md`, { token: tok, raw: "x".repeat(2000) });
    expect(big.status).toBe(413);
    const bomb = zipSync({ "a.md": new Uint8Array(100_000) }, { level: 9 });
    expect(bomb.byteLength).toBeLessThan(1000);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/import?filename=a.zip`, { token: tok, raw: bomb })).status).toBe(413);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/import?filename=a.md`, { token: tok, raw: "# Fine" })).status).toBe(200);
  });

  it("deletes day-old uploads no note uses, and keeps ones a note mentions", async () => {
    t = setup();
    const tok = t.tokenFor("alice");
    const up = async () => (await t.call("POST", "/api/attachments?filename=a.png", { token: tok, raw: "PNG", headers: { "content-type": "image/png" } })).body;
    const lonely = await up();
    const used = await up();
    const fresh = await up();
    // "used" is linked from a note written by someone else (so it was never claimed).
    const bobTok = t.tokenFor("bob");
    const bnb = (await t.call("POST", "/api/notebooks", { token: bobTok, body: { title: "B" } })).body;
    await t.call("POST", "/api/notes", { token: bobTok, body: { notebookId: bnb.id, content: `![x](/api/attachments/${used.id})` } });
    const old = new Date(Date.now() - 2 * 86400_000).toISOString();
    t.ctx.db.prepare("UPDATE attachments SET created_at = ? WHERE id IN (?, ?)").run(old, lonely.id, used.id);
    expect(cleanupUnattached(t.ctx)).toBe(1);
    const ids = (t.ctx.db.prepare("SELECT id FROM attachments").all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([used.id, fresh.id]));
    expect(ids).not.toContain(lonely.id);
  });
});
