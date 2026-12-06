import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { firstImage, introParagraphs, mergeLanding, parseLanding } from "../src/services/repoSites.js";
import { describe as describePage } from "../src/services/publicPages.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

type Repo = { files: Record<string, string>; description: string; stars: number; tag?: string; fork?: boolean };

/** A fake GitHub with several repos for the account "goose". */
function fakeGithub(repos: Record<string, Repo>, calls: string[] = []) {
  const sha = (s: string) => String(s.length) + ":" + s.slice(0, 12);
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://api.github.com/users/goose/repos")) {
      const page = Number(new URL(url).searchParams.get("page") ?? 1);
      return Response.json(page > 1 ? [] : Object.entries(repos).map(([n, r]) => ({ full_name: `goose/${n}`, html_url: `https://github.com/goose/${n}`, fork: !!r.fork, archived: false })));
    }
    const m = url.match(/^https:\/\/api\.github\.com\/repos\/goose\/([^/?]+)(\/.*)?$/);
    if (m) {
      const r = repos[m[1]!];
      if (!r) return new Response("nope", { status: 404 });
      const rest = m[2] ?? "";
      if (!rest) return Response.json({ default_branch: "main", description: r.description, stargazers_count: r.stars, html_url: `https://github.com/goose/${m[1]}`, homepage: "", pushed_at: "2026-12-01T10:00:00Z" });
      if (rest === "/releases/latest") return r.tag ? Response.json({ tag_name: r.tag }) : new Response("none", { status: 404 });
      if (rest.startsWith("/releases")) return Response.json(r.tag ? [{ tag_name: r.tag }, { tag_name: "v0.1.0" }] : []);
      if (rest.startsWith("/git/trees/main")) return Response.json({ tree: Object.entries(r.files).map(([path, c]) => ({ path, type: "blob", sha: sha(c) })) });
    }
    const raw = url.match(/^https:\/\/raw\.githubusercontent\.com\/goose\/([^/]+)\/main\/(.+)$/);
    if (raw) {
      const c = repos[raw[1]!]?.files[decodeURIComponent(raw[2]!)];
      if (c !== undefined) return new Response(c);
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
}

const WAVE: Repo = {
  description: "One player for every self-hosted audio source.",
  stars: 42,
  tag: "v0.18.1",
  files: {
    "README.md": [
      "# Wavelength",
      "[![build](https://img.shields.io/badge/build-passing-green)](https://ci) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)",
      "![banner](docs/banner.png)",
      "Wavelength plays your whole self-hosted library from one app on Windows, macOS, Linux and Android.",
      "It has live charts, offline playback and 62 skins.",
      "## Install",
      "- one\n- two",
    ].join("\n\n"),
    "docs/banner.png": "PNG",
    "docs/getting-started.md": "# Getting started\n\nInstall the app and add your first server.",
    "docs/guides/skins.md": "---\ndescription: All 62 skins, and how to make your own\n---\n# Skins\n\nText.",
    "docs/guides/ai-dj.md": "# AI DJ\n\nLet the DJ pick songs and talk between them. More text.",
    "docs/reference/README.md": "# Reference\n\nEverything in detail.",
    "docs/reference/api.md": "# API\n\nThe HTTP API.",
  },
};

async function waitSynced(sourceId: string) {
  for (let i = 0; i < 100; i++) {
    const s = (await t.call("GET", "/api/sources", { token: tok })).body.sources.find((x: { id: string }) => x.id === sourceId);
    if (s?.lastStatus) return s;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("never synced");
}

describe("repo doc sites", () => {
  it("reads a README for the landing page", () => {
    const readme = WAVE.files["README.md"]!;
    expect(firstImage(readme)).toBe("docs/banner.png");
    expect(introParagraphs(readme)).toEqual([
      "Wavelength plays your whole self-hosted library from one app on Windows, macOS, Linux and Android.",
      "It has live charts, offline playback and 62 skins.",
    ]);
    expect(describePage("---\ndescription: From props\n---\n# X\n\nBody.", "X")).toBe("From props");
    expect(describePage("# Getting started\n\nInstall the app. Then more.", "Getting started")).toBe("Install the app.");
  });

  it("keeps fields changed by hand and updates the rest", () => {
    const last = { props: { tagline: "old", version: "v1" }, body: "about" };
    const next = { props: { tagline: "new", version: "v2" }, body: "about 2" };
    expect(mergeLanding({ props: { tagline: "mine", version: "v1" }, body: "about" }, last, next)).toEqual({ props: { tagline: "mine", version: "v2" }, body: "about 2" });
    expect(mergeLanding({ props: { tagline: "old", version: "v1" }, body: "my about" }, last, next)).toEqual({ props: { tagline: "new", version: "v2" }, body: "my about" });
  });

  it("makes a notebook with a landing page and sections from a repo link", async () => {
    t.ctx.fetch = fakeGithub({ wavelength: WAVE });
    const r = await t.call("POST", "/api/sites", { token: tok, body: { url: "https://github.com/goose/wavelength" } });
    expect(r.status).toBe(201);
    expect(r.body.notebook).toMatchObject({ slug: "wavelength", title: "Wavelength", visibility: "private" });
    expect(r.body.source.site).toBe(true);
    const s = await waitSynced(r.body.source.id);
    expect(s.lastError).toBeNull();
    expect((await t.call("POST", "/api/sites", { token: tok, body: { url: "https://github.com/goose/wavelength" } })).status).toBe(409);

    // Private: only signed-in readers can see the site, and it says it's a preview.
    expect((await t.call("GET", "/api/public/wavelength")).status).toBe(404);
    const book = await t.call("GET", "/api/public/wavelength", { token: tok });
    expect(book.status).toBe(200);
    expect(book.body.preview).toBe(true);
    const home = book.body.notes.find((n: { id: string }) => n.id === book.body.site.homeNoteId);
    expect(home.title).toBe("Welcome");
    expect(book.body.site.title).toBe("Wavelength");

    const landing = parseLanding((await t.call("GET", `/api/public/wavelength/${home.slug}`, { token: tok })).body.note.content);
    expect(landing.props).toMatchObject({
      layout: "landing", headline: "Wavelength", tagline: "One player for every self-hosted audio source.",
      start: "getting-started", version: "v0.18.1", repo: "https://github.com/goose/wavelength", stats: "42 stars | 2 releases | Dec 2026 = last update",
    });
    expect(landing.props.image).toMatch(/^\/api\/attachments\//);
    expect(landing.body).toContain("Wavelength plays your whole self-hosted library");

    // Order and sections: Welcome, README, Getting started, then the folders with their pages inside.
    const byTitle = Object.fromEntries(book.body.notes.map((n: { title: string }) => [n.title, n]));
    expect(byTitle["Guides"].parentId).toBeNull();
    expect(byTitle["Skins"].parentId).toBe(byTitle["Guides"].id);
    expect(byTitle["AI DJ"].parentId).toBe(byTitle["Guides"].id);
    expect(byTitle["Reference"].parentId).toBeNull();
    expect(byTitle["API"].parentId).toBe(byTitle["Reference"].id);
    expect(byTitle["Skins"].description).toBe("All 62 skins, and how to make your own");
    const tops = book.body.notes.filter((n: { parentId: string | null }) => !n.parentId).sort((a: { position: number }, b: { position: number }) => a.position - b.position).map((n: { title: string }) => n.title);
    expect(tops).toEqual(["Welcome", "Overview", "Getting started", "Guides", "Reference"]);

    // The hub lists it.
    const sites = (await t.call("GET", "/api/sites", { token: tok })).body.sites;
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({ title: "Wavelength", tagline: "One player for every self-hosted audio source.", version: "v0.18.1" });

    // A hand-made tagline survives the next sync; the version follows the repo.
    const content = (await t.call("GET", `/api/notes/${home.id}`, { token: tok })).body.content as string;
    await t.call("PATCH", `/api/notes/${home.id}`, { token: tok, body: { content: content.replace(/^tagline: .*$/m, "tagline: Every source. One signal.") } });
    WAVE.tag = "v0.19.0";
    WAVE.files["docs/guides/themes.md"] = "# Themes\n\nLight and dark.";
    const again = await t.call("POST", `/api/sources/${r.body.source.id}/sync`, { token: tok });
    expect(again.status).toBe(200);
    const after = parseLanding((await t.call("GET", `/api/notes/${home.id}`, { token: tok })).body.content);
    expect(after.props.tagline).toBe("Every source. One signal.");
    expect(after.props.version).toBe("v0.19.0");
    const guides = (await t.call("GET", `/api/notes/${byTitle["Guides"].id}`, { token: tok })).body.content;
    expect(guides).toContain("[[Themes]]");
  });

  it("watches an account and adds a site for each new repo once", async () => {
    const repos: Record<string, Repo> = {
      wavelength: WAVE,
      raccboard: { description: "Kanban for the den", stars: 3, files: { "README.md": "# Raccboard\n\nA board for every project in the house, with cards and lanes." } },
      someonesfork: { description: "", stars: 0, fork: true, files: { "README.md": "# Fork" } },
    };
    t.ctx.fetch = fakeGithub(repos);
    const w = await t.call("POST", "/api/watches", { token: tok, body: { url: "https://github.com/goose" } });
    expect(w.status).toBe(201);
    expect(w.body.added.map((a: { repo: string }) => a.repo).sort()).toEqual(["goose/raccboard", "goose/wavelength"]);
    expect((await t.call("POST", "/api/watches", { token: tok, body: { url: "https://github.com/goose" } })).status).toBe(409);

    // Nothing new yet.
    expect((await t.call("POST", `/api/watches/${w.body.watch.id}/check`, { token: tok })).body.added).toEqual([]);
    // A new repo shows up; a deleted notebook doesn't come back.
    repos.dendrop = { description: "Drops", stars: 1, files: { "README.md": "# Dendrop\n\nSend files around the house without thinking about it at all." } };
    const raccboard = (await t.call("GET", "/api/notebooks", { token: tok })).body.notebooks.find((n: { slug: string }) => n.slug === "raccboard");
    await t.call("DELETE", `/api/notebooks/${raccboard.id}`, { token: tok });
    const check = await t.call("POST", `/api/watches/${w.body.watch.id}/check`, { token: tok });
    expect(check.body.added.map((a: { repo: string }) => a.repo)).toEqual(["goose/dendrop"]);
    expect((await t.call("GET", "/api/watches", { token: tok })).body.watches[0]).toMatchObject({ account: "goose", visibility: "private", repos: 4 });

    // "Only new repos" skips the ones already there.
    const t2 = setup();
    try {
      t2.ctx.fetch = fakeGithub(repos);
      const tok2 = t2.tokenFor("bob");
      const w2 = await t2.call("POST", "/api/watches", { token: tok2, body: { url: "https://github.com/goose", includeExisting: false, visibility: "public" } });
      expect(w2.body.added).toEqual([]);
    } finally { t2.cleanup(); }
  });
});
