# Racky on Unraid

## Install (one command)

1. In Unraid, open the **Terminal** (top right `>_` icon).
2. Paste this and press Enter:

   ```bash
   curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | bash
   ```

   If the repo is private, create a token in Forgejo (Settings > Applications, read access to
   repositories) and run it like this instead:

   ```bash
   curl -fsSL -H "Authorization: token YOUR_TOKEN" https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | FORGEJO_TOKEN=YOUR_TOKEN bash
   ```

3. It downloads the code, builds the image (a minute or two), starts the container and prints
   the address and the admin password. Open the address and sign in as `admin`.

Racky then shows up on the **Docker** tab like any other container (start, stop, logs, WebUI).

- **Update:** run the same command again. Your notes stay.
- **Other port:** `... | PORT=8090 bash`
- **Settings / password:** edit `/mnt/user/appdata/racky/racky.env`, then run the command again.

Everything Racky stores is in `/mnt/user/appdata/racky`:
`racky.db` (+ `-wal`, `-shm`), `attachments/`, `backups/`, `racky.env`.

## Backups

- Racky snapshots the database every 24 h into `backups/` and keeps 14.
- Back up the whole `appdata/racky` folder (Appdata Backup plugin) to also get attachments.
- Restore: stop the container, copy a `backups/racky-*.db` over `racky.db`,
  delete `racky.db-wal` and `racky.db-shm`, start it again.

## Later: notes.sgiu.net with Nginx Proxy Manager + Tinyauth

Proxy host `notes.sgiu.net` → `http://<unraid-ip>:8080`, SSL on, websockets on,
and in **Advanced** raise the upload limit:

```nginx
client_max_body_size 1100m;
proxy_request_buffering off;
```

Then add Tinyauth forward-auth the way the Tinyauth docs describe for NPM, pass its
user headers to Racky with `proxy_set_header Remote-User ...` (and Email, Name) from the
auth response, and set `RACKY_TRUST_PROXY_HEADERS=true` in `racky.env`. Setting the header
from the auth response also overwrites any value a client sends, which is what makes trusting it safe.
Once that's on, don't expose port 8080 to the internet directly.

**Paths that must skip the Tinyauth login** (TODO: confirm exact config):

- `/api/public/`, `/api/health`, `/api/attachments/`, and public note pages
- any request with `Authorization: Bearer` (desktop/Android apps, MCP, scripts)

Racky checks permissions on all of these itself.

The built-in password sign-in keeps working alongside Tinyauth, as a fallback.

## Tokens for agents and apps

Create them in Racky under **Settings > API tokens**, or from the terminal:

```bash
docker exec -it racky node server/dist/cli.js create-token admin claude write
```

## Unraid template (optional, later)

`unraid/racky.xml` is a regular Unraid template for when CI publishes the image to the Forgejo
registry (`git.sgiu.net/underwood02/racky:latest`). Until then, use the install script.
