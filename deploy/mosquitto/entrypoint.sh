#!/bin/sh
# Starts Mosquitto with listeners for Lykta:
#   1884  internal: the registrar (admin account), never published
#   9001  internal: browsers, via Caddy at wss://DOMAIN/mqtt
#   1883  gateways, plain MQTT (packets are still end-to-end encrypted by the radios)
#   8883  gateways, MQTT over TLS, using the certificate Caddy obtained for DOMAIN, or at home behind another proxy one
#         made by scripts/home.sh (Meshtastic encrypts the connection, but doesn't check who issued the certificate)
# When Caddy renews the certificate, Mosquitto is restarted (Docker brings it straight back).
set -eu

DATA=/mosquitto/data
CERTS=/mosquitto/certs
CONFD=/mosquitto/config/conf.d
SRC="/caddy/certificates/acme-v02.api.letsencrypt.org-directory/${DOMAIN}"
[ -s "/own-cert/$DOMAIN.crt" ] && SRC=/own-cert

mkdir -p "$DATA" "$CERTS" "$CONFD"

if [ ! -s "$DATA/dynamic-security.json" ]; then
	[ -n "${ADMIN_PASSWORD:-}" ] || { echo "ADMIN_PASSWORD is not set" >&2; exit 1; }
	mosquitto_ctrl dynsec init "$DATA/dynamic-security.json" "${ADMIN_USER:-admin}" "$ADMIN_PASSWORD"
fi
# Root can't chmod what belongs to mosquitto (no CAP_FOWNER), and after the first start this folder does: take it back first.
chown root "$DATA"
chmod 700 "$DATA"
chown -R mosquitto:mosquitto "$DATA"

cat > "$CONFD/listeners.conf" <<CONF
listener 1884
max_connections 10

listener 9001
protocol websockets
max_connections 5000

listener 1883
max_connections 5000
CONF

cert_sum() { cat "$SRC/$DOMAIN.crt" "$SRC/$DOMAIN.key" 2>/dev/null | md5sum | cut -d' ' -f1; }
TLS_SUM=""
if [ -s "$SRC/$DOMAIN.crt" ] && [ -s "$SRC/$DOMAIN.key" ]; then
	rm -f "$CERTS/cert.pem" "$CERTS/key.pem"
	cp "$SRC/$DOMAIN.crt" "$CERTS/cert.pem"
	cp "$SRC/$DOMAIN.key" "$CERTS/key.pem"
	chmod 644 "$CERTS/cert.pem"
	chmod 600 "$CERTS/key.pem"
	chown mosquitto:mosquitto "$CERTS/cert.pem" "$CERTS/key.pem"
	cat >> "$CONFD/listeners.conf" <<CONF

listener 8883
certfile $CERTS/cert.pem
keyfile $CERTS/key.pem
tls_version tlsv1.2
max_connections 5000
CONF
	TLS_SUM=$(cert_sum)
	echo "TLS listener on 8883 enabled for $DOMAIN"
else
	echo "No certificate for $DOMAIN yet: TLS listener (8883) starts once Caddy has one"
fi

mosquitto -c /mosquitto/config/mosquitto.conf &
PID=$!
trap 'kill -TERM $PID 2>/dev/null; wait $PID; exit 0' TERM INT

# Watch for a new or renewed certificate.
while kill -0 "$PID" 2>/dev/null; do
	sleep 300 &
	wait $! || true
	NOW=$(cert_sum)
	if [ -s "$SRC/$DOMAIN.crt" ] && [ "$NOW" != "$TLS_SUM" ]; then
		echo "Certificate changed: restarting to load it"
		kill -TERM "$PID"
		wait "$PID" || true
		exit 0
	fi
done
wait "$PID"
