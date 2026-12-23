# Racky for AI agents (MCP)

Racky has an MCP server at `https://<your-racky>/mcp` (Streamable HTTP, stateless).
It signs in with an API token: create one in Racky under **Settings > API tokens**
(read-only tokens can search and read, but not write).

## Connect

Claude Code:

```bash
claude mcp add --transport http racky https://notes.sgiu.net/mcp --header "Authorization: Bearer rk_..."
```

Other clients (`.mcp.json` style):

```json
{ "mcpServers": { "racky": { "type": "http", "url": "https://notes.sgiu.net/mcp",
  "headers": { "Authorization": "Bearer rk_..." } } } }
```

On the LAN use `http://<unraid-ip>:8095/mcp`. Behind Tinyauth, `/mcp` must skip the Tinyauth
login (requests carry a Bearer token, see deploy-unraid.md).

Keep the notebooks agents read (project context, AGENTS.md files) owner-only: anyone who can edit
them can plant instructions that your agents will then follow.

## Try it on the demo

Settings > **Demo content** (admins) adds an **AI Playground** notebook made for this. Connect an agent, then tell it:

> Use the racky MCP server. Call `get_project_context("ai-playground")` and do the first open task in "Practice tasks".
> Save your result in that notebook and add a line to `ai-playground/agent-log`.

The same button adds **Homelab Apps** (a public doc site), **Project Tracker** (board, table and calendar views) and two
notebooks of repo docs synced from GitHub. From a shell: `node server/dist/cli.js demo <username>` (add `--private`
to keep the doc site private, `--no-repos` to skip the GitHub ones).

## Tools

| Tool | What it does |
|---|---|
| `get_project_context` | Start here: a project notebook's pinned notes in full + a list of the rest |
| `list_notebooks`, `create_notebook` | |
| `search_notes` | full-text, prefix match, snippets |
| `list_notes` | by notebook and/or tag |
| `read_note` | by id or `notebook/note-slug` |
| `write_note` | create or replace `notebook/slug` (AGENTS.md, CLAUDE.md, handoff); can pin |
| `create_note`, `update_note` | |
| `append_note` | add to the end (logs, decisions); safe with other writers |
| `list_tags`, `note_history` | |
| `raccboard_cards` | search Raccboard cards, or list a note's linked cards with live status |
| `raccboard_link` | link a note to a card, or create a card in a list from a note |

Every write is a new version in the note's history, marked as coming from `mcp`.

A note an agent wrote keeps its address (`notebook/slug`) when someone changes its title in the web
editor. If the note is in the trash, `write_note` starts a new one at the same address, and the
trashed one can still be restored (its address then ends in `-trashed`).
Writes are last-write-wins; pass `base_version` and check `conflict` in the result.

## Sharing agent files between agents and repos

Convention: one notebook per project (slug = repo name), with pinned notes:

- `<project>/agents-md`: AGENTS.md
- `<project>/claude-md`: CLAUDE.md
- `<project>/handoff`: handoff notes

Agents call `get_project_context("<project>")` at the start and `write_note` / `append_note` as they work.
Scripts and git hooks can sync the same notes as plain files:

```bash
curl -H "Authorization: Bearer $RACKY_TOKEN" https://notes.sgiu.net/api/notebooks/racky/files/agents-md > AGENTS.md
curl -X PUT -H "Authorization: Bearer $RACKY_TOKEN" --data-binary @AGENTS.md \
  "https://notes.sgiu.net/api/notebooks/racky/files/agents-md?title=AGENTS.md"
```
