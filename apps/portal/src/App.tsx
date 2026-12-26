import { useEffect, useMemo, useState } from "react";
import { APPS } from "./catalog";
import { ApiError, getJSON, postJSON } from "./api";

type Route = "/" | "/trazas" | "/rag" | "/gateway" | "/brain";

const NAV: { path: Route; label: string }[] = [
  { path: "/", label: "Hub" },
  { path: "/trazas", label: "Trazas" },
  { path: "/rag", label: "RAG" },
  { path: "/gateway", label: "Gateway" },
  { path: "/brain", label: "Second Brain" },
];

function currentRoute(): Route {
  const path = window.location.pathname;
  return NAV.some((item) => item.path === path) ? (path as Route) : "/";
}

export default function App() {
  const [route, setRoute] = useState<Route>(currentRoute);

  useEffect(() => {
    const onPop = () => setRoute(currentRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function go(path: Route) {
    window.history.pushState({}, "", path);
    setRoute(path);
  }

  return (
    <div className="shell">
      <ServiceNotice />
      <header className="top">
        <div>
          <p className="eyebrow">Fase 1 · Amplify Gen 3</p>
          <h1>Ecosistema</h1>
        </div>
        <nav>
          {NAV.map((item) => (
            <button key={item.path} className={route === item.path ? "active" : ""} onClick={() => go(item.path)}>
              {item.label}
            </button>
          ))}
        </nav>
      </header>
      {route === "/" && <Hub onOpen={go} />}
      {route === "/trazas" && <Traces />}
      {route === "/rag" && <Corpus corpus="public" title="RAG Studio" hint="Corpus público en db1. Pega un texto, indéxalo y busca el fragmento más cercano." />}
      {route === "/gateway" && <Gateway />}
      {route === "/brain" && <Corpus corpus="personal" title="Second Brain" hint="Tus notas viven en db2, separadas del corpus público." />}
    </div>
  );
}

function ServiceNotice() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    Promise.all([
      fetch("/api/llm/health").then((res) => res.ok),
      fetch("/api/rag/health").then((res) => res.ok),
    ])
      .then(([llm, rag]) => setOffline(!llm || !rag))
      .catch(() => setOffline(true));
  }, []);
  if (!offline) return null;
  return (
    <p className="notice">
      El catálogo se puede recorrer aquí. Las trazas, el gateway y la búsqueda necesitan llm-gateway, rag-indexer y PostgreSQL en el entorno local.
    </p>
  );
}

function Hub({ onOpen }: { onOpen: (path: Route) => void }) {
  const [filter, setFilter] = useState<"Todas" | "Pública" | "Personal">("Todas");
  const live = APPS.filter((app) => app.status === "fase-1").length;
  const visible = useMemo(
    () => APPS.filter((app) => filter === "Todas" || app.visibility === filter),
    [filter],
  );

  return (
    <main>
      <section className="hero">
        <p>
          Cinco apps de la fase 1 ya funcionan en local: el hub, las trazas, RAG Studio, el panel del gateway y Second Brain.
          Las otras 20 están en el catálogo y se construyen en las fases siguientes.
        </p>
        <div className="stats">
          <div><strong>{APPS.length}</strong><span>apps en el plan</span></div>
          <div><strong>{live}</strong><span>en esta fase</span></div>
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
              <span className={app.status === "fase-1" ? "pill live" : "pill"}>{app.status === "fase-1" ? "Disponible" : app.phase}</span>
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
      {!loading && !error && rows.length === 0 && <p className="muted">Todavía no hay llamadas. Prueba una desde Gateway o RAG.</p>}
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
        <p className="muted">Sin una key de proveedor, el gateway responde en modo local y no envía el texto a un LLM externo.</p>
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
          {docs.map((doc) => <li key={doc.id}>{doc.title} · {doc.chunks} fragmentos</li>)}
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
