#!/usr/bin/env bash
set -euo pipefail
curl -fsS http://127.0.0.1:4317/health >/dev/null
curl -fsS http://127.0.0.1:4318/health >/dev/null
curl -fsS -X POST http://127.0.0.1:4317/v1/complete -H 'Content-Type: application/json' -d '{"app":"A12","prompt":"amplify"}' | grep -q Amplify
curl -fsS -X POST http://127.0.0.1:4318/v1/search -H 'Content-Type: application/json' -d '{"corpus":"public","query":"vCPU"}' | grep -q results
echo "servicios ok"
