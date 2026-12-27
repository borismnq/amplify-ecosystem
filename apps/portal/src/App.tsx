import { useEffect, useMemo, useState } from "react";
import { APPS } from "./catalog";
import { ApiError, getJSON, postJSON } from "./api";
import Mcp from "./phase2/Mcp";
import { Debates, Reviews } from "./phase2/Agents";
import Evals from "./phase2/Evals";
import { CVStudio, Jobs } from "./phase2/Career";
import { ProductSpecs, SqlCopilot, VoiceSpec } from "./phase3/Specs";
import { EventsRadar, WebhookLab } from "./phase3/Community";
import { Coach, Reading } from "./phase3/Learning";

type Route = "/" | "/trazas" | "/rag" | "/gateway" | "/brain" | "/mcp" | "/evals" | "/debates" | "/reviews" | "/mcp-ecosystem" | "/jobs" | "/cv" | "/sql" | "/voice-spec" | "/webhooks" | "/events" | "/coach" | "/reading" | "/product-specs";

const NAV: { path: Route; label: string }[] = [
  { path: "/", label: "Hub" },
  { path: "/trazas", label: "Trazas" },
  { path: "/rag", label: "RAG" },
  { path: "/gateway", label: "Gateway" },
  { path: "/brain", label: "Second Brain" },
  { path: "/mcp", label: "MCP Playground" },
  { path: "/evals", label: "Prompts y evaluaciones" },
  { path: "/debates", label: "Debates" },
  { path: "/reviews", label: "Revisor" },
  { path: "/mcp-ecosystem", label: "Consola MCP" },
  { path: "/jobs", label: "Vacantes" },
  { path: "/cv", label: "CV Tailor" },
  { path: "/sql", label: "SQL y RLS" },
  { path: "/voice-spec", label: "Voice-to-Spec" },
  { path: "/webhooks", label: "Webhooks y rate limits" },
  { path: "/events", label: "Eventos tech Perú" },
  { path: "/coach", label: "Coach de entrevistas" },
  { path: "/reading", label: "Lecturas y resumen diario" },
  { path: "/product-specs", label: "Especificaciones de producto" },
];

function currentRoute(): Route {
  const path = window.location.pathname;
  return NAV.some((item) => item.path === path) ? (path as Route) : "/";
}

export default function App() {
  const [route, setRoute] = useState<Route>(currentRoute);
  const [tailorJob, setTailorJob] = useState<number | null>(null);

  useEffect(() => {
    const onPop = () => setRoute(currentRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const label = NAV.find((item) => item.path === route)?.label;
    document.title = route === "/" ? "Ecosistema Amplify" : `${label} · Ecosistema Amplify`;
    if (!NAV.some((item) => item.path === window.location.pathname)) {
      window.history.replaceState({}, "", "/");
    }
  }, [route]);

  function go(path: Route) {
    window.history.pushState({}, "", path);
    setRoute(path);
    window.scrollTo(0, 0);
  }

  function navigate(path: string) {
    const item = NAV.find((n) => n.path === path);
    if (item) go(item.path);
  }

  return (
    <div className="shell">
      <ServiceNotice />
      <header className="top">
        <div>
          <p className="eyebrow">Fase 3 · Amplify Gen 3</p>
          <h1>Ecosistema</h1>
        </div>
        <nav>
          {NAV.slice(0, 5).map((item) => (
            <button key={item.path} className={route === item.path ? "active" : ""} onClick={() => go(item.path)}>
              {item.label}
            </button>
          ))}
          <select
            aria-label="Más apps"
            className={NAV.slice(5).some((item) => item.path === route) ? "nav-select active" : "nav-select"}
            value={NAV.slice(5).some((item) => item.path === route) ? route : ""}
            onChange={(e) => { if (e.target.value) { setTailorJob(null); go(e.target.value as Route); } }}
          >
            <option value="">Más apps</option>
            <optgroup label="Fase 2">
              {NAV.slice(5, 12).map((item) => <option key={item.path} value={item.path}>{item.label}</option>)}
            </optgroup>
            <optgroup label="Fase 3">
              {NAV.slice(12).map((item) => <option key={item.path} value={item.path}>{item.label}</option>)}
            </optgroup>
          </select>
        </nav>
      </header>
      {route === "/" && <Hub onOpen={go} />}
      {route === "/trazas" && <Traces />}
      {route === "/rag" && <Corpus corpus="public" title="RAG Studio" hint="Corpus público en db1. Pega un texto, indéxalo y busca el fragmento más cercano." />}
      {route === "/gateway" && <Gateway />}
      {route === "/mcp" && <Mcp key="directory" />}
      {route === "/mcp-ecosystem" && <Mcp key="ecosystem" ecosystem />}
      {route === "/evals" && <Evals />}
      {route === "/debates" && <Debates />}
      {route === "/reviews" && <Reviews />}
      {route === "/jobs" && <Jobs onTailor={(id) => { setTailorJob(id); go("/cv"); }} />}
      {route === "/cv" && <CVStudio initialJob={tailorJob} onJobs={() => go("/jobs")} />}
      {route === "/sql" && <SqlCopilot />}
      {route === "/voice-spec" && <VoiceSpec onOpenProduct={() => go("/product-specs")} />}
      {route === "/webhooks" && <WebhookLab />}
      {route === "/events" && <EventsRadar />}
      {route === "/coach" && <Coach onNavigate={navigate} />}
      {route === "/reading" && <Reading onNavigate={navigate} />}
      {route === "/product-specs" && <ProductSpecs />}
      {route === "/brain" && <Corpus corpus="personal" title="Second Brain" hint="Tus notas viven en db2, separadas del corpus público." />}
    </div>
  );
}

function ServiceNotice() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    Promise.all(
      ["llm", "rag", "agents", "evals", "mcp", "webhooks", "events"].map((name) =>
        fetch(`/api/${name}/health`).then((res) => res.ok && (res.headers.get("content-type") ?? "").includes("application/json")),
      ),
    )
      .then((ok) => setOffline(ok.some((v) => !v)))
      .catch(() => setOffline(true));
  }, []);
  if (!offline) return null;
  return (
    <p className="notice">
      El catálogo se puede recorrer aquí. Las demás apps necesitan los servicios del ecosistema y PostgreSQL en el entorno local.
    </p>
  );
}

function Hub({ onOpen }: { onOpen: (path: Route) => void }) {
  const [filter, setFilter] = useState<"Todas" | "Pública" | "Personal">("Todas");
  const live = APPS.filter((app) => app.status !== "planeada").length;
  const visible = useMemo(
    () => APPS.filter((app) => filter === "Todas" || app.visibility === filter),
    [filter],
  );

  return (
    <main>
      <section className="hero">
        <p>
          Hay {live} apps disponibles en local, correspondientes a las fases 1, 2 y 3: búsqueda de documentos, agentes, evaluaciones, herramientas MCP y seguimiento de carrera, entrevistas y lectura.
          Las otras {APPS.length - live} están en el catálogo para las fases siguientes.
        </p>
        <div className="stats">
          <div><strong>{APPS.length}</strong><span>apps en el plan</span></div>
          <div><strong>{live}</strong><span>disponibles</span></div>
          <div><strong>2</strong><span>bases PostgreSQL</span></div>
        </div>
      </section>
      <div className="filters">
        {(["Todas", "Pública", "Personal"] as const).map((item) => (
          <button key={item} className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>{item}</button>
        ))}
      </div>
      <ul className="grid">
        {visible.map((app) => (
          <li key={app.id}>
            <div className="card-top">
              <span>{app.id}</span>
              <span className={app.status !== "planeada" ? "pill live" : "pill"}>{app.status !== "planeada" ? "Disponible" : app.phase}</span>
            </div>
            <h2>{app.name}</h2>
            <p>{app.summary}</p>
            <small>{app.visibility}</small>
            {app.path && app.path !== "/" && (
              <button className="open" onClick={() => onOpen(app.path as Route)}>Abrir</button>
            )}
            {app.path === "/" && <small>Estás en esta página</small>}
          </li>
        ))}
      </ul>
    </main>
  );
}

function Traces() {
  const [rows, setRows] = useState<Array<Record<string, string | number | boolean>>>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await getJSON("/api/llm/v1/traces");
      setRows(data.traces ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "llm-gateway no responde. ¿Está corriendo el entorno local?");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <main>
      <div className="section-head">
        <div>
          <h2>Trazas</h2>
          <p>Cada llamada a llm-gateway queda registrada en db1.</p>
        </div>
        <button onClick={() => void load()}>Actualizar</button>
      </div>
      {loading && <p className="muted">Cargando trazas…</p>}
      {error && <p className="error">{error}</p>}
      {!loading && !error && rows.length === 0 && <p className="muted">Todavía no hay llamadas. Prueba una desde Gateway o inicia un debate.</p>}
      <TraceSummary />
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>App</th><th>Modelo</th><th>Caché</th><th>Latencia</th><th>Prompt</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={String(row.id)}>
                  <td>{String(row.app)}</td>
                  <td>{String(row.model)}</td>
                  <td>{row.cached ? "sí" : "no"}</td>
                  <td>{String(row.latencyMs)} ms</td>
                  <td>{String(row.preview)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

function TraceSummary() {
  const [apps, setApps] = useState<Array<{ app: string; calls: number; cached: number; avgLatencyMs: number; tokens: number }>>([]);
  useEffect(() => {
    getJSON("/api/evals/v1/trace-summary").then((d) => setApps(d.apps ?? [])).catch(() => setApps([]));
  }, []);
  if (apps.length === 0) return null;
  return (
    <details className="panel" style={{ marginBottom: 16 }}>
      <summary>Resumen por app · últimos 30 días</summary>
      <div className="table-wrap">
        <table>
          <thead><tr><th>App</th><th>Llamadas</th><th>Desde caché</th><th>Latencia media</th><th>Tokens</th></tr></thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.app}><td>{a.app}</td><td>{a.calls}</td><td>{a.cached}</td><td>{a.avgLatencyMs} ms</td><td>{a.tokens}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Gateway() {
  const [prompt, setPrompt] = useState("¿Qué límite de Amplify Basic conviene cuidar primero?");
  const [answer, setAnswer] = useState("");
  const [meta, setMeta] = useState("");
  const [stats, setStats] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      setStats(await getJSON("/api/llm/v1/stats"));
    } catch {
      setStats(null);
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function send() {
    setBusy(true);
    setError("");
    try {
      const data = await postJSON("/api/llm/v1/complete", { app: "A12", prompt });
      setAnswer(data.text);
      setMeta(`${data.model} · ${data.cached ? "desde caché" : "sin caché"} · ${data.latencyMs} ms`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo llamar al gateway.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="split">
      <section>
        <h2>LLM Gateway</h2>
        <p className="muted">El gateway envía las solicitudes a Gemini o Groq cuando hay claves configuradas. Sin claves, responde en modo local.</p>
        <label>
          Prompt
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} />
        </label>
        <button disabled={busy || !prompt.trim()} onClick={() => void send()}>{busy ? "Enviando…" : "Enviar"}</button>
        {error && <p className="error">{error}</p>}
        {answer && <blockquote>{answer}<footer>{meta}</footer></blockquote>}
      </section>
      <section>
        <h2>Consumo</h2>
        {!stats && <p className="muted">El gateway no está disponible.</p>}
        {stats && (
          <div className="stats">
            <div><strong>{String(stats.requests)}</strong><span>llamadas</span></div>
            <div><strong>{Math.round(Number(stats.cacheRate) * 100)}%</strong><span>aciertos de caché</span></div>
            <div><strong>{String(stats.model)}</strong><span>modelo actual</span></div>
          </div>
        )}
        {typeof stats?.note === "string" && <p className="muted">{stats.note}</p>}
      </section>
    </main>
  );
}

function Corpus({ corpus, title, hint }: { corpus: "public" | "personal"; title: string; hint: string }) {
  const [docs, setDocs] = useState<Array<{ id: number; title: string; chunks: number }>>([]);
  const [docTitle, setDocTitle] = useState("");
  const [body, setBody] = useState("");
  const [query, setQuery] = useState(corpus === "public" ? "vCPU de Amplify" : "distancia coseno");
  const [results, setResults] = useState<Array<{ id: number; title: string; content: string; score: number }>>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const data = await getJSON(`/api/rag/v1/documents?corpus=${corpus}`);
      setDocs(data.documents ?? []);
      setError("");
    } catch {
      setError("rag-indexer no responde. ¿Está corriendo el entorno local?");
    }
  }

  useEffect(() => { void load(); }, [corpus]);

  async function indexDoc() {
    setBusy(true);
    setError("");
    try {
      await postJSON("/api/rag/v1/documents", { corpus, title: docTitle, body });
      setDocTitle("");
      setBody("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo indexar.");
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    setBusy(true);
    setError("");
    try {
      const data = await postJSON("/api/rag/v1/search", { corpus, query });
      setResults((data.results ?? []).filter((item: { score: number }) => item.score > 0.05));
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo buscar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="split">
      <section>
        <h2>{title}</h2>
        <p className="muted">{hint}</p>
        <label>Título<input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} /></label>
        <label>Texto<textarea value={body} onChange={(e) => setBody(e.target.value)} rows={6} /></label>
        <button disabled={busy || !docTitle.trim() || !body.trim()} onClick={() => void indexDoc()}>Indexar</button>
        <h3>Documentos</h3>
        {docs.length === 0 && !error && <p className="muted">No hay documentos todavía.</p>}
        <ul className="plain">
          {docs.map((doc) => <li key={doc.id}>{doc.title} · {doc.chunks} {doc.chunks === 1 ? "fragmento" : "fragmentos"}</li>)}
        </ul>
      </section>
      <section>
        <h3>Búsqueda</h3>
        <label>Pregunta<input value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <button disabled={busy || !query.trim()} onClick={() => void search()}>Buscar</button>
        {error && <p className="error">{error}</p>}
        {results.length === 0 && <p className="muted">Sin resultados relevantes. Prueba con otras palabras o indexa un documento nuevo.</p>}
        <ul className="results">
          {results.map((item, index) => (
            <li key={`${item.id}-${index}`}>
              <strong>{item.title}</strong>
              <span>{item.score}</span>
              <p>{item.content}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
