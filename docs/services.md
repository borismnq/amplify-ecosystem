# Services and individual startup

Use `npm run dev` unless you need to run or debug only part of the project. Stop `npm run dev` before starting services individually, because both use the same ports.

## Services

| Service | Language | Port | Needs | Used by |
| --- | --- | --- | --- | --- |
| Portal (`apps/portal`) | React + Vite | 4310 | The services of the apps you open | All apps |
| `llm-gateway` | Go | 4317 | db1 for persistent traces; optional Gemini or Groq | All apps that generate text |
| `rag-indexer` | Python | 4318 | db1, db2; optional `llm-gateway` for reading summaries | A05, A19, A20; optional saves from A18; MCP; A25 |
| `agent-orchestrator` | Python | 4319 | db1, db2; `llm-gateway` for AI features; optional `rag-indexer` and `events-scraper` | A06, A07, A08, A10, A16, A17, A18, A21, A22, A23, A24, A25 |
| `eval-runner` | Python | 4320 | db1; `llm-gateway` for evaluations | A02, A04, optional A14 |
| `mcp-gateway` | Go | 4321 | The service behind each tool being called | A03, A09, external MCP clients |
| `webhook-relay` | Go | 4322 | db1; db2 only for the keepalive ping | A11 |
| `events-scraper` | Python | 4323 | db1; internet access to collect events | A15; MCP; A25 |
| PostgreSQL | — | 5432 | pgvector extension | All backend services except `mcp-gateway`, which calls other services |

## Start services individually

Run these commands from the repository root. Prepare the environment once:

```bash
npm ci
npm run migrate
python3 -m venv services/py/rag-indexer/.venv
services/py/rag-indexer/.venv/bin/pip install -r services/py/rag-indexer/requirements.txt
```

Then start each service you need in a separate terminal.

```bash
# llm-gateway
(cd services/go/llm-gateway && go build -o /tmp/llm-gateway .) && /tmp/llm-gateway

# rag-indexer
services/py/rag-indexer/.venv/bin/uvicorn app:app --app-dir services/py/rag-indexer --host 127.0.0.1 --port 4318

# agent-orchestrator
PYTHONPATH="$PWD/services/py/common" services/py/rag-indexer/.venv/bin/uvicorn orchestrator:app --app-dir services/py/agent-orchestrator --host 127.0.0.1 --port 4319

# eval-runner
PYTHONPATH="$PWD/services/py/common" services/py/rag-indexer/.venv/bin/uvicorn evaluator:app --app-dir services/py/eval-runner --host 127.0.0.1 --port 4320

# mcp-gateway (personal tools enabled for local development)
(cd services/go/mcp-gateway && go build -o /tmp/mcp-gateway .) && MCP_ALLOW_LOCAL_PRIVATE=1 /tmp/mcp-gateway

# webhook-relay
(cd services/go/webhook-relay && go build -o /tmp/webhook-relay .) && /tmp/webhook-relay

# events-scraper
PYTHONPATH="$PWD/services/py/common" services/py/rag-indexer/.venv/bin/uvicorn scraper:app --app-dir services/py/events-scraper --host 127.0.0.1 --port 4323

# portal
npm run dev -w apps/portal -- --host 127.0.0.1 --port 4310
```

For example, to use only Second Brain (A19), start PostgreSQL, `rag-indexer`, and the portal.

The Python services provide interactive API documentation at `/docs`, for example http://127.0.0.1:4319/docs. Every service has a `/health` endpoint.

## Optional AI providers

Without keys, the apps use local rules. To use Gemini, with Groq as a fallback, export one or both keys in the same terminal before starting:

```bash
export GEMINI_API_KEY="your-gemini-key"
export GROQ_API_KEY="your-groq-key"
npm run dev
```

Personal apps (A16–A25) continue to use local mode unless you also set `ALLOW_PERSONAL_LLM=1`. The startup script does not load `.env` files automatically.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PGHOST` | `127.0.0.1` | PostgreSQL host |
| `PGUSER` | `postgres` | PostgreSQL user |
| `PGPASSWORD` | `postgres` | PostgreSQL password |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | Unset | Enable external AI providers |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Groq model |
| `ALLOW_PERSONAL_LLM` | Unset | Set to `1` to allow personal apps to use external AI providers |
| `MCP_OWNER_TOKEN` | Unset | Bearer token required for personal MCP tools |
| `MCP_ALLOW_LOCAL_PRIVATE` | Unset; `1` with `npm run dev` | Allow personal MCP tools without a token when no token is configured |
| `MCP_SERVERS` | Unset | JSON list of external MCP servers |
| `EVENTS_SOURCES` | Built-in sources | JSON list that replaces the event sources |
| `EVENTS_EXTRA_SOURCES` | Unset | JSON list of additional event sources |
| `EVENTS_SNAPSHOT_PATH` | `apps/portal/public/events.json` | Location of the static events file |
| `DB1_DATABASE_URL`, `DB2_DATABASE_URL` | Unset | Database connections for scheduled GitHub Actions workflows |

## Connecting an MCP client

List the public tools:

```bash
curl -s http://127.0.0.1:4321/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

For personal tools, use `http://127.0.0.1:4321/mcp/private`. If `MCP_OWNER_TOKEN` is set, add the header `Authorization: Bearer <token>`.

To connect an external MCP server, set for example:

```bash
export MCP_SERVERS='[{"id":"docs","name":"Docs","url":"https://example.com/mcp"}]'
```

An external server entry can include `tokenEnv`, the name of an environment variable containing its token.

## Tests and maintenance

With the full project running:

```bash
npm test                 # integration tests; cleans up the data it creates
npm run build            # type-check and build the portal
npm run lint -w apps/portal
npm run migrate          # reapply database migrations safely
```

To run only the tests for the browser-based tools, no backend is needed:

```bash
python3 scripts/test-phase4-tools.py
```

If you change `apps/portal/src/catalog.ts`, update the catalog used by MCP:

```bash
node scripts/sync-catalog.mjs
```

## Scheduled workflows

- `.github/workflows/ci.yml` builds and tests the project on pushes to `main` and on pull requests.
- `.github/workflows/events.yml` collects events and builds the portal every Monday. The result is saved as a workflow artifact.
- `.github/workflows/db-keepalive.yml` pings both databases every five days when the GitHub repository secrets `DB1_DATABASE_URL` and `DB2_DATABASE_URL` are configured. Otherwise, it skips the ping.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| The portal says services are unavailable | Start the project with `npm run dev` and reload the page. |
| Migration or database connection error | Check that PostgreSQL is running and that `db1` and `db2` exist. Check `PGHOST`, `PGUSER`, and `PGPASSWORD`. |
| `vector` extension is not available | Install pgvector or use the `pgvector/pgvector:pg16` Docker image. |
| `psql: command not found` | Install the PostgreSQL client tools. |
| A port is already in use | Stop the previous instance of the project. On Linux, `fuser 4310/tcp` shows the process using a port. |
| AI responses say local mode | Set `GEMINI_API_KEY` or `GROQ_API_KEY` and restart. For personal apps, also set `ALLOW_PERSONAL_LLM=1`. |
| Personal MCP tools are denied | Enter the token configured in `MCP_OWNER_TOKEN`, or start with `npm run dev` for local access. |
| Go changes do not appear | Restart the service; Go services are compiled at startup. |

Check all services at once:

```bash
for port in 4317 4318 4319 4320 4321 4322 4323; do
  echo "== $port"
  curl -s http://127.0.0.1:$port/health || true
  echo
done
```
