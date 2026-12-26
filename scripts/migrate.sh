#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGPASSWORD="${PGPASSWORD:-postgres}"
HOST="${PGHOST:-127.0.0.1}"
USER="${PGUSER:-postgres}"

psql -h "$HOST" -U "$USER" -d db1 -v ON_ERROR_STOP=1 -f "$ROOT/db/db1/001_init.sql"
psql -h "$HOST" -U "$USER" -d db2 -v ON_ERROR_STOP=1 -f "$ROOT/db/db2/001_init.sql"
echo "Migraciones aplicadas en db1 y db2."
