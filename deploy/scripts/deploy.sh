#!/usr/bin/env bash
# Deploy or update Lykta on a server from this computer.
#   scripts/deploy.sh user@server [remote-dir]     (default remote dir: /opt/lykta)
# Copies the source, builds on the server, and restarts only what changed. Open apps reload themselves.
set -euo pipefail
cd "$(dirname "$0")/../.."
HOST=${1:?usage: deploy.sh user@server [remote-dir]}
DIR=${2:-/opt/lykta}
rsync -az --delete \
  --exclude node_modules --exclude build --exclude .svelte-kit --exclude .git --exclude .claude \
  --exclude 'deploy/.env' --exclude 'deploy/data' --exclude 'deploy/backups' --exclude '.env' \
  ./ "$HOST:$DIR/"
ssh "$HOST" "cd '$DIR/deploy' && test -f .env || { echo 'Run scripts/setup-env.sh on the server first'; exit 1; }; \
  scripts/backup.sh >/dev/null && docker compose up -d --build --remove-orphans && docker image prune -f >/dev/null && docker compose ps"
