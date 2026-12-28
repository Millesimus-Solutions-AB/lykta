#!/bin/sh
# Tries own_names.c in the Mosquitto it will run in, and stops the build if it doesn't do its job. It relies on how
# Mosquitto lays out a login in memory, which a new version may change. Run by the Dockerfiles:
#   own_names.test.sh <lykta_own_names.so> <mosquitto_dynamic_security.so>
set -eu
OWN=$1 DYNSEC=$2 PORT=${PORT:-18830}
DIR=$(mktemp -d)
trap 'kill $(cat "$DIR"/*.pid 2>/dev/null) 2>/dev/null || true; rm -rf "$DIR"' EXIT
fail() { echo "own_names.c doesn't work with this Mosquitto: $1" >&2; cat "$DIR/log" >&2; id >&2; ls -laR "$DIR" >&2; exit 1; }

# As on a server: only the accounts belong to Mosquitto's own user, and root keeps the settings.
chmod 755 "$DIR"; mkdir -m 700 "$DIR/data"
mosquitto_ctrl dynsec init "$DIR/data/accounts.json" admin testing >/dev/null
[ "$(id -u)" != 0 ] || chown -R mosquitto "$DIR/data"
cat > "$DIR/conf" <<CONF
listener $PORT 127.0.0.1
allow_anonymous false
log_dest stderr
log_type all
plugin $OWN
plugin $DYNSEC
plugin_opt_config_file $DIR/data/accounts.json
CONF
# A copy, because Ubuntu 26.04 has a security rule (AppArmor) for /usr/sbin/mosquitto that also applies while an image is
# built there, and doesn't let it read this folder.
cp "$(command -v mosquitto)" "$DIR/mosquitto"
"$DIR/mosquitto" -c "$DIR/conf" > "$DIR/log" 2>&1 & echo $! > "$DIR/broker.pid"
ctrl() { mosquitto_ctrl -h 127.0.0.1 -p "$PORT" -u admin -P testing dynsec "$@" >/dev/null 2>&1; }
n=0; until ctrl listClients; do n=$((n + 1)); [ $n -lt 30 ] || fail "it doesn't start"; sleep 1; done
ctrl createRole listen && ctrl addRoleACL listen subscribePattern '#' allow || fail "no role could be made"
for a in one two; do
	ctrl createClient "$a" -p "pw-$a" && ctrl addClientRole "$a" listen || fail "no account could be made"
done

# Logs in with the gateway's device name and stays; mosquitto_sub logs in again if it is disconnected.
login() { mosquitto_sub -h 127.0.0.1 -p "$PORT" -i '!a1b2c3d4' -u "$1" -P "pw-$1" -t x >/dev/null 2>&1 & echo $! > "$DIR/$2.pid"; }
stays() { kill -0 "$(cat "$DIR/$1.pid")" 2>/dev/null; }
logins() { grep -c "New client connected.* u'$1'" "$DIR/log" || true; }
# Waits for an account's logins, at most 10 seconds.
until_logins() { n=0; until [ "$(logins "$1")" -ge "$2" ]; do n=$((n + 1)); [ $n -lt 10 ] || return 1; sleep 1; done; }

login one gateway
until_logins one 1 || fail "an account can't log in"
grep -q "New client connected.* as one/!a1b2c3d4 " "$DIR/log" || fail "the account's name isn't put in front"
login two other
until_logins two 1 || fail "a second account can't log in"
sleep 3 # long enough for a disconnected gateway to log in again
{ [ "$(logins one)" = 1 ] && [ "$(logins two)" = 1 ] && stays gateway && stays other; } || fail "another account can disconnect a gateway"
kill "$(cat "$DIR/other.pid")"; rm "$DIR/other.pid"
login one again
until_logins one 2 || fail "a gateway can't replace its own old connection"
echo "own_names.c works with $(mosquitto -h | sed -n 's/^mosquitto version/Mosquitto/p' | head -1)"
