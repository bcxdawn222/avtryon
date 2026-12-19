#!/usr/bin/env bash
# Default / --admin ships only admin. --app ships only the mobile browser UI. Requires deploy-api.sh nginx locations.
#   scripts/deploy/deploy-web.sh [--app|--admin] [ssh target, default root@47.116.6.0]
set -euo pipefail

PAGE=admin
case "${1:-}" in
  --app) PAGE=app; shift ;;
  --admin) shift ;;
  -*) echo 'expected --app or --admin' >&2; exit 2 ;;
esac
TARGET="${1:-root@47.116.6.0}"
HOST_ONLY="${TARGET#*@}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SSH=(ssh -o BatchMode=yes "$TARGET")

say() { printf '%s\n' "$*"; }

upload() { # local dist folder, remote folder name under /opt/avtryon
  local dist="$1" name="$2"
  test -f "$dist/index.html" || { say "no $dist/index.html"; exit 1; }
  say "== upload $name"
  tar -C "$dist" -cf - . | "${SSH[@]}" "set -e; rm -rf /opt/avtryon/$name.next; mkdir -p /opt/avtryon/$name.next; tar -x -C /opt/avtryon/$name.next -f -
    rm -rf /opt/avtryon/$name.previous; if [ -d /opt/avtryon/$name ]; then mv /opt/avtryon/$name /opt/avtryon/$name.previous; fi
    mv /opt/avtryon/$name.next /opt/avtryon/$name; chmod -R a+rX /opt/avtryon/$name"
}

if [ "$PAGE" = app ]; then
  say "== build browser app"
  (cd "$ROOT/apps/ui" && pnpm build:web >/dev/null)
  upload "$ROOT/apps/ui/dist-web" browser
else
  say "== build admin"
  (cd "$ROOT/apps/admin" && pnpm build >/dev/null)
  upload "$ROOT/apps/admin/dist" admin
fi

for path in "/avtryon/$PAGE/" /avtryon/api/health; do
  curl -fsS -o /dev/null -w "$path %{http_code}\n" -m 10 "https://$HOST_ONLY$path"
done
