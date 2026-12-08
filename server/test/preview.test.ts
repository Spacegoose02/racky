import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

const web = fs.mkdtempSync(path.join(os.tmpdir(), "racky-web-"));
fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><html><head><meta charset=\"UTF-8\" /><title>Racky</title></head><body><div id=root></div></body></html>");
const t = setup({ RACKY_WEB_DIR: web, RACKY_PUBLIC_URL: "https://notes.example.com" });
let tok: string;
afterAll(() => { t.cleanup(); fs.rmSync(web, { recursive: true, force: true }); });
const page = async (p: string, headers: Record<string, string> = {}) => (await t.app.request(p, { headers })).text();

beforeAll(async () => {
  tok = t.tokenFor("alice");
  const pub = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Bingo Docs", slug: "bingo", visibility: "public", description: "Guides for <Bingo> & friends" } })).body;
  await t.call("POST", "/api/notes", { token: tok, body: { notebookId: pub.id, slug: "install", content: "---\nimage: /api/attachments/abc123\n---\n# Install \"Bingo\"\n\nRun the <script>alert(1)</script> installer first. Then more." } });
  await t.call("POST", "/api/notes", { token: tok, body: { notebookId: pub.id, slug: "secret", visibility: "private", content: "# Secret plan\n\nDo not share." } });
  const priv = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Diary", slug: "diary" } })).body;
  await t.call("POST", "/api/notes", { token: tok, body: { notebookId: priv.id, slug: "today", content: "# Dear diary\n\nPrivate words." } });
  await t.call("POST", "/api/notes", { token: tok, body: { notebookId: priv.id, slug: "open", visibility: "public", content: "# Open letter\n\nAnyone may read this." } });
});

describe("link previews", () => {
  it("describes a public notebook and page, escaped", async () => {
    const home = await page("/bingo");
    expect(home).toContain("<title>Bingo Docs</title>");
    expect(home).toContain('<meta name="description" content="Guides for &lt;Bingo&gt; &amp; friends" />');
    expect(home).toContain('<meta property="og:url" content="https://notes.example.com/bingo" />');
    expect(home).toContain('<meta property="og:image" content="https://notes.example.com/racky.png" />');

    const p = await page("/bingo/install");
    expect(p).toContain("<title>Install &quot;Bingo&quot; · Bingo Docs</title>");
    expect(p).toContain('<meta property="og:type" content="article" />');
    expect(p).toContain('content="Run the alert(1) installer first."');
    expect(p).not.toContain("<script>alert");
    expect(p).toContain('<meta property="og:image" content="https://notes.example.com/api/attachments/abc123" />');
    expect(p).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(p).toContain('<link rel="canonical" href="https://notes.example.com/bingo/install" />');
  });

  it("shows a public page inside a private notebook, nothing else from it", async () => {
    expect(await page("/diary/open")).toContain("<title>Open letter · Diary</title>");
    for (const p of ["/diary", "/diary/today", "/bingo/secret", "/nope/x", "/s/sometoken", "/settings", "/n/abc", "/"]) {
      const html = await page(p, { "remote-user": "alice" }); // even signed in: previews only use public content
      expect(html, p).toContain("<title>Racky</title>");
      expect(html, p).not.toContain("og:title");
      expect(html, p).not.toMatch(/Dear diary|Secret plan|Private words/);
    }
  });
});
