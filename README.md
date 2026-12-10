<p align="center">
  <img src="web/public/racky.png" alt="Racky" width="120">
</p>

<h1 align="center">Racky</h1>

<p align="center">
  A self-hosted notebook for memos, pages, projects and docs.<br>
  One small server, your data in one folder, apps for the browser, Windows, Linux and Android.
</p>

<p align="center">
  <a href="docs/guide/README.md"><b>User guide</b></a> ·
  <a href="docs/guide/install.md">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/API.md">API</a> ·
  <a href="docs/mcp.md">AI agents (MCP)</a>
</p>

![Racky's All notes stream](docs/guide/images/stream.png)

## Why Racky

- **Quick capture and real pages in one place.** Jot a memo in a second, or write a long page
  with sub-pages, tables, diagrams and spreadsheets.
- **Plain Markdown underneath.** Every note is Markdown you can export as a zip at any time.
  Nothing is locked in.
- **Yours.** Runs on your own server (made for Unraid, works anywhere Docker does), with
  backups, an audit log and optional end-to-end encrypted notebooks.
- **Works offline.** The desktop and Android apps, and Racky installed from the browser, keep a
  copy of your notes and sync when they're back online.
- **Friendly to AI.** Ask questions of your own notes, and let agents like Claude read and
  write notes through the built-in MCP server.

## Features

| | |
|---|---|
| ✍️ **Writing** | Markdown with a `/` menu, callouts, columns, to-dos, code, math, Mermaid diagrams, embeds and live editing together. [More](docs/writing.md) |
| 📊 **Spreadsheets** | Sheets inside notes, with formulas that work like Excel and paste from Excel |
| 🗂️ **Notebooks and pages** | Nested pages, `#tags`, `[[wiki links]]` with backlinks, templates, daily notes, full history with restore |
| 📋 **Database views** | Turn a notebook into a board, table or calendar using properties on each page |
| 🔎 **Search** | Full-text search, including inside PDFs, images and voice notes, with filters and saved searches. Ctrl+K jumps anywhere |
| 🤖 **Ask your notes** | Answers built from your notes with links to the sources, using Claude or a local model. [More](docs/ai.md) |
| 🌐 **Doc sites** | Publish a notebook as a public docs site with themes, versions and your own domain, or build one from a GitHub or Forgejo repo |
| 🤝 **Sharing** | Share notebooks or single notes as viewer, commenter or editor. Expiring share links, comments and @mentions |
| 📥 **Capture** | Web clipper, email to note, voice notes with transcription, Telegram, Discord and webhooks. [More](docs/capture.md) |
| 🔐 **Encryption** | End-to-end encrypted notebooks that the server can't read. [More](docs/encryption.md) |
| 📱 **Apps** | Windows, Linux and Android apps with offline sync, a tray icon and a global quick-note key. [More](docs/apps.md) |
| 🔌 **Integrations** | Import Markdown, Obsidian and OneNote, export zips, link notes to Raccboard cards, REST API and MCP |

<table>
  <tr>
    <td><img src="docs/guide/images/note-editor.png" alt="The note editor"></td>
    <td><img src="docs/guide/images/database-board.png" alt="A project board"></td>
  </tr>
  <tr>
    <td align="center">The editor, with properties and history</td>
    <td align="center">A notebook shown as a board</td>
  </tr>
  <tr>
    <td><img src="docs/guide/images/spreadsheet.png" alt="A spreadsheet in a note"></td>
    <td><img src="docs/guide/images/public-site.png" alt="A public doc site"></td>
  </tr>
  <tr>
    <td align="center">Spreadsheets inside notes</td>
    <td align="center">A notebook published as a doc site</td>
  </tr>
</table>

## Install

**On Unraid**, paste this into the Unraid terminal. It builds Racky, starts it and prints the
address and admin password:

```bash
curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | bash
```

**With Docker Compose** on any machine:

```bash
git clone https://github.com/Spacegoose02/racky.git
cd racky
# set RACKY_ADMIN_PASSWORD and the data folder in docker-compose.yml, then:
docker compose up -d --build
```

Then open `http://<your-server>:8080` and sign in as `admin`.

Using Tinyauth single sign-on through Nginx Proxy Manager? Set `RACKY_TRUST_PROXY_HEADERS=true`
and `RACKY_PROXY_SECRET` to a long random string, and add to the proxy host's Advanced config:

```nginx
proxy_set_header X-Racky-Proxy-Secret "the-same-long-random-string";
```

Racky then trusts the `Remote-User` header only on requests that carry the secret, so the Racky port
can stay reachable for password sign-in. `proxy_set_header Remote-User` must set the header from
Tinyauth's response, overwriting anything a client sends. Back up `secret.key` in the data folder
with the database: it encrypts the tokens and API keys Racky stores.

The [install guide](docs/guide/install.md) covers every option, including running from source
and putting Racky behind a reverse proxy with HTTPS. [Deploying on Unraid](docs/deploy-unraid.md)
goes into more detail. To see what Racky can do, add the example notebooks from
**Settings > Demo content**.

## Documentation

- **[User guide](docs/guide/README.md)**: install, first steps and every main feature, with screenshots
- [Writing](docs/writing.md) · [Capture](docs/capture.md) · [Ask your notes](docs/ai.md) · [Encryption](docs/encryption.md)
- [Apps](docs/apps.md) · [Unraid](docs/deploy-unraid.md) · [OneNote import](docs/onenote.md)
- [REST API](docs/API.md) · [MCP for AI agents](docs/mcp.md)
- [Handoff.md](Handoff.md): architecture, decisions and status, for developers and AI agents

## Development

Needs Node.js 22 or newer.

```bash
npm install
npm run dev        # API server on http://localhost:8080 (signed in as "dev")
npm run dev:web    # web app with hot reload on http://localhost:5173
npm test           # server tests
npm run build      # builds web + server; the server then serves the web app too
```

Built with TypeScript, [Hono](https://hono.dev), SQLite, React and [Tauri 2](https://tauri.app).
The desktop and Android apps live in `app/`, the browser clipper in `clipper/`.
