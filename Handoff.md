# Racky handoff

Read this first if you are a developer or an AI agent picking up Racky.
Keep it current: when you finish a piece of work, update **Status** and **Next up**.

## What Racky is

A self-hosted notebook, memo stream and knowledge base, inspired by Memos.
One server (Docker on Unraid) holds everything; a web app, Windows/Linux desktop
apps and an Android app talk to it and keep an offline copy. AI agents read and
write notes through an API token and (soon) an MCP server.

- Main instance: `https://notes.sgiu.net`. Public notebooks get their own URL,
  e.g. `notes.sgiu.net/bingebandit` for BingeBandit setup guides.
- Source: Forgejo at `git.sgiu.net`, mirrored to GitHub `spacegoose02`.

## Decisions (don't change without asking the owner)

| Topic | Decision |
|---|---|
| Language | TypeScript everywhere |
| Server | Node 22, [Hono](https://hono.dev), `better-sqlite3` |
| Storage | One SQLite file (`/data/racky.db`, WAL mode) + attachment files under `/data/attachments/yyyy/mm/<id>` |
| Search | SQLite FTS5 (`notes_fts`), prefix matching, `<mark>` snippets |
| Web app | React + Vite (not started) |
| Desktop / mobile | Tauri 2 wrapping the web app. Each platform should feel native: Android optimised for phones, Windows the most feature-rich (managing, bulk ops) |
| Sign-in | Tinyauth forward-auth in Nginx Proxy Manager sets `Remote-User` / `Remote-Email` / `Remote-Name`; Racky trusts them only with `RACKY_TRUST_PROXY_HEADERS=true` |
| Apps, agents, scripts | API tokens (`Authorization: Bearer rk_...`), scope `read` or `write`, stored hashed |
| Conflicts | Last write received by the server wins. Every content change is a revision; the losing text stays in history and can be restored. A stale `baseVersion` returns `conflict: true` and marks the revision |
| Upload limit | 1 GB (`RACKY_MAX_UPLOAD_BYTES`). Uploads are the raw request body, streamed to disk, never multipart |
| Deletes | Soft delete (trash). Deletions sync to devices as tombstones (`deletedAt`) |
| Admins | First user is admin, plus `RACKY_ADMIN_USERS`. Admins can run backups but can't read other people's private notebooks |

## Layout

```
server/            Node API server
  src/config.ts    env settings (see table below)
  src/db.ts        schema + migrations (append only, user_version)
  src/auth.ts      token / proxy-header / dev identity
  src/app.ts       all HTTP routes
  src/services/    business logic, shared by routes, CLI and the future MCP server
  src/backup.ts    scheduled SQLite snapshots
  src/cli.ts       `racky create-token`, `racky backup`
  test/            vitest API tests (run against an in-memory app)
docs/API.md        endpoint reference
docs/deploy-unraid.md  Unraid + NPM + Tinyauth setup
Dockerfile, docker-compose.yml
.forgejo/workflows/ci.yml
```

Rule: put logic in `services/`, keep routes thin, so the MCP server and the CLI reuse it.

## Running it

```bash
npm install
npm run dev        # http://localhost:8080, signed in as "dev" (RACKY_DEV_USER)
npm test           # 23 API tests
npm run build && node server/dist/index.js
```

## Settings

| Env | Default | Notes |
|---|---|---|
| `PORT` | 8080 | |
| `RACKY_DATA_DIR` | `./data` (`/data` in Docker) | DB, attachments, backups |
| `RACKY_TRUST_PROXY_HEADERS` | false | Turn on only behind NPM + Tinyauth, never with the port open to the internet |
| `RACKY_PROXY_USER_HEADER` / `_EMAIL_HEADER` / `_NAME_HEADER` | `Remote-User` / `Remote-Email` / `Remote-Name` | |
| `RACKY_ADMIN_USERS` | | comma-separated |
| `RACKY_MAX_UPLOAD_BYTES` | 1073741824 | |
| `RACKY_BACKUP_INTERVAL_HOURS` | 24 | 0 disables |
| `RACKY_BACKUP_KEEP` | 14 | snapshots kept in `/data/backups` |
| `RACKY_PUBLIC_URL` | | e.g. `https://notes.sgiu.net` |
| `RACKY_WEB_DIR` | | built web app to serve; SPA fallback for every non-API path |
| `RACKY_DEV_USER` | | dev only, signs every anonymous request in as this user |

## Data model (short)

`users`, `api_tokens`, `notebooks` (globally unique `slug`, `visibility` private|shared|public),
`notebook_members` (viewer|editor, no endpoints yet), `notes` (`slug` unique per notebook,
`kind` note|memo|guide, `visibility` inherit|private|public, `version`, `seq`),
`note_revisions`, `note_tags` (parsed from `#tags` in content, nested `#a/b`),
`attachments`, `notes_fts`.

Every write bumps a global `change_seq` and stores it on the row's `seq`. That is the sync cursor.

## Sync protocol (for the apps)

1. Pull: `GET /api/sync?since=<cursor>` until `more` is false; save `cursor`.
   Apply notebooks and notes; anything with `deletedAt` is removed locally.
   If a notebook comes back deleted, drop its notes locally too.
2. Push offline edits: `PATCH /api/notes/:id` with `baseVersion` = the version the edit started from,
   header `X-Racky-Source: sync`. New offline notes: `POST /api/notes` with a client-made `id`.
3. If the response has `conflict: true`, the server kept this edit and the other one is in history.
   Show a small "edited elsewhere, see history" notice.

Known gap: if a user loses access to a shared notebook, devices are not told to remove it.

## Status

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

Not verified yet: the Docker image was not built in the dev sandbox (Docker Hub rate limit).
The same build steps were run by hand and the server started fine.

## Next up (in order)

1. **Put it in git**: push to Forgejo, set up the GitHub mirror, check CI runs.
2. **Web app** (`web/`, React + Vite): memo stream + notebook view, markdown editor
   (code, tables, task lists, math, mermaid), paste/drag-drop/Ctrl+V uploads,
   pin, tags sidebar, search, history viewer, token settings page. Serve via `RACKY_WEB_DIR`.
3. **Sharing**: endpoints for `notebook_members`, share with users, public page theme for setup guides.
4. **MCP server** (`server/src/mcp.ts`, `@modelcontextprotocol/sdk`, streamable HTTP at `/mcp`,
   Bearer token auth): tools list/search/read/create/update notes, so agents can share agents.md/CLAUDE.md.
5. **Export**: notebook to zip of markdown + attachments; full restore guide.
6. **Tauri 2 apps**: Windows, Linux, Android with local SQLite cache and the sync protocol above.
7. **Integrations**: pull docs from GitHub/Forgejo repos, Raccboard, OneNote import.
8. **Knowledge base** built from notebooks.

## Open questions for the owner

- Exact NPM + Tinyauth config so that Bearer-token requests (apps, MCP) and public pages
  bypass the Tinyauth login. See `docs/deploy-unraid.md`.
- Should Racky also have its own login as a fallback if Tinyauth is down?
