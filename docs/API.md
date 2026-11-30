# Racky API

Base path `/api`. JSON in and out. Errors look like `{ "error": "not_found", "message": "note not found" }`.

**Auth:** `Authorization: Bearer rk_...` (API token), or the Tinyauth `Remote-User` header via the proxy.
`read` tokens get 403 on anything that changes data.

## Open
| Method | Path | |
|---|---|---|
| GET | `/health` | `{ ok, version }` |
| GET | `/public/:notebookSlug` | public notebook + its notes (no content) |
| GET | `/public/:notebookSlug/:noteSlug` | one public note with content |
| GET | `/attachments/:id` | download; public if the note is public. Supports `Range`. `?download` forces a save dialog |

## Sign-in (built-in, only when `RACKY_ADMIN_PASSWORD` is set)
| GET | `/auth` | `{ passwordLogin, proxyLogin }` |
|---|---|---|
| POST | `/login` | `{ username, password }` → sets `racky_session` cookie |
| POST | `/logout` | |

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
| DELETE | `/notebooks/:idOrSlug` | owner only, trashes its notes too |

## Notes
| GET | `/notes` | `?notebook= &tag= &pinned= &kind= &trash=true &limit= &before=<nextCursor> &full=true` → `{ notes, nextCursor }` (280-char `excerpt` unless `full=true`) |
|---|---|---|
| POST | `/notes` | `{ notebookId, content, title?, slug?, pinned?, kind?, visibility?, id? }` |
| GET | `/notes/:id` | full note |
| PATCH | `/notes/:id` | any field above + `baseVersion` → `{ note, conflict }` |
| DELETE | `/notes/:id` | to trash |
| POST | `/notes/:id/untrash` | |
| GET | `/notes/:id/history` | revisions, newest first |
| GET | `/notes/:id/history/:version` | one revision with content |
| POST | `/notes/:id/history/:version/restore` | makes a new version with that text |

Optional header `X-Racky-Source: web | sync | mcp | import` is recorded in history.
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
| GET | `/search?q=docker install&notebook=` | every word must match, prefix match; `snippet` has `<mark>` |
|---|---|---|
| GET | `/tags` | `[{ tag, count }]` |
| GET | `/sync?since=0&limit=500` | `{ notebooks, notes, cursor, more }`, see Handoff.md |

## Admin
| POST | `/admin/backup` | writes a DB snapshot to `/data/backups` |
|---|---|---|
