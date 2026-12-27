# Ecosistema Amplify Gen 3

Monorepo de las 25 apps del plan de Amplify Basic. El portal reúne las 25 apps disponibles.

- **Fase 1:** Hub del Ecosistema (A01), Agent Trace Viewer (A02), RAG Studio (A05), LLM Gateway Dashboard (A12) y Second Brain RAG (A19).
- **Fase 2:** MCP Directory & Playground (A03), Prompt & Eval Studio (A04), Multi-Agent Debate Arena (A06), Architecture & PR Reviewer (A08), Ecosystem MCP Console (A09), Job Pipeline & Fit Scorer (A16) y CV Tailor Studio (A17).
- **Fase 3:** SQL & RLS Copilot (A07), Voice-to-Spec Builder (A10), Webhook & Rate-Limit Lab (A11), Peru Tech Events Radar (A15), System Design & AI Coach (A18), Daily Brief & Reading Queue (A20) y Product-to-Dev Spec Hub (A21).
- **Fase 4:** OpenAPI & JSON Contract Diff (A13), Amplify Basic & LLM Calculator (A14), Monitor de Presión y Hábitos (A22), Meal Planner Bajo en Sodio (A23), Finanzas y Suscripciones (A24) y Sandbox de Experimentos (A25).

A13 y A14 funcionan completamente en el navegador. A22 se puede instalar como aplicación web progresiva (PWA) desde la compilación de producción del portal.

## Documentación

- [Inicio rápido](docs/getting-started.md): cómo preparar la base de datos y ejecutar todas las apps o solo las que funcionan en el navegador.
- [Guía de cada app](docs/apps.md): uso de las 25 apps y dependencias entre ellas.
- [Servicios](docs/services.md): inicio individual de servicios, configuración y solución de problemas.

## Qué hay

| Ruta | Contenido | Puerto local |
| --- | --- | --- |
| `apps/portal` | Interfaz de las apps | 4310 |
| `services/go/llm-gateway` | Enrutamiento a Gemini y Groq, caché, cuota y trazas en `db1` | 4317 |
| `services/py/rag-indexer` | Indexación y búsqueda con pgvector | 4318 |
| `services/py/agent-orchestrator` | Debates, revisiones, especificaciones, carrera, salud, comidas, finanzas y sandbox | 4319 |
| `services/py/eval-runner` | Versiones de prompts, comparaciones A/B y resumen de trazas | 4320 |
| `services/go/mcp-gateway` | Servidor MCP del ecosistema y conexión con servidores MCP externos | 4321 |
| `services/go/webhook-relay` | Captura y reenvío de webhooks, simulación de límites de solicitudes y ping a las bases | 4322 |
| `services/py/events-scraper` | Recopilación de eventos tecnológicos del Perú | 4323 |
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
| `EVENTS_SOURCES`, `EVENTS_EXTRA_SOURCES` | Reemplaza o amplía las fuentes de eventos. Acepta una lista JSON de URLs o de objetos `{name, url, format, filter, tech}`. |
| `DB1_DATABASE_URL`, `DB2_DATABASE_URL` | Conexiones a las bases desplegadas para los flujos programados de GitHub Actions. |

Los embeddings de RAG son locales, de 384 dimensiones, y se calculan a partir de las palabras de cada texto.

Los endpoints MCP son `/api/mcp/mcp` (público) y `/api/mcp/mcp/private` (personal), a través del portal, o `/mcp` y `/mcp/private` directamente en `mcp-gateway`.

## Eventos y tareas programadas

Peru Tech Events Radar lee inicialmente `apps/portal/public/events.json`. Para actualizar esa copia:

```bash
services/py/rag-indexer/.venv/bin/python services/py/events-scraper/scraper.py collect
```

`.github/workflows/events.yml` recopila los eventos y compila el portal cada lunes. `.github/workflows/db-keepalive.yml` consulta ambas bases cada 5 días cuando están configurados los secretos `DB1_DATABASE_URL` y `DB2_DATABASE_URL`. En local, `/tmp/webhook-relay ping` hace la misma comprobación.

## Despliegue

Esta versión está preparada para desarrollo local. Antes de desplegarla en AWS hay que agregar autenticación a las apps personales y adaptar los servicios a Lambda. Las apps se compilarán en GitHub Actions y se subirán con `aws amplifygen3 deploy --prebuilt`.
