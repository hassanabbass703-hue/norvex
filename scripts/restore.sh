#!/usr/bin/env bash
# Restores into an EMPTY database. Usage: TARGET_DATABASE_URL=... scripts/restore.sh file.dump
set -euo pipefail
pg_restore --exit-on-error --no-owner --dbname="${TARGET_DATABASE_URL:?set TARGET_DATABASE_URL}" "${1:?backup file}"
echo "Restore complete"
