#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash scripts/migrate.sh

if [[ ! -x services/py/rag-indexer/.venv/bin/python ]]; then
  python3 -m venv services/py/rag-indexer/.venv
  services/py/rag-indexer/.venv/bin/pip install -q -r services/py/rag-indexer/requirements.txt
fi

(cd services/go/llm-gateway && go build -o /tmp/llm-gateway .)
/tmp/llm-gateway &
LLM_PID=$!

services/py/rag-indexer/.venv/bin/uvicorn app:app --app-dir services/py/rag-indexer --host 127.0.0.1 --port 4318 &
RAG_PID=$!

trap 'kill $LLM_PID $RAG_PID 2>/dev/null || true' EXIT

npm run dev -w apps/portal -- --host 127.0.0.1 --port 4310
