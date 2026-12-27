#!/usr/bin/env bash
# Creates deploy/.env with a fresh admin password. Usage: scripts/setup-env.sh track.example.org you@example.org
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && { echo ".env already exists; not overwriting (delete it first to start over)"; exit 1; }
DOMAIN=${1:?usage: setup-env.sh <domain> <email for Let\'s Encrypt>}
EMAIL=${2:?usage: setup-env.sh <domain> <email for Let\'s Encrypt>}
PASS=$(head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | head -c 40)
sed -e "s|^DOMAIN=.*|DOMAIN=$DOMAIN|" -e "s|^ACME_EMAIL=.*|ACME_EMAIL=$EMAIL|" -e "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$PASS|" .env.example > .env
chmod 600 .env
echo "Wrote deploy/.env for $DOMAIN"
