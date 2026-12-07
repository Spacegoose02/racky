# 🦝 Racky

Self-hosted notebook, memos and knowledge base. Markdown notes with tags, history,
full-text search, attachments up to 1 GB, database views (table, board, calendar), public doc sites for setup guides (with versions, themes and custom domains), end-to-end encrypted notebooks, offline sync
for desktop and Android apps, and API access for AI agents.

Integrations: keep a repo's README and docs from GitHub or Forgejo in a notebook, import
Markdown, Obsidian or OneNote (exported to Markdown) zips, export notebooks as zips, and link
notes to Raccboard cards both ways.

- **New here? Start with the [user guide](docs/guide/README.md):** installing, first steps and every main feature, with screenshots
- **Run it on Unraid:** one command, see [docs/deploy-unraid.md](docs/deploy-unraid.md)
- **Desktop and Android apps:** [docs/apps.md](docs/apps.md)
- **API:** [docs/API.md](docs/API.md) · **AI agents (MCP):** [docs/mcp.md](docs/mcp.md)
- **Writing (/ menu, callouts, columns, spreadsheets, embeds, keys, editing together live):** [docs/writing.md](docs/writing.md)
- **End-to-end encrypted notebooks:** [docs/encryption.md](docs/encryption.md)
- **Capture (web clipper, email, voice notes, Telegram, Discord, Dendrop):** [docs/capture.md](docs/capture.md)
- **Ask your notes (AI answers with citations, Claude or a local model):** [docs/ai.md](docs/ai.md)
- **Docs sites from repos:** paste a GitHub or Forgejo repo link, or watch your account, and each repo gets a notebook
  that works as a doc site with a landing page, sections and a daily sync. All of them are on the Docs sites page.
- **Demo notebooks:** Settings > Demo content adds a doc site, a project board and an AI playground
- **Developers and agents:** [Handoff.md](Handoff.md)

```bash
npm install
npm run dev        # API server on http://localhost:8080 (signed in as "dev")
npm run dev:web    # web app with hot reload on http://localhost:5173
npm test
npm run build      # builds web + server; the server then serves the web app too
```
