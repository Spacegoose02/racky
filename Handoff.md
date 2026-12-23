# Racky handoff

Read this first if you are a developer or an AI agent picking up Racky.
Keep it current: when you finish a piece of work, update **Status** and **Next up**.

## What Racky is

A self-hosted notebook, memo stream and knowledge base, inspired by Memos.
One server (Docker on Unraid) holds everything; a web app, Windows/Linux desktop
apps and an Android app talk to it and keep an offline copy. AI agents read and
write notes through API tokens and the MCP server at `/mcp`.

- Main instance: `https://notes.sgiu.net`. Public notebooks get their own URL,
  e.g. `notes.sgiu.net/bingebandit` for BingeBandit setup guides.
- Source: Forgejo at `https://git.sgiu.net/underwood02/racky` (branch `main`), mirrored to GitHub `spacegoose02`.

## Decisions (don't change without asking the owner)

| Topic | Decision |
|---|---|
| Language | TypeScript everywhere |
| Server | Node 22, [Hono](https://hono.dev), `better-sqlite3` |
| Storage | One SQLite file (`/data/racky.db`, WAL mode) + attachment files under `/data/attachments/yyyy/mm/<id>` |
| Search | SQLite FTS5 (`notes_fts`), prefix matching, `<mark>` snippets |
| Web app | React 19 + Vite + react-router, markdown via react-markdown (GFM, KaTeX math, highlight.js, Mermaid lazy-loaded). Plain CSS with variables, dark and light themes |
| Desktop / mobile | Tauri 2 wrapping the web app. Each platform should feel native: Android optimised for phones, Windows the most feature-rich (managing, bulk ops) |
| Sign-in | Tinyauth forward-auth in Nginx Proxy Manager sets `Remote-User` / `Remote-Email` / `Remote-Name`; Racky trusts them only with `RACKY_TRUST_PROXY_HEADERS=true` and, with `RACKY_PROXY_SECRET`, only on requests carrying the proxy's `X-Racky-Proxy-Secret` (so the port stays reachable directly for password sign-in) |
| Fallback sign-in | One built-in admin login (`RACKY_ADMIN_USER` / `RACKY_ADMIN_PASSWORD`), HttpOnly cookie session for 30 days, 5 wrong tries = 1 minute lockout per IP, 10 per username = 15 minutes. Off when no password is set |
| Apps, agents, scripts | API tokens (`Authorization: Bearer rk_...`), scope `read` or `write`, stored hashed |
| Conflicts | In the web editor, people with the same note open edit one shared Yjs document (live editing, v0.19), so nothing is lost. Everywhere else (API, MCP, apps offline), last write received by the server wins. Every content change is a revision; the losing text stays in history and can be restored. A stale `baseVersion` returns `conflict: true` and marks the revision |
| Upload limit | 1 GB (`RACKY_MAX_UPLOAD_BYTES`). Uploads are the raw request body, streamed to disk, never multipart |
| Deletes | Soft delete (trash). Deletions sync to devices as tombstones (`deletedAt`) |
| Admins | First user is admin, plus `RACKY_ADMIN_USERS`. Admins can run backups but can't read other people's private notebooks |

## Layout

```
app/               Tauri 2 shell for Windows, Linux and Android (loads web/dist), see docs/apps.md
clipper/           web clipper browser extension (MV3); pack.mjs zips it into web/dist at build time
web/               React web app (served by the server from web/dist)
  src/offline.ts   apps: offline copy in IndexedDB, sync engine, outbox
  src/platform.ts  isApp (inside Tauri), device name
  src/appBridge.ts apps: external links, token downloads, quick-note event
  src/api.ts       typed API client (token or proxy cookie)
  src/store.tsx    signed-in user, notebooks, tags, toasts
  src/components/  Layout (sidebar), Composer, NoteCard, Markdown, uploads hook
  src/pages/       Stream (all/notebook/tag/pinned/trash), Note editor, Search, Settings, Public docs pages
server/            Node API server
  src/config.ts    env settings (see table below)
  src/db.ts        schema + migrations (append only, user_version)
  src/auth.ts      token / proxy-header / dev identity
  src/app.ts       all HTTP routes
  src/services/    business logic, shared by routes, CLI and the MCP server
  src/services/sources.ts    GitHub/Forgejo repo docs -> notebook sync (scheduled)
  src/services/transfer.ts   notebook zip export, markdown/zip/Obsidian/OneNote import
  src/services/linkImport.ts import from a GitHub/Forgejo link or another Racky
  src/services/raccboard.ts  Raccboard card links (both ways)
  src/mcp.ts       MCP server (/mcp): 14 tools over services, one server per request
  src/backup.ts    scheduled SQLite snapshots
  src/cli.ts       `racky create-token`, `racky backup`
  test/            vitest API tests (run against an in-memory app)
docs/API.md        endpoint reference
docs/mcp.md        MCP server + agent files
docs/forgejo-runner.md  runner on Unraid so CI publishes the image
docs/deploy-unraid.md  Unraid install + NPM + Tinyauth
unraid/install.sh      one-command Unraid install/update (downloads repo archive, builds, runs)
unraid/racky.xml       Unraid template for when CI publishes the image
docker-entrypoint.sh   chown /data, drop to PUID:PGID
Dockerfile, docker-compose.yml
.forgejo/workflows/ci.yml
```

Rule: put logic in `services/`, keep routes thin, so the MCP server and the CLI reuse it.

## Running it

```bash
npm install
npm run dev        # API on http://localhost:8080, signed in as "dev" (server/dev.env)
npm run dev:web    # web app on http://localhost:5173, proxies /api to :8080
npm test           # server tests (vitest)
npm run build && node server/dist/index.js   # serves web/dist too
```

## Settings

| Env | Default | Notes |
|---|---|---|
| `PORT` | 8080 | |
| `RACKY_DATA_DIR` | `./data` (`/data` in Docker) | DB, attachments, backups |
| `RACKY_TRUST_PROXY_HEADERS` | false | Turn on only behind NPM + Tinyauth |
| `RACKY_PROXY_SECRET` / `_HEADER` | / `X-Racky-Proxy-Secret` | with header trust on, identity headers count only on requests carrying this secret (NPM sets it), so the port can stay reachable for password sign-in. Unset: header trusted from anyone, startup warning |
| `RACKY_TRUSTED_PROXIES` | 1 behind https or Tinyauth, else 0 | proxy hops: client IP for rate limits and the audit log = that many entries from the right of X-Forwarded-For |
| `RACKY_ALLOW_PRIVATE_URLS` | | comma-separated hostnames that sources, watches, Raccboard and chat downloads may reach on private addresses |
| `RACKY_SECRET_KEY` | key file `/data/secret.key` | AES-256-GCM key (32 bytes, hex or base64) for tokens and API keys stored in the DB; back up secret.key with the DB |
| `RACKY_MAX_IMPORT_BYTES` | 209715200 | notebook import (zip unpacks to at most 5x this) |
| `RACKY_PROXY_USER_HEADER` / `_EMAIL_HEADER` / `_NAME_HEADER` | `Remote-User` / `Remote-Email` / `Remote-Name` | |
| `RACKY_ADMIN_USERS` | | comma-separated |
| `RACKY_OCR_LANG` | `eng` | Tesseract languages for OCR, e.g. `eng+deu` (install the matching `tesseract-ocr-*` packages) |
| `RACKY_ADMIN_USER` / `RACKY_ADMIN_PASSWORD` | `admin` / | first admin account; the password is used only while that account has none (first start) |
| `RACKY_PROXY_CREATE_USERS` | false | true = unknown Tinyauth users get a Racky account; false = refused until an admin adds/links them |
| `RACKY_ONENOTE_CLIENT_ID` | (none) | Microsoft app id for OneNote import; admins can set it in Settings instead (docs/onenote.md) |
| `RACKY_SECURE_COOKIES` | true when `RACKY_PUBLIC_URL` is https | |
| `PUID` / `PGID` | 99 / 100 | Docker only: the entrypoint chowns `/data` and drops to this user |
| `RACKY_MAX_UPLOAD_BYTES` | 1073741824 | |
| `RACKY_BACKUP_INTERVAL_HOURS` | 24 | 0 disables |
| `RACKY_BACKUP_KEEP` | 14 | snapshots kept in `/data/backups` (Settings > Backups can restore one in place) |
| `RACKY_TRANSCRIBE_URL` / `_KEY` / `_MODEL` / `_LANGUAGE` | | speech-to-text fallback when Settings > Capture is empty (OpenAI-compatible) |
| `RACKY_AI_PROVIDER` / `_KEY` / `_URL` / `_MODEL` / `_EFFORT` | | Ask fallback when Settings > AI is empty; `ANTHROPIC_API_KEY` alone also turns on Claude |
| `RACKY_AUDIT_DAYS` | 365 | audit log entries older than this are dropped daily; 0 keeps everything |
| `RACKY_REVISION_MERGE_MINUTES` | 5 | edits by the same person in the web editor within this window update one revision (live editing saves every few seconds); writes by agents, scripts, imports and synced devices are never merged; 0 = a revision per save |
| `RACKY_REVISION_KEEP_DAYS` | 30 | older history is thinned daily to one revision per note per day; 0 keeps everything |
| `RACKY_REVISION_KEEP_LAST` | 50 | newest revisions per note that thinning never touches (conflict revisions are always kept) |
| `RACKY_TRASH_DAYS` | 30 | notes in the trash longer than this are deleted for good with their attachment files, daily; 0 = never |
| `RACKY_PUBLIC_URL` | | e.g. `https://notes.sgiu.net` |
| `RACKY_WEB_DIR` | `web/dist` if built (`/app/web` in Docker) | built web app to serve; SPA fallback for every non-API path |
| `RACKY_DEV_USER` | | dev only, signs every anonymous request in as this user |

## Data model (short)

`users`, `api_tokens`, `notebooks` (globally unique `slug`, `visibility` private|shared|public),
`notebook_members` (viewer|editor), `notes` (`slug` unique per notebook,
`kind` note|memo|guide, `visibility` inherit|private|public, `version`, `seq`),
`note_revisions`, `note_tags` (parsed from `#tags` in content, nested `#a/b`),
`attachments`, `notes_fts`, `note_shares` (direct note sharing), `note_links` (id links) and
`note_link_titles` ([[wiki]] titles, resolved per reader when read; see services/links.ts),
`saved_searches` (per person), `user_prefs` (per person key/value, e.g. `daily_notebook`),
`notebook_sidebar` (per-person section and pin), `note_comments` (one level of replies, `quote`, resolved), `notifications` (mention|comment|reply inbox),
`attachment_text` + `attachment_fts` (words found in files), `notebook_sites` (doc-site look, custom `domain`),
`site_versions` + `site_version_pages` (frozen copies of a public notebook's pages), `notebook_props` (property types),
`note_props` (values indexed from front matter), `notebook_views` (saved table/board/calendar views),
`audit_log` (every change and sign-in), `share_links` (hashed tokens, optional expiry, revocable),
`capture_hooks` (email addresses, chat webhooks, Telegram and Discord bots that file notes for one person; secrets hashed).
`notebooks.encryption` (JSON: salt, rounds, check) marks an end-to-end encrypted notebook.
Roles: owner, editor, commenter (read + comment), viewer (read only). Migration 14 turned old viewers into commenters.

Every write bumps a global `change_seq` and stores it on the row's `seq`. That is the sync cursor.

## Sync protocol (for the apps)

1. Pull: `GET /api/sync?since=<cursor>` until `more` is false; save `cursor`.
   Apply notebooks and notes; anything with `deletedAt` is removed locally.
   If a notebook comes back deleted, drop its notes locally too.
2. Push offline edits: `PATCH /api/notes/:id` with `baseVersion` = the version the edit started from,
   header `X-Racky-Source: sync`. New offline notes: `POST /api/notes` with a client-made `id`.
3. If the response has `conflict: true`, the server kept this edit and the other one is in history.
   Show a small "edited elsewhere, see history" notice.

4. Dropping what you can't read any more: the last page carries `access` (notebooks + directly shared notes you can
   read now; drop the rest), and every page carries `gone` (note ids from `note_tombstones`: purged from the trash, or
   moved out of a notebook you can read into one you can't). `web/src/offline.ts` applies both.

## Status

Done (lost text and other fixes, after v0.30.0):
- **Typing is kept when something else writes to the note**: every write access to a note first saves what is typed in an open live editor (`noteHooks.flush`, called by `requireNote(..., "write")`, set in live.ts). MCP `append_note` goes through `appendNote` in notes.ts, which reads the text after that save. A whole-note replacement still wins, but the typed text is in history. Appending to an encrypted note is refused (it made the note unreadable)
- **Every agent and script write is in history**: only the editor's own saves (sources `live` and `web`) share a revision within RACKY_REVISION_MERGE_MINUTES. Writes from `mcp`, `api`, `sync` and `import` always get their own, since several agents can write under one account
- **Offline changes survive server errors**: `flush` in `web/src/offline.ts` drops a queued change only when the server refuses it for good (400, 403, 404...). 401, 408, 425 and 429 stop the replay and keep everything; a 5xx keeps that note's changes (and pages under it) and sends the rest. Tests in server/test/offline.test.ts run it on `fake-indexeddb`
- **Deleted notebooks can be restored**: the trash page lists them (`GET /notebooks?trash=true`, `DeletedNotebooks.tsx`) and `POST /notebooks/:id/restore` brings one back with the notes that share its `deleted_at`. Notes trashed on their own before that stay in the trash
- **Agent files keep their address**: `notes.slug_fixed` (migration 22) is set when a slug was given, or when MCP or an import wrote the note; the web editor then no longer moves the slug along with the title. A trashed note gives its slug up (`<slug>-trashed`) to a new note that asks for it by name, so `write_note` and daily notes don't end up at `-2`, `-3`
- **Files with a % in their name upload**: the `filename` query was decoded twice, so `50% off.png` gave a 500 and `a%20b.png` was renamed. `x-filename` may still be percent-encoded

Done (v0.30.0, Organize with AI): a guide (any page with 2+ sub-pages) gets a ✨ button in the note toolbar and an "Organize with AI" link under Sub-pages; a notebook's Pages card has "Organize" for its top level. `services/organize.ts`: `POST /notebooks/:id/organize` sends each direct sub-page's title, an excerpt (front matter and pictures dropped, about 1500 characters, headings kept) and its sub-page titles to the model from Settings > AI (Claude with structured outputs, or an OpenAI-compatible server asked for JSON), and returns a plan: reading order, sections (only 2+ pages, never one holding everything), a blurb per page and an overview intro. `cleanPlan` drops made-up or repeated ids and adds forgotten pages at the end. Nothing changes until the person applies the plan from the review dialog (`web/src/components/OrganizeDialog.tsx`: rename sections, move pages and sections, turn the overview or sections off, try again). Applying (`/organize/apply`) creates section pages (title, summary, list of their pages), moves pages with `reorderPages`, and writes an overview page first with `## Contents` linking everything. Run again, it finds its earlier overview (a sibling with `## Contents` linking most of the others) and rewrites it instead of adding a second. Only direct sub-pages are arranged; each moves with its own sub-pages. Encrypted notebooks are refused; at most 150 pages.

Done (v0.29.0, page order): pages can be dragged in the page tree (sidebar and the notebook's Pages card) by anyone who can edit the notebook. Drop on the top or bottom edge of a page to go before or after it, on its middle to become a sub-page. `PUT /notebooks/:id/order { parentId, ids }` (`reorderPages` in services/notes.ts) gives the listed pages positions 0..n under that parent, moving any that came from elsewhere; loops, other notebooks and memos are refused. Only `parent_id`, `position` and `seq` change, so `updated_at`, version and history stay put. Drop logic is in `web/src/pageOrder.ts` (tested in server/test/reorder.test.ts). Files attached inside a note still follow the order of their links in the text.

Done (v0.28.0, import from a link):
- Notebook settings and a new notebook's "Start with files" take a link (`POST /notebooks/:id/import-link`, `services/linkImport.ts`): a GitHub file, folder or whole repo (github.com tree/blob/raw links, raw.githubusercontent.com, branches with slashes), the same on Forgejo/Gitea (`/src/branch/…`), or a public page, notebook, doc-site domain or share link on another Racky. Markdown becomes notes through the same code as a zip import (`importFileMap` in transfer.ts), so re-importing a link updates the same notes
- Pictures the notes show (relative, same-repo `blob/…?raw=true`, other sites) and linked PDFs/media are downloaded and attached; badges stay live; links to repo files outside the import (code, LICENSE, other folders) point at the forge. From Racky: attachments copied, a page brings its sub-pages (tree kept), links between imported pages point at the copies, encrypted and private pages are skipped
- Every request goes through `safeFetch` (private addresses refused unless in `RACKY_ALLOW_PRIVATE_URLS`, redirects checked per hop), at most 6 at once, all of it counted against `RACKY_MAX_IMPORT_BYTES`; max 1000 notes and 300 outside pictures per import. An optional token (private repos) is used for that import only, never stored
- Not supported: encrypted notebooks as the target, signed-in Racky pages (`/nb/…`, use a share link), GitHub wikis

Done (v0.28.0, markdown files dropped into notes):
- `.md` files picked, dropped or pasted into the note editor or quick capture become notes (sub-pages of the open note; top level from quick capture), linked as `[📄 Title](/n/id)` instead of 📎 downloads. Title: front-matter `title`, else a heading on the first line, else the file name
- Several uploads finishing in the same frame now go in the order picked (caret kept in a ref until it is placed)

Done (v0.27.0, PDFs as notebooks):
- Importing a PDF (Import files, a new notebook's "Start with files", or `POST /notebooks/:id/import?filename=x.pdf`) makes an overview note that shows the PDF in the browser's viewer and lists its pages, with a note per page under it holding that page's text as markdown (`services/pdfNotebook.ts`: pdftotext per page, wrapped lines joined, hyphenation undone, bullets and numbered lists kept, short ALL CAPS or numbered lines become `###` headings, markdown and `#tag` syntax escaped). Over 300 pages, pages are grouped so there are at most 300 notes
- Every page note has the original page folded away under it (`> [!toggle]-` with `![file.pdf (page N)](…)`); scanned pages get a 150 dpi picture and, with tesseract, the OCR text (up to 50 pages per import, the rest picture only)
- Same file imported again updates the same notes (addresses `<file>` and `<file>-p<N>`). A PDF pdftotext can't read, servers without poppler and encrypted notebooks fall back to the old one-note-per-file import. A checkbox in the import dialogs (and `&pdf=file`) keeps PDFs as files
- Web: `![x.pdf](/api/attachments/…)` renders as an embedded PDF viewer (`MarkdownView.tsx` `Media`), `(page N)` in the alt opens it at that page; `frame-src` allows `blob:` (and `'self'` in the Tauri CSP) for files loaded through a blob
- A single PDF picked for a new notebook names the notebook after it

Done (v0.26.0, multi-file uploads):
- Notebooks: "Import files" and "Import folder" take many files at once (picker, folder or drag-and-drop), and a new notebook can start with files. The web app zips the picked files (fflate, stored not deflated) and posts them with `?loose=1`; markdown finds the pictures it links to, and every file nothing links to gets a note of its own showing it
- Notes: uploads add each link into the latest text (before, a later batch could overwrite links from an earlier one); three at a time, in the order picked; one failure no longer holds back the rest
- Server guesses a file's type from its name when the browser sends none, so pictures show inline instead of as 📎 links
- Desktop app: `dragDropEnabled: false`, so files dropped from Explorer reach the web app's drop handlers

Done (security review fixes H1-L8, branch `security-fixes`, not merged yet):
- Attachments: only png/jpeg/gif/webp/avif, video, audio and PDF inline; everything else downloads; every file gets a sandboxing CSP
- Sign-in limits per IP (the right X-Forwarded-For entry, `RACKY_TRUSTED_PROXIES`) and per username; failures map capped at 10,000
- `RACKY_PROXY_SECRET`: identity headers count only with the proxy's secret; email linking only then; `RACKY_PROXY_CREATE_USERS` now defaults to false
- `server/src/net.ts`: outgoing requests to user-typed addresses (sources, watches, Raccboard, chat and Discord files) refuse private addresses (`RACKY_ALLOW_PRIVATE_URLS` allows some), redirects are followed by hand and checked; chat downloads stream with a 25 MB cap
- CSP, X-Frame-Options, Referrer-Policy and HSTS on the web app; the doc-site slug is now in `<meta name="racky-site">` and the theme script moved to `/theme-init.js` (no inline scripts)
- Doc-site domains: admins only; never IPs, localhost or Racky's own host
- `server/src/secrets.ts`: tokens and API keys in the DB are AES-256-GCM encrypted (`/data/secret.key` or `RACKY_SECRET_KEY`); old plain values are encrypted at startup
- A password change ends your other sessions; `POST /api/me/signout-everywhere` (button in Settings); admin reset or disable ends sessions and live connections
- Read-only tokens are refused on every non-GET except ask and live; Discord timestamps older than 5 minutes refused; a `change-me` admin password stops startup
- Imports capped by `RACKY_MAX_IMPORT_BYTES` (zip unpacked size too); unclaimed uploads older than a day are deleted daily unless something mentions them
- Tauri CSP set; live tickets last 60 s and are fetched fresh for every reconnect; viewers' awareness ignored; sharing changes close the person's live connections

Done (multi-user + sharing, v0.4.0):
- Racky accounts: scrypt passwords, admin adds/edits/disables/resets/merges (Settings > Users), users change their own password
- Tinyauth links to accounts: linked Tinyauth name, then same username, then same email; otherwise a new account
  (RACKY_PROXY_CREATE_USERS). Signed in via Tinyauth you can link to an existing account with its password (merges).
  Merging moves every row that references users(id) (generic over the schema)
- Sharing: notebook members (viewer/editor, owner manages, members can leave) and single-note shares
  (notebook owner or note author manages). Shared notebooks under "Shared with me", "Shared notes" view.
  Sharing bumps seq so apps sync it; the last sync page carries `access` so apps drop what was unshared
- Every account gets its own notebook on first sign-in
- `racky reset-password <user> <password>` CLI for lockouts

In progress (apps, v0.4.0):
- Server: `POST /api/login/app` (password -> app token), CORS for app origins only
- Web: offline copy + background sync + outbox (on in the apps), server address and sign-in screens for the apps,
  hash routes in the apps, sync state in the sidebar
- `app/`: Tauri shell with tray, Ctrl+Alt+N quick note, single instance, window state; compiles on Linux
- Tested: offline create/edit then sync in headless Chrome. Not yet: Windows installer, Android build, real phone

Done (integrations, v0.3.0):
- Repo docs: GitHub and Forgejo sources (Settings > Docs from GitHub and Forgejo). Copies README + docs/** into a notebook,
  rewrites links between docs, uploads images, pins README, trashes removed files, re-syncs every 6 hours (unchanged files skipped by sha)
- Import into a notebook: .md, .txt, or a zip (markdown folders, Obsidian vaults with [[wiki links]], OneNote exports converted
  to markdown). Export a notebook as a zip of markdown + attachments. Both in the notebook settings dialog
- Raccboard: per-user rb_ token. Link a note to a card or create a card from a note; the card gets a "📝 Racky:" link back,
  the note shows the card's list, due date and checklist. MCP tools raccboard_cards and raccboard_link
- Tested with fake GitHub/Raccboard servers (unit tests + headless Chrome). Not tested against the real services yet

Done (MCP + agent files):
- `/mcp` Streamable HTTP (stateless, JSON responses), Bearer/session auth, read-only tokens enforced
- Tools: get_project_context, list/create notebooks, search, list, read, write (upsert by slug), create, update, append, tags, history
- Plain-file endpoints `GET/PUT /api/notebooks/:nb/files/:slug` for scripts and git hooks
- Settings page shows MCP and curl setup with your token
- Note addresses only follow the title in the web editor (source `web`), so agent/API paths stay stable

Done (Unraid GUI):
- install.sh writes `my-racky.xml` and labels the container as dockerman-managed
- `SOURCE=registry` pulls the CI image, `PUBLISH=1` pushes a locally built one
- CI `image` job pushes `<host>/<owner>/racky:latest` + `:<sha>` (runner setup in docs/forgejo-runner.md, untested)

Done (Unraid deploy):
- `unraid/install.sh`: one command builds from the Forgejo archive and runs the container with Unraid WebUI/icon labels; re-run to update
- Built-in password sign-in so Racky works before Tinyauth; sign-in page in the web app
- Docker image builds with `npm ci --ignore-scripts` (better-sqlite3 ships prebuilt binaries, no compiler needed), runs as 99:100, healthcheck passes
- Tested in the sandbox: image build, container start, login, creating a memo in Chrome, install script first run and re-run

Done (step 4, web app):
- Memo stream grouped by day with pinned on top; notebook, tag (nested), pinned and trash views
- Quick capture box: markdown, Ctrl+Enter, drafts survive reloads, remembers last notebook
- Markdown: GFM tables, task lists (click to tick), code highlighting, KaTeX math, Mermaid diagrams, images/video, `#tags` as links
- Paste (Ctrl+V), drag-and-drop and file-picker uploads; pasted files are claimed by the note that links them
- Note editor: write/split/preview, autosave, Ctrl+S, details panel (notebook, type, visibility, address, pin, attachments), history with restore
- Search with highlighted snippets; settings page for API tokens; keyboard shortcuts (/, c, n)
- Public docs layout at `/<notebook>` and `/<notebook>/<note>`: page list, contents, light/dark
- Phone layout with a slide-out sidebar
- Sign-in screen: Tinyauth session, or paste an API token (stored in the browser)
- Checked in headless Chrome: desktop, phone and public pages, no console errors

Done (step 2, backend core):
- Notebooks CRUD with slugs, reserved names, soft delete
- Notes CRUD, auto title, `#tags` with nesting, pin, kind, visibility, trash/untrash, pagination
- Note history, conflict flag, restore any version
- Full-text search, tag list with counts
- Attachments: streamed 1 GB uploads, Range downloads, public notes' files are public
- Public read API for notebooks/notes (`/api/public/:notebook/:note`)
- Sync pull endpoint
- API tokens (read/write), Tinyauth header sign-in, dev user
- Scheduled DB backups + `racky backup`, `racky create-token`
- Dockerfile + compose for Unraid, Forgejo CI

Not verified yet: the install script's download step against the real git.sgiu.net (the sandbox
can't reach it; it was tested against a local copy of a Forgejo-style archive), and the CI image job.

Fixed 2026-12-07: public doc pages printed a note's front matter as plain text when the note had no `# heading`
(the page title was added in front of the front matter). `withTitleHeading` in `web/src/props.ts` now adds it after
the front matter; tests in `server/test/publicpage.test.ts`. Found while publishing Trailmark guides to Racky.

Done (polish, v0.25.0):
- Pages and the markdown renderer are lazy; KaTeX loads only for notes with math. Main JS 1247 kB -> 309 kB
  (gzip 380 -> 99 kB), CSS 88 -> 59 kB. highlight.js has a curated set of 27 languages (`components/codeLanguages.ts`)
- gzip for API answers (`server/src/compress.ts`, skips streams, attachments and Range), prebuilt .br/.gz for assets
  (`web/scripts/precompress.mjs`)
- History: edits by the same person within RACKY_REVISION_MERGE_MINUTES share one revision; a daily job
  (`services/housekeeping.ts`) thins old history, empties trash after RACKY_TRASH_DAYS and runs PRAGMA optimize
- Sync sends `gone` for notes moved out of, or purged from, notebooks you can read (`note_tombstones`, migration 21)
- Stream paging uses a `pinned|updated_at|id` cursor so notes with the same time aren't skipped
- Public pages and shared notebooks get link previews (Open Graph/Twitter tags, `services/linkPreview.ts`)
- Tags on public pages search that site instead of linking into the app
- Live cursors, passphrase change + encrypted files, sheet sort + formatting (see the roadmap items)
- The browser keeps an offline copy when installed as an app (or switched on in Settings > This device); the service
  worker precaches the app shell from a list built by `vite.config.ts`
- User guide brought up to v0.25.0 (offline in the browser, sign out everywhere, housekeeping, upgrade checklist in
  `docs/guide/admin.md`); `settings.png` and `spreadsheet.png` retaken with the demo content (Chrome headless, 1360 px @2x)

Done (v0.25.1): user guide updated for v0.25.0; version bump only, no code changes.

Done (v0.26.0): multi-file uploads for notebooks and notes (see the top of Status).

Done (v0.28.0): markdown files dropped or picked into a note or quick capture become notes (see the top of Status).

Done (v0.27.0): PDFs as notebooks: an imported PDF becomes an overview note plus a note per page of its text (see the top of Status).

Done (v0.28.1): tall dialogs (Notebook settings) scroll inside the window, with Save/Cancel kept at the bottom (`.modal` max-height + sticky `.modal-actions`).

Known rough edges in the web app:
- Quick capture can't attach files to an encrypted notebook before the note exists (open the note to attach).

## Next up (in order)

1. **Security fixes**: review and merge `security-fixes`. Before deploying, set `RACKY_PROXY_SECRET` in racky.env plus the matching `proxy_set_header X-Racky-Proxy-Secret` line in NPM, put a LAN Forgejo or Raccboard host in `RACKY_ALLOW_PRIVATE_URLS` if one is used, and back up `/data/secret.key`.
1. **Deploy**: Racky runs on Unraid via install.sh. Next: runner or PUBLISH=1 so the Docker tab manages it; then NPM + Tinyauth for notes.sgiu.net.
2. ~~Web app~~ done.
3. ~~Sharing~~ done (notebooks and single notes). Still to do: a public page theme for setup guides.
4. ~~MCP server~~ done.
5. ~~Export~~ done (zip per notebook). Still to do: a full restore guide.
6. **Tauri 2 apps**: in progress (docs/apps.md). Next: Android share-to-Racky, offline attachments, CI builds of the installers.
7. ~~Integrations~~ done, including direct OneNote import through Microsoft Graph (docs/onenote.md). Later: Raccboard webhooks for instant status.
8. ~~Knowledge base~~ done: `[[wiki links]]`, backlinks, `/kb` overview, `[[` autocomplete, MCP `note_links`.

## Roadmap (owner asked for all of it, 2026-11-30)

Order chosen for quick wins first, then the bigger systems. Each chunk is committed and pushed on its own.

1. **Themes** (done): System, Forest, Paper, Dark, Nuclear, Storms, Tropical, Laser (`web/src/themes.css`, picker in Settings).
2. **Polish** (done): Ctrl+K command palette (`CommandPalette.tsx`); print / save as PDF (print-only article and
   `@media print`), Word export (`exportDocx.ts`, lazy-loaded) and Markdown download from the note's export menu.
3. **Organizing**: nested pages (done: `parent_id`/`position` on notes, `GET /notebooks/:id/tree`, page tree in the
   sidebar and on the notebook page, breadcrumbs, "Inside page" picker, public guide nav nested); saved searches and
   smart filters (done: `services/search.ts` parses `#tag notebook: is: has: updated:7d "phrase" -word sort:`,
   `web/src/query.ts` mirrors it offline; saved searches in the sidebar and Ctrl+K).
4. **Writing**: templates and a daily note (done: `services/templates.ts`; `#template` notes with `{{date}}`-style
   placeholders, "From template" on notebook pages and in Ctrl+K, `/today` and `/daily/<date>` with day navigation,
   Settings > Daily notes, MCP `daily_note`); comments and @mentions (done: `services/comments.ts`,
   `note_comments` + `notifications` tables, comments side panel with quotes and resolve, `@` suggestions in every
   editor, `/inbox` with an unread badge, MCP `list_comments`/`add_comment`); block editor with a `/` menu (done:
   `web/src/blocks.ts` renders `> [!type]` callouts, `[!toggle]`, `[!columns]` and link-only lines as embeds;
   the `/` menu lives in `useSuggest`, editor keys in `editorKeys.ts`; see docs/writing.md). All plain markdown.
5. **Knowledge base**: graph view of links (done: `LK.graph`, `/graph` page and a local graph in the note's details,
   canvas force layout in `GraphView.tsx`); search inside attachments (done: `services/fileText.ts`, `attachment_fts`,
   pdftotext/tesseract when installed, both in the Docker image); versioned doc sites (done: `services/sites.ts`; site title, emoji logo, theme, home page,
   footer and custom domain in Notebook settings > Doc site; "Publish" freezes the public pages at `/<nb>/v/<label>`;
   version picker, old-version banner and `/` search on the public layout; a site domain serves only that site).
6. **Database views** (done: `services/database.ts`; properties are front matter, indexed into `note_props` on every
   save and once at startup for old notes; `DatabaseView.tsx` has table, board and calendar, tabs above a notebook;
   search `key=value`). Offline search in the apps (`web/src/query.ts`) doesn't do `key=value` yet.
7. **Trust and safety**: audit log (done: `services/audit.ts`, an `api` middleware names actions from routes, MCP tools
   wrapped in `mcp.ts`; notebook Activity and Settings > Audit log); comment-only access (done: `commenter` role) and
   expiring share links (done: `services/shareLinks.ts`, `/s/<token>`); one-click restore (done: `restoreBackup` in
   `backup.ts` swaps `ctx.db` in place); end-to-end encrypted notebooks (done: `web/src/crypto.ts`, `api.ts`
   `withE2E` encrypts note writes and decrypts every answer; the server refuses plain text there and skips
   indexing; see docs/encryption.md. Changing the passphrase (v0.25.0) re-encrypts every note and revision in the
   browser and swaps them in one transaction, `POST /notebooks/:id/rekey` in `services/e2e.ts`; files are encrypted
   too, with a per-file key in the link's #fragment, and uploads there must start with `RKYE2EF1`).
8. **Capture**: web clipper (done: `POST /clip`, `htmlToMarkdown` in `services/onenoteHtml.ts`, bookmarklet + `/clip`
   page, MV3 extension in `clipper/` zipped into `web/dist/racky-clipper.zip` by `clipper/pack.mjs` during the web build);
   email-to-note (done: `services/capture.ts`, `capture_hooks` table, secret URL `/api/capture/email/<token>`, reads raw
   MIME via postal-mime, Postmark, Mailgun, SendGrid); voice notes with transcription (done: `VoiceButton.tsx`,
   OpenAI-compatible speech-to-text set by admins, transcripts stored as attachment text so search finds them).
   Chat (done: `services/bots.ts`): a plain chat webhook `/api/capture/chat/<token>` (Dendrop's "Save to Racky" button
   posts here, CORS open), Telegram (long-polling per hook, `/start <code>` links one chat), Discord (interactions
   endpoint, Ed25519-checked, `/note`, `/racky-link`, "Save to Racky" message action). See docs/capture.md.
9. **AI** (done: `services/ask.ts`): `/ask` page, sidebar "Ask", and "Ask: …" in Ctrl+K for question-like input.
   Retrieval is FTS (`notes_fts` + `attachment_fts`, any-word match, bm25) over notes the person can read, never
   encrypted notebooks; long notes are cut to the parts around the words (`excerpt`), ~60k chars total. Admins pick
   the model in Settings > AI: Claude through `@anthropic-ai/sdk` (default `claude-opus-5-5`, notes sent as `document`
   blocks with `citations.enabled`, streamed `citations_delta` become `cite` events at the end of each text block;
   server-side fallback on with `fallbacks: "default"`), or any OpenAI-compatible `/chat/completions` (Ollama, LM Studio)
   asked to write `[n]`, which the server turns into the same `cite` events. `POST /api/ask` streams SSE. See docs/ai.md.
10. **Live collaborative editing** (done: `services/live.ts` serves y-websocket at `/api/live/<noteId>` on the same
   HTTP server (`attachLive` in index.ts); a ticket from `POST /notes/:id/live` because websockets can't send headers.
   One `Y.Doc` per open note, text in `Y.Text "content"`; saved into the note 1.5 s after typing stops (source `live`),
   Yjs state kept in `note_live` so reconnecting editors merge instead of doubling text; API/MCP/app edits are merged in
   through `noteHooks.changed` in notes.ts. Viewers receive but can't send. `web/src/live.ts` binds the textarea with a
   prefix/suffix diff and maps the cursor through remote deltas; falls back to PATCH saving after 15 s offline.
   Other people's carets and selections are drawn over the textarea (v0.25.0: Yjs awareness `cursor` as relative
   positions, `components/LiveCursors.tsx` measures with a mirror div). Not yet: live title edits.)

11. **Spreadsheets** (done, v0.21.0): a ```` ```sheet ```` fenced block holds rows of comma-split cells (commas inside
   brackets or quotes stay put). `web/src/sheet.ts` parses, formats and evaluates it (tokenizer + precedence parser,
   cell refs/ranges/whole columns, ~35 Excel functions, errors as `#DIV/0!` etc., cycles caught); `components/Sheet.tsx`
   is the grid (formula bar, keys, click-to-pick refs while typing a formula, paste from Excel, add/remove rows and
   columns). `Markdown.tsx` renders it from a module-level `Pre` so the grid keeps its selection across re-renders, and
   writes back through `replaceSheet(md, line, body)` using the block's source line (offset by front matter) via the
   same `onToggleTask` callback that ticks checkboxes. Word export turns sheets into tables of values. Tests in
   `server/test/sheet.test.ts` import the web module directly. Sort and formatting (v0.25.0): `sortRows` keeps the header
   and trailing total rows, moves rows whole and rewrites own-row refs (`moveFormula`); formats are `@format <range>
   <words>` lines at the end of the block (`parseSheetDoc`/`formatSheetDoc`). Not yet: sheets inside quotes/callouts
   are read-only; formats and formulas don't shift when rows/columns are inserted.

12. **Calmer stream** (done, v0.22.0): in All notes (and tag/shared views), pages (not memos) longer than 400 chars
   show as title + two-line plain summary (`plainSummary` in util.ts) until "Show more"; runs of 4+ pages from one
   notebook changed within an hour fold into one `BurstCard` ("8 pages added in Wavelength", `groupBursts` in
   `web/src/stream.ts`); a single notebook's view never folds. Previews cut with `cutMarkdown` so a `[[link]]`, link or
   code block is never left half open.

13. **Docs sites from repos** (done, v0.23.0): `services/repoSites.ts`. A source with `site = 1` (migration 19) runs
   `buildSite` after each sync: a "Welcome" landing note (front matter `layout: landing`, headline, tagline, image,
   start, version, repo, website, stats; body = About) generated by `landingFor` from `client.info()` (repo API +
   releases) and the README; `mergeLanding` keeps fields edited by hand (last generated values stored as JSON in
   `source_files` row `:landing`). `docs/` folders become section notes (folder README/index, else a generated page,
   row `docs/x/`), pages nested and ordered (Welcome, Overview, Get started, others, sections A-Z). Site title/home set
   if unset. `POST /api/sites` makes notebook + source; `source_watches` (GitHub `/users/:u/repos`, Forgejo users then
   orgs) adds each new repo once (`seen`), syncing later via the schedule (`scheduleWatches` in index.ts). Web:
   `components/Landing.tsx` renders the home when `layout: landing` (PublicPages adds `docs-landing`, sidebar sections
   for top pages with children, preview banner), `/sites` hub (`SitesPage.tsx`), Settings > Docs sites from repos
   (`Integrations.tsx`), "View as site" chip on private notebooks (public endpoints allow signed-in readers, `preview`).
   Not yet: a public hub for anonymous visitors, per-site custom accent colour.

14. **User guide** (done): `docs/guide/` is a step-by-step guide for new users (install, first steps, notes, search,
   organizing, sharing and doc sites, apps and capture, admin) with screenshots in `docs/guide/images/`, taken from
   a local build with the demo content (Edge headless via playwright-core). `scripts/guide-to-racky.mjs <url>` copies it
   into a "Racky user guide" notebook as nested guide pages (needs `RACKY_TOKEN` with write access; re-runnable).
   When the UI changes, retake the screenshots and re-run the script.
15. **Sidebar sections** (done, v0.24.0): `services/sidebar.ts`, table `notebook_sidebar` (migration 20, per person:
   `section` notebooks|guides or null = automatic, `pinned`). Automatic: a notebook fed by a repo source is a guide.
   `GET /notebooks` and sync carry `section` + `sidebarPinned`; `PUT /notebooks/:id/sidebar { section?, pinned? }`
   (bumps the notebook's seq so apps pick it up). Layout.tsx: Notebooks (yours), a foldable Guides section, Shared with
   me; pinned first, then A-Z; a "···" hover menu on each row pins or moves it.

## Demo content

`server/src/demo.ts` (`seedDemo`) builds the demo notebooks: `homelab-apps` (public doc site about the owner's apps,
nested pages, published version `2026.12`), `project-tracker` (properties + board/table/calendar views), `ai-playground`
(pinned AGENTS.md and practice tasks for MCP agents, a `homelab-costs` spreadsheet, memos) and `wavelength-docs` / `raccboard-docs` (repo sources built as doc sites).
Existing slugs are skipped. Entry points: `POST /api/admin/demo`, the Settings > Demo content button, and
`racky demo <username>` in cli.ts.

## Open questions for the owner

- Exact NPM + Tinyauth config so that Bearer-token requests (apps, MCP) and public pages
  bypass the Tinyauth login. See `docs/deploy-unraid.md`.
- Should Racky also have its own login as a fallback if Tinyauth is down?
