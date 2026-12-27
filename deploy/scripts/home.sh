#!/usr/bin/env bash
# Installs or updates Lykta on a computer at home (Debian, Raspberry Pi OS), behind a proxy you already have.
#   sudo scripts/home.sh <domain> <proxy's address> <this computer's address>     first time
#   sudo scripts/home.sh                                                          update
# Installs Docker from Debian's own packages if it is missing, writes deploy/.env, builds and starts.
# It doesn't touch the proxy, the router or other programs. Undo: docker compose down (in deploy/).
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "Run it with sudo"; exit 1; }
WEB_PORT=8091

if [ ! -f .env ]; then
	DOMAIN=${1:?usage: home.sh <domain> <proxy address> <this computer\'s address>}
	PROXY=${2:?the address of the proxy, e.g. 192.168.0.10}
	HOST=${3:?this computer\'s address on the home network, e.g. 192.168.0.20}
	for p in $WEB_PORT 1883; do
		[ -z "$(ss -tlnH "sport = :$p")" ] || { echo "Port $p is already in use. Nothing was changed."; exit 1; }
	done
	scripts/setup-env.sh "$DOMAIN" "unused@$DOMAIN" # the proxy gets the certificate, not Lykta
	cat >> .env <<ENV

COMPOSE_FILE=docker-compose.yml:docker-compose.home.yml
WEB_PORT=$WEB_PORT
TRUSTED_PROXY=$PROXY/32
GATEWAY_ADDRESS=$HOST:1883
GATEWAY_TLS=false
ENV
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
	apt-get update -q
	DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends docker.io docker-cli docker-buildx docker-compose apparmor
	systemctl enable --now docker
fi

docker compose up -d --build --remove-orphans
for _ in $(seq 30); do
	curl -fsS -m 3 "http://127.0.0.1:$WEB_PORT/api/healthz" 2>/dev/null && { echo; echo "Lykta is running."; exit 0; }
	sleep 2
done
echo "Lykta didn't start as it should:"; docker compose ps; docker compose logs --tail 30; exit 1
