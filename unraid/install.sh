#!/bin/bash
# Racky installer / updater for Unraid. Run it from the Unraid terminal:
#
#   curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | bash
#
# Running it again updates Racky to the latest code. Your notes are kept.
#
# Settings (put them before "bash", e.g.  curl ... | PORT=8090 bash):
#   PORT            host port for the web app             (default 8080)
#   APPDATA         where Racky keeps its data            (default /mnt/user/appdata/racky)
#   BRANCH          git branch to build                   (default main)
#   FORGEJO_TOKEN   access token, only if the repo is private
#   REPO            repo web address                      (default https://git.sgiu.net/underwood02/racky)
set -euo pipefail

REPO="${REPO:-https://git.sgiu.net/underwood02/racky}"
BRANCH="${BRANCH:-main}"
APPDATA="${APPDATA:-/mnt/user/appdata/racky}"
PORT="${PORT:-8080}"
NAME="${NAME:-racky}"
IMAGE="${IMAGE:-racky:latest}"
ENV_FILE="$APPDATA/racky.env"

say() { printf '\033[1;32m[racky]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[racky]\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker isn't running. Enable it under Settings > Docker."

# 1. Settings file with the sign-in password (created once, then left alone).
mkdir -p "$APPDATA"
if [ ! -f "$ENV_FILE" ]; then
  PASSWORD="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20 || true)"
  cat >"$ENV_FILE" <<CONF
# Racky settings. Edit, then re-run the installer (or restart the container).
# Simple sign-in (user + password). Remove the password once Tinyauth is set up, if you like.
RACKY_ADMIN_USER=admin
RACKY_ADMIN_PASSWORD=$PASSWORD
# Behind Nginx Proxy Manager + Tinyauth: set to true (see docs/deploy-unraid.md).
RACKY_TRUST_PROXY_HEADERS=false
# Public address, e.g. https://notes.sgiu.net
RACKY_PUBLIC_URL=
# Daily database backups into $APPDATA/backups, keep 14.
RACKY_BACKUP_INTERVAL_HOURS=24
RACKY_BACKUP_KEEP=14
TZ=${TZ:-America/Chicago}
PUID=99
PGID=100
CONF
  chmod 600 "$ENV_FILE"
  NEW_PASSWORD="$PASSWORD"
  say "Created $ENV_FILE"
fi

# 2. Download the code and build the image (skip with SKIP_BUILD=1).
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  SRC="$(mktemp -d)"
  trap 'rm -rf "$SRC"' EXIT
  say "Downloading $REPO ($BRANCH)…"
  AUTH=()
  [ -n "${FORGEJO_TOKEN:-}" ] && AUTH=(-H "Authorization: token $FORGEJO_TOKEN")
  curl -fsSL "${AUTH[@]}" "$REPO/archive/$BRANCH.tar.gz" | tar -xz -C "$SRC" --strip-components=1 \
    || die "Couldn't download the code. If the repo is private, run with FORGEJO_TOKEN=<token>."
  say "Building the image (takes a minute or two the first time)…"
  docker build -t "$IMAGE" ${BUILD_ARGS:-} "$SRC"
fi

# 3. Replace the container. Data lives in $APPDATA, so nothing is lost.
if docker inspect "$NAME" >/dev/null 2>&1; then
  say "Replacing the old container…"
  docker rm -f "$NAME" >/dev/null
fi
docker run -d --name "$NAME" \
  --restart unless-stopped \
  -p "$PORT:8080" \
  -v "$APPDATA:/data" \
  --env-file "$ENV_FILE" \
  --label "net.unraid.docker.icon=$REPO/raw/branch/$BRANCH/web/public/racky.png" \
  --label "net.unraid.docker.webui=http://[IP]:[PORT:$PORT]/" \
  "$IMAGE" >/dev/null

# 4. Wait for it to answer.
for _ in $(seq 1 30); do
  if docker exec "$NAME" node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    IP="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}' || true)"
    say "Racky is running: http://${IP:-<unraid-ip>}:$PORT"
    if [ -n "${NEW_PASSWORD:-}" ]; then
      say "Sign in as: admin   password: $NEW_PASSWORD"
      say "(saved in $ENV_FILE)"
    else
      say "Sign in with the password in $ENV_FILE"
    fi
    docker image prune -f >/dev/null 2>&1 || true
    exit 0
  fi
  sleep 1
done
docker logs --tail 30 "$NAME" || true
die "Racky didn't start. The log is above."
