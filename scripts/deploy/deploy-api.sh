#!/usr/bin/env bash
# Deploy services/api to the server behind its nginx HTTPS (owner 2026-12-17: 47.116.6.0, its IP certificate).
#   scripts/deploy/deploy-api.sh [git ref, default HEAD] [ssh target, default root@47.116.6.0]
# Code goes to /opt/avtryon, the database to /var/lib/avtryon, settings to /etc/avtryon/avtryon.env (mode 640, root:avtryon, written
# only the first time: XMAX_* come from the local services/api/.env, TICKET_SECRET is made on the server; nothing is
# printed). The service listens on 127.0.0.1:8310; nginx serves it at https://<host>/avtryon/api/. Other sites on the
# server are not touched: one include line goes into the 443 server block, after a backup, and nginx reloads only when
# nginx -t passes. ASCII only.
set -euo pipefail

REF="${1:-HEAD}"
TARGET="${2:-root@47.116.6.0}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NODE=/opt/node-v22.22.0/bin/node
NGINX_HTTPS=/etc/nginx/conf.d/christmas-https.conf
SSH=(ssh -o BatchMode=yes "$TARGET")

say() { printf '%s\n' "$*"; }

SHORT="$(git -C "$ROOT" rev-parse --short "$REF")"
say "== packing services/api at $SHORT"
ARCHIVE="$(mktemp -t avtryon-api.XXXXXX.tar)"
trap 'rm -f "$ARCHIVE"' EXIT
git -C "$ROOT" archive --format=tar --prefix=api/ "$REF" services/api/package.json services/api/src services/api/assets > "$ARCHIVE"

say "== server: user, folders, code"
"${SSH[@]}" "set -e
  test -x $NODE
  id avtryon >/dev/null 2>&1 || useradd --system --home /var/lib/avtryon --shell /sbin/nologin avtryon
  install -d -o root -g root -m 755 /opt/avtryon
  install -d -o avtryon -g avtryon -m 700 /var/lib/avtryon
  install -d -o root -g avtryon -m 750 /etc/avtryon"
"${SSH[@]}" "set -e; rm -rf /opt/avtryon/next; mkdir -p /opt/avtryon/next; tar -x -C /opt/avtryon/next --strip-components=3 -f -" < "$ARCHIVE"
"${SSH[@]}" "set -e; cd /opt/avtryon/next
  PATH=$(dirname $NODE):\$PATH npm install --omit=dev --no-audit --no-fund --loglevel=error >/dev/null
  rm -rf /opt/avtryon/previous; if [ -d /opt/avtryon/current ]; then mv /opt/avtryon/current /opt/avtryon/previous; fi
  mv /opt/avtryon/next /opt/avtryon/current; echo $SHORT > /opt/avtryon/current/DEPLOYED"
"${SSH[@]}" "test -f /opt/avtryon/current/package.json"

say "== settings (first deploy only)"
if "${SSH[@]}" "test -f /etc/avtryon/avtryon.env"; then
  say "   kept the existing /etc/avtryon/avtryon.env"
else
  ENV_LOCAL="$ROOT/services/api/.env"
  test -f "$ENV_LOCAL" || { say "no $ENV_LOCAL to take XMAX_* from"; exit 1; }
  {
    grep -E '^(XMAX_API_KEY|XMAX_API_BASE|XMAX_MODEL|XMAX_KEY_EXPIRE_SECONDS|XMAX_KEY_POINTS_LIMIT|GARMENTS)=' "$ENV_LOCAL"
    printf 'HOST=127.0.0.1\nPORT=8310\nDB_PATH=/var/lib/avtryon/avtryon.db\nALLOWED_ORIGINS=https://app.avtryon\nTRUST_PROXY=127.0.0.1\nPUBLIC_BASE_URL=https://%s/avtryon\n' "${TARGET#*@}"
  } | "${SSH[@]}" "umask 027; cat > /etc/avtryon/avtryon.env.new"
  "${SSH[@]}" 'bash -s' <<'REMOTE'
set -e
f=/etc/avtryon/avtryon.env.new
rnd="$(head -c 48 /dev/urandom | base64 | tr -d "/+=" | head -c 48)"
printf 'TICKET_%s=%s\n' SECRET "$rnd" >> "$f"
chown root:avtryon "$f"; chmod 640 "$f"; mv "$f" /etc/avtryon/avtryon.env
REMOTE
  say "   wrote /etc/avtryon/avtryon.env (values not shown)"
fi

say "== systemd"
"${SSH[@]}" "set -e; cat > /etc/systemd/system/avtryon.service <<'UNIT'
[Unit]
Description=avtryon api (tickets and Xmax proxy)
After=network-online.target

[Service]
User=avtryon
Group=avtryon
WorkingDirectory=/opt/avtryon/current
EnvironmentFile=/etc/avtryon/avtryon.env
ExecStart=$NODE src/server.ts
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/avtryon
MemoryMax=256M

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable avtryon >/dev/null 2>&1; systemctl restart avtryon"

say "== nginx"
"${SSH[@]}" "set -e; mkdir -p /opt/avtryon/admin; cat > /etc/nginx/avtryon-locations.conf <<'CONF'
# avtryon (scripts/deploy/deploy-api.sh). Included from the 443 server block.
location ^~ /avtryon/api/ {
    proxy_pass http://127.0.0.1:8310/api/;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_read_timeout 30s;
    client_max_body_size 6m;
}
# Mobile web app (separate upload; never alias the desktop output or the admin tree).
location = /avtryon/app { return 302 /avtryon/app/; }
location ^~ /avtryon/app/ {
    alias /opt/avtryon/browser/;
    index index.html;
    add_header Cache-Control no-cache always;
    add_header X-Frame-Options DENY always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Permissions-Policy \"camera=(self), microphone=(), geolocation=()\" always;
    add_header Content-Security-Policy \"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' https: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'\" always;
}
# Admin (apps/admin, docs/plans/admin.md). Strict CSP: only this origin, images also from COS.
location = /avtryon/admin { return 302 /avtryon/admin/; }
location ^~ /avtryon/admin/ {
    alias /opt/avtryon/admin/;
    index index.html;
    add_header Cache-Control no-cache always;
    add_header X-Frame-Options DENY always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy \"default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'\" always;
}
CONF
if ! grep -q 'include /etc/nginx/avtryon-locations.conf;' $NGINX_HTTPS; then
  cp -p $NGINX_HTTPS $NGINX_HTTPS.bak-\$(date +%Y%m%d%H%M%S)
  awk 'BEGIN{done=0} /listen 443 ssl;/ && !done {print; print \"    include /etc/nginx/avtryon-locations.conf;\"; done=1; next} {print}' $NGINX_HTTPS > $NGINX_HTTPS.tmp
  mv $NGINX_HTTPS.tmp $NGINX_HTTPS
fi
if nginx -t >/dev/null 2>&1; then systemctl reload nginx; else
  latest=\$(ls -t $NGINX_HTTPS.bak-* | head -1); cp -p \$latest $NGINX_HTTPS; nginx -t; echo 'nginx -t failed: restored the backup'; exit 1; fi"

say "== health"
sleep 2
"${SSH[@]}" "systemctl is-active avtryon; curl -s -m 5 http://127.0.0.1:8310/api/health; echo"
HOST_ONLY="${TARGET#*@}"
curl -s -m 10 "https://$HOST_ONLY/avtryon/api/health"; echo "  <- https://$HOST_ONLY/avtryon/api/health"
