# 🦝 Racky

Self-hosted notebook, memos and knowledge base. Markdown notes with tags, history,
full-text search, attachments up to 1 GB, public pages for setup guides, offline sync
for desktop and Android apps, and API access for AI agents.

- **Run it on Unraid:** one command, see [docs/deploy-unraid.md](docs/deploy-unraid.md)
- **API:** [docs/API.md](docs/API.md)
- **Developers and agents:** [Handoff.md](Handoff.md)

```bash
npm install
npm run dev        # API server on http://localhost:8080 (signed in as "dev")
npm run dev:web    # web app with hot reload on http://localhost:5173
npm test
npm run build      # builds web + server; the server then serves the web app too
```
