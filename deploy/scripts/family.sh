#!/usr/bin/env bash
# Manage family accounts on the broker.
#   scripts/family.sh list
#   scripts/family.sh add [name]      create one by hand (when REGISTRATION=closed)
#   scripts/family.sh remove <name>   the family's radios and devices can no longer connect
#   scripts/family.sh reset <name>    new password (e.g. if a setup link leaked)
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker compose exec -T registrar node admin.mjs "$@"
