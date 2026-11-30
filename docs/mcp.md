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
