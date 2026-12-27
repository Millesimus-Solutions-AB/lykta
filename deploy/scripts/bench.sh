#!/usr/bin/env bash
# Load test the running Lykta stack on this server (see registrar/bench.mjs for all options).
#   scripts/bench.sh broker [--steps 250,500,1000,2000] [--browsers 2] [--trackers 3] [--interval 30]
#   scripts/bench.sh web [--steps 10,50,100,200]
# The broker test adds temporary bench-… families and removes them afterwards. Run `docker stats` in another
# terminal to see which container runs out of CPU or memory first. Families keep working during the test.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
MODE=${1:?usage: bench.sh broker|web [options]}; shift
case $MODE in
  broker) exec docker run --rm --network lykta_default --ulimit nofile=65536:65536 \
            -e ADMIN_PASSWORD -e MQTT_URL=mqtt://mosquitto:1884 lykta-registrar:latest node bench.mjs broker "$@" ;;
  web)    exec docker run --rm --network host lykta-registrar:latest node bench.mjs web "https://$DOMAIN" "$@" ;;
  *)      echo "usage: bench.sh broker|web [options]"; exit 2 ;;
esac
