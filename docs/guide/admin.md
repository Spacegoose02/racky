# Settings, backups and admin

**Settings** in the sidebar holds your own preferences and, for admins, the server-wide ones.

![The Settings page](images/settings.png)

## For everyone

- **Theme**: System (follows your device), Forest, Paper, Dark, Nuclear, Storms, Tropical or
  Laser. Also in `Ctrl+K`.
- **Password and sign-in**: change your password. If you sign in through Tinyauth, you can link
  that sign-in to an existing Racky account here.
- **Daily notes**: which notebook daily pages go into and which template they start from.
- **API tokens**: tokens for scripts, apps and agents. Each is `read` or `write` and can be
  revoked. A token is shown only once when you make it.
- **Connect AI agents (MCP)**: copy-paste setup for Claude and other agents.
- **Capture**: web clipper, email address, chat bots and where captured notes go.
- **Docs sites from repos**, **Import from OneNote**, **Raccboard**: bring content in from
  other places.
- **Keyboard shortcuts**: the full list.

## For admins

The first account (`admin`) is an admin. More admins can be named with `RACKY_ADMIN_USERS`.
Admins run the server but cannot read other people's private notebooks.

- **Users**: add people, reset passwords, disable or merge accounts.
- **AI answers**: choose the model behind **Ask**: Claude with an Anthropic API key, or a local
  OpenAI-compatible server such as Ollama or LM Studio. See [ai.md](../ai.md).
- **Speech-to-text**: the service that transcribes voice notes.
- **Backups**: list the database snapshots and restore one with a click.
- **Audit log**: every change and sign-in, kept for a year by default.
- **Demo content**: add the example notebooks.

## Backups

Racky snapshots its database every 24 hours into the `backups/` folder in its data folder and
keeps the last 14. Those snapshots hold your notes but not attached files, so also back up the
whole data folder (on Unraid, `/mnt/user/appdata/racky`, for example with the Appdata Backup
plugin).

To restore, use **Settings > Backups**, or by hand: stop Racky, copy a `backups/racky-*.db`
over `racky.db`, delete `racky.db-wal` and `racky.db-shm`, and start it again.

You can also export any notebook as a zip of Markdown files from its settings.

## Command line

From the Racky folder on the server. With Docker, put `docker exec -it racky` in front, for example
`docker exec -it racky node server/dist/cli.js reset-password admin new-password`.

```bash
node server/dist/cli.js create-token <username> [name] [read|write]
node server/dist/cli.js reset-password <username> <new-password>
node server/dist/cli.js backup
node server/dist/cli.js demo <username>
```

## Updating

- **Unraid:** run the install command again.
- **Docker Compose:** `git pull`, then `docker compose up -d --build`.
- **From source:** `git pull`, `npm install`, `npm run build`, restart the server.

Your data folder is left alone; database changes are applied automatically when the new
version starts.
