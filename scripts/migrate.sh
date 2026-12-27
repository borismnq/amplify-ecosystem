#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGOPTIONS="-c client_min_messages=warning"
export PGPASSWORD="${PGPASSWORD:-postgres}"
HOST="${PGHOST:-127.0.0.1}"
USER="${PGUSER:-postgres}"

for db in db1 db2; do
  for file in "$ROOT"/db/"$db"/*.sql; do
    psql -h "$HOST" -U "$USER" -d "$db" -v ON_ERROR_STOP=1 -q -1 -f "$file" >/dev/null
  done
done
echo "Migraciones aplicadas en db1 y db2."
