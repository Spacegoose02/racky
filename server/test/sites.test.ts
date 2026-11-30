import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let tok: string;
let bob: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); bob = t.tokenFor("bob"); });
afterEach(() => t.cleanup());

async function docs() {
  const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs", visibility: "public" } })).body;
  const a = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "# Install\nRun the installer with docker compose." } })).body;
  const b = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "# Config\nSet RACKY_PORT.", parentId: a.id } })).body;
  await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content: "# Secret plans", visibility: "private" } });
  return { nb, a, b };
}

describe("doc sites", () => {
  it("saves site settings, owner only, and shows them on the public site", async () => {
    const { nb } = await docs();
    const r = await t.call("PATCH", `/api/notebooks/${nb.id}/site`, {
      token: tok,
      body: { title: "Racky Docs", logo: "🦝", theme: "laser", footer: "© us", domain: "https://Docs.Example.com/" },
    });
    expect(r.status).toBe(200);
    expect(r.body.site).toMatchObject({ title: "Racky Docs", logo: "🦝", theme: "laser", domain: "docs.example.com" });
    expect((await t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: tok, body: { domain: "not a domain" } })).status).toBe(400);
    expect((await t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: tok, body: { theme: "plaid" } })).status).toBe(400);
    expect((await t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: bob, body: { title: "mine" } })).status).toBe(403);

    const pub = (await t.call("GET", "/api/public/docs")).body;
    expect(pub.site).toMatchObject({ title: "Racky Docs", logo: "🦝", theme: "laser", footer: "© us" });
    expect(pub.site.domain).toBeUndefined();
    expect(pub.versions).toEqual([]);

    // two notebooks can't share a domain
    const other = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Other", visibility: "public" } })).body;
    expect((await t.call("PATCH", `/api/notebooks/${other.id}/site`, { token: tok, body: { domain: "docs.example.com" } })).status).toBe(409);
  });

  it("publishes frozen versions that don't change when the live pages do", async () => {
    const { nb, a } = await docs();
    const v1 = await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: tok, body: { label: "v1.0", notes: "First release" } });
    expect(v1.status).toBe(201);
    expect(v1.body.pages).toBe(2); // the private note is left out
    expect((await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: tok, body: { label: "v1.0" } })).status).toBe(409);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: tok, body: { label: "latest" } })).status).toBe(400);
    expect((await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: tok, body: { label: "has space" } })).status).toBe(400);

    await t.call("PATCH", `/api/notes/${a.id}`, { token: tok, body: { content: "# Install\nUse the new installer." } });

    const live = (await t.call("GET", "/api/public/docs/install")).body;
    expect(live.note.content).toContain("new installer");
    const old = await t.call("GET", "/api/public/docs/v/v1.0/install");
    expect(old.status).toBe(200);
    expect(old.body.note.content).toContain("docker compose");
    expect(old.body.version.label).toBe("v1.0");

    const site = (await t.call("GET", "/api/public/docs/v/v1.0")).body;
    expect(site.notes.map((n: any) => n.title).sort()).toEqual(["Config", "Install"]);
    expect(site.notes.find((n: any) => n.title === "Config").parentId).toBe(a.id);
    expect((await t.call("GET", "/api/public/docs")).body.versions.map((v: any) => v.label)).toEqual(["v1.0"]);

    expect((await t.call("GET", "/api/public/docs/v/v9/install")).status).toBe(404);
    expect((await t.call("GET", "/api/public/docs/v/v1.0/secret-plans")).status).toBe(404);

    // viewers can't publish; owner can delete
    expect((await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: bob, body: { label: "v2" } })).status).toBe(403);
    expect((await t.call("DELETE", `/api/notebooks/${nb.id}/versions/v1.0`, { token: tok })).status).toBe(204);
    expect((await t.call("GET", "/api/public/docs/v/v1.0/install")).status).toBe(404);
  });

  it("searches a site's public pages, live or versioned", async () => {
    const { nb, a } = await docs();
    await t.call("POST", `/api/notebooks/${nb.id}/versions`, { token: tok, body: { label: "v1" } });
    await t.call("PATCH", `/api/notes/${a.id}`, { token: tok, body: { content: "# Install\nUse podman now." } });
    const hits = (q: string, v = "") => t.call("GET", `/api/public/docs/search?q=${encodeURIComponent(q)}${v ? `&v=${v}` : ""}`);
    expect((await hits("podman")).body.results.map((r: any) => r.slug)).toEqual(["install"]);
    expect((await hits("podman", "v1")).body.results).toEqual([]);
    expect((await hits("docker", "v1")).body.results[0].snippet).toContain("docker compose");
    expect((await hits("secret")).body.results).toEqual([]);
  });

  it("serves only the public site on a custom domain", async () => {
    const { nb } = await docs();
    await t.call("PATCH", `/api/notebooks/${nb.id}/site`, { token: tok, body: { domain: "docs.example.com" } });
    const host = { host: "docs.example.com" };
    expect((await t.call("GET", "/api/public/docs", { headers: host })).status).toBe(200);
    expect((await t.call("GET", "/api/public/docs/install", { headers: host })).status).toBe(200);
    expect((await t.call("GET", "/api/notebooks", { token: tok, headers: host })).status).toBe(404);
    expect((await t.call("GET", "/api/me", { token: tok, headers: host })).status).toBe(404);
    expect((await t.call("POST", "/mcp", { token: tok, headers: host, body: {} })).status).toBe(404);
    // another notebook's public pages aren't served there either
    await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Blog", visibility: "public" } });
    expect((await t.call("GET", "/api/public/blog", { headers: host })).status).toBe(404);
    // the main address is unaffected
    expect((await t.call("GET", "/api/notebooks", { token: tok })).status).toBe(200);
  });
});
