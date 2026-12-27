# Guide to each app

Start the project as described in [Getting started](getting-started.md), then open `http://127.0.0.1:4310` followed by the app's path. The interface is in Spanish.

- **db1** stores public data. **db2** stores personal data.
- **llm-gateway** works without an API key and returns local responses. See [optional AI providers](services.md#optional-ai-providers).
- Every call through `llm-gateway` is recorded and appears in A02 and A12.

## Summary

| ID | App | Path | Backend services | Database | Related apps |
| --- | --- | --- | --- | --- | --- |
| A01 | Hub del Ecosistema | `/` | None | None | Links to all apps |
| A02 | Agent Trace Viewer | `/trazas` | `llm-gateway`, `eval-runner` (summary) | db1 | Shows calls from all AI apps |
| A03 | MCP Directory & Playground | `/mcp` | `mcp-gateway` | Depends on the tool | Uses tools from several apps |
| A04 | Prompt & Eval Studio | `/evals` | `eval-runner`, `llm-gateway` | db1 | — |
| A05 | RAG Studio | `/rag` | `rag-indexer` | db1 | Used by A03, A09, A25 |
| A06 | Multi-Agent Debate Arena | `/debates` | `agent-orchestrator`, `llm-gateway` | db1 | — |
| A07 | SQL & RLS Copilot | `/sql` | `agent-orchestrator`, optional `llm-gateway` | db1 | — |
| A08 | Architecture & PR Reviewer | `/reviews` | `agent-orchestrator`, `llm-gateway` | db1 | Available through MCP |
| A09 | Ecosystem MCP Console | `/mcp-ecosystem` | `mcp-gateway` | Depends on the tool | Uses tools from several apps |
| A10 | Voice-to-Spec Builder | `/voice-spec` | `agent-orchestrator`, optional `llm-gateway` | db1 | Sends specs to A21 |
| A11 | Webhook & Rate-Limit Lab | `/webhooks` | `webhook-relay` | db1 | — |
| A12 | LLM Gateway Dashboard | `/gateway` | `llm-gateway` | db1 | Shows usage of all AI apps |
| A13 | OpenAPI & JSON Contract Diff | `/contracts` | None | None | — |
| A14 | Amplify Basic & LLM Calculator | `/calculator` | None; optional `eval-runner` | None | Optional usage data from A02 |
| A15 | Peru Tech Events Radar | `/events` | None to view; `events-scraper` to update | db1 | Used by A09 and A25 |
| A16 | Job Pipeline & Fit Scorer | `/jobs` | `agent-orchestrator` | db2 | Uses the CV from A17 |
| A17 | CV Tailor Studio | `/cv` | `agent-orchestrator`, `llm-gateway` for tailoring | db2 | Uses jobs from A16 |
| A18 | System Design & AI Coach | `/coach` | `agent-orchestrator`, `llm-gateway`; optional `rag-indexer` | db2 | Optional jobs from A16; saves to A19 |
| A19 | Second Brain RAG | `/brain` | `rag-indexer` | db2 | Receives data from A18 and A20 |
| A20 | Daily Brief & Reading Queue | `/reading` | `rag-indexer`, optional `llm-gateway` | db2 | Saves to A19; brief can include A16 jobs |
| A21 | Product-to-Dev Spec Hub | `/product-specs` | `agent-orchestrator`, optional `llm-gateway` | db2 | Imports from A10 |
| A22 | Monitor de Presión y Hábitos | `/health-monitor` | `agent-orchestrator` | db2 | Provides data to A23 |
| A23 | Meal Planner Bajo en Sodio | `/meals` | `agent-orchestrator`, optional `llm-gateway` | db2 | Optional health data from A22 |
| A24 | Finanzas y Suscripciones | `/finances` | `agent-orchestrator` | db2 | Read by A25 |
| A25 | Sandbox de Experimentos | `/sandbox` | `agent-orchestrator`, `llm-gateway`; optional `rag-indexer` and `events-scraper` | db2 | Reads data from several apps |

## Public apps

### A01 · Hub del Ecosistema

Open `/` to see all 25 apps. Filter by **Pública** or **Personal** and click **Abrir** on a card.

### A02 · Agent Trace Viewer

Open `/trazas` to see calls made through `llm-gateway`, including the model, cache status, and latency. Expand **Resumen por app** for totals per app. Personal prompts are hidden in the trace list.

### A03 · MCP Directory & Playground

Open `/mcp`, choose a server, choose a tool, fill in its arguments, and click **Ejecutar**. To add an external MCP server, set `MCP_SERVERS` before starting the project.

### A04 · Prompt & Eval Studio

Open `/evals`. Save two versions of a prompt, define test cases and checks, and run an A/B comparison. Previous prompts and comparisons remain saved.

### A05 · RAG Studio

Open `/rag`, enter a title and text, and click **Indexar**. Then search for related fragments. This corpus is public; use A19 for personal notes.

### A06 · Multi-Agent Debate Arena

Open `/debates`, write a decision and two options, choose the number of rounds, and click **Iniciar debate**. Download the resulting architecture decision as Markdown.

### A07 · SQL & RLS Copilot

Open `/sql`. Describe a table or define its columns, choose an access policy, and generate the migration. **Validar y probar RLS** runs the generated migration in a temporary schema and rolls it back. You can also paste SQL to analyze it; pasted SQL is not executed.

### A08 · Architecture & PR Reviewer

Open `/reviews` and choose **Arquitectura** or **Diff de código**. Paste an architecture description, a Mermaid diagram, or the output of `git diff`, then click **Revisar**. Reports are stored in the public database.

### A09 · Ecosystem MCP Console

Open `/mcp-ecosystem` to see the MCP endpoints and run tools. The public endpoint is `http://127.0.0.1:4321/mcp`. The personal endpoint is `http://127.0.0.1:4321/mcp/private` and also exposes personal notes, jobs, reading lists, and product specs. See [connecting an MCP client](services.md#connecting-an-mcp-client).

### A10 · Voice-to-Spec Builder

Open `/voice-spec`, type an idea or dictate it in a browser that supports speech recognition, and generate a brief, use cases, and tickets. Download the Markdown or send it to A21.

### A11 · Webhook & Rate-Limit Lab

Open `/webhooks` and create an inbox. Send test webhooks with a valid, invalid, or missing signature, then inspect or replay them. External senders can post to the capture URL shown in the app. The same page simulates token bucket, sliding window, and exponential backoff limits.

The browser stores the inbox's management token. Keep that browser data if you want to manage or delete the inbox later.

### A12 · LLM Gateway Dashboard

Open `/gateway`, write a prompt, and click **Enviar**. Send the same prompt again to see a cached response. The page also shows request counts and the current model.

### A13 · OpenAPI & JSON Contract Diff

Open `/contracts`. Paste or upload the previous and new versions of an OpenAPI document or JSON Schema, in JSON or YAML, and compare them. Download the report as Markdown. The comparison runs entirely in the browser.

### A14 · Amplify Basic & LLM Calculator

Open `/calculator` and enter your expected usage to compare it with Amplify Basic, Lambda, and LLM limits. Initial prices are example values; edit them to match current prices. You can save scenarios in the browser or load actual token usage from the gateway traces.

### A15 · Peru Tech Events Radar

Open `/events` to filter events by city, topic, or date and download calendar files. The page initially reads `apps/portal/public/events.json`. Use the page controls to refresh events or add your own. To update the saved file manually:

```bash
services/py/rag-indexer/.venv/bin/python services/py/events-scraper/scraper.py collect
```

## Personal apps

### A16 · Job Pipeline & Fit Scorer

First save your CV in `/cv` if you want fit scores. Then open `/jobs`, add a job with its description, and track its status and notes. Click **Adaptar CV** to tailor your CV for that job.

### A17 · CV Tailor Studio

Open `/cv` and save your master CV, using separate lines for each achievement. Select a job from A16 and generate a tailored version. The app reorders your existing experience without adding new experience. You can edit, save, and download versions.

### A18 · System Design & AI Coach

Open `/coach`. Choose a job from A16 or general practice, then choose the category and number of questions. Answer each question to get feedback. At the end, you can save the report to A19.

### A19 · Second Brain RAG

Open `/brain` to add personal notes and search them. Notes are stored in db2, separately from the public documents in A05.

### A20 · Daily Brief & Reading Queue

Open `/reading` and add a link to an article. If the page cannot be downloaded, paste its text. The article is summarized and indexed in A19. Mark articles as read or archived, and generate a daily brief.

### A21 · Product-to-Dev Spec Hub

Open `/product-specs`. Import a spec from A10, paste Markdown, or create a project. Edit the brief, track tickets and acceptance criteria, and export the project as Markdown.

### A22 · Monitor de Presión y Hábitos

Open `/health-monitor` to record blood pressure, pulse, weight, and exercise. The page shows charts and averages and exports data as CSV. In the production build, you can install the portal as a web app; new entries recorded offline are synchronized when the connection returns.

### A23 · Meal Planner Bajo en Sodio

Open `/meals`, set the sodium limit, servings, and excluded ingredients, and generate a weekly menu. Swap meals, save the plan, and use the shopping list. Record health data in A22 first if you want the plan to take it into account.

### A24 · Finanzas y Suscripciones

Open `/finances`. Set the exchange rate between PEN and USD and, optionally, a monthly budget. Add subscriptions and expenses manually or import expenses from a CSV file after reviewing the preview.

### A25 · Sandbox de Experimentos

Open `/sandbox`, choose a template or create an agent, select read-only tools, and run it with an input. Review and compare runs. After a successful run, mark the agent as ready or export it as JSON.
