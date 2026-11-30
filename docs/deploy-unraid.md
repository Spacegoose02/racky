# Deploy Racky on Unraid

## 1. Container

Use `docker-compose.yml` (Compose Manager plugin), or add a container by hand:

| Setting | Value |
|---|---|
| Repository | `git.sgiu.net/spacegoose02/racky:latest` (once CI publishes it) or build from the repo |
| Port | container `8080` → host port of your choice, LAN only |
| Path | `/data` → `/mnt/user/appdata/racky` |
| Env | `RACKY_TRUST_PROXY_HEADERS=true`, `RACKY_PUBLIC_URL=https://notes.sgiu.net`, `TZ` |

Everything Racky stores is in `/mnt/user/appdata/racky`:
`racky.db` (+ `-wal`, `-shm`), `attachments/`, `backups/`.

## 2. Backups

- Racky snapshots the database every 24 h into `backups/` and keeps 14 (`RACKY_BACKUP_*`).
- Back up the whole appdata folder (Appdata Backup plugin) to also get attachments.
- Restore: stop the container, copy a `backups/racky-*.db` over `racky.db`,
  delete `racky.db-wal` and `racky.db-shm`, start it again.

## 3. Nginx Proxy Manager + Tinyauth

Proxy host `notes.sgiu.net` → `http://<unraid-ip>:<port>`, SSL on, websockets on,
and in **Advanced** raise the upload limit:

```nginx
client_max_body_size 1100m;
proxy_request_buffering off;
```

Then add Tinyauth forward-auth the way the Tinyauth docs describe for NPM, and pass its
user headers to Racky with `proxy_set_header Remote-User ...` (and Email, Name) from the
auth response. Setting the header from the auth response also overwrites any value a
client tries to send, which is what makes trusting it safe.

**Paths that must skip the Tinyauth login** (TODO: confirm exact config):

- `/api/public/` and public note pages (anonymous readers of setup guides)
- `/api/health`
- `/api/attachments/` (Racky itself checks access)
- any request with `Authorization: Bearer` (desktop/Android apps, MCP, scripts)

Racky checks permissions on all of these itself, so skipping Tinyauth there is safe as long as
Racky never sees a forged `Remote-User` header.

## 4. First run

The first user to sign in becomes admin. For agents and apps, create a token in the web app
(not built yet) or from the Unraid console:

```bash
docker exec -it racky node server/dist/cli.js create-token <your-tinyauth-username> claude write
```
