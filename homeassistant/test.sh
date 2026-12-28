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
# Nor past Caddy, straight to the registrar.
inside() { docker exec lykta-test wget -S -q -O /dev/null --header 'content-type: application/json' --header "X-Lykta-Home: $1" --post-data '{}' http://127.0.0.1:8080/api/families 2>&1 | grep -o ' [0-9][0-9][0-9] ' | tr -d ' ' | head -1 || true; }
for mark in 1 none; do check "nor straight to the registrar ($mark)" "$(inside $mark)" 403; done
check "a wrong address leads to the page" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' localhost:18091/a/b)" "302 http://localhost:18091/"
docker rm -f lykta-test >/dev/null

start -e LYKTA_INGRESS_FROM=0.0.0.0/0 # as if we were Home Assistant, with the same data as before
check "sidebar shows the page" "$(code localhost:18099/)" 200
FAMILY=$(curl -s -X POST -H 'content-type: application/json' -d '{}' localhost:18099/api/families)
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" <<<"$FAMILY"; }
# Listens below the family's own topic, as the gateway does. 27 = logged in and waited in vain, anything else is a refusal.
login() { local c=0; docker exec lykta-test mosquitto_sub -W 2 -u "$(field username)" -P "$1" -t "$(field topic)/#" >/dev/null 2>&1 || c=$?; echo $c; }
check "a new family can log in" "$(login "$(field password)")" 27
check "a wrong password can't" "$([ "$(login wrong)" = 27 ] && echo in || echo refused)" refused
# Another account with the gateway's device name must not take over its connection (deploy/mosquitto/own_names.c).
# mosquitto_sub logs in again when it is disconnected, so count its logins.
listen() { docker exec lykta-test mosquitto_sub -d -W "$1" -i '!a1b2c3d4' -u "$(field username)" -P "$(field password)" -t "$(field topic)/#" 2>&1 || true; }
listen 6 >"$DATA/first" & sleep 2
(FAMILY=$(curl -s -X POST -H 'content-type: application/json' -d '{}' localhost:18099/api/families); listen 2 >/dev/null)
wait $!
check "nobody else can disconnect a gateway" "$(grep -c 'received CONNACK' "$DATA/first")" 1
docker restart -t 5 lykta-test >/dev/null
for _ in $(seq 30); do curl -fs -o /dev/null localhost:18091/api/healthz && break; sleep 1; done
check "the family is still there after a restart" "$(login "$(field password)")" 27
check "live connection" "$(code --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
	-H 'Sec-WebSocket-Key: dGVzdHRlc3R0ZXN0dGVzdA==' -H 'Sec-WebSocket-Protocol: mqtt' localhost:18099/mqtt)" 101
check "gateway address" "$(curl -s localhost:18099/api/info | grep -o '192.0.2.10:1885')" 192.0.2.10:1885
docker exec lykta-test pkill caddy
sleep 4
check "stops as a whole when one part stops" "$(docker inspect -f '{{.State.Running}}' lykta-test)" false
echo "All good."
