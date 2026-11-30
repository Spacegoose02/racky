import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let admin: string;
beforeEach(() => {
  t = setup({ RACKY_ADMIN_PASSWORD: "admin-password-1" });
  admin = t.tokenFor("admin");
});
afterEach(() => t.cleanup());

const login = (username: string, password: string) => t.call("POST", "/api/login/app", { body: { username, password, device: "test" } });

describe("accounts", () => {
  it("bootstraps the admin from the env password and lets the admin manage users", async () => {
    expect((await login("admin", "admin-password-1")).status).toBe(201);
    const mk = await t.call("POST", "/api/admin/users", { token: admin, body: { username: "dana", password: "dana-pass-1", displayName: "Dana" } });
    expect(mk.status).toBe(201);
    expect(mk.body).toMatchObject({ username: "dana", hasPassword: true, isAdmin: false, disabled: false });
    expect((await t.call("POST", "/api/admin/users", { token: admin, body: { username: "DANA" } })).status).toBe(409);
    expect((await t.call("POST", "/api/admin/users", { token: admin, body: { username: "x", password: "short" } })).status).toBe(400);
    const dana = (await login("dana", "dana-pass-1")).body.token;
    expect((await t.call("GET", "/api/me", { token: dana })).body.user.username).toBe("dana");
    // not an admin
    expect((await t.call("GET", "/api/admin/users", { token: dana })).status).toBe(403);
    // reset password + disable
    await t.call("PATCH", `/api/admin/users/${mk.body.id}`, { token: admin, body: { password: "new-pass-22" } });
    expect((await login("dana", "dana-pass-1")).status).toBe(401);
    expect((await login("dana", "new-pass-22")).status).toBe(201);
    await t.call("PATCH", `/api/admin/users/${mk.body.id}`, { token: admin, body: { disabled: true } });
    expect((await login("dana", "new-pass-22")).status).toBe(401);
    expect((await t.call("GET", "/api/me", { token: dana })).status).toBe(403);
    // the last admin stays an admin
    const me = (await t.call("GET", "/api/me/account", { token: admin })).body;
    expect((await t.call("PATCH", `/api/admin/users/${me.id}`, { token: admin, body: { isAdmin: false } })).status).toBe(400);
  });

  it("changes your own password", async () => {
    const tok = (await login("admin", "admin-password-1")).body.token;
    expect((await t.call("PUT", "/api/me/password", { token: tok, body: { current: "wrong", password: "another-pass" } })).status).toBe(400);
    expect((await t.call("PUT", "/api/me/password", { token: tok, body: { current: "admin-password-1", password: "another-pass" } })).status).toBe(204);
    expect((await login("admin", "another-pass")).status).toBe(201);
  });

  it("links Tinyauth sign-ins to Racky accounts", async () => {
    await t.call("POST", "/api/admin/users", { token: admin, body: { username: "sam", password: "sam-pass-11", email: "sam@example.com" } });
    // same username
    expect((await t.call("GET", "/api/me", { user: "sam" })).body.user.username).toBe("sam");
    // same email, different Tinyauth name
    const byEmail = await t.call("GET", "/api/me", { headers: { "remote-user": "samuel", "remote-email": "SAM@example.com" } });
    expect(byEmail.body.user.username).toBe("sam");
    // unknown Tinyauth user gets an account (no password yet) and can set one
    const r = await t.call("GET", "/api/me", { user: "newbie" });
    expect(r.body.user.username).toBe("newbie");
    expect((await t.call("PUT", "/api/me/password", { user: "newbie", body: { password: "first-pass-1" } })).status).toBe(204);
    expect((await login("newbie", "first-pass-1")).status).toBe(201);
    // the admin links a Tinyauth name explicitly
    const accts = (await t.call("GET", "/api/admin/users", { token: admin })).body.users;
    const sam = accts.find((a: any) => a.username === "sam");
    await t.call("PATCH", `/api/admin/users/${sam.id}`, { token: admin, body: { proxyUsername: "s.jones" } });
    expect((await t.call("GET", "/api/me", { user: "s.jones" })).body.user.username).toBe("sam");
  });

  it("refuses unknown Tinyauth users when auto-create is off", async () => {
    const s = setup({ RACKY_PROXY_CREATE_USERS: "false" });
    expect((await s.call("GET", "/api/me", { user: "stranger" })).status).toBe(403);
    s.cleanup();
  });

  it("links a Tinyauth-made account to an existing one and moves its notes", async () => {
    await t.call("POST", "/api/admin/users", { token: admin, body: { username: "pat", password: "pat-pass-11" } });
    // Tinyauth name "patty" doesn't match, so it gets its own account; pat writes a note there
    const nb = (await t.call("POST", "/api/notebooks", { user: "patty", body: { title: "Patty's" } })).body;
    await t.call("POST", "/api/notes", { user: "patty", body: { notebookId: nb.id, content: "made via tinyauth" } });
    expect((await t.call("POST", "/api/me/link", { user: "patty", body: { username: "pat", password: "nope" } })).status).toBe(400);
    const linked = await t.call("POST", "/api/me/link", { user: "patty", body: { username: "pat", password: "pat-pass-11" } });
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({ username: "pat", proxyUsername: "patty" });
    // now Tinyauth "patty" is pat, and pat owns the note
    expect((await t.call("GET", "/api/me", { user: "patty" })).body.user.username).toBe("pat");
    const pat = (await login("pat", "pat-pass-11")).body.token;
    const notes = (await t.call("GET", "/api/notes", { token: pat })).body.notes;
    expect(notes.map((n: any) => n.title)).toContain("made via tinyauth");
    expect((await t.call("GET", "/api/admin/users", { token: admin })).body.users.map((u: any) => u.username)).not.toContain("patty");
  });

  it("lets the admin merge accounts", async () => {
    const a = (await t.call("POST", "/api/admin/users", { token: admin, body: { username: "old-me" } })).body;
    const b = (await t.call("POST", "/api/admin/users", { token: admin, body: { username: "me", password: "me-pass-111" } })).body;
    const oldTok = t.tokenFor("old-me");
    const nb = (await t.call("POST", "/api/notebooks", { token: oldTok, body: { title: "Old stuff" } })).body;
    const m = await t.call("POST", `/api/admin/users/${a.id}/merge`, { token: admin, body: { intoId: b.id } });
    expect(m.status).toBe(200);
    expect(m.body.proxyUsername).toBe("old-me");
    const me = (await login("me", "me-pass-111")).body.token;
    expect((await t.call("GET", `/api/notebooks/${nb.id}`, { token: me })).body.role).toBe("owner");
    // old-me's API token now belongs to "me"
    expect((await t.call("GET", "/api/me", { token: oldTok })).body.user.username).toBe("me");
  });
});
