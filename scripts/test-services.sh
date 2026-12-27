#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
curl -fsS http://127.0.0.1:4317/health >/dev/null
curl -fsS http://127.0.0.1:4318/health >/dev/null
curl -fsS -X POST http://127.0.0.1:4317/v1/complete -H 'Content-Type: application/json' -d '{"app":"A12","prompt":"amplify"}' | grep -q Amplify
curl -fsS -X POST http://127.0.0.1:4318/v1/search -H 'Content-Type: application/json' -d '{"corpus":"public","query":"vCPU"}' | grep -q results
services/py/rag-indexer/.venv/bin/python scripts/test-phase2.py
for suite in specs community learning; do
  services/py/rag-indexer/.venv/bin/python "scripts/test-phase3-$suite.py"
done
for suite in tools health personal; do
  services/py/rag-indexer/.venv/bin/python "scripts/test-phase4-$suite.py"
done
echo "servicios ok"
