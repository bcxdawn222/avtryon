#!/usr/bin/env bash
# Build and upload the admin pages (apps/admin) to the server at https://<host>/avtryon/admin/. They use the deployed
# api on the same origin. nginx locations come from deploy-api.sh. The front end ships only as the desktop app, so
# there is no web version of apps/ui (owner, item 240, 2026-12-17).
#   scripts/deploy/deploy-web.sh [ssh target, default root@47.116.6.0]
# --admin is still accepted and ignored, so older notes keep working.
# Builds from the working tree. The upload goes to a new folder and replaces the old one only when complete; the
# previous one stays as admin.previous. ASCII only.
set -euo pipefail

if [ "${1:-}" = "--admin" ]; then shift; fi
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

say "== build admin"
(cd "$ROOT/apps/admin" && pnpm build >/dev/null)
upload "$ROOT/apps/admin/dist" admin

say "== check (admin 200, app 404)"
for path in /avtryon/admin/ /avtryon/api/health /avtryon/app/; do
  printf '%-22s %s\n' "$path" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "https://$HOST_ONLY$path")"
done
