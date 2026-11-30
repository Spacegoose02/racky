import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import * as ON from "../src/services/onenote.js";
import { upsertUser } from "../src/services/users.js";

const CLIENT = "11111111-2222-3333-4444-555555555555";
const G = "https://graph.microsoft.com/v1.0";
let t: ReturnType<typeof setup>;
let tok: string;

/** A tiny fake of Microsoft sign-in and the Graph OneNote API. */
function fakeMicrosoft() {
  const state = { approved: false, throttled: 1, pageModified: "2026-01-01T00:00:00Z", pageHtml: "", resourceFetches: 0 };
  const res = (rid: string) => `${G}/users('u1')/onenote/resources/${rid}/$value`;
  state.pageHtml = `<html><head><title>Packing list</title></head><body><div>
    <p>Bring <b>boots</b></p><p data-tag="to-do">Book hotel</p>
    <img alt="map" src="${res("img-1")}" data-src-type="image/png" />
    <object data-attachment="plan.pdf" type="application/pdf" data="${res("file-1")}" />
  </div></body></html>`;
  t.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = new URLSearchParams(String(init?.body ?? ""));
    if (url.endsWith("/devicecode")) return Response.json({ device_code: "dc", user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/devicelogin", expires_in: 900, interval: 0 });
    if (url.endsWith("/token")) {
      if (body.get("grant_type")?.endsWith("device_code")) {
        return state.approved ? Response.json({ access_token: "at1", refresh_token: "rt1", expires_in: 3600 }) : Response.json({ error: "authorization_pending" }, { status: 400 });
      }
      return Response.json({ access_token: "at2", refresh_token: "rt2", expires_in: 3600 });
    }
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    if (!auth?.startsWith("Bearer at")) return Response.json({ error: { message: "unauthorized" } }, { status: 401 });
    const u = new URL(url);
    if (u.pathname === "/v1.0/me") return Response.json({ mail: "me@example.com" });
    if (u.pathname === "/v1.0/me/onenote/sections") {
      if (!u.searchParams.has("$skiptoken"))
        return Response.json({ value: [{ id: "s1", displayName: "Travel", parentNotebook: { id: "nb1", displayName: "Personal" }, parentSectionGroup: null }], "@odata.nextLink": `${G}/me/onenote/sections?$skiptoken=2` });
      return Response.json({ value: [{ id: "s2", displayName: "Recipes", parentNotebook: { id: "nb1", displayName: "Personal" }, parentSectionGroup: { id: "g", displayName: "Home" } }] });
    }
    if (u.pathname === "/v1.0/me/onenote/sections/s1/pages")
      return Response.json({ value: [{ id: "p1", title: "Packing list", createdDateTime: "2025-05-01T10:00:00Z", lastModifiedDateTime: state.pageModified }] });
    if (u.pathname === "/v1.0/me/onenote/pages/p1/content") {
      if (state.throttled-- > 0) return new Response("", { status: 429, headers: { "Retry-After": "1" } });
      return new Response(state.pageHtml, { headers: { "content-type": "text/html" } });
    }
    if (u.pathname.includes("/onenote/resources/")) {
      state.resourceFetches++;
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": u.pathname.includes("img") ? "image/png" : "application/pdf" } });
    }
    return Response.json({ error: { message: "not found " + u.pathname } }, { status: 404 });
  }) as typeof fetch;
  return state;
}

beforeEach(() => {
  t = setup();
  tok = t.tokenFor("alice");
  ON.timing.sleep = async () => {};
});
afterEach(() => t.cleanup());

describe("onenote import", () => {
  it("needs an admin to set the Microsoft app id first", async () => {
    const bob = t.tokenFor("bob");
    expect((await t.call("PUT", "/api/admin/settings", { token: bob, body: { onenoteClientId: CLIENT } })).status).toBe(403);
    expect((await t.call("GET", "/api/onenote", { token: tok })).body).toMatchObject({ configured: false, connected: false });
    expect((await t.call("POST", "/api/onenote/signin", { token: tok })).status).toBe(409);
    t.ctx.db.prepare("UPDATE users SET is_admin = 1 WHERE username = 'alice'").run();
    expect((await t.call("PUT", "/api/admin/settings", { token: tok, body: { onenoteClientId: "nope" } })).status).toBe(400);
    expect((await t.call("PUT", "/api/admin/settings", { token: tok, body: { onenoteClientId: CLIENT } })).body.onenoteClientId).toBe(CLIENT);
    expect((await t.call("GET", "/api/onenote", { token: tok })).body.configured).toBe(true);
  });

  it("signs in with a device code, lists notebooks and imports pages with their files", async () => {
    t.ctx.db.prepare("INSERT INTO app_settings (key, value) VALUES ('onenote_client_id', ?)").run(CLIENT);
    const ms = fakeMicrosoft();
    const start = (await t.call("POST", "/api/onenote/signin", { token: tok })).body;
    expect(start).toMatchObject({ userCode: "ABCD-EFGH", verificationUri: "https://microsoft.com/devicelogin" });
    expect((await t.call("POST", "/api/onenote/signin/poll", { token: tok })).body.status).toBe("pending");
    ms.approved = true;
    expect((await t.call("POST", "/api/onenote/signin/poll", { token: tok })).body).toEqual({ status: "connected", account: "me@example.com" });

    const nbs = (await t.call("GET", "/api/onenote/notebooks", { token: tok })).body.notebooks;
    expect(nbs).toEqual([{ id: "nb1", name: "Personal", imported: false, sections: [
      { id: "s1", name: "Travel", group: null, modified: null },
      { id: "s2", name: "Recipes", group: "Home", modified: null },
    ] }]);

    const alice = { user: upsertUser(t.ctx, "alice"), scope: "write" as const, via: "token" as const };
    const sections = [{ id: "s1", name: "Travel", group: null, notebookId: "nb1", notebookName: "Personal" }];
    let run = ON.startImport(t.ctx, alice, { sections });
    await run.done;
    expect(run.job).toMatchObject({ state: "done", created: 1, attachments: 2, failed: 0 });

    const notes = (await t.call("GET", "/api/notes?full=1", { token: tok })).body.notes;
    expect(notes).toHaveLength(1);
    const c = notes[0].content as string;
    expect(c).toMatch(/^# Packing list\n\nBring \*\*boots\*\*\n\n- \[ \] Book hotel\n\n!\[map\]\(\/api\/attachments\/\w+\)\n\n\[plan\.pdf\]\(\/api\/attachments\/\w+\)\n\n#travel\n$/);
    expect(notes[0].createdAt).toBe("2025-05-01T10:00:00Z");
    expect((await t.call("GET", "/api/notebooks", { token: tok })).body.notebooks.map((n: any) => n.title)).toContain("Personal");
    expect((await t.call("GET", `/api/notes/${notes[0].id}/attachments`, { token: tok })).body.attachments).toHaveLength(2);

    // importing again skips unchanged pages, updates changed ones in place and reuses files
    run = ON.startImport(t.ctx, alice, { sections });
    await run.done;
    expect(run.job).toMatchObject({ created: 0, updated: 0, skipped: 1 });
    ms.pageModified = "2026-02-01T00:00:00Z";
    ms.pageHtml = ms.pageHtml.replace("boots", "boots and a hat");
    run = ON.startImport(t.ctx, alice, { sections });
    await run.done;
    expect(run.job).toMatchObject({ created: 0, updated: 1, attachments: 0 });
    expect(ms.resourceFetches).toBe(2);
    const after = (await t.call("GET", "/api/notes?full=1", { token: tok })).body.notes;
    expect(after).toHaveLength(1);
    expect(after[0].content).toContain("**boots and a hat**");
    expect((await t.call("GET", "/api/onenote/notebooks", { token: tok })).body.notebooks[0].imported).toBe(true);

    await t.call("DELETE", "/api/onenote", { token: tok });
    expect((await t.call("GET", "/api/onenote", { token: tok })).body.connected).toBe(false);
  });
});
