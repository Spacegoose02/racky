#!/bin/sh
# Runs as root only long enough to make /data writable, then drops to PUID:PGID
# (Unraid default 99:100, i.e. nobody:users) so files in appdata have normal owners.
set -e
PUID="${PUID:-99}"
PGID="${PGID:-100}"
DATA="${RACKY_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  # Only walk the tree when ownership is wrong (first run, or PUID changed).
  if [ "$(stat -c %u:%g "$DATA")" != "$PUID:$PGID" ]; then
    echo "[racky] setting owner of $DATA to $PUID:$PGID"
    chown -R "$PUID:$PGID" "$DATA"
  fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
exec "$@"
