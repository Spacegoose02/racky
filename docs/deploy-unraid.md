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

Racky then shows up on the **Docker** tab like any other container (start, stop, logs, WebUI),
and the script saves an Unraid template (`my-racky.xml`) for it.

## Manage it from the Docker tab (Edit, updates)

Unraid's Edit and Update buttons pull the image from a registry, so the image has to be published to
your Forgejo registry first. Two ways:

- **Automatic (recommended):** set up a Forgejo runner once ([forgejo-runner.md](forgejo-runner.md)).
  Every push to `main` then publishes a new image, and the Docker tab shows "update ready" for Racky.
  Switch Racky over once with:

  ```bash
  curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | SOURCE=registry bash
  ```

- **By hand, no runner:** build on Unraid and push in one go. Make a Forgejo token with
  "package: Read and write" (Settings > Applications), then:

  ```bash
  curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | PUBLISH=1 FORGEJO_TOKEN=YOUR_TOKEN bash
  ```

  Run that again whenever you want the newest code.

If the package is private, sign Unraid in to the registry once so the Docker tab can pull it:
`docker login git.sgiu.net` (user `underwood02`, password = a token with package read access).

After that, change settings in the Docker tab (Edit). If you run the install script again later,
it rewrites the template from `racky.env`, so keep the two in step or stick to the Docker tab.

- **Update:** run the same command again. Your notes stay.
- **Port:** Racky uses 8095, or the next free port if that's taken, and keeps it on updates. Pick one with `... | PORT=8090 bash`.
- **Settings / password:** edit `/mnt/user/appdata/racky/racky.env`, then run the command again.

Everything Racky stores is in `/mnt/user/appdata/racky`:
`racky.db` (+ `-wal`, `-shm`), `attachments/`, `backups/`, `racky.env`.

## Backups

- Racky snapshots the database every 24 h into `backups/` and keeps 14.
- Back up the whole `appdata/racky` folder (Appdata Backup plugin) to also get attachments.
- That folder also holds `secret.key`, the key Racky encrypts stored tokens and API keys with
  (repo, Raccboard and bot tokens, AI and transcription keys, OneNote sign-ins). Keep it with
  the database: a restored database without its `secret.key` can't use those secrets, and
  people would have to enter them again. (Or set the key yourself with `RACKY_SECRET_KEY`.)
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
auth response, and set `RACKY_TRUST_PROXY_HEADERS=true` in `racky.env`. `proxy_set_header`
must always set these headers (from the auth response), so it overwrites any `Remote-User` a
client sends itself.

Also give NPM a shared secret, so Racky can tell requests that really came through the proxy
from ones sent straight to the Racky port. Make a long random string (`openssl rand -hex 32`),
put it in `racky.env` as `RACKY_PROXY_SECRET=...`, and add this line to the proxy host's
**Advanced** config:

```nginx
proxy_set_header X-Racky-Proxy-Secret "the-same-long-random-string";
```

With the secret set, Racky only believes `Remote-User` on requests that carry it. The Racky
port can then stay reachable on your LAN for admin use: there you sign in with a password
(or a token) as usual, and nobody can claim to be someone else by sending `Remote-User`.
Without `RACKY_PROXY_SECRET` Racky logs a warning at startup and trusts the header from
anyone, so then don't let anything but the proxy reach the Racky port.
(`RACKY_PROXY_SECRET_HEADER` changes the header name.)

**Paths that must skip the Tinyauth login** (TODO: confirm exact config):

- `/api/public/`, `/api/health`, `/api/attachments/`, and public note pages
- `/mcp` (AI agents, always with a Bearer token)
- any request with `Authorization: Bearer` (desktop/Android apps, MCP, scripts)
- `OPTIONS` requests to `/api/` from the apps (CORS preflight, sent without the token)
- `/api/auth` and `/api/login/app` (the apps' sign-in screen)

Racky checks permissions on all of these itself.

**Accounts and Tinyauth.** Racky has its own accounts (Settings > Users, for admins). The first admin
comes from `RACKY_ADMIN_USER`/`RACKY_ADMIN_PASSWORD` in `racky.env` on first start; after that,
change passwords in Racky. A Tinyauth sign-in opens the Racky account linked to that Tinyauth name,
or the one with the same username, or (only with `RACKY_PROXY_SECRET` set) the same email.
Someone new is refused until an admin adds them (set `RACKY_PROXY_CREATE_USERS=true` to make
their account automatically). Admins can set each account's
Tinyauth name and merge duplicate accounts; people signed in through Tinyauth can link to an existing
account themselves, and anyone can set a password to sign in without Tinyauth (e.g. in the apps).

Locked out? `docker exec -it racky node server/dist/cli.js reset-password admin 'new-password'`

## Tokens for agents and apps

Create them in Racky under **Settings > API tokens**, or from the terminal:

```bash
docker exec -it racky node server/dist/cli.js create-token admin claude write
```

## Unraid template by hand

The install script writes the template for you. `unraid/racky.xml` is a blank one if you'd rather
add Racky through Docker > Add Container yourself (copy it to `/boot/config/plugins/dockerMan/templates-user/my-racky.xml`).
