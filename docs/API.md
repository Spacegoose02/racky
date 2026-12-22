# Racky API

Base path `/api`. JSON in and out. Errors look like `{ "error": "not_found", "message": "note not found" }`.

**Auth:** `Authorization: Bearer rk_...` (API token), or the Tinyauth `Remote-User` header via the proxy.
`read` tokens get 403 on anything that changes data.

## Open
| Method | Path | |
|---|---|---|
| GET | `/health` | `{ ok, version }` |
| GET | `/public/:notebookSlug` | public notebook + its notes (no content), `site` (title, logo, theme, homeNoteId, footer) and `versions` |
| GET | `/public/:notebookSlug/:noteSlug` | one public note with content (+ `site`) |
| GET | `/public/:notebookSlug/v/:label` | a published version: the same shape, frozen, plus `version` |
| GET | `/public/:notebookSlug/v/:label/:noteSlug` | one page of a published version |
| GET | `/public/:notebookSlug/search?q=&v=` | word search over the site's public pages (or version `v`): `{ results: [{ slug, title, snippet }] }` |
| GET | `/attachments/:id` | download; public if the note is public. Supports `Range`. `?download` forces a save dialog |

## Sign-in (built-in, only when `RACKY_ADMIN_PASSWORD` is set)
| GET | `/auth` | `{ passwordLogin, proxyLogin }` |
|---|---|---|
| POST | `/login` | `{ username, password }` → sets `racky_session` cookie |
| POST | `/logout` | |

## App sign-in
| POST | `/login/app` | `{ username, password, device }` -> `{ user, token }`: an API token named `App: <device>` (only with the built-in password) |
|---|---|---|

### Encrypted notebooks (owner)
| GET | `/notebooks/:id/encrypted` | every note (trashed too) and revision, still encrypted, plus the notebook's `encryption` |
|---|---|---|
| POST | `/notebooks/:id/rekey` | `{ previousCheck, encryption, notes: [{ id, version, title, content }], revisions: [{ noteId, version, title, content }] }`: all of it re-encrypted under a new passphrase, swapped in at once. 409 if anything changed meanwhile |

Uploads to a note in an encrypted notebook must start with `RKYE2EF1` (encrypted in the browser, see docs/encryption.md).

## Accounts and users
| GET | `/me/account` | your account: username, `hasPassword`, linked `proxyUsername` |
|---|---|---|
| PUT | `/me/password` | `{ current?, password }` (`current` not needed if you have no password yet). Signs out your other browser sessions |
| POST | `/me/signout-everywhere` | Ends all your browser sessions and revokes all your API tokens. Returns `{ sessions, tokens }` |
| POST | `/me/link` | signed in via Tinyauth: `{ username, password }` of an existing account; links this Tinyauth name to it and merges |
| GET | `/users` | people you can share with `[{ id, username, displayName }]` |
| GET | `/admin/users` | admins: all accounts |
| POST | `/admin/users` | `{ username, password?, displayName?, email?, isAdmin?, proxyUsername? }` |
| PATCH | `/admin/users/:id` | any of the above plus `disabled`; a new password or disabling signs the account out |
| POST | `/admin/users/:id/merge` | `{ intoId }`: move everything to that account and remove this one |

## Sharing
| GET | `/notebooks/:id/members` | `{ owner, members: [{ id, username, displayName, role }] }` |
|---|---|---|
| PUT | `/notebooks/:id/members/:userId` | `{ role: "viewer" \| "commenter" \| "editor" }` (owner only). Viewers read; commenters read and comment; editors write |
| DELETE | `/notebooks/:id/members/:userId` | owner removes, or a member leaves |
| GET | `/notes/:id/shares` | people this one note is shared with |
| PUT | `/notes/:id/shares/:userId` | `{ role }` (notebook owner or the note's author) |
| DELETE | `/notes/:id/shares/:userId` | remove (or remove yourself) |
| GET | `/notes?shared=1` | notes shared with you directly |

`GET /notes/:id` includes `access` (`owner`, `editor`, `commenter` or `viewer`).

### Share links (read-only, no account)
| GET | `/notes/:id/share-links`, `/notebooks/:id/share-links` | links you manage (the token is never shown again) |
|---|---|---|
| POST | `/share-links` | `{ noteId \| notebookId, label?, expiresInDays? }` -> the link plus `token`. Note: owner or author; notebook: owner |
| DELETE | `/share-links/:id` | revoke |
| GET | `/s/:token` | open (no sign-in): `{ kind: "note", note }` or `{ kind: "notebook", notebook, notes }` (private notes left out). 410 once expired |
| GET | `/s/:token/:noteSlug` | one page of a shared notebook |
| GET | `/attachments/:id?s=<token>` | a file inside a note the link covers |

The web app shows links at `/s/<token>`.

### Audit log
| GET | `/notebooks/:id/activity?before=` | owner: changes in this notebook, newest first, 100 per page |
|---|---|---|
| GET | `/admin/audit?before=&actor=&action=` | admin: everything, including sign-ins (with IP). `action` is a prefix, e.g. `signin` or `mcp` |

Every successful change through the API and MCP is logged (`note.update`, `notebook.member.set`, `mcp.create_note`, ...).
Saves to the same note by the same person within 10 minutes are one entry with a `count`.

### Backups
| GET | `/admin/backups` | snapshots in `/data/backups`, newest first |
|---|---|---|
| POST | `/admin/backup` | snapshot now |
| POST | `/admin/backups/:name/restore` | put a snapshot back in place (no restart). The current database is saved first as `racky-<time>-before-restore.db`, so a restore can be undone |
The last page of `GET /sync` includes `access: { notebooks, sharedNotes }`: everything you can read now. Drop local
notebooks that aren't in `access.notebooks` and their notes (unless shared directly, `access.sharedNotes`).
Every page also has `gone: [noteId]`: notes that left a notebook you can read and that you can't read any more
(purged from the trash, or moved into a notebook you can't read). Drop them too.

### Encrypted notebooks (owner)
| GET | `/notebooks/:id/encrypted` | every note (trashed too) and revision, still encrypted, plus the notebook's `encryption` |
|---|---|---|
| POST | `/notebooks/:id/rekey` | `{ previousCheck, encryption, notes: [{ id, version, title, content }], revisions: [{ noteId, version, title, content }] }`: all of it re-encrypted under a new passphrase, swapped in at once. 409 if anything changed meanwhile |

Uploads to a note in an encrypted notebook must start with `RKYE2EF1` (encrypted in the browser, see docs/encryption.md).

## Account
| GET | `/me` | current user, `via` (proxy/token/dev), `scope` |
|---|---|---|
| GET | `/tokens` | list (no secrets) |
| POST | `/tokens` | `{ name, scope?: "read"\|"write" }` → includes `token` once |
| DELETE | `/tokens/:id` | revoke |

## Notebooks
| GET | `/notebooks` | readable notebooks with your `role` |
|---|---|---|
| POST | `/notebooks` | `{ title, slug?, description?, visibility? }` |
| GET | `/notebooks/:idOrSlug` | |
| PATCH | `/notebooks/:idOrSlug` | owner only |
| PUT | `/notebooks/:id/sidebar` | `{ section?: "notebooks" \| "guides" \| null, pinned? }`: where the notebook sits in your own sidebar (null = automatic: repo docs are guides). `GET /notebooks` returns `section` and `sidebarPinned` |
| DELETE | `/notebooks/:idOrSlug` | owner only, trashes its notes too |
| GET | `/notebooks?trash=true` | notebooks you deleted within `RACKY_TRASH_DAYS`, each with `deletedAt` and `noteCount` (notes that come back with it) |
| POST | `/notebooks/:id/restore` | owner only, by id: brings the notebook back with the notes deleted along with it. Notes trashed earlier stay in the trash |

## Notes
| GET | `/notes` | `?notebook= &tag= &pinned= &kind= &trash=true &limit= &before=<nextCursor> &full=true` → `{ notes, nextCursor }` (280-char `excerpt` unless `full=true`). Order: pinned first, newest first, then id; `nextCursor` is opaque (pinned flag, updatedAt and id), a plain ISO timestamp also works as `before` |
|---|---|---|
| POST | `/notes` | `{ notebookId, content, title?, slug?, pinned?, kind?, visibility?, id? }` |
| GET | `/notes/:id` | full note |
| PATCH | `/notes/:id` | any field above + `baseVersion` → `{ note, conflict }` |
| POST | `/notes/:id/live` | live editing ticket → `{ ticket, path, canWrite, editors }` (409 for encrypted notes) |
| DELETE | `/notes/:id` | to trash |
| POST | `/notes/:id/untrash` | |
| GET | `/notes/:id/history` | revisions, newest first |
| GET | `/notes/:id/history/:version` | one revision with content |
| POST | `/notes/:id/history/:version/restore` | makes a new version with that text |

Optional header `X-Racky-Source: web | sync | mcp | import` is recorded in history.
Quick edits by the same person in the web editor (within `RACKY_REVISION_MERGE_MINUTES`, default 5) update the
latest revision instead of adding one, so version numbers in history can skip. Writes from
agents, scripts, imports and synced devices, conflicts, restores and version 1 are
never merged. History older than `RACKY_REVISION_KEEP_DAYS` (30) is thinned to one revision per day; the newest
`RACKY_REVISION_KEEP_LAST` (50) of each note and every conflict are always kept.
Title defaults to the first line. `#tags` are read from the content (`#work/racky` is nested under `#work`).

## Agent files (plain markdown)
| GET | `/notebooks/:nb/files/:slug` | note content as `text/markdown`; `X-Racky-Version` header |
|---|---|---|
| PUT | `/notebooks/:nb/files/:slug?title=` | body = markdown; creates or replaces; `If-Match: "v3"` flags conflicts |

## MCP

`/mcp` (outside `/api`) is a Streamable HTTP MCP endpoint, Bearer token auth. See docs/mcp.md.

## Attachments
| GET | `/notes/:id/attachments` | |
|---|---|---|
| POST | `/notes/:id/attachments?filename=x.png` | raw file as the body, `Content-Type` = file type. Max 1 GB → 413 |
| POST | `/attachments?filename=x.png` | upload not tied to a note yet |
| DELETE | `/attachments/:id` | |

```bash
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: image/png" \
  --data-binary @shot.png "https://notes.sgiu.net/api/notes/$NOTE/attachments?filename=shot.png"
```

## Search, tags, sync
| GET | `/search?q=docker install&notebook=` | smart search (below); `{ results, query }`, `snippet` has `<mark>` when there are words |
|---|---|---|
| GET | `/searches` | your saved searches `{ searches: [{ id, name, query, position }] }` |
| POST | `/searches` | `{ name, query, position? }` |
| PATCH / DELETE | `/searches/:id` | rename, change the query or order, remove |
| GET | `/tags` | `[{ tag, count }]` |
| GET | `/sync?since=0&limit=500` | `{ notebooks, notes, cursor, more }`, see Handoff.md |

Search syntax: free words must all appear (prefix match), `"exact phrase"`, `-word` leaves notes out.
Filters: `#tag` / `tag:x`, `-#tag`, `notebook:slug` (or `nb:`, title works too), `kind:note|memo|guide`, `title:word`,
`is:pinned|shared|mine|public`, `has:attachment|image|link|backlinks|task|open-task|children` (and `-has:`),
`after:` / `updated:`, `before:`, `created:` (dates: `2026-01-31`, `2026-01`, `today`, `yesterday`, `7d`, `2w`, `3m`, `1y`),
`in:trash`, `sort:updated|created|title|relevance`, and properties from front matter: `status=done`, `-status=done`,
`priority!=low`, `due=` (has any value). A query of only filters lists matching notes, newest first.
`query.unknown` lists anything that looked like a filter but wasn't one.

## End-to-end encrypted notebooks
`POST /notebooks` takes `encryption: { v: 1, kdf: "PBKDF2-SHA256", iter, salt, check }` (only when creating; see
docs/encryption.md). Notes in such a notebook must have `content` and `title` that start `racky-e2e:v1:`, or the
request is refused (400). They are left out of search, and comments, attachments, share links and public
visibility are refused. Lists return their whole `content` instead of an `excerpt`.

## Capture (see docs/capture.md)
- `POST /clip` `{ url, title?, mode: "page"|"selection"|"bookmark", html?, text?, comment?, notebookId?, tags? }` -> note.
  `html` is the page (or the selection's HTML); it is turned into markdown with `source`/`clipped`/`type` front matter.
- `GET /capture` -> `{ notebookId, hooks, transcription }`; `PUT /capture/prefs { notebookId|null }` (where captures go;
  null = an "Inbox" notebook made on first use).
- `POST /capture/email { name?, notebookId?, allowedSenders? }` -> hook plus `token` and `path` (shown once).
  `POST /capture/hooks/:id/rotate` (new secret), `PATCH /capture/hooks/:id { name?, notebookId?, allowedSenders? }`,
  `DELETE /capture/hooks/:id`.
- `POST /api/capture/email/<token>` (no sign-in): an email as raw MIME, Postmark JSON, generic JSON or a Mailgun/SendGrid
  form. 201 `{ ok, id }`; 403 when the sender isn't allowed; 404 for an unknown secret.
- Chat: `POST /capture/chat { name?, notebookId? }` -> hook plus `token`, `path` (shown once).
  `POST /api/capture/chat/<token>` (no sign-in, CORS open): `{ text|content|message, author?, channel?, url?,
  attachments?: [{ filename, contentType, content (base64) | url }] }`, or a Mattermost/Slack form, or plain text ->
  201 `{ ok, id, title, url, text }`.
- Telegram: `POST /capture/telegram { botToken, notebookId? }` (checks it with getMe, starts polling). The hook's
  `config` shows `botName`, `linkCode`, `chatId`, `chatName`; tokens are never returned.
- Discord: `POST /capture/discord { applicationId, publicKey, botToken, notebookId? }` registers the commands and
  returns `path`, the Interactions Endpoint (`POST /api/capture/discord/<hookId>`, Ed25519-signed by Discord).
- `POST /capture/hooks/:id/relink` (Telegram/Discord): forget linked chats/accounts and make a new code.
- `POST /attachments/:id/transcribe` -> `{ text }` (audio only; 409 when no service is set up).
- Admin: `GET`/`PUT /admin/transcription { url?, key?|null, model?, language? }` -> `{ url, model, language, hasKey, enabled }`.

## Live editing
`GET ws(s)://<server>/api/live/<noteId>?ticket=<ticket>` (ticket from `POST /notes/:id/live`, good for 12 hours) speaks the
standard y-websocket protocol: Yjs sync and awareness messages for one `Y.Text` named `content`, which is the note's
markdown. The server saves the text into the note (source `live`) about 1.5 s after the last change. Viewers receive
changes; their own edits are ignored. Works with `y-websocket`'s `WebsocketProvider(base + "/api/live", noteId, doc, { params: { ticket } })`.

## Demo content
- `POST /admin/demo { publicSite?, repoDocs? }` (admins) -> 201 `{ made: [{ id, title, slug }], skipped: [slug] }`: adds the
  demo notebooks (see docs/mcp.md, "Try it on the demo"). Notebooks whose address already exists are skipped.

## Ask your notes (see docs/ai.md)
- `GET /ask` -> `{ enabled, provider, model }`.
- `POST /ask { question, notebookId?, noteIds?, history?: [{ role: "user"|"assistant", content }] }` -> 409 when no model is
  set up; otherwise `text/event-stream` with these events, each `data` a JSON object with the same `type`:
  `sources { sources: [{ n, noteId, notebookId, title, kind, updatedAt, file? }] }` first, then `text { text }` and
  `cite { n, quote }` as the answer streams (a cite follows the text it backs; `n` points into `sources`), then
  `done { stopReason, model }` or `error { code, message }` (`refused`, `auth`, `rate_limited`, `unreachable`, ...).
- `POST /ask/sources { question, notebookId? }` -> `{ sources }`: which notes a question would use, without asking a model.
- Admin: `GET`/`PUT /admin/ai { provider?: ""|"anthropic"|"openai", key?|null, url?, model?, effort? }` ->
  `{ provider, url, model, effort, hasKey, enabled }`. The key is never returned.

## Database views
Properties are front matter at the top of a note (`---\nstatus: Doing\ndue: 2026-12-03\n---`). The notebook stores
their types and its saved views.

| GET | `/notebooks/:id/database` | `{ notebookId, role, props: [{ key, type, options, guessed? }], views, rows: [{ id, slug, title, props, updatedAt, ... }] }`. Memos are left out. Undeclared keys found in notes come back with a guessed type |
|---|---|---|
| PUT | `/notebooks/:id/props` | editor: `{ props: [{ key, type, options? }] }` replaces the declared list. Types: text, number, select, multi, date, checkbox, url, person |
| POST | `/notebooks/:id/views` | editor: `{ name, layout: table\|board\|calendar, config?: { groupBy, dateKey, columns, sort: { key, dir }, filter } }` |
| PATCH | `/views/:id` | editor: any of those |
| DELETE | `/views/:id` | editor |
| PATCH | `/notes/:id/props` | `{ set: { key: value \| [values] \| null }, baseVersion? }` rewrites the front matter (null removes a key) as a normal edit -> `{ note, props, conflict }` |

## Comments, mentions and the inbox
Owners, editors and commenters can comment (not viewers, and not read-only tokens). Replies are one level deep
(replying to a reply joins its thread). You edit your own comments; the note's owner and editors can delete any
and resolve threads (the thread's author can resolve it too). A reply reopens a resolved thread.
`@username` in a comment, or newly written into a note, notifies that person if they can read the note.
A new comment notifies the note's author; a reply notifies the people in that thread.

| GET | `/notes/:id/comments` | `{ comments: [{ id, parentId, body, quote, author, createdAt, updatedAt, resolvedAt, resolvedBy, canEdit, canDelete }] }` |
|---|---|---|
| POST | `/notes/:id/comments` | `{ body, parentId?, quote? }` (`quote`: the bit of the note it's about) |
| PATCH | `/comments/:id` | `{ body? , resolved? }` |
| DELETE | `/comments/:id` | deletes it and its replies |
| GET | `/notifications?unread=1&limit=50` | `{ notifications: [{ id, kind: mention\|comment\|reply, noteId, noteTitle, commentId, actor, excerpt, createdAt, readAt }], unread }` |
| GET | `/notifications/count` | `{ unread }` |
| POST | `/notifications/read` | `{ ids: [...] }` or `{ all: true }` → `{ unread }` |

`GET /notes/:id` also returns `openComments` (unresolved threads). MCP has `list_comments` and `add_comment`.

## Templates and daily notes
A template is any note tagged `#template` or `#template/<name>`. Using it copies the content with the template tags
taken out and these filled in: `{{date}} {{time}} {{datetime}} {{weekday}} {{day}} {{month}} {{year}} {{week}}
{{longdate}} {{yesterday}} {{tomorrow}} {{title}} {{user}} {{notebook}}`. Pass the person's local `date` and `time`.

| GET | `/templates` | `{ templates: [note + templateName] }` |
|---|---|---|
| POST | `/notes/from-template` | `{ templateId, notebookId, title?, parentId?, date?, time? }` → the new note |
| POST | `/daily` | `{ date?: "2026-11-30", time? }` → `{ note, created, date }`; makes the day's note the first time |
| GET | `/daily?date=2026-11-30` | `{ note \| null, date }` without making it |
| GET | `/daily?month=2026-11` | `{ notebookId, days: [{ date, id }] }` (no month: all days) |
| GET / PUT | `/me/prefs` | `{ dailyNotebook, dailyTemplate }` (null = make "Daily notes" / use `#template/daily` or the built-in one) |

Daily notes live in one notebook per person, with the date as slug and title, so `[[2026-11-30]]` links to the day.
MCP has a `daily_note` tool.

## Nested pages
Notes take `parentId` (a note in the same notebook, or null) and `position` (sort order) on create and update.
`GET /notes/:id` also returns `ancestors` (top first). Moving a note to another notebook takes it out of its parent.

| GET | `/notebooks/:id/site` | doc site settings and versions: `{ site: { title, logo, theme, domain, homeNoteId, footer }, versions }` |
| PATCH | `/notebooks/:id/site` | owner: any of those fields. `theme` is visitor\|forest\|paper\|dark\|nuclear\|storms\|tropical\|laser. `domain` must be unique |
| POST | `/notebooks/:id/versions` | editor: `{ label, notes? }` freezes the public pages as version `label` (letters, digits, `.`, `-`, `_`). 409 if it exists |
| DELETE | `/notebooks/:id/versions/:label` | owner |
| GET | `/notebooks/:id/tree` | `{ pages: [{ id, title, slug, kind, pinned, parentId, position, updatedAt }] }` (memos left out) |
| PUT | `/notebooks/:id/order` | `{ parentId: string \| null, ids: string[] }`: put these pages in this order under that parent (null = top level); pages from another parent move there. Needs write access. Only the order changes (no new version, `updatedAt` kept). Returns the tree like `GET /notebooks/:id/tree` |
| POST | `/notebooks/:id/organize` | `{ parentId: string \| null }`: Organize with AI. The AI model from Settings > AI reads the pages directly under that page (null = the notebook's top level) and proposes `{ plan, pages }`: `plan` is `{ parentId, overview: { title, intro } \| null, overviewId, groups: [{ title \| null, summary, pages: [{ id, blurb }] }] }`. Changes nothing. 409 when AI isn't set up; 400 for encrypted notebooks, fewer than 2 pages or more than 150. Needs write access |
| POST | `/notebooks/:id/organize/apply` | `{ plan }` (as proposed, possibly edited): makes a section page for every group with a title and moves its pages under it, writes the overview page (table of contents; an earlier overview, `overviewId`, is rewritten instead of adding another), then orders everything under the parent: overview first, then the groups. Pages left out of the plan stay, at the end. Moved pages keep their text, version and `updatedAt`. Returns `{ overviewId, sections, pages }` (pages = the tree) |
|---|---|---|

## Knowledge base
Link notes with `[[Page title]]`, `[[Page title|label]]`, `[[Page title#Heading]]` or `[[notebook/slug]]`.
Links are stored by title and resolved when read, so a link to a page nobody has written yet connects
as soon as it exists. Markdown links to `/n/<id>` count too. Everything is filtered to what the reader can see.

| GET | `/kb` | `{ notebooks: [{ id, title, slug, description, mine, notes }], recent, mostLinked, wanted, tags, total }` (memos are left out) |
|---|---|---|
| GET | `/resolve?title=Garden%20plan&from=<notebookId>` | `{ note }` or `{ note: null }`. Title first, then address; the `from` notebook wins ties |
| GET | `/notes/:id/links` | `{ outgoing: [{ title, note \| null }], backlinks: [note] }` |

MCP: `note_links` returns the same for a note id or `notebook/slug`.

## Graph
| GET | `/graph?notebook=` | `{ nodes: [{ id, title, notebookId, slug, kind, tags } \| { id: "wanted:<title>", title, wanted: true }], edges: [{ from, to }] }` |
|---|---|---|

Pages you can read and the links between them (memos only when linked). With `notebook`, that notebook's pages and
whatever they link to or from.

## Text inside files
Search also finds words inside attachments: text and code files, PDFs (`pdftotext`), Word/PowerPoint/Excel and
OpenDocument files, and pictures or scanned PDFs with OCR (`tesseract`; language from `RACKY_OCR_LANG`). Files are read
in the background after upload. A result found that way has `file: { id, filename }` and a snippet starting with 📎.

| GET | `/attachments/:id/text` | `{ status: pending\|done\|none\|error, method: text\|pdf\|office\|ocr, chars, error, text }` |
|---|---|---|
| GET | `/admin/files` | admin: `{ tools: { pdftotext, pdftoppm, tesseract }, total, rows: [{ status, method, n }] }` |
| POST | `/admin/files/reindex` | admin: `{ all?: boolean }` read files with no text again (or all of them) |

`GET /notes/:id/attachments` items include `textStatus` and `textMethod`.

## OneNote import (see docs/onenote.md)
| GET | `/onenote` | `{ configured, connected, account, signingIn, job }` |
|---|---|---|
| POST | `/onenote/signin` | starts Microsoft device sign-in: `{ userCode, verificationUri, expiresIn, interval }` |
| POST | `/onenote/signin/poll` | `{ status: pending \| connected \| expired \| declined }` |
| DELETE | `/onenote` | forget the Microsoft sign-in |
| GET | `/onenote/notebooks` | `{ notebooks: [{ id, name, imported, sections: [{ id, name, group }] }] }` |
| POST | `/onenote/import` | `{ sections: [{ id, name, group, notebookId, notebookName }], targetNotebookId?, tagSections? }` starts a background import, 202 `{ job }`. Progress in `GET /onenote` |
| GET/PUT | `/admin/settings` | admins: `{ onenoteClientId }` |

## Import and export
| GET | `/notebooks/:id/export` | zip: `notebook.json`, `notes/<slug>.md` (front matter), `attachments/<id>/<file>` |
|---|---|---|
| POST | `/notebooks/:id/import?filename=x.zip` | raw body: a `.zip`, `.md`, `.txt` or `.pdf`. `&loose=1`: every file nothing links to gets a note. A PDF (on its own, or loose in a zip) becomes an overview note showing the PDF plus a note per page of its text under it (scanned pages: a picture, plus OCR text with tesseract); `&pdf=file` keeps it as one note showing the file instead. Zips of markdown, Obsidian vaults and OneNote exports converted to markdown. Linked images and files become attachments, `[[wiki links]]` become links, notes with the same slug are updated. `{ notes, created, updated, attachments }` |
| POST | `/notebooks/:id/import-link` | `{ url, token?, pdf? }`. A GitHub or Forgejo/Gitea file, folder or repo (`github.com/o/r`, `…/tree/<branch>/<folder>`, `…/blob/<branch>/<file>`, raw links), or a public page, notebook, doc site or share link on another Racky. Markdown becomes notes (same rules as a zip import, same notes updated on the next import), pictures and linked files are downloaded as attachments. `token` (private repos) is used once and not stored. Private addresses refused unless in `RACKY_ALLOW_PRIVATE_URLS`; capped by `RACKY_MAX_IMPORT_BYTES`. `{ source, title, notes, created, updated, attachments }` |

## Repo docs (GitHub / Forgejo)
Each source copies matching markdown files from one repo into one notebook, every `intervalHours` (default 6, 0 = only by hand).
| GET | `/sources` | your sources (tokens are never returned, `hasToken` instead) |
|---|---|---|
| POST | `/sources` | `{ url, notebookId, ref?, paths?: ["README.md","docs/**"], token?, intervalHours? }` |
| PATCH | `/sources/:id` | any of the above |
| DELETE | `/sources/:id` | stops syncing; the notes stay |
| POST | `/sources/:id/sync` | sync now: `{ ref, docs, created, updated, unchanged, removed, files, source }` |

Links between docs point at the synced notes, images come along as attachments, other relative links point at the repo.
README becomes the pinned first page. Files removed from the repo go to the trash.

With `site: true` (set by `POST /sites`) a source also builds a doc site: a "Welcome" landing page that becomes the
site's home, made from the repo (name, description, first README picture, latest release, stars, last update, the
README's opening paragraphs, a Get started link to an install or getting-started page) and refreshed each sync, keeping
any field changed by hand. Each `docs/` folder becomes a section page (its README/index if it has one) with its pages
under it; the README is titled "Overview".

## Docs sites
| GET | `/sites` | notebooks whose site home has `layout: landing`: `{ sites: [{ notebook, title, logo, tagline, image, version, repo, updatedAt, sync }] }` |
|---|---|---|
| POST | `/sites` | `{ url, visibility?: "private"\|"public", token? }`: new notebook + site source (daily sync), first sync in the background. 201 `{ notebook, source }`; 409 if you already have that repo |
| GET | `/watches` | accounts checked for new repos |
| POST | `/watches` | `{ url: "https://github.com/name", visibility?, token?, includeExisting?: true }`: 201 `{ watch, added: [{ repo, notebook }] }` |
| POST | `/watches/:id/check` | check now: `{ watch, added }` |
| DELETE | `/watches/:id` | stop watching; the notebooks stay |

A watch adds each repo once (forks, mirrors and archived repos are skipped; a deleted notebook isn't re-added) and
checks every 6 hours. New sites from a watch sync one at a time from the background schedule. Failed syncs retry after
an hour. Without a token, GitHub allows 60 API requests an hour (about 15 repos).

Landing page front matter (on the site's home note): `layout: landing`, `headline` (text in `*stars*` is coloured,
otherwise the last of two sentences), `tagline`, `image`, `start` (page address or URL), `version`, `repo`, `website`,
`stats: 62 skins | 6 platforms | Dec 2026 = last update`, `about` (About heading). The note's text is the About section.
Page cards use each page's `description:` or its first sentence.

Public site endpoints (`/public/:nb`, `/public/:nb/:note`, `/public/:nb/search`) also answer signed-in readers of a
private notebook, with `preview: true` ("View as site" on the notebook page).

## Raccboard
Per user: connect with a Raccboard API token (`rb_...`, made in Raccboard settings).
| GET | `/raccboard` | `{ connected, url? }` |
|---|---|---|
| PUT | `/raccboard` | `{ url, token }`: checks the token, then saves it |
| DELETE | `/raccboard` | disconnect |
| GET | `/raccboard/boards`, `/raccboard/boards/:id`, `/raccboard/search?q=` | boards, a board's lists, card search |
| GET | `/notes/:id/cards` | linked cards with live `list`, `completed`, `dueDate`, `checklist {done,total}` (`live:false` if Raccboard can't be reached) |
| POST | `/notes/:id/cards` | `{ cardId }` to link a card, or `{ listId, title? }` to create one. The card's description gets a `📝 Racky: [note](url)` line |
| DELETE | `/notes/:id/cards/:cardId` | unlink and remove that line from the card |

## Admin
| POST | `/admin/backup` | writes a DB snapshot to `/data/backups` |
|---|---|---|

## Doc-site domains

When a request's `Host` (or `X-Forwarded-Host`) is a notebook's site `domain`, Racky serves only that public site:
the web app opens at the site's home, `/<page>` and `/v/<label>/<page>` work, and every other API path and `/mcp`
answer 404. Requests on that domain are always anonymous.
