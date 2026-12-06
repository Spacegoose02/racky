import type { Actor, Ctx } from "./services/context.js";
import { createNotebook } from "./services/notebooks.js";
import { createNote } from "./services/notes.js";
import { updateSite, publishVersion } from "./services/sites.js";
import { createView, setProps } from "./services/database.js";
import { createSource, syncSource } from "./services/sources.js";

/**
 * Demo notebooks that show off Racky with real projects: a public doc site, a project board with database
 * views, a notebook for practising with AI agents (MCP), and repo docs kept in sync from GitHub.
 * Safe to run twice: a notebook that already exists is left alone.
 */

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface Page { title: string; content: string; kind?: "note" | "guide" | "memo"; pinned?: boolean; slug?: string; children?: Page[] }

const APPS: Page[] = [
  {
    title: "Dendrop",
    content: `# Dendrop

Private chat for family and friends: direct messages, voice and video calls, and chat servers with channels,
threads and forums. One Docker container with its own LiveKit server for calls. Sign-in goes through Tinyauth or any
OpenID Connect provider.

> [!tip] Works with Racky
> The 🗒️ button on a message saves it, with its files, as a memo in Racky. See [[Racky]].

## Highlights
- End-to-end encrypted DMs and group chats
- Kid accounts with parents' rules
- Custom emoji, stickers, soundboard, watch-together and an in-game overlay on PC
- Bots and webhooks, plus links to [[LootDen]] and Den Duty

## Running it
Image \`ghcr.io/spacegoose02/dendrop\`, data in \`/data\`. Behind a reverse proxy, turn WebSockets on and forward
the call ports (7881/tcp, 7882/udp) on the router.
`,
  },
  {
    title: "LootDen",
    content: `# LootDen

A raccoon's den for your loot: a small private Steam for the DRM-free PC games you already own. Put installers and
game folders on the server, and everyone at home can install them on their own PC with one click.

> [!columns]
> **Library server**
> - Scans and watches the games folder
> - Covers and details from IGDB, RAWG, Steam, PCGamingWiki
> - 23 themes, kid profiles, release calendar
>
> ---
>
> **Desktop app**
> - Windows and Linux, lives in the tray
> - Downloads with resume, unpacks zip, 7z and rar
> - Save sync, play time, updates and DLC with undo

## Quick start
\`\`\`sh
docker run -d --name lootden -p 8080:8080 \\
  -v /mnt/user/appdata/lootden:/data -v /mnt/user/games:/games \\
  ghcr.io/spacegoose02/lootden:latest
\`\`\`
One folder or archive per game. Chat about games in [[Dendrop]].
`,
  },
  {
    title: "BingeBandit",
    content: `# BingeBandit

One self-hosted media server instead of four: movies and shows, live TV with a guide and DVR, and your own 24/7
channels built from the library.

| Area | What you get |
|---|---|
| Library | TMDB artwork, smart collections, Continue Watching |
| Watching | Direct play or FFmpeg transcode with hardware encoding, skip intro, Watch Together |
| Live TV | M3U + XMLTV, backup streams, DVR, custom channels |
| Household | Profiles, PINs, passkeys, kid mode, TV sign-in with a code |

Apps for Android TV, Google TV, Fire TV, phones, Windows and the web. Pairs well with [[BanditBox]] on the TV.

> [!note] Pre-1.0
> Under active development. Check the roadmap before trusting it with your only copy of anything.
`,
  },
  {
    title: "Wavelength",
    content: `# Wavelength

Every source, one signal: one music player for Navidrome, Plex, Audiobookshelf, SUB/WAVE and internet radio, on
Windows, Android and Android TV.

- **One catalog**: the same album on two servers shows once
- **Discover**: live charts mixed across Billboard, Apple Music, Deezer and iHeartRadio, plus Release Radar
- **Offline**: download albums and playlists to the device
- **31 skins**: Neon synth, Winamp, Windows 95, Game Boy Color, Tokyo Night, Catppuccin and more

> [!example]- Where do the docs live?
> The **Wavelength docs** notebook keeps the README and docs folder from GitHub in sync, every day.
`,
  },
  {
    title: "BanditBox",
    content: `# BanditBox

A fast, ad-free Android TV launcher with a self-hosted sync server, so every TV in the house gets the same layout.

- Kotlin and Compose for TV on the box; a Go server on Unraid keeps layouts in sync
- 14 theme presets (nuclear, laser, neon, cinematic...), wallpaper packs drawn as vector art, icon packs
- A hard memory budget: under 80 MB while idle on a 2 GB TV, checked in CI on every push

> [!warning] Google TV
> On an onn 4K the stock launcher keeps the Home button. Turn on BanditBox's Home button service in its settings.

Watch [[BingeBandit]] from it.
`,
  },
  {
    title: "Racky",
    content: `# Racky

This app: notebooks, memos and a knowledge base you host yourself. Markdown notes with history, full-text search
(inside PDFs and pictures too), database views, public doc sites like this one, end-to-end encrypted notebooks,
live editing together, Ask your notes with cited answers, and apps for Windows, Linux and Android.

AI agents connect over MCP: see the **AI Playground** notebook.
`,
  },
  {
    title: "Raccboard",
    content: `# Raccboard

Self-hosted Kanban boards with lists, sublists, themes and an Android app. Racky notes link to Raccboard cards both
ways, with the card's live status shown on the note.
`,
  },
  {
    title: "Kitchen and home",
    content: `# Kitchen and home

Two tablet-first apps for the kitchen wall:

- **Nighttime Ninja**: recipes, pantry, shopping lists and meal plans, run by a raccoon chef
- **Den Duty**: family chores with points and goals, doctor visits, calendars and Home Assistant. Links into [[Dendrop]].
`,
  },
];

const SITE: Page[] = [
  {
    title: "Welcome",
    slug: "welcome",
    kind: "guide",
    content: `# 🦝 Spacegoose Homelab

Self-hosted apps for the whole household, all running on one Unraid box. Pick one from the menu, or start with
[[Getting started on Unraid]].

\`\`\`mermaid
flowchart LR
  you((You)) --> proxy[Nginx Proxy Manager + Tinyauth]
  proxy --> Dendrop & LootDen & BingeBandit & Racky
  Wavelength -.music.-> navidrome[(Navidrome / Plex)]
  BanditBox -.TV.-> BingeBandit
  Dendrop -. Save to Racky .-> Racky
\`\`\`

| App | What it's for |
|---|---|
| [[Dendrop]] | Chat, calls and chat servers |
| [[LootDen]] | Your PC game library |
| [[BingeBandit]] | Movies, shows and live TV |
| [[Wavelength]] | Music, audiobooks and radio |
| [[BanditBox]] | The TV launcher |
| [[Racky]] | Notes and docs (you're reading it) |
| [[Raccboard]] | Kanban boards |
| [[Kitchen and home]] | Recipes and chores |

> [!info] This is a Racky doc site
> Every page here is a normal Racky note in a public notebook. Edit one and the site changes. Notebook settings
> > Doc site sets the title, logo, theme and domain, and **Publish** freezes a version (see the version picker).
`,
  },
  {
    title: "Getting started on Unraid",
    kind: "guide",
    content: `# Getting started on Unraid

1. Install **Docker** apps from Community Applications, or paste each app's compose file.
2. Keep app data under \`/mnt/user/appdata/<app>\` so backups catch it.
3. Put everything behind **Nginx Proxy Manager** with HTTPS, and **Tinyauth** for single sign-on.

> [!tip] One sign-in for everything
> Tinyauth in front of every app means one password (or passkey) for the whole household.

> [!toggle]- Ports used by these apps
> | App | Port |
> |---|---|
> | Dendrop | 8080 (+ 7881/tcp, 7882/udp for calls) |
> | LootDen | 8080 |
> | Racky | 8095 |

> [!warning] WebSockets
> Turn on **Websockets Support** in the proxy host for Dendrop and Racky (chat, calls and live editing need it).

- [x] Unraid array and cache set up
- [x] Proxy and Tinyauth
- [ ] Off-site backup of appdata
`,
  },
  { title: "Apps", kind: "guide", content: "# Apps\n\nEverything that runs on the server, one page each.\n", children: APPS.map((a) => ({ ...a, kind: "guide" as const })) },
];

const STATUSES = ["Idea", "Building", "Testing", "Shipped"];
const PROJECTS: { title: string; status: string; platform: string[]; priority: string; next: number; repo: string; body: string }[] = [
  { title: "Racky", status: "Shipped", platform: ["Docker", "Windows", "Android"], priority: "High", next: 3, repo: "https://git.sgiu.net/underwood02/racky", body: "- [x] Live editing\n- [x] Ask your notes\n- [x] Signed Android APK\n- [ ] Put it on the phone and try Share to Racky" },
  { title: "Dendrop", status: "Testing", platform: ["Docker", "Windows", "Android"], priority: "High", next: 2, repo: "https://github.com/Spacegoose02/dendrop", body: "- [ ] Review the Save to Racky pull request\n- [ ] Try a call from outside the house" },
  { title: "LootDen", status: "Shipped", platform: ["Docker", "Windows", "Linux"], priority: "Medium", next: 10, repo: "https://github.com/Spacegoose02/lootden", body: "- [ ] Unraid Community Applications template" },
  { title: "BingeBandit", status: "Building", platform: ["Docker", "Android TV", "Windows"], priority: "High", next: 5, repo: "https://github.com/Spacegoose02/BingeBandit", body: "- [ ] Roku channel\n- [ ] DVR series rules" },
  { title: "Wavelength", status: "Shipped", platform: ["Windows", "Android", "Android TV"], priority: "Medium", next: 14, repo: "https://github.com/Spacegoose02/wavelength", body: "- [x] Browse Deezer\n- [ ] Car head unit layout polish" },
  { title: "BanditBox", status: "Building", platform: ["Android TV", "Docker"], priority: "Medium", next: 7, repo: "https://github.com/Spacegoose02/BanditBox", body: "- [ ] Web UI for layouts (phase 2)\n- [ ] Stay under the 80 MB RAM budget" },
  { title: "Raccboard", status: "Shipped", platform: ["Docker", "Android"], priority: "Low", next: 21, repo: "https://github.com/Spacegoose02/raccboard", body: "- [ ] Webhooks so Racky sees card changes instantly" },
  { title: "Nighttime Ninja", status: "Testing", platform: ["Docker"], priority: "Low", next: 12, repo: "https://github.com/Spacegoose02/Nighttime-Ninja", body: "- [ ] Weekly meal plan printout" },
  { title: "Den Duty", status: "Testing", platform: ["Docker"], priority: "Medium", next: 4, repo: "https://github.com/Spacegoose02/Den-Duty", body: "- [ ] Home Assistant chore sensors" },
  { title: "Matinee", status: "Idea", platform: ["Docker"], priority: "Low", next: 30, repo: "https://github.com/Spacegoose02/matinee", body: "Dashboard tying the media stack together (Radarr, Sonarr, Plex, Jellyfin, SABnzbd...)." },
  { title: "Cinemask", status: "Idea", platform: ["Docker"], priority: "Low", next: 25, repo: "https://github.com/Spacegoose02/Cinemask", body: "The ultimate media manager. Ships a plugin for BingeBandit." },
];

const PLAYGROUND: Page[] = [
  {
    title: "AGENTS.md",
    slug: "agents-md",
    pinned: true,
    content: `# AGENTS.md (for AI agents using Racky)

You're connected to Racky over MCP. This notebook is a sandbox: read, write and experiment freely here.

- Start with \`get_project_context("ai-playground")\` (you're reading its output now).
- Look things up with \`search_notes\` and \`read_note\`. The **Project Tracker** and **Homelab Apps** notebooks
  describe the owner's projects.
- Save results as notes here with \`write_note("ai-playground/<slug>", ...)\`; log what you did with
  \`append_note("ai-playground/agent-log", ...)\`.
- Don't change notes outside this notebook unless asked.
`,
  },
  {
    title: "Practice tasks",
    slug: "practice-tasks",
    pinned: true,
    content: `# Practice tasks

Give an AI one of these. Each one only needs the Racky MCP tools.

- [ ] Read the Project Tracker and write a one-page status report to \`ai-playground/status-report\`: what's shipped, what's in testing, what's next.
- [ ] Find every app that runs in Docker and list its port and data folder, using Homelab Apps.
- [ ] Search all notes for unchecked to-dos and group them by project.
- [ ] Draft release notes for Racky from its page and save them to \`ai-playground/racky-release-notes\`.
- [ ] Add a row for a new 2 TB drive at $89 to the sheet in \`ai-playground/homelab-costs\`, with a formula for its monthly cost like the others.
- [ ] Link the Racky page to a Raccboard card for "Share to Racky on Android" (\`raccboard_link\`).
`,
  },
  {
    title: "Homelab costs",
    slug: "homelab-costs",
    content: `# Homelab costs

Example numbers, to show a spreadsheet in a note. Click a cell to change it; the totals follow.
Formulas start with \`=\` and work like Excel: \`=SUM(D2:D6)\`, \`=B2/C2\`, \`=IF(...)\`.

\`\`\`sheet
Item, Cost, Months, Per month, Note
Unraid licence, 129, 60, =ROUND(B2/C2, 2), one-off
Parity drive 8 TB, 159, 48, =ROUND(B3/C3, 2),
UPS, 189, 60, =ROUND(B4/C4, 2),
Power (about 60 W), 9.50, 1, =B5/C5, =IF(D5>10, "check", "ok")
Domain, 12, 12, =B6/C6,
Total, =SUM(B2:B6), , =SUM(D2:D6), =ROUND(D7*12, 0) & " a year"
\`\`\`
`,
  },
  {
    title: "Agent log",
    slug: "agent-log",
    content: `# Agent log

Agents append a line here after each task (\`append_note\`). Newest at the bottom.

- ${today()}: notebook created as a demo.
`,
  },
];

const MEMOS = [
  "Idea: a Racky widget in BanditBox that shows today's note on the TV #ideas #banditbox",
  "Remember to turn on Websockets Support in NPM for racky so live editing works #homelab",
  "Wavelength skin request from the kids: Game Boy Color is the favourite #wavelength",
];

async function addPages(ctx: Ctx, actor: Actor, notebookId: string, pages: Page[], parentId: string | null = null): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  let pos = 0;
  for (const p of pages) {
    const n = createNote(ctx, actor, { notebookId, title: p.title, content: p.content, kind: p.kind ?? "note", pinned: p.pinned ?? false, slug: p.slug, parentId, position: pos++ }, "import");
    ids[p.title] = n.id;
    if (p.children) Object.assign(ids, await addPages(ctx, actor, notebookId, p.children, n.id));
  }
  return ids;
}

const exists = (ctx: Ctx, slug: string) => !!ctx.db.prepare("SELECT 1 FROM notebooks WHERE slug = ? AND deleted_at IS NULL").get(slug);

export async function seedDemo(ctx: Ctx, actor: Actor, opts: { publicSite?: boolean; repoDocs?: boolean } = {}) {
  const made: { title: string; slug: string; id: string }[] = [];
  const skipped: string[] = [];

  // 1. A doc site about the apps.
  if (exists(ctx, "homelab-apps")) skipped.push("homelab-apps");
  else {
    const nb = createNotebook(ctx, actor, {
      title: "Homelab Apps", slug: "homelab-apps", visibility: opts.publicSite === false ? "private" : "public",
      description: "Demo: a public doc site about the self-hosted apps on the server.",
    });
    const ids = await addPages(ctx, actor, nb.id, SITE);
    updateSite(ctx, actor, nb.id, { title: "Spacegoose Homelab", logo: "🦝", theme: "tropical", homeNoteId: ids["Welcome"], footer: "Made with Racky" });
    publishVersion(ctx, actor, nb.id, { label: "2026.12", notes: "First published version of the demo site." });
    made.push({ title: nb.title, slug: nb.slug, id: nb.id });
  }

  // 2. A project tracker with board, table and calendar views.
  if (exists(ctx, "project-tracker")) skipped.push("project-tracker");
  else {
    const nb = createNotebook(ctx, actor, { title: "Project Tracker", slug: "project-tracker", visibility: "private", description: "Demo: every project as a page with properties, shown as a board, table and calendar." });
    setProps(ctx, actor, nb.id, {
      props: [
        { key: "status", type: "select", options: STATUSES },
        { key: "priority", type: "select", options: ["High", "Medium", "Low"] },
        { key: "platform", type: "multi", options: ["Docker", "Windows", "Linux", "Android", "Android TV"] },
        { key: "next", type: "date" },
        { key: "repo", type: "url" },
      ],
    });
    let pos = 0;
    for (const p of PROJECTS) {
      const fm = `---\nstatus: ${p.status}\npriority: ${p.priority}\nplatform: [${p.platform.join(", ")}]\nnext: ${inDays(p.next)}\nrepo: ${p.repo}\n---\n`;
      createNote(ctx, actor, { notebookId: nb.id, title: p.title, content: `${fm}# ${p.title}\n\n${p.body}\n\n#project`, position: pos++ }, "import");
    }
    createView(ctx, actor, nb.id, { name: "Board", layout: "board", config: { groupBy: "status" } });
    createView(ctx, actor, nb.id, { name: "All projects", layout: "table", config: { columns: ["status", "priority", "platform", "next", "repo"], sort: { key: "next", dir: "asc" } } });
    createView(ctx, actor, nb.id, { name: "Calendar", layout: "calendar", config: { dateKey: "next" } });
    made.push({ title: nb.title, slug: nb.slug, id: nb.id });
  }

  // 3. A sandbox for AI agents (MCP).
  if (exists(ctx, "ai-playground")) skipped.push("ai-playground");
  else {
    const nb = createNotebook(ctx, actor, { title: "AI Playground", slug: "ai-playground", visibility: "private", description: "Demo: a sandbox notebook for AI agents connected over MCP." });
    await addPages(ctx, actor, nb.id, PLAYGROUND);
    for (const m of MEMOS) createNote(ctx, actor, { notebookId: nb.id, content: m, kind: "memo" }, "import");
    made.push({ title: nb.title, slug: nb.slug, id: nb.id });
  }

  // 4. Repo docs kept in sync from GitHub (public repos, no token needed).
  const repos = opts.repoDocs === false ? [] : [
    { title: "Wavelength docs", slug: "wavelength-docs", url: "https://github.com/Spacegoose02/wavelength" },
    { title: "Raccboard docs", slug: "raccboard-docs", url: "https://github.com/Spacegoose02/raccboard" },
  ];
  const syncing: Promise<unknown>[] = [];
  for (const r of repos) {
    if (exists(ctx, r.slug)) { skipped.push(r.slug); continue; }
    const nb = createNotebook(ctx, actor, { title: r.title, slug: r.slug, visibility: "private", description: `Demo: README and docs from ${r.url}, synced daily.` });
    const src = createSource(ctx, actor, { url: r.url, notebookId: nb.id, intervalHours: 24, site: true });
    syncing.push(syncSource(ctx, actor, src.id).catch((e) => console.warn(`[racky] demo: syncing ${r.url} failed:`, e instanceof Error ? e.message : e)));
    made.push({ title: nb.title, slug: nb.slug, id: nb.id });
  }
  return { made, skipped, syncing: Promise.allSettled(syncing) };
}
