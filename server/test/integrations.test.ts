import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { setup } from "./helpers.js";
import { globToRegExp, parseFrontMatter, rewriteLinks } from "../src/services/markdown.js";
import { parseRepoUrl, slugForPath } from "../src/services/sources.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

async function nb(title: string, extra: object = {}) {
  return (await t.call("POST", "/api/notebooks", { token: tok, body: { title, ...extra } })).body;
}

/** A fake GitHub: repo files keyed by path; `sha` changes when content changes. */
function fakeGithub(files: Record<string, string>, calls: string[] = []) {
  const sha = (s: string) => String(s.length) + ":" + s.slice(0, 8);
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "https://api.github.com/repos/goose/bingebandit") return Response.json({ default_branch: "main" });
    if (url.startsWith("https://api.github.com/repos/goose/bingebandit/git/trees/main"))
      return Response.json({ tree: Object.entries(files).map(([path, c]) => ({ path, type: "blob", sha: sha(c) })) });
    const m = url.match(/^https:\/\/raw\.githubusercontent\.com\/goose\/bingebandit\/main\/(.+)$/);
    if (m && files[decodeURIComponent(m[1]!)] !== undefined) return new Response(files[decodeURIComponent(m[1]!)]);
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
}

describe("helpers", () => {
  it("parses repo urls and paths", () => {
    expect(parseRepoUrl("https://github.com/goose/bingebandit")).toEqual({ kind: "github", baseUrl: "https://github.com", repo: "goose/bingebandit" });
    expect(parseRepoUrl("https://git.sgiu.net/underwood02/racky.git")).toEqual({ kind: "forgejo", baseUrl: "https://git.sgiu.net", repo: "underwood02/racky" });
    expect(slugForPath("docs/setup/install.md")).toBe("setup-install");
    expect(slugForPath("README.md")).toBe("readme");
    expect(globToRegExp("docs").test("docs/a/b.md")).toBe(true);
    expect(globToRegExp("*.md").test("docs/a.md")).toBe(false);
    expect(globToRegExp("**/*.md").test("docs/a.md")).toBe(true);
  });
  it("parses front matter", () => {
    const r = parseFrontMatter('---\ntitle: "Hi"\ntags: [a, b]\nlist:\n  - x\n  - y\n---\nbody');
    expect(r.data).toEqual({ title: "Hi", tags: ["a", "b"], list: ["x", "y"] });
    expect(r.body).toBe("body");
  });
  it("rewrites only relative links, not code", async () => {
    const out = await rewriteLinks("![a](img/a.png) [b](https://x.y) [c](other.md#x)\n```\n![z](z.png)\n```", async (t) => `R(${t})`);
    expect(out).toBe("![a](R(img/a.png)) [b](https://x.y) [c](R(other.md#x))\n```\n![z](z.png)\n```");
  });
});

describe("repo docs", () => {
  it("imports, links, re-syncs and removes docs", async () => {
    const guides = await nb("BingeBandit", { visibility: "public" });
    const files: Record<string, string> = {
      "README.md": "# BingeBandit\nSee [install](docs/install.md) and ![logo](assets/logo.png)",
      "docs/install.md": "# Install\nBack to [readme](../README.md#top). Source: [server](../server/index.js)",
      "docs/old.md": "# Old page",
      "assets/logo.png": "PNGDATA",
      "server/index.js": "code",
      "src/notes.md": "not matched by the default paths",
    };
    const calls: string[] = [];
    t.ctx.fetch = fakeGithub(files, calls);
    const src = await t.call("POST", "/api/sources", { token: tok, body: { url: "https://github.com/goose/bingebandit", notebookId: guides.id } });
    expect(src.status).toBe(201);
    expect(src.body.paths).toEqual(["README.md", "docs/**"]);

    const s1 = await t.call("POST", `/api/sources/${src.body.id}/sync`, { token: tok });
    expect(s1.body).toMatchObject({ ref: "main", docs: 3, created: 3, updated: 0, files: 1 });

    const readme = await t.call("GET", "/api/public/bingebandit/readme");
    expect(readme.body.note.title).toBe("BingeBandit");
    expect(readme.body.note.pinned).toBe(true);
    expect(readme.body.note.content).toContain("[install](/bingebandit/install)");
    const img = readme.body.note.content.match(/\/api\/attachments\/([0-9a-f]{24})/)![0];
    const pic = await t.call("GET", img); // public notebook, so its images are public
    expect(pic.status).toBe(200);
    expect(pic.body).toBe("PNGDATA");
    const install = await t.call("GET", "/api/public/bingebandit/install");
    expect(install.body.note.content).toContain("[readme](/bingebandit/readme#top)");
    expect(install.body.note.content).toContain("https://github.com/goose/bingebandit/blob/main/server/index.js");

    // Second sync: nothing changed, nothing re-downloaded.
    calls.length = 0;
    const s2 = await t.call("POST", `/api/sources/${src.body.id}/sync`, { token: tok });
    expect(s2.body).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    expect(calls.some((u) => u.includes("raw.githubusercontent"))).toBe(false);

    // Upstream edits one file and deletes another.
    files["docs/install.md"] = "# Install\nNew steps";
    delete files["docs/old.md"];
    const s3 = await t.call("POST", `/api/sources/${src.body.id}/sync`, { token: tok });
    expect(s3.body).toMatchObject({ created: 0, updated: 1, removed: 1 });
    expect((await t.call("GET", "/api/public/bingebandit/install")).body.note.content).toContain("New steps");
    expect((await t.call("GET", "/api/public/bingebandit/old")).status).toBe(404);

    const list = await t.call("GET", "/api/sources", { token: tok });
    expect(list.body.sources[0]).toMatchObject({ lastStatus: "0 new, 1 updated, 1 removed", hasToken: false });
  });

  it("reports upstream errors clearly", async () => {
    const n = await nb("X");
    t.ctx.fetch = (async () => new Response("no", { status: 404 })) as typeof fetch;
    const src = await t.call("POST", "/api/sources", { token: tok, body: { url: "https://github.com/goose/missing", notebookId: n.id } });
    const r = await t.call("POST", `/api/sources/${src.body.id}/sync`, { token: tok });
    expect(r.status).toBe(502);
    expect(r.body.message).toMatch(/404.*private repo/);
    expect((await t.call("GET", "/api/sources", { token: tok })).body.sources[0].lastStatus).toBe("error");
  });

  it("is per user", async () => {
    const n = await nb("X");
    const src = await t.call("POST", "/api/sources", { token: tok, body: { url: "https://github.com/goose/x", notebookId: n.id, token: "secret" } });
    expect(src.body.hasToken).toBe(true);
    expect(JSON.stringify(src.body)).not.toContain("secret");
    const bob = t.tokenFor("bob");
    expect((await t.call("POST", `/api/sources/${src.body.id}/sync`, { token: bob })).status).toBe(404);
  });
});

describe("import and export", () => {
  it("round-trips a notebook through a zip", async () => {
    const a = await nb("Home Lab");
    const n = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: a.id, content: "# Router\nSettings #network", pinned: true } })).body;
    const up = await t.call("POST", `/api/notes/${n.id}/attachments?filename=${encodeURIComponent("my shot.png")}`, { token: tok, raw: "IMG", headers: { "content-type": "image/png" } });
    await t.call("PATCH", `/api/notes/${n.id}`, { token: tok, body: { content: `# Router\nSettings #network\n![shot](${up.body.url})` } });

    const res = await t.app.request(`/api/notebooks/${a.id}/export`, { headers: { authorization: `Bearer ${tok}` } });
    expect(res.headers.get("content-type")).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(["attachments/" + up.body.id + "/my shot.png", "notebook.json", "notes/router.md"].sort());
    const md = strFromU8(files["notes/router.md"]!);
    expect(md).toContain('title: "Router"');
    expect(md).toContain("pinned: true");
    expect(md).toContain(`![shot](../attachments/${up.body.id}/my%20shot.png)`);

    // Import into a fresh notebook: note, pin, tag and picture come back.
    const b = await nb("Restored");
    const zip = zipSync(files);
    const imp = await t.call("POST", `/api/notebooks/${b.id}/import?filename=export.zip`, { token: tok, raw: zip });
    expect(imp.body).toMatchObject({ created: 1, updated: 0, attachments: 1 });
    const list = (await t.call("GET", `/api/notes?notebook=${b.id}&full=true`, { token: tok })).body.notes;
    expect(list[0]).toMatchObject({ title: "Router", pinned: true, tags: ["network"] });
    const pic = list[0].content.match(/\/api\/attachments\/[0-9a-f]{24}/)![0];
    expect((await t.call("GET", pic, { token: tok })).body).toBe("IMG");

    // Importing again updates instead of duplicating.
    const again = await t.call("POST", `/api/notebooks/${b.id}/import?filename=export.zip`, { token: tok, raw: zip });
    expect(again.body).toMatchObject({ created: 0, updated: 1 });
  });

  it("imports an Obsidian-style vault with wiki links and front-matter tags", async () => {
    const v = await nb("Vault");
    const zip = zipSync({
      "MyVault/Daily.md": strToU8("---\ntags: [journal, home/garden]\n---\nWatered plants. See [[Plants|my plants]]."),
      "MyVault/Plants.md": strToU8("# Plants\n![[ignored]]\n![tomato](img/tomato.jpg)"),
      "MyVault/img/tomato.jpg": strToU8("JPG"),
      "MyVault/.obsidian/app.json": strToU8("{}"),
    });
    const r = await t.call("POST", `/api/notebooks/${v.id}/import?filename=vault.zip`, { token: tok, raw: zip });
    expect(r.body).toMatchObject({ created: 2, attachments: 1 });
    const notes = (await t.call("GET", `/api/notes?notebook=${v.id}&full=true`, { token: tok })).body.notes;
    const daily = notes.find((n: any) => n.slug === "daily");
    expect(daily.tags).toEqual(["home/garden", "journal"]);
    expect(daily.content).toContain("[my plants](/vault/plants)");
  });

  it("imports several files picked together: pictures and PDFs get notes, linked pictures show inline", async () => {
    const v = await nb("Trip");
    const zip = zipSync({
      "plan.md": strToU8("# Plan\n![map](map.png)"),
      "map.png": strToU8("PNG"),
      "beach.jpg": strToU8("JPG"),
      "tickets.pdf": strToU8("%PDF"),
    });
    const r = await t.call("POST", `/api/notebooks/${v.id}/import?filename=files.zip&loose=1`, { token: tok, raw: zip });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ created: 3, attachments: 3, notes: 3 });
    const notes = (await t.call("GET", `/api/notes?notebook=${v.id}&full=true`, { token: tok })).body.notes;
    const by = (title: string) => notes.find((n: any) => n.title === title);
    expect(by("Plan").content).toMatch(/!\[map\]\(\/api\/attachments\/[0-9a-f]{24}\)/);
    expect(by("beach").content).toMatch(/!\[beach\.jpg\]\(\/api\/attachments\//);
    expect(by("tickets").content).toMatch(/\[📎 tickets\.pdf\]\(\/api\/attachments\//);
    // Only pictures, no markdown at all, works too; importing again updates instead of duplicating.
    const pics = zipSync({ "a.png": strToU8("A"), "b.png": strToU8("B") });
    const p = await nb("Pics");
    expect((await t.call("POST", `/api/notebooks/${p.id}/import?filename=files.zip&loose=1`, { token: tok, raw: pics })).body).toMatchObject({ created: 2 });
    expect((await t.call("POST", `/api/notebooks/${p.id}/import?filename=files.zip&loose=1`, { token: tok, raw: pics })).body).toMatchObject({ created: 0, updated: 2 });
    // Without loose, a zip with no markdown is still refused.
    expect((await t.call("POST", `/api/notebooks/${p.id}/import?filename=files.zip`, { token: tok, raw: pics })).status).toBe(400);
  });

  it("guesses a file's type from its name when the browser sends none", async () => {
    const v = await nb("Guess");
    const note = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: v.id, content: "x" } })).body;
    const up = await t.call("POST", `/api/notes/${note.id}/attachments?filename=photo.webp`, { token: tok, raw: "WEBP", headers: { "content-type": "application/octet-stream" } });
    expect(up.body.mime).toBe("image/webp");
    const png = await t.call("POST", `/api/notes/${note.id}/attachments?filename=x.png`, { token: tok, raw: "P", headers: { "content-type": "image/png" } });
    expect(png.body.mime).toBe("image/png");
  });

  it("imports a single markdown file and rejects other types", async () => {
    const v = await nb("Inbox");
    const r = await t.call("POST", `/api/notebooks/${v.id}/import?filename=todo.md`, { token: tok, raw: "# Todo\n- [ ] x" });
    expect(r.body.created).toBe(1);
    expect((await t.call("POST", `/api/notebooks/${v.id}/import?filename=a.exe`, { token: tok, raw: "MZ" })).status).toBe(400);
  });
});
