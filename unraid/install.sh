#!/bin/bash
# Racky installer / updater for Unraid. Run it from the Unraid terminal:
#
#   curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | bash
#
# Running it again updates Racky to the latest code. Your notes are kept.
# It also installs an Unraid template, so Racky can be edited from the Docker tab.
#
# Settings (put them before "bash", e.g.  curl ... | PORT=8090 bash):
#   PORT            host port for the web app (default: the last one used, else 8095;
#                   if it's taken, the next free port is used and remembered)
#   APPDATA         where Racky keeps its data            (default /mnt/user/appdata/racky)
#   BRANCH          git branch to build                   (default main)
#   SOURCE          build    = download the code and build the image here (default)
#                   registry = pull the image CI published to the Forgejo registry
#   PUBLISH=1       after building, push the image to the Forgejo registry
#                   (needs FORGEJO_TOKEN with package write access)
#   FORGEJO_TOKEN   access token: for a private repo, PUBLISH, or pulling a private image
#   REPO            repo web address                      (default https://git.sgiu.net/underwood02/racky)
set -euo pipefail

REPO="${REPO:-https://git.sgiu.net/underwood02/racky}"
BRANCH="${BRANCH:-main}"
APPDATA="${APPDATA:-/mnt/user/appdata/racky}"
NAME="${NAME:-racky}"
SOURCE="${SOURCE:-build}"
# Image name in the Forgejo registry: git.sgiu.net/underwood02/racky:latest
REG_HOST="$(echo "$REPO" | sed -E 's|^https?://([^/]+)/.*|\1|')"
REG_OWNER="$(echo "$REPO" | sed -E 's|^https?://[^/]+/([^/]+)/.*|\1|')"
IMAGE="${IMAGE:-$(echo "$REG_HOST/${REPO#*://*/}" | tr '[:upper:]' '[:lower:]'):latest}"
TEMPLATE_DIR="${TEMPLATE_DIR:-/boot/config/plugins/dockerMan/templates-user}"
ENV_FILE="$APPDATA/racky.env"

say() { printf '\033[1;32m[racky]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[racky]\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker isn't running. Enable it under Settings > Docker."

# 1. Settings file with the sign-in password (created once, then left alone).
mkdir -p "$APPDATA"
if [ ! -f "$ENV_FILE" ]; then
  PASSWORD="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20 || true)"
  PROXY_SECRET="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 40 || true)"
  cat >"$ENV_FILE" <<CONF
# Racky settings. Edit, then re-run the installer (or restart the container).
# Simple sign-in (user + password). Remove the password once Tinyauth is set up, if you like.
RACKY_ADMIN_USER=admin
RACKY_ADMIN_PASSWORD=$PASSWORD
# Behind Nginx Proxy Manager + Tinyauth: set to true (see docs/deploy-unraid.md).
RACKY_TRUST_PROXY_HEADERS=false
# With Tinyauth, NPM must send this with every request, in the proxy host's Advanced config:
#   proxy_set_header X-Racky-Proxy-Secret "<this value>";
# and proxy_set_header Remote-User (etc.) from the auth response, which overwrites what a client sends.
RACKY_PROXY_SECRET=$PROXY_SECRET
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

registry_login() {
  [ -n "${FORGEJO_TOKEN:-}" ] || return 0
  echo "$FORGEJO_TOKEN" | docker login "$REG_HOST" -u "$REG_OWNER" --password-stdin >/dev/null \
    || die "Couldn't sign in to the $REG_HOST registry with FORGEJO_TOKEN."
}

# 2. Get the image: pull what CI published, or download the code and build it here.
if [ "$SOURCE" = "registry" ]; then
  registry_login
  say "Pulling $IMAGE…"
  docker pull "$IMAGE" || die "Couldn't pull $IMAGE. Has CI published it? (docs/forgejo-runner.md)"
elif [ "${SKIP_BUILD:-0}" != "1" ]; then
  SRC="$(mktemp -d)"
  trap 'rm -rf "$SRC"' EXIT
  say "Downloading $REPO ($BRANCH)…"
  # Public repos download without a token (a package-only token gets a 403 here).
  # The token is only tried if the plain download fails, e.g. for a private repo.
  ARCHIVE="$REPO/archive/$BRANCH.tar.gz"
  if ! curl -fsSL "$ARCHIVE" -o "$SRC/src.tar.gz"; then
    [ -n "${FORGEJO_TOKEN:-}" ] && curl -fsSL -H "Authorization: token $FORGEJO_TOKEN" "$ARCHIVE" -o "$SRC/src.tar.gz" \
      || die "Couldn't download the code. For a private repo, use a FORGEJO_TOKEN with repository read access."
  fi
  tar -xzf "$SRC/src.tar.gz" -C "$SRC" --strip-components=1 && rm -f "$SRC/src.tar.gz"
  say "Building the image (takes a minute or two the first time)…"
  docker build -t "$IMAGE" ${BUILD_ARGS:-} "$SRC"
  if [ "${PUBLISH:-0}" = "1" ]; then
    [ -n "${FORGEJO_TOKEN:-}" ] || die "PUBLISH=1 needs FORGEJO_TOKEN (package write access)."
    registry_login
    say "Pushing $IMAGE…"
    docker push "$IMAGE"
  fi
fi

ICON="$REPO/raw/branch/$BRANCH/web/public/racky.png"
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'; }

write_template() {
  [ -d "$(dirname "$TEMPLATE_DIR")" ] || return 0   # not on Unraid
  mkdir -p "$TEMPLATE_DIR"
  local f="$TEMPLATE_DIR/my-$NAME.xml" vars="" key val mask desc
  while IFS='=' read -r key val; do
    case "$key" in ''|\#*|RACKY_HOST_PORT) continue ;; esac
    mask=false; desc=""
    case "$key" in
      RACKY_ADMIN_PASSWORD) mask=true; desc="Built-in sign-in password. Empty turns it off." ;;
      RACKY_TRUST_PROXY_HEADERS) desc="true only behind Nginx Proxy Manager + Tinyauth" ;;
      RACKY_PROXY_SECRET) mask=true; desc="NPM sends it as X-Racky-Proxy-Secret; only then are Tinyauth headers trusted" ;;
      RACKY_SECRET_KEY) mask=true; desc="Key for stored tokens; unset = secret.key in the data folder (back it up)" ;;
      RACKY_PUBLIC_URL) desc="e.g. https://notes.sgiu.net" ;;
    esac
    vars+="  <Config Name=\"$(xml "$key")\" Target=\"$(xml "$key")\" Default=\"\" Mode=\"\" Description=\"$(xml "$desc")\" Type=\"Variable\" Display=\"always\" Required=\"false\" Mask=\"$mask\">$(xml "$val")</Config>
"
  done <"$ENV_FILE"
  cat >"$f" <<XML
<?xml version="1.0"?>
<Container version="2">
  <Name>$(xml "$NAME")</Name>
  <Repository>$(xml "$IMAGE")</Repository>
  <Registry>$(xml "$REPO")</Registry>
  <Network>bridge</Network>
  <Shell>sh</Shell>
  <Privileged>false</Privileged>
  <Support>$(xml "$REPO")</Support>
  <Project>$(xml "$REPO")</Project>
  <Overview>Racky: self-hosted notebook, memos and knowledge base.</Overview>
  <Category>Productivity:</Category>
  <WebUI>http://[IP]:[PORT:8080]/</WebUI>
  <Icon>$(xml "$ICON")</Icon>
  <ExtraParams>--restart unless-stopped</ExtraParams>
  <Config Name="Web port" Target="8080" Default="8095" Mode="tcp" Description="Port for the web app" Type="Port" Display="always" Required="true" Mask="false">$PORT</Config>
  <Config Name="Data" Target="/data" Default="/mnt/user/appdata/racky" Mode="rw" Description="Database, attachments and backups" Type="Path" Display="always" Required="true" Mask="false">$(xml "$APPDATA")</Config>
$vars</Container>
XML
  say "Unraid template saved: $f"
}

# 3. Pick the host port: PORT if given, else the one saved last time, else 8095.
SAVED_PORT="$(sed -n 's/^RACKY_HOST_PORT=//p' "$ENV_FILE" | tail -n1)"
PORT="${PORT:-${SAVED_PORT:-8095}}"
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# 4. Replace the container. Data lives in $APPDATA, so nothing is lost.
if docker inspect "$NAME" >/dev/null 2>&1; then
  say "Replacing the old container…"
  docker rm -f "$NAME" >/dev/null
  sleep 1
fi
WANTED="$PORT"
while port_busy "$PORT"; do PORT=$((PORT + 1)); done
[ "$PORT" != "$WANTED" ] && say "Port $WANTED is taken by something else, using $PORT."
if grep -q '^RACKY_HOST_PORT=' "$ENV_FILE"; then
  sed -i "s/^RACKY_HOST_PORT=.*/RACKY_HOST_PORT=$PORT/" "$ENV_FILE"
else
  printf '\n# Host port Racky was installed on (used for updates).\nRACKY_HOST_PORT=%s\n' "$PORT" >>"$ENV_FILE"
fi
docker run -d --name "$NAME" \
  --restart unless-stopped \
  -p "$PORT:8080" \
  -v "$APPDATA:/data" \
  --env-file "$ENV_FILE" \
  --label "net.unraid.docker.managed=dockerman" \
  --label "net.unraid.docker.icon=$ICON" \
  --label "net.unraid.docker.webui=http://[IP]:[PORT:$PORT]/" \
  "$IMAGE" >/dev/null

# 5. Unraid template, so the Docker tab can edit and update the container.
write_template
# 6. Wait for it to answer.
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
