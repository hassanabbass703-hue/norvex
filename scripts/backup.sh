#!/usr/bin/env bash
# Usage: MIGRATION_DATABASE_URL=... scripts/backup.sh [output.dump]
set -euo pipefail
out="${1:-backup-$(date +%Y%m%d-%H%M%S).dump}"
umask 077
pg_dump --format=custom --file="$out" "${MIGRATION_DATABASE_URL:?set MIGRATION_DATABASE_URL}"
echo "Backup written to $out"
