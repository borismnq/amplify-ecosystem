#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash scripts/migrate.sh

PY=services/py/rag-indexer/.venv/bin/python
if [[ ! -x "$PY" ]]; then
  python3 -m venv services/py/rag-indexer/.venv
  services/py/rag-indexer/.venv/bin/pip install -q -r services/py/rag-indexer/requirements.txt
fi

(cd services/go/llm-gateway && go build -o /tmp/llm-gateway .)
(cd services/go/mcp-gateway && go build -o /tmp/mcp-gateway .)
(cd services/go/webhook-relay && go build -o /tmp/webhook-relay .)

pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT TERM

/tmp/llm-gateway & pids+=($!)
# En desarrollo local, la consola MCP puede usar las herramientas personales.
MCP_ALLOW_LOCAL_PRIVATE="${MCP_ALLOW_LOCAL_PRIVATE:-1}" /tmp/mcp-gateway & pids+=($!)

UV=services/py/rag-indexer/.venv/bin/uvicorn
"$UV" app:app --app-dir services/py/rag-indexer --host 127.0.0.1 --port 4318 & pids+=($!)
PYTHONPATH="$ROOT/services/py/common" "$UV" orchestrator:app --app-dir services/py/agent-orchestrator --host 127.0.0.1 --port 4319 & pids+=($!)
PYTHONPATH="$ROOT/services/py/common" "$UV" evaluator:app --app-dir services/py/eval-runner --host 127.0.0.1 --port 4320 & pids+=($!)

/tmp/webhook-relay & pids+=($!)
PYTHONPATH="$ROOT/services/py/common" "$UV" scraper:app --app-dir services/py/events-scraper --host 127.0.0.1 --port 4323 & pids+=($!)

npm run dev -w apps/portal -- --host 127.0.0.1 --port 4310
