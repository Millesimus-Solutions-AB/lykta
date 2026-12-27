#!/usr/bin/env bash
# Backs up what can't be recreated: family accounts (broker) and settings. Certificates are re-issued automatically.
# Usage: scripts/backup.sh [target-dir]   (default: ./backups). Keep the archive private: it holds password hashes.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:-backups}
mkdir -p "$OUT"
FILE="$OUT/lykta-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$FILE" .env data/mosquitto/dynamic-security.json
chmod 600 "$FILE"
ls -1t "$OUT"/lykta-*.tar.gz | tail -n +31 | xargs -r rm --   # keep the last 30
echo "$FILE"
