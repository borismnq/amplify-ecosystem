# Getting started

The easiest way to run the project is to start everything with one command: `npm run dev`. All 25 apps are pages of a single portal, so there is no separate installation for each app.

- [Guide to each app](apps.md): what each app does, how to use it, and what it depends on.
- [Services and individual startup](services.md): how to start only some services, optional settings, and troubleshooting.

## 1. Run all 25 apps

Requirements:

- Node.js 22 and npm
- Go 1.22 or later
- Python 3.12 with `venv` and pip
- PostgreSQL with the `vector` extension (pgvector), plus the `psql` command-line client
- Bash (Linux, macOS, or WSL on Windows)

No AWS account or AI API key is needed for local use.

### Step 1: Get the code

```bash
git clone https://github.com/borismnq/amplify-ecosystem.git
cd amplify-ecosystem
npm ci
```

### Step 2: Create the databases (first time only)

The project uses two databases: `db1` for public apps and `db2` for personal apps.

**With Docker** (includes PostgreSQL and pgvector):

```bash
docker run -d --name amplify-postgres \
  -e POSTGRES_PASSWORD=postgres \
  -p 127.0.0.1:5432:5432 \
  -v amplify-postgres-data:/var/lib/postgresql/data \
  pgvector/pgvector:pg16
```

The host still needs `psql`. On Ubuntu or Debian, install it with `sudo apt install postgresql-client`. On macOS, install PostgreSQL or `libpq` with Homebrew.

Wait a few seconds for the container to start, then create the databases:

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -U postgres -d postgres \
  -c 'CREATE DATABASE db1;' -c 'CREATE DATABASE db2;'
```

**With an existing PostgreSQL installation:** install pgvector for your PostgreSQL version, create the same two databases, and use a `postgres` user with password `postgres`. If your user or password is different, export `PGUSER` and `PGPASSWORD` before starting the project. The SQL validation in SQL & RLS Copilot (A07) creates temporary schemas and roles, so that user needs permission to create them.

### Step 3: Start

```bash
npm run dev
```

This command creates or updates the database tables, creates the Python virtual environment on the first run, builds the Go services, and starts all seven services and the portal.

Open **http://127.0.0.1:4310**. Each app has its own path, for example `http://127.0.0.1:4310/jobs`. You can also use the **Más apps** menu at the top of the portal.

Press `Ctrl+C` in the terminal to stop everything. Data remains in PostgreSQL.

### Next time

```bash
docker start amplify-postgres   # only if you use Docker and the container is stopped
npm run dev
```

## 2. Run only the browser-based apps

If you only want to try the apps that work without a backend, you need just Node.js:

```bash
npm ci
npm run dev -w apps/portal -- --host 127.0.0.1 --port 4310
```

| App | Path | What works without backend services |
| --- | --- | --- |
| A01 Hub del Ecosistema | `/` | Browse and filter the catalog |
| A13 OpenAPI & JSON Contract Diff | `/contracts` | Everything |
| A14 Amplify Basic & LLM Calculator | `/calculator` | Everything except loading actual usage |
| A15 Peru Tech Events Radar | `/events` | View, filter, and export the saved events; refreshing and adding events need the backend |

The portal shows a notice that some services are offline. You can ignore it when using these apps.

## 3. Which apps depend on other apps

No app requires another app's server process to be a separate installation. Some apps, however, use data created in other apps.

| Start with | Then use | Why |
| --- | --- | --- |
| A17 CV Tailor Studio | A16 Job Pipeline & Fit Scorer → A17 | Save your master CV in A17, add jobs in A16 to see the fit score, then tailor the CV for a job in A17. |
| A16 Job Pipeline & Fit Scorer | A18 System Design & AI Coach | Optional: the coach focuses on skills missing for a selected job. You can also practice without a job. |
| A10 Voice-to-Spec Builder | A21 Product-to-Dev Spec Hub | Optional: send a generated spec to A21. A21 also accepts pasted Markdown or a new project. |
| A20 Daily Brief & Reading Queue | A19 Second Brain RAG | Articles added in A20 are automatically indexed in A19. A19 also accepts notes directly. |
| A22 Monitor de Presión y Hábitos | A23 Meal Planner Bajo en Sodio | Optional: meal plans take recent health records into account. A23 also generates plans without them. |
| Any app that calls an LLM | A02 Agent Trace Viewer, A12 LLM Gateway Dashboard | These show the calls recorded by `llm-gateway`. |
| Several apps | A03, A09, A25 | The MCP apps and the sandbox read or use data from other apps through shared services. |

```mermaid
flowchart LR
  A17["A17 CV Tailor Studio"] <-->|CV and jobs| A16["A16 Job Pipeline"]
  A16 -->|skill gaps| A18["A18 Interview Coach"]
  A18 -.->|saved report| A19["A19 Second Brain"]
  A20["A20 Reading Queue"] -->|indexed articles| A19
  A10["A10 Voice-to-Spec"] -->|spec and tickets| A21["A21 Product-to-Dev Spec Hub"]
  A22["A22 Health Monitor"] -->|health history| A23["A23 Meal Planner"]
  LLM["llm-gateway"] -->|traces| A02["A02 Traces and A12 Gateway"]
```

## 4. Suggested first run

1. Open `/contracts` or `/calculator` to see apps that run entirely in the browser.
2. Open `/gateway` and send a prompt twice. The second response should come from the cache. Then open `/trazas` to see both calls.
3. Open `/cv` and save a CV, then add a job in `/jobs`.
4. Open `/debates` and start a debate with the prefilled example.

## 5. Run the production build

The production build also enables offline support for the health monitor.

```bash
npm run build
npm run preview -w apps/portal -- --host 127.0.0.1 --port 4324
```

The preview server forwards API requests to the same backend services, so keep those services running.

## Before publishing

The local project is not ready to be exposed publicly as it is. The personal apps have no sign-in, and `npm run dev` enables personal MCP access without a token. Publishing to AWS requires adding authentication to the personal apps and adapting the backend services to Lambda. The Publish button in Grok Build publishes to Grok Build hosting, which serves the frontend without these backend services.
