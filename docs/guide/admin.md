# Settings, backups and admin

**Settings** in the sidebar holds your own preferences and, for admins, the server-wide ones.

![Settings: keeping an offline copy on this device, daily notes, and signing out everywhere](images/settings.png)

## For everyone

- **Theme**: System (follows your device), Forest, Paper, Dark, Nuclear, Storms, Tropical or
  Laser. Also in `Ctrl+K`.
- **Password and sign-in**: change your password, which also signs out your other browsers.
  **Sign out everywhere** ends every session and revokes all your API tokens (apps, agents,
  scripts), for example after losing a phone. If you sign in through Tinyauth, you can link
  that sign-in to an existing Racky account here.
- **This device**: keep an offline copy of your notes in this browser (off by default; see
  [Offline in the browser](apps-and-capture.md#offline-in-the-browser)).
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
- **Docs sites**: only admins can give a doc site its own domain.
- **Demo content**: add the example notebooks.

## Backups

Racky snapshots its database every 24 hours into the `backups/` folder in its data folder and
keeps the last 14. Those snapshots hold your notes but not attached files, so also back up the
whole data folder (on Unraid, `/mnt/user/appdata/racky`, for example with the Appdata Backup
plugin).

To restore, use **Settings > Backups**, or by hand: stop Racky, copy a `backups/racky-*.db`
over `racky.db`, delete `racky.db-wal` and `racky.db-shm`, and start it again.

Back up `secret.key` in the data folder together with the database. Racky uses it to encrypt the
API tokens and AI keys it stores, and a restored database without its key can't use them (they
would have to be entered again). You can set the key yourself with `RACKY_SECRET_KEY` instead.

You can also export any notebook as a zip of Markdown files from its settings.

## Housekeeping

Once a day Racky tidies up by itself:

- Notes that have been in the trash for `RACKY_TRASH_DAYS` (30) days are deleted for good.
- History older than `RACKY_REVISION_KEEP_DAYS` (30) days is thinned to one version per note per
  day. The newest `RACKY_REVISION_KEEP_LAST` (50) versions of each note are never touched.
- Uploads that no note uses after a day are removed, and audit entries older than
  `RACKY_AUDIT_DAYS` (365) are dropped.

Set `RACKY_TRASH_DAYS`, `RACKY_REVISION_KEEP_DAYS` or `RACKY_AUDIT_DAYS` to `0` to keep everything.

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

Read the release notes before updating. **Upgrading to 0.25** needs a few settings first:

1. Behind Tinyauth, set `RACKY_PROXY_SECRET` and send it from the proxy as
   `X-Racky-Proxy-Secret` (see [deploy-unraid.md](../deploy-unraid.md)). Without it Racky logs a
   warning and trusts the sign-in header from anyone.
2. Back up `secret.key` (see [Backups](#backups)).
3. If Racky reads from a Forgejo or Raccboard server on your own network, add its hostname to
   `RACKY_ALLOW_PRIVATE_URLS`.
4. New Tinyauth users no longer get an account automatically; set
   `RACKY_PROXY_CREATE_USERS=true` if they should.
5. Offline notes in the browser are now off until you switch on **Settings > This device**.
