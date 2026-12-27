# Ecosistema Amplify Gen 3

Monorepo de las 25 apps del plan de Amplify Basic. El portal reúne 12 apps disponibles de las fases 1 y 2.

- **Fase 1:** Hub del Ecosistema (A01), Agent Trace Viewer (A02), RAG Studio (A05), LLM Gateway Dashboard (A12) y Second Brain RAG (A19).
- **Fase 2:** MCP Directory & Playground (A03), Prompt & Eval Studio (A04), Multi-Agent Debate Arena (A06), Architecture & PR Reviewer (A08), Ecosystem MCP Console (A09), Job Pipeline & Fit Scorer (A16) y CV Tailor Studio (A17).

## Qué hay

| Ruta | Contenido | Puerto local |
| --- | --- | --- |
| `apps/portal` | Interfaz de las apps | 4310 |
| `services/go/llm-gateway` | Enrutamiento a Gemini y Groq, caché, cuota y trazas en `db1` | 4317 |
| `services/py/rag-indexer` | Indexación y búsqueda con pgvector | 4318 |
| `services/py/agent-orchestrator` | Debates, revisiones, vacantes y adaptación de CV | 4319 |
| `services/py/eval-runner` | Versiones de prompts, comparaciones A/B y resumen de trazas | 4320 |
| `services/go/mcp-gateway` | Servidor MCP del ecosistema y conexión con servidores MCP externos | 4321 |
| `db/db1`, `db/db2` | Esquemas del backend público y del personal | 5432 |

## Correr en local

Hace falta Node 22, Go 1.22, Python 3.12 con `venv` y PostgreSQL con la extensión `vector`.

```bash
# Bases: db1 y db2, usuario postgres, clave postgres, en 127.0.0.1
npm install
npm run dev
```

El portal queda en `http://127.0.0.1:4310`. Con el entorno en ejecución, `npm test` ejecuta las pruebas de integración.

## Configuración opcional

| Variable | Uso |
| --- | --- |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | Activa Gemini y, como alternativa, Groq. Sin claves, `llm-gateway` responde en modo local. |
| `GEMINI_MODEL`, `GROQ_MODEL` | Cambia los modelos predeterminados (`gemini-3.5-flash-lite` y `openai/gpt-oss-20b`). |
| `ALLOW_PERSONAL_LLM=1` | Permite enviar datos de las apps personales al proveedor. Por defecto, esas apps usan el modo local. |
| `MCP_OWNER_TOKEN` | Token Bearer para el endpoint personal de MCP. |
| `MCP_ALLOW_LOCAL_PRIVATE=1` | Habilita el endpoint personal sin token; `scripts/dev.sh` lo activa para desarrollo local. |
| `MCP_SERVERS` | Lista JSON de servidores MCP externos, por ejemplo `[{"id":"docs","name":"Docs","url":"https://example.com/mcp"}]`. Cada entrada admite `tokenEnv` con el nombre de la variable que contiene su token. |

Los embeddings de RAG son locales, de 384 dimensiones, y se calculan a partir de las palabras de cada texto.

Los endpoints MCP son `/api/mcp/mcp` (público) y `/api/mcp/mcp/private` (personal), a través del portal, o `/mcp` y `/mcp/private` directamente en `mcp-gateway`.

## Despliegue

Esta versión está preparada para desarrollo local. Antes de desplegarla en AWS hay que agregar autenticación a las apps personales y adaptar los servicios a Lambda. Las apps se compilarán en GitHub Actions y se subirán con `aws amplifygen3 deploy --prebuilt`.
