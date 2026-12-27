#!/usr/bin/env bash
# Starts the Home Assistant image without Home Assistant and checks what a family depends on.
#   homeassistant/test.sh <image>
set -euo pipefail
IMAGE=${1:?which image}
DATA=$(mktemp -d)
chmod 755 "$DATA" # as Home Assistant has it
echo '{"gateway_address":"192.0.2.10","sign_ups":false}' > "$DATA/options.json"
start() {
	docker run -d --name lykta-test -v "$DATA:/data" -p 127.0.0.1:18099:8099 -p 127.0.0.1:18091:8091 "$@" "$IMAGE" >/dev/null
	for _ in $(seq 30); do curl -fs -o /dev/null localhost:18091/api/healthz && return; sleep 1; done
	echo "It didn't start:"; docker logs lykta-test; exit 1
}
trap 'docker rm -f lykta-test >/dev/null 2>&1 || true; rm -rf "$DATA" 2>/dev/null || true' EXIT
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "WRONG $1: got $2, expected $3"; docker logs lykta-test; exit 1; fi; }
code() { curl -s -m 5 -o /dev/null -w '%{http_code}' "$@" || true; }
sign_up() { code -X POST -H 'content-type: application/json' -d '{}' "$@"; }

start
check "sidebar port refuses everyone but Home Assistant" "$(code localhost:18099/)" 000
check "own address shows the page" "$(code localhost:18091/)" 200
check "no sign-ups on the own address" "$(sign_up localhost:18091/api/families)" 403
check "a faked mark doesn't help" "$(sign_up -H 'X-Lykta-Home: 1' localhost:18091/api/families)" 403
docker rm -f lykta-test >/dev/null

start -e LYKTA_INGRESS_FROM=0.0.0.0/0 # as if we were Home Assistant, with the same data as before
check "sidebar shows the page" "$(code localhost:18099/)" 200
check "sidebar can create a family" "$(sign_up localhost:18099/api/families)" 201
check "live connection" "$(code --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
	-H 'Sec-WebSocket-Key: dGVzdHRlc3R0ZXN0dGVzdA==' -H 'Sec-WebSocket-Protocol: mqtt' localhost:18099/mqtt)" 101
check "gateway address" "$(curl -s localhost:18099/api/info | grep -o '192.0.2.10:1885')" 192.0.2.10:1885
docker exec lykta-test pkill caddy
sleep 4
check "stops as a whole when one part stops" "$(docker inspect -f '{{.State.Running}}' lykta-test)" false
echo "All good."
