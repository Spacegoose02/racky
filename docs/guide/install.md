# Install Racky

Racky is one server. It keeps everything (notes, files, backups) in a single data folder, and
serves the web app itself, so once it runs you just open its address in a browser.

Pick the way that fits you:

| You have | Use |
|---|---|
| An Unraid server | [Option A: one command on Unraid](#option-a-one-command-on-unraid) |
| Any machine with Docker | [Option B: Docker Compose](#option-b-docker-compose) |
| A PC with Node.js, to try it or work on it | [Option C: run from source](#option-c-run-from-source) |

## Option A: one command on Unraid

1. In the Unraid web UI, open the **Terminal** (the `>_` icon at the top right).
2. Paste this and press Enter:

   ```bash
   curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | bash
   ```

3. The script downloads the code, builds the image (a minute or two), starts the container and
   prints the address and the admin password. Write the password down.
4. Open the address (port **8095** by default) and sign in as `admin`.

Racky now shows on Unraid's **Docker** tab like any other container. To update later, run the
same command again; your notes stay. Everything is stored in `/mnt/user/appdata/racky`.
More options (picking a port, updates from the Docker tab, a reverse proxy) are in
[deploy-unraid.md](../deploy-unraid.md).

## Option B: Docker Compose

1. Get the code: `git clone https://github.com/Spacegoose02/racky.git && cd racky`
2. Open `docker-compose.yml` and change at least:
   - `RACKY_ADMIN_PASSWORD`: the password for the first `admin` account
   - the volume on the left of `:/data`: where Racky keeps its data on your machine
   - `TZ`: your time zone
3. Start it:

   ```bash
   docker compose up -d --build
   ```

4. Open `http://<your-server>:8080` and sign in as `admin` with that password.

To update: `git pull` and run the same `docker compose up -d --build` again.

## Option C: run from source

Good for trying Racky on your own PC. You need [Node.js 22](https://nodejs.org) or newer and Git.

```bash
git clone https://github.com/Spacegoose02/racky.git
cd racky
npm install
npm run build
```

Then start the server with an admin password. In PowerShell:

```powershell
$env:RACKY_ADMIN_PASSWORD = "pick-a-password"; node server/dist/index.js
```

In bash (Linux, macOS, Git Bash):

```bash
RACKY_ADMIN_PASSWORD=pick-a-password node server/dist/index.js
```

Open <http://localhost:8080> and sign in as `admin`. Data goes into `./data` next to the code.

For development there is also `npm run dev` (API on port 8080, signed in automatically as `dev`)
together with `npm run dev:web` (the web app with hot reload on port 5173). See the main
[README](../../README.md).

## After installing

- **Sign in.** The first account is `admin`, using the password you set. That account is an
  admin and can add other people in **Settings**.
- **Reach it from outside your home network (optional).** Put Racky behind a reverse proxy such
  as Nginx Proxy Manager with HTTPS, turn on WebSockets (needed for live editing) and raise the
  upload limit. Set `RACKY_PUBLIC_URL` to the public address. The details, including single
  sign-on with Tinyauth, are in [deploy-unraid.md](../deploy-unraid.md).
- **Try the demo.** In **Settings > Demo content**, an admin can add example notebooks: a public
  doc site, a project board and an AI playground. It's the fastest way to see what Racky can do.
  You can delete them afterwards like any notebook.

## Settings you may want

These are environment variables (in `docker-compose.yml`, Unraid's `racky.env`, or your shell).
The full list is in [Handoff.md](../../Handoff.md#settings).

| Setting | What it does |
|---|---|
| `RACKY_ADMIN_PASSWORD` | Password for the first `admin` account (only used while that account has none) |
| `RACKY_PUBLIC_URL` | The address people use, e.g. `https://notes.example.com` |
| `RACKY_DATA_DIR` | Where the database, files and backups go (`/data` in Docker) |
| `RACKY_BACKUP_INTERVAL_HOURS` / `RACKY_BACKUP_KEEP` | How often to snapshot the database (24) and how many to keep (14) |
| `RACKY_MAX_UPLOAD_BYTES` | Largest file you can attach (1 GB) |
| `RACKY_TRUST_PROXY_HEADERS` | Only behind Tinyauth: trust the signed-in user the proxy passes on |
| `RACKY_PROXY_SECRET` | With Tinyauth: a long random string the proxy sends as `X-Racky-Proxy-Secret`, so only the proxy can say who is signed in ([details](../deploy-unraid.md)) |
| `RACKY_TRUSTED_PROXIES` | How many proxies sit in front of Racky, for the sign-in rate limit (default 1 behind HTTPS or Tinyauth, else 0) |
| `RACKY_ALLOW_PRIVATE_URLS` | Hostnames on your network that repo sources, Raccboard and chat links may reach, e.g. `git.lan` (others on private addresses are refused) |
| `RACKY_SECRET_KEY` | Key for stored tokens and API keys (32 bytes, hex or base64). Unset: Racky makes `secret.key` in the data folder; back it up with the database |
| `RACKY_MAX_IMPORT_BYTES` | Largest notebook import (200 MB) |
| `RACKY_PROXY_CREATE_USERS` | With Tinyauth: give a new Tinyauth user a Racky account automatically (default `false`) |
| `RACKY_TRASH_DAYS` | Days a note stays in the trash before it's deleted for good (30; 0 = never) |
| `RACKY_REVISION_KEEP_DAYS` | History older than this is thinned to one version per day (30; 0 = keep all) |

Next: [First steps](first-steps.md).
