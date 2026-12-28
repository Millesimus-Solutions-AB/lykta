#!/usr/bin/env bash
# Set up or update an extra broker machine from this computer.
#   scripts/deploy-broker.sh user@server b.track.example.org [remote-dir]     (default remote dir: /opt/lykta)
# The first time, it asks for the admin password (ADMIN_PASSWORD in the main server's deploy/.env) and your
# Let's Encrypt email, and writes deploy/broker/.env on the broker machine. Point the host name's DNS at the
# machine first. Then add the host name to BROKERS in the main server's deploy/.env and redeploy the main server.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${1:?usage: deploy-broker.sh user@server <broker host name> [remote-dir]}
NAME=${2:?usage: deploy-broker.sh user@server <broker host name> [remote-dir]}
DIR=${3:-/opt/lykta}
[[ $NAME =~ ^[a-z0-9.-]+$ ]] || { echo "Not a host name: $NAME"; exit 1; }
ssh "$HOST" "mkdir -p '$DIR/deploy'"
rsync -az --delete --exclude .env --exclude data ./broker ./mosquitto "$HOST:$DIR/deploy/"
if ! ssh "$HOST" "test -f '$DIR/deploy/broker/.env'"; then
  read -rp "Email for Let's Encrypt: " EMAIL
  read -rsp "Admin password (ADMIN_PASSWORD in the main server's deploy/.env): " PASS; echo
  [ -n "$PASS" ] || { echo "No password given"; exit 1; }
  printf 'DOMAIN=%s\nACME_EMAIL=%s\nADMIN_PASSWORD=%s\n' "$NAME" "$EMAIL" "$PASS" |
    ssh "$HOST" "umask 077 && cat > '$DIR/deploy/broker/.env'"
fi
ssh "$HOST" "cd '$DIR/deploy/broker' && docker compose up -d --build --remove-orphans && docker compose ps"
echo
echo "Next: add $NAME to BROKERS in the main server's deploy/.env, then run scripts/deploy.sh for the main server."
