#!/usr/bin/env bash
# Build and upload the static pages to the server: the web version of apps/ui at https://<host>/avtryon/app/ and,
# with --admin, apps/admin at https://<host>/avtryon/admin/. Both use the deployed api on the same origin, so the
# web version shares accounts, time and garments with the desktop app. nginx locations come from deploy-api.sh.
#   scripts/deploy/deploy-web.sh [--admin] [ssh target, default root@47.116.6.0]
# Builds from the working tree. Each upload goes to a new folder and replaces the old one only when complete; the
# previous one stays as *.previous. ASCII only.
set -euo pipefail

ADMIN=0
if [ "${1:-}" = "--admin" ]; then ADMIN=1; shift; fi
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

say "== build web version against https://$HOST_ONLY/avtryon/api"
(cd "$ROOT/apps/ui" && AVTRYON_API_BASE="https://$HOST_ONLY/avtryon/api" pnpm build >/dev/null)
upload "$ROOT/apps/ui/dist" web

if [ "$ADMIN" = 1 ]; then
  say "== build admin"
  (cd "$ROOT/apps/admin" && pnpm build >/dev/null)
  upload "$ROOT/apps/admin/dist" admin
fi

say "== check"
for path in /avtryon/app/ /avtryon/api/health; do
  printf '%-22s %s\n' "$path" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "https://$HOST_ONLY$path")"
done
if [ "$ADMIN" = 1 ]; then
  printf '%-22s %s\n' /avtryon/admin/ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "https://$HOST_ONLY/avtryon/admin/")"
fi
