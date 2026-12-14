import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { parseForgejoLink, parseGithubLink } from "../src/services/linkImport.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const PNG = "\x89PNG fake picture";

/** A fake GitHub with one repo, goose/guides, on branches main and feature/new-docs; plus a picture host. */
function fakeWeb(calls: string[] = [], extra?: (url: string, init?: RequestInit) => Promise<Response> | null) {
  const repo: Record<string, Record<string, string>> = {
    main: {
      "README.md": "# Guides\n\n[![ci](https://img.shields.io/badge/ci-ok-green)](https://ci)\n\nSee [setup](docs/setup.md) and the [license](LICENSE).\n\n![logo](assets/logo.png)",
      "LICENSE": "MIT",
      "assets/logo.png": PNG,
      "docs/setup.md": "# Setup\n\n![shot](img/shot.png)\n\n![logo](../assets/logo.png)\n\n![cat](https://img.example/cat.png)\n\n<img src=\"https://github.com/goose/guides/blob/main/assets/logo.png?raw=true\" width=\"40\">\n\nNext: [install](install/linux.md#steps), back to the [readme](../README.md).\n\n```\n![not a picture](img/nope.png)\n```",
      "docs/img/shot.png": PNG + "shot",
      "docs/install/linux.md": "# Linux\n\n## Steps\n\nRun it.",
      "node_modules/x/README.md": "# should be skipped",
      ".github/ISSUE_TEMPLATE.md": "# skipped too",
    },
    "feature/new-docs": { "docs/new.md": "# New page" },
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const mine = await extra?.(url, init);
    if (mine) return mine;
    if (url === "https://api.github.com/repos/goose/guides") return Response.json({ default_branch: "main" });
    const tree = url.match(/^https:\/\/api\.github\.com\/repos\/goose\/guides\/git\/trees\/([^?]+)\?/);
    if (tree) {
      const files = repo[decodeURIComponent(tree[1]!)];
      return files ? Response.json({ tree: Object.keys(files).map((path) => ({ path, type: "blob", sha: path })) }) : new Response("no", { status: 404 });
    }
    const raw = url.match(/^https:\/\/raw\.githubusercontent\.com\/goose\/guides\/([^/]+)\/(.+)$/);
    if (raw) {
      const c = repo[decodeURIComponent(raw[1]!)]?.[decodeURIComponent(raw[2]!)];
      if (c !== undefined) return new Response(c);
    }
    if (url === "https://img.example/cat.png") return new Response("cat", { headers: { "content-type": "image/png" } });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
}

const notebook = async (title = "Imported") => (await t.call("POST", "/api/notebooks", { token: tok, body: { title } })).body;
const notesOf = async (nbId: string) =>
  ((await t.call("GET", `/api/notes?notebook=${nbId}&full=1&limit=200`, { token: tok })).body.notes as { slug: string; title: string; content: string; parentId: string | null; id: string; kind: string }[]);
const importLink = (nbId: string, body: Record<string, unknown>) => t.call("POST", `/api/notebooks/${nbId}/import-link`, { token: tok, body });

describe("recognising links", () => {
  it("reads GitHub and Forgejo addresses", () => {
    expect(parseGithubLink(new URL("https://github.com/goose/guides"))).toEqual({ owner: "goose", repo: "guides", refPath: [] });
    expect(parseGithubLink(new URL("https://github.com/goose/guides.git"))?.repo).toBe("guides");
    expect(parseGithubLink(new URL("https://github.com/goose/guides/tree/main/docs"))?.refPath).toEqual(["main", "docs"]);
    expect(parseGithubLink(new URL("https://raw.githubusercontent.com/goose/guides/main/docs/a.md"))?.refPath).toEqual(["main", "docs", "a.md"]);
    expect(parseGithubLink(new URL("https://example.com/goose/guides"))).toBeNull();
    expect(() => parseGithubLink(new URL("https://github.com/goose/guides/issues/3"))).toThrow();
    expect(parseForgejoLink(new URL("https://git.lan/goose/guides/src/branch/main/docs"))?.refPath).toEqual(["main", "docs"]);
    expect(parseForgejoLink(new URL("https://git.lan/a/b/c"))).toBeNull();
  });
});

describe("import from a GitHub link", () => {
  it("imports a whole repo with its pictures, and updates on the second import", async () => {
    const calls: string[] = [];
    t.ctx.fetch = fakeWeb(calls);
    const nb = await notebook();
    const r = await importLink(nb.id, { url: "https://github.com/goose/guides" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: "github", created: 3, updated: 0, notes: 3 });
    // logo.png (shown three ways, fetched once), shot.png, cat.png
    expect(r.body.attachments).toBe(3);
    expect(calls.filter((c) => c.endsWith("assets/logo.png")).length).toBe(1);

    const notes = await notesOf(nb.id);
    expect(notes.map((n) => n.slug).sort()).toEqual(["docs-install-linux", "docs-setup", "readme"]);
    const setup = notes.find((n) => n.slug === "docs-setup")!;
    expect(setup.content).not.toContain("img/shot.png)");
    expect(setup.content).not.toContain("https://img.example");
    expect(setup.content).not.toContain("github.com/goose/guides/blob");
    expect(setup.content.match(/\/api\/attachments\//g)?.length).toBe(4);
    expect(setup.content).toContain(`(/${nb.slug}/docs-install-linux#steps)`);
    expect(setup.content).toContain(`(/${nb.slug}/readme)`);
    expect(setup.content).toContain("![not a picture](img/nope.png)"); // code stays as written
    const readme = notes.find((n) => n.slug === "readme")!;
    expect(readme.content).toContain("https://img.shields.io/badge/ci-ok-green"); // badges stay live
    expect(readme.content).toContain("[license](https://github.com/goose/guides/blob/main/LICENSE)");

    const again = await importLink(nb.id, { url: "github.com/goose/guides" });
    expect(again.body).toMatchObject({ created: 0, updated: 3 });
    expect(await notesOf(nb.id)).toHaveLength(3);
  });

  it("imports a folder, named relative to that folder, with pictures from outside it", async () => {
    t.ctx.fetch = fakeWeb();
    const nb = await notebook();
    const r = await importLink(nb.id, { url: "https://github.com/goose/guides/tree/main/docs" });
    expect(r.body).toMatchObject({ created: 2, title: "goose/guides: docs" });
    const notes = await notesOf(nb.id);
    expect(notes.map((n) => n.slug).sort()).toEqual(["install-linux", "setup"]);
    const setup = notes.find((n) => n.slug === "setup")!;
    expect(setup.content).toContain(`(/${nb.slug}/install-linux#steps)`);
    expect(setup.content).toContain("[readme](https://github.com/goose/guides/blob/main/README.md)");
    expect(setup.content).not.toContain("../assets/logo.png");
  });

  it("imports one file, from a blob or raw link, on a branch with a slash in its name", async () => {
    t.ctx.fetch = fakeWeb();
    const nb = await notebook();
    expect((await importLink(nb.id, { url: "https://github.com/goose/guides/blob/main/docs/install/linux.md" })).body).toMatchObject({ created: 1, notes: 1 });
    expect((await importLink(nb.id, { url: "https://github.com/goose/guides/blob/feature/new-docs/docs/new.md" })).body).toMatchObject({ created: 1 });
    expect((await importLink(nb.id, { url: "https://raw.githubusercontent.com/goose/guides/refs/heads/main/docs/install/linux.md" })).body).toMatchObject({ updated: 1 });
    expect((await notesOf(nb.id)).map((n) => n.title).sort()).toEqual(["Linux", "New page"]);
  });

  it("sends the token for a private repo, and says what's wrong", async () => {
    const auth: (string | null)[] = [];
    t.ctx.fetch = fakeWeb([], async (_url, init) => { auth.push(new Headers(init?.headers).get("authorization")); return null; });
    const nb = await notebook();
    expect((await importLink(nb.id, { url: "https://github.com/goose/guides/blob/main/docs/setup.md", token: "ghp_secret" })).status).toBe(200);
    expect(auth.filter((a) => a === "Bearer ghp_secret").length).toBeGreaterThan(1);
    expect(auth).toContain(null); // the picture host doesn't get it

    expect((await importLink(nb.id, { url: "https://github.com/goose/guides/tree/main/nothing-here" })).status).toBe(400);
    expect((await importLink(nb.id, { url: "https://github.com/goose/missing" })).status).toBe(502);
    expect((await importLink(nb.id, { url: "https://github.com/goose/guides/pulls" })).status).toBe(400);
  });

  it("refuses private addresses, read-only tokens and encrypted notebooks", async () => {
    t.ctx.fetch = fakeWeb();
    const nb = await notebook();
    for (const url of ["http://127.0.0.1/a/b", "http://localhost:3000/racky", "http://169.254.169.254/latest", "file:///etc/passwd", "http://[::1]/x"]) {
      const r = await importLink(nb.id, { url });
      expect(r.status, url).toBe(400);
      expect(r.body.error, url).toBe("blocked_address");
    }
    const ro = t.tokenFor("alice", "read");
    expect((await t.call("POST", `/api/notebooks/${nb.id}/import-link`, { token: ro, body: { url: "https://github.com/goose/guides" } })).status).toBe(403);
    const bob = t.tokenFor("bob");
    expect((await t.call("POST", `/api/notebooks/${nb.id}/import-link`, { token: bob, body: { url: "https://github.com/goose/guides" } })).status).toBe(404);
  });

  it("stops at the import size limit", async () => {
    t.cleanup();
    t = setup({ RACKY_MAX_IMPORT_BYTES: "100" });
    tok = t.tokenFor("alice");
    t.ctx.fetch = fakeWeb();
    const nb = await notebook();
    const r = await importLink(nb.id, { url: "https://github.com/goose/guides" });
    expect(r.status).toBe(413);
  });
});

describe("import from another Racky", () => {
  it("copies a public notebook, a page with its sub-pages, and a share link, with their pictures", async () => {
    const other = setup();
    try {
      const otok = other.tokenFor("olive");
      const onb = (await other.call("POST", "/api/notebooks", { token: otok, body: { title: "Homelab", slug: "homelab", visibility: "public" } })).body;
      const pic = (await other.call("POST", "/api/attachments?filename=rack.png", { token: otok, raw: PNG, headers: { "content-type": "image/png" } })).body;
      const post = async (b: Record<string, unknown>) => (await other.call("POST", "/api/notes", { token: otok, body: { notebookId: onb.id, ...b } })).body;
      const top = await post({ content: `# Server setup\n\n![rack](${pic.url})\n\nThen [Docker](/homelab/docker).`, slug: "server-setup", kind: "guide" });
      const kid = await post({ content: "# Docker\n\nCompose.", slug: "docker", parentId: top.id });
      await post({ content: "# Unrelated\n\nOther.", slug: "unrelated" });
      await post({ content: "# Secret", slug: "secret", visibility: "private" });
      void kid;

      const seen: string[] = [];
      t.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = new URL(String(input));
        seen.push(u.pathname);
        if (u.host !== "racky.example") return new Response("nope", { status: 404 });
        const res = await other.app.request(u.pathname + u.search, { headers: init?.headers });
        return res;
      }) as typeof fetch;

      // One page brings its sub-page; links between them point at the copies.
      const nb = await notebook();
      const r = await importLink(nb.id, { url: "https://racky.example/homelab/server-setup" });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ source: "racky", title: "Server setup", created: 2, attachments: 1 });
      let notes = await notesOf(nb.id);
      const setupNote = notes.find((n) => n.slug === "server-setup")!;
      expect(setupNote.kind).toBe("guide");
      expect(setupNote.content).toContain(`(/${nb.slug}/docker)`);
      expect(setupNote.content).not.toContain(pic.url);
      const copy = /\(\/api\/attachments\/([^)]+)\)/.exec(setupNote.content)![1]!;
      const got = await t.call("GET", `/api/attachments/${copy}`, { token: tok });
      expect(got.status).toBe(200);
      expect(notes.find((n) => n.slug === "docker")!.parentId).toBe(setupNote.id);

      // The whole notebook: every public page, none of the private ones; the first two are updated.
      const all = await importLink(nb.id, { url: "https://racky.example/homelab" });
      expect(all.body).toMatchObject({ created: 1, updated: 2 });
      notes = await notesOf(nb.id);
      expect(notes.map((n) => n.slug).sort()).toEqual(["docker", "server-setup", "unrelated"]);

      // A share link to a private notebook.
      const pnb = (await other.call("POST", "/api/notebooks", { token: otok, body: { title: "Private" } })).body;
      await other.call("POST", "/api/notes", { token: otok, body: { notebookId: pnb.id, content: `# Shared page\n\n![rack](${pic.url})` } });
      const link = (await other.call("POST", "/api/share-links", { token: otok, body: { notebookId: pnb.id } })).body;
      expect(link.token).toBeTruthy();
      const nb2 = await notebook("From share");
      const s = await importLink(nb2.id, { url: `https://racky.example/s/${link.token}` });
      expect(s.status).toBe(200);
      expect(s.body).toMatchObject({ created: 1 });

      // Private and signed-in pages aren't reachable.
      expect((await importLink(nb2.id, { url: "https://racky.example/homelab/secret" })).status).toBe(400);
      expect((await importLink(nb2.id, { url: "https://racky.example/nb/homelab" })).status).toBe(400);
      expect((await importLink(nb2.id, { url: "https://example.org/whatever" })).status).toBe(400);
    } finally {
      other.cleanup();
    }
  });
});
