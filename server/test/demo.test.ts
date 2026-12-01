import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
let admin: string;
beforeEach(() => { t = setup(); admin = t.tokenFor("alice"); /* first user: admin */ });
afterEach(() => t.cleanup());

describe("demo notebooks", () => {
  it("adds a doc site, a project board and an AI playground, once", async () => {
    expect((await t.call("POST", "/api/admin/demo", { token: t.tokenFor("bob"), body: {} })).status).toBe(403);
    const r = await t.call("POST", "/api/admin/demo", { token: admin, body: { repoDocs: false } });
    expect(r.status).toBe(201);
    expect(r.body.made.map((n: any) => n.slug)).toEqual(["homelab-apps", "project-tracker", "ai-playground"]);

    // The doc site is public, with its home page, nested app pages and working wiki links.
    const pub = await t.call("GET", "/api/public/homelab-apps");
    expect(pub.status).toBe(200);
    const notes = (await t.call("GET", "/api/notes?notebook=homelab-apps&limit=100", { token: admin })).body.notes;
    const byTitle = Object.fromEntries(notes.map((n: any) => [n.title, n]));
    expect(byTitle["Dendrop"].parentId).toBe(byTitle["Apps"].id);
    const links = (await t.call("GET", `/api/notes/${byTitle["Welcome"].id}/links`, { token: admin })).body;
    expect(links.outgoing.filter((l: any) => !l.note)).toEqual([]);

    // The tracker has properties and three views.
    const db = (await t.call("GET", "/api/notebooks/project-tracker/database", { token: admin })).body;
    expect(db.views.map((v: any) => v.layout)).toEqual(["board", "table", "calendar"]);
    expect(JSON.stringify(db)).toContain("Building");

    // The playground's pinned notes are what an agent sees first.
    const s = (await t.call("GET", "/api/search?q=AGENTS", { token: admin })).body;
    expect(JSON.stringify(s)).toContain("agents-md");

    const again = await t.call("POST", "/api/admin/demo", { token: admin, body: { repoDocs: false } });
    expect(again.body.made).toEqual([]);
    expect(again.body.skipped).toEqual(["homelab-apps", "project-tracker", "ai-playground"]);
  });
});
