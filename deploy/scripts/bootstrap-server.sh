#!/usr/bin/env bash
# One-time setup of a fresh Debian 12 / Ubuntu 24.04 server for Lykta. Run as root:
#   bash bootstrap-server.sh
# Installs Docker (from Docker's own repository), a firewall, automatic security updates and a daily backup.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root"; exit 1; }

apt-get update
apt-get install -y ca-certificates curl gnupg ufw unattended-upgrades fail2ban rsync

# Docker Engine from Docker's apt repository
. /etc/os-release
install -m 0755 -d /etc/apt/keyrings
curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker

# Docker restarts containers on boot; keep its own logs bounded too
cat > /etc/docker/daemon.json <<JSON
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" }, "live-restore": true }
JSON
systemctl restart docker

# Firewall. Note: ports published by Docker bypass ufw, so only publish what should be public (the compose file does).
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw allow 8883/tcp
ufw --force enable

# Automatic security updates, with a reboot at 04:00 when the kernel needs one
cat > /etc/apt/apt.conf.d/20auto-upgrades <<CONF
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
cat > /etc/apt/apt.conf.d/52lykta-upgrades <<CONF
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
Unattended-Upgrade::Origins-Pattern { "origin=Docker"; };
CONF
systemctl enable --now unattended-upgrades fail2ban

mkdir -p /opt/lykta
# Daily backup of family accounts at 03:30
echo '30 3 * * * root cd /opt/lykta/deploy && scripts/backup.sh >/dev/null 2>&1' > /etc/cron.d/lykta-backup
# Weekly refresh of base images (Caddy and Node security fixes; Mosquitto has a fixed version) on Sunday 04:30
echo '30 4 * * 0 root cd /opt/lykta/deploy && docker compose build --pull >/dev/null 2>&1 && docker compose pull -q && docker compose up -d >/dev/null 2>&1 && docker image prune -f >/dev/null 2>&1' > /etc/cron.d/lykta-refresh

echo
echo "Done. Next, from your computer:  deploy/scripts/deploy.sh root@<this server>"
echo "and on this server, once:       cd /opt/lykta/deploy && scripts/setup-env.sh <domain> <email>"
