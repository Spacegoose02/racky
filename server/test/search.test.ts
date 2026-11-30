import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { parseQuery, parseWhen } from "../src/services/search.js";
import { renderTemplate, templateVars } from "../src/services/templates.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const post = async (body: Record<string, unknown>) => (await t.call("POST", "/api/notes", { token: tok, body })).body;
const search = async (q: string, token = tok) =>
  (await t.call("GET", `/api/search?q=${encodeURIComponent(q)}`, { token })).body.results.map((r: any) => r.title).sort();

describe("smart search", () => {
  it("parses filters", () => {
    const p = parseQuery('docker "compose file" -swarm #work -#old notebook:homelab is:pinned has:open-task after:2026-01-01 sort:title is:nope');
    expect(p.words).toEqual(["docker"]);
    expect(p.phrases).toEqual(["compose file"]);
    expect(p.exclude).toEqual(["swarm"]);
    expect(p.tags).toEqual(["work"]);
    expect(p.notTags).toEqual(["old"]);
    expect(p.notebooks).toEqual(["homelab"]);
    expect(p.is).toEqual(["pinned"]);
    expect(p.has).toEqual(["open-task"]);
    expect(p.after).toBe("2026-01-01T00:00:00.000Z");
    expect(p.sort).toBe("title");
    expect(p.unknown).toEqual(["is:nope"]);
    expect(parseWhen("7d", new Date("2026-11-30T10:00:00Z"))).toBe("2026-11-23T10:00:00.000Z");
    expect(parseWhen("yesterday", new Date("2026-11-30T10:00:00Z"))).toBe("2026-11-29T00:00:00.000Z");
  });

  it("filters by words, phrases, tags, notebooks, kinds and tasks", async () => {
    const home = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Homelab" } })).body;
    const work = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Work" } })).body;
    await post({ notebookId: home.id, content: "# Docker\n\nThe compose file lives here. #infra\n\n- [ ] update images" });
    await post({ notebookId: home.id, content: "# Swarm\n\ndocker swarm notes #infra #old" });
    await post({ notebookId: work.id, content: "# Standup\n\ndocker talk #meeting\n\n- [x] done", pinned: true });
    await post({ notebookId: work.id, content: "quick docker memo", kind: "memo" });

    expect(await search("docker")).toEqual(["Docker", "Standup", "Swarm", "quick docker memo"]);
    expect(await search('"compose file"')).toEqual(["Docker"]);
    expect(await search('"file compose"')).toEqual([]);
    expect(await search("docker -swarm")).toEqual(["Docker", "Standup", "quick docker memo"]);
    expect(await search("#infra")).toEqual(["Docker", "Swarm"]);
    expect(await search("#infra -#old")).toEqual(["Docker"]);
    expect(await search("notebook:work")).toEqual(["Standup", "quick docker memo"]);
    expect(await search("docker nb:Homelab")).toEqual(["Docker", "Swarm"]);
    expect(await search("kind:memo")).toEqual(["quick docker memo"]);
    expect(await search("is:pinned")).toEqual(["Standup"]);
    expect(await search("has:task")).toEqual(["Docker", "Standup"]);
    expect(await search("has:open-task")).toEqual(["Docker"]);
    expect(await search("title:swa")).toEqual(["Swarm"]);
    expect(await search("after:2000-01-01 kind:note")).toEqual(["Docker", "Standup", "Swarm"]);
    expect(await search("before:2000-01-01")).toEqual([]);
    expect(await search("")).toEqual([]);
    expect((await t.call("GET", "/api/search?q=notebook:nope", { token: tok })).status).toBe(400);

    // other people's notes never show up
    const bob = t.tokenFor("bob");
    expect(await search("docker", bob)).toEqual([]);
    expect(await search("#infra", bob)).toEqual([]);
  });

  it("saves searches per person", async () => {
    const s = (await t.call("POST", "/api/searches", { token: tok, body: { name: "Open tasks", query: "has:open-task" } })).body;
    expect(s.name).toBe("Open tasks");
    await t.call("POST", "/api/searches", { token: tok, body: { name: "Agenda", query: "#meeting", position: 1 } });
    let list = (await t.call("GET", "/api/searches", { token: tok })).body.searches;
    expect(list.map((x: any) => x.name)).toEqual(["Agenda", "Open tasks"]);
    const upd = (await t.call("PATCH", `/api/searches/${s.id}`, { token: tok, body: { query: "has:task" } })).body;
    expect(upd.query).toBe("has:task");

    const bob = t.tokenFor("bob");
    expect((await t.call("GET", "/api/searches", { token: bob })).body.searches).toEqual([]);
    expect((await t.call("DELETE", `/api/searches/${s.id}`, { token: bob })).status).toBe(404);
    expect((await t.call("DELETE", `/api/searches/${s.id}`, { token: tok })).status).toBe(204);
    list = (await t.call("GET", "/api/searches", { token: tok })).body.searches;
    expect(list).toHaveLength(1);
  });
});

describe("templates and daily notes", () => {
  it("fills placeholders and strips template tags", () => {
    const v = templateVars({ date: "2026-11-30", time: "09:15", title: "Sprint" });
    expect(v.weekday).toBe("Monday");
    expect(v.yesterday).toBe("2026-11-29");
    expect(v.week).toBe("49");
    expect(renderTemplate("# {{title}} #template/meeting\n\n{{longdate}} at {{time}} {{unknown}}\n", v)).toBe(
      "# Sprint\n\nMonday, 30 November 2026 at 09:15 {{unknown}}\n",
    );
  });

  it("makes notes from templates", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Work" } })).body;
    const tpl = await post({ notebookId: nb.id, content: "# Meeting\n\n#template/meeting\n\nDate: {{date}}\n\n## Attendees\n" });
    await post({ notebookId: nb.id, content: "# Not a template" });
    const list = (await t.call("GET", "/api/templates", { token: tok })).body.templates;
    expect(list.map((x: any) => [x.title, x.templateName])).toEqual([["Meeting", "meeting"]]);

    const made = (await t.call("POST", "/api/notes/from-template", { token: tok, body: { templateId: tpl.id, notebookId: nb.id, title: "Planning", date: "2026-12-01" } })).body;
    expect(made.title).toBe("Planning");
    expect(made.tags).toEqual([]);
    const full = (await t.call("GET", `/api/notes/${made.id}`, { token: tok })).body;
    expect(full.content).toBe("# Planning\n\nDate: 2026-12-01\n\n## Attendees\n");

    // bob can't use alice's private template or write to her notebook
    const bob = t.tokenFor("bob");
    expect((await t.call("POST", "/api/notes/from-template", { token: bob, body: { templateId: tpl.id, notebookId: nb.id } })).status).toBe(404);
  });

  it("finds or makes the daily note, using the daily template", async () => {
    expect((await t.call("GET", "/api/daily?date=2026-11-30", { token: tok })).body.note).toBeNull();
    const first = await t.call("POST", "/api/daily", { token: tok, body: { date: "2026-11-30" } });
    expect(first.status).toBe(201);
    expect(first.body.note.title).toBe("2026-11-30");
    expect(first.body.note.content).toContain("Monday, 30 November 2026");
    const again = await t.call("POST", "/api/daily", { token: tok, body: { date: "2026-11-30" } });
    expect(again.status).toBe(200);
    expect(again.body.note.id).toBe(first.body.note.id);

    // a #template/daily note becomes the daily template
    const prefs = (await t.call("GET", "/api/me/prefs", { token: tok })).body;
    expect(prefs.dailyNotebook).toBe(first.body.note.notebookId);
    await post({ notebookId: prefs.dailyNotebook, content: "# Day #template/daily\n\n{{weekday}} · ← [[{{yesterday}}]]\n" });
    const next = (await t.call("POST", "/api/daily", { token: tok, body: { date: "2026-12-01" } })).body.note;
    expect(next.content).toBe("# 2026-12-01\n\nTuesday · ← [[2026-11-30]]\n");

    const days = (await t.call("GET", "/api/daily?month=2026-12", { token: tok })).body.days;
    expect(days.map((d: any) => d.date)).toEqual(["2026-12-01"]);
    expect((await t.call("GET", "/api/daily?date=nope", { token: tok })).status).toBe(400);

    // each person has their own
    const bob = t.tokenFor("bob");
    const bobs = (await t.call("POST", "/api/daily", { token: bob, body: { date: "2026-11-30" } })).body.note;
    expect(bobs.id).not.toBe(first.body.note.id);
    expect(bobs.content).not.toContain("←");
  });
});
