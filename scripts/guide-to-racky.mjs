// Copies docs/guide into a Racky notebook as nested pages with their screenshots.
// usage (PowerShell): $env:RACKY_TOKEN = "rk_..."; node scripts/guide-to-racky.mjs https://notes.example.com docs/guide
// The token needs write access (Settings > API tokens). Makes a private "Racky user guide" notebook.
// Safe to run again: pages are matched by address (slug) and replaced, and their old images swapped for new ones.
import fs from "node:fs";
import path from "node:path";

const [baseArg, dir = "docs/guide"] = process.argv.slice(2);
if (!baseArg || !process.env.RACKY_TOKEN) { console.error("usage: RACKY_TOKEN=rk_... node scripts/guide-to-racky.mjs <racky-url> [guide-dir]"); process.exit(1); }
const base = baseArg.replace(/\/+$/, "");
const token = process.env.RACKY_TOKEN;
const GH = "https://github.com/Spacegoose02/racky/blob/main";
const NB = "racky-guide";
const PAGES = ["README.md", "install.md", "first-steps.md", "notes-and-notebooks.md", "finding-things.md", "organizing.md", "sharing-and-sites.md", "apps-and-capture.md", "admin.md"];

async function call(method, p, body, headers = {}) {
  const r = await fetch(base + "/api" + p, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof Uint8Array) && typeof body !== "string" ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body == null ? undefined : body instanceof Uint8Array || typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const slugOf = (f) => (f === "README.md" ? "racky-user-guide" : f.replace(/\.md$/, ""));
const titleOf = (md) => md.match(/^# (.+)$/m)[1].trim();

const nbs = (await call("GET", "/notebooks")).notebooks ?? [];
let nb = nbs.find((n) => n.slug === NB);
if (!nb) nb = await call("POST", "/notebooks", { title: "Racky user guide", slug: NB, description: "How to install and use Racky, with screenshots. Source: docs/guide in the repo.", visibility: "private" });
nb = nb.notebook ?? nb;
console.log("notebook", nb.id, nb.slug);
// Keep it under Guides in your sidebar, apart from your everyday notebooks.
await call("PUT", `/notebooks/${nb.id}/sidebar`, { section: "guides" });

const src = Object.fromEntries(PAGES.map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));
const titles = Object.fromEntries(PAGES.map((f) => [f, titleOf(src[f])]));

// 1. make sure each page exists so it has an id
const ids = {};
for (const f of PAGES) {
  const r = await call("PUT", `/notebooks/${NB}/files/${slugOf(f)}?title=${encodeURIComponent(titles[f])}`, `# ${titles[f]}\n`, { "Content-Type": "text/markdown" });
  ids[f] = (r.note ?? r).id;
}

// 2. upload images, rewrite links, write content, nest and order
for (const [i, f] of PAGES.entries()) {
  let md = src[f];
  const imgs = [...new Set([...md.matchAll(/\]\((images\/[^)]+)\)/g)].map((m) => m[1]))];
  const urls = {};
  const old = await call("GET", `/notes/${ids[f]}/attachments`);
  for (const a of old.attachments ?? old) await call("DELETE", `/attachments/${a.id}`);
  for (const img of imgs) {
    const data = new Uint8Array(fs.readFileSync(path.join(dir, img)));
    const a = await call("POST", `/notes/${ids[f]}/attachments?filename=${encodeURIComponent(path.basename(img))}`, data, { "Content-Type": "image/png" });
    urls[img] = (a.attachment ?? a).url;
  }
  md = md.replace(/\]\((images\/[^)]+)\)/g, (_, img) => `](${urls[img]})`);
  // links to other guide pages become [[wiki links]]
  md = md.replace(/\[([^\]]+)\]\(([a-z-]+\.md)(#[^)]*)?\)/g, (all, label, file, hash) =>
    titles[file] ? `[[${titles[file]}${hash ?? ""}|${label}]]` : all);
  // links outside the guide point at the repo on GitHub
  md = md.replace(/\]\(\.\.\/\.\.\/([^)]+)\)/g, (_, p) => `](${GH}/${p})`);
  md = md.replace(/\]\(\.\.\/\)/g, `](${GH}/docs)`);
  md = md.replace(/\]\(\.\.\/([^)]+)\)/g, (_, p) => `](${GH}/docs/${p})`);
  const note = await call("GET", `/notes/${ids[f]}`);
  const n = note.note ?? note;
  await call("PATCH", `/notes/${ids[f]}`, {
    content: md, title: titles[f], kind: "guide", baseVersion: n.version,
    parentId: f === "README.md" ? null : ids["README.md"], position: i, pinned: f === "README.md",
  });
  console.log("page", titles[f], imgs.length, "images");
}
console.log("done:", `${base}/nb/${NB}`);
