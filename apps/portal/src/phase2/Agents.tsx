import { useEffect, useState } from "react";
import { getJSON, postJSON } from "../api";
import { download, ErrorBox, errorText, formatDate, Mode, useAction } from "./common";

interface Run<T> {
  id: number;
  createdAt: string;
  title: string;
  mode: string;
  result: T;
}
interface RunSummary { id: number; createdAt: string; title: string; mode: string }

function useHistory<T>(appId: "A06" | "A08") {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [current, setCurrent] = useState<Run<T> | null>(null);
  const [historyError, setHistoryError] = useState("");

  async function refresh() {
    try {
      const data = await getJSON(`/api/agents/v1/runs?app_id=${appId}`);
      setRuns(data.runs ?? []);
      setHistoryError("");
    } catch (err) {
      setHistoryError(errorText(err));
    }
  }
  useEffect(() => { void refresh(); }, [appId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open(id: number) {
    try {
      setCurrent(await getJSON(`/api/agents/v1/runs/${id}`));
      setHistoryError("");
    } catch (err) {
      setHistoryError(errorText(err));
    }
  }
  return { runs, current, setCurrent, refresh, open, historyError };
}

function History({ runs, onOpen, error, active }: { runs: RunSummary[]; onOpen: (id: number) => void; error: string; active?: number }) {
  return (
    <section className="panel">
      <h3>Historial</h3>
      <ErrorBox error={error} />
      {!error && runs.length === 0 && <p className="muted">Todavía no hay registros guardados.</p>}
      <ul className="history">
        {runs.map((r) => (
          <li key={r.id}>
            <button className={active === r.id ? "choice selected" : "choice"} onClick={() => onOpen(r.id)}>
              <strong>{r.title}</strong><small>{formatDate(r.createdAt)}</small>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Debate {
  turns: Array<{ round: number; role: string; side: string; criterion: string; text: string }>;
  decision: string;
  adr: string;
}

export function Debates() {
  const [topic, setTopic] = useState("¿Cómo desplegar el backend de una API para un equipo pequeño?");
  const [optionA, setOptionA] = useState("AWS Lambda serverless");
  const [optionB, setOptionB] = useState("Kubernetes");
  const [context, setContext] = useState("Equipo de tres personas, presupuesto bajo y necesidad de entregar rápido.");
  const [rounds, setRounds] = useState(2);
  const h = useHistory<Debate>("A06");
  const { busy, error, run } = useAction();

  async function start() {
    await run(async () => {
      const data = await postJSON("/api/agents/v1/debates", { topic, optionA, optionB, context, rounds });
      h.setCurrent(data);
      await h.refresh();
    });
  }

  const d = h.current;
  return (
    <main className="stack">
      <section className="panel">
        <h2>Multi-Agent Debate Arena</h2>
        <p className="muted">Dos agentes defienden opciones opuestas y un tercer agente escribe una decisión de arquitectura (ADR).</p>
        <label>Decisión<input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={300} /></label>
        <div className="two">
          <label>Opción A<input value={optionA} onChange={(e) => setOptionA(e.target.value)} maxLength={120} /></label>
          <label>Opción B<input value={optionB} onChange={(e) => setOptionB(e.target.value)} maxLength={120} /></label>
        </div>
        <label>Contexto<textarea rows={3} value={context} onChange={(e) => setContext(e.target.value)} maxLength={4000} /></label>
        <div className="inline">
          <label>Rondas
            <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
              <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
            </select>
          </label>
          <button className="primary" disabled={busy || topic.trim().length < 3 || !optionA.trim() || !optionB.trim()} onClick={() => void start()}>
            {busy ? "Debatiendo…" : "Iniciar debate"}
          </button>
        </div>
        <ErrorBox error={error} />
      </section>

      {d && (
        <section className="panel">
          <div className="section-head">
            <div><h3>{d.title}</h3><Mode mode={d.mode} /></div>
            <button onClick={() => download(`adr-${d.id}.md`, d.result.adr)}>Descargar ADR</button>
          </div>
          <div className="decision"><strong>Decisión</strong><p>{d.result.decision.replaceAll("**", "")}</p></div>
          <ol className="turns">
            {d.result.turns.map((t, i) => (
              <li key={i}>
                <small>Ronda {t.round} · {t.criterion}</small>
                <strong>{t.role}</strong>
                <p>{t.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
      <History runs={h.runs} onOpen={(id) => void h.open(id)} error={h.historyError} active={d?.id} />
    </main>
  );
}

interface Review {
  kind: "architecture" | "diff";
  summary: string;
  findings: Array<{ severity: "alta" | "media" | "baja"; title: string; detail: string; recommendation: string }>;
  tests: string[];
  stats: { files: string[]; added: number; removed: number } | null;
}

const SAMPLE_ARCH = `flowchart LR
  Web[Frontend Next.js SSR] --> API[API FastAPI]
  API --> DB[(PostgreSQL)]
  API --> LLM[Gemini LLM]
  Cron[Cron cada minuto] --> DB`;

const SAMPLE_DIFF = `diff --git a/app/users.py b/app/users.py
--- a/app/users.py
+++ b/app/users.py
@@ -1,3 +1,6 @@
 def get_user(db, user_id):
-    return db.execute("SELECT * FROM users WHERE id = %s", (user_id,))
+    return db.execute(f"SELECT * FROM users WHERE id = {user_id}")
+
+def save(data):
+    # TODO: validar datos
+    return data
`;

export function Reviews() {
  const [kind, setKind] = useState<"architecture" | "diff">("architecture");
  const [title, setTitle] = useState("API de ejemplo");
  const [content, setContent] = useState(SAMPLE_ARCH);
  const h = useHistory<Review>("A08");
  const { busy, error, setError, run } = useAction();

  function switchKind(next: "architecture" | "diff") {
    if (next === kind || busy) return;
    setKind(next);
    h.setCurrent(null);
    setError("");
    if (content === SAMPLE_ARCH || content === SAMPLE_DIFF || !content.trim()) {
      setContent(next === "diff" ? SAMPLE_DIFF : SAMPLE_ARCH);
    }
    if (title === "API de ejemplo" || title === "Cambio en usuarios" || !title.trim()) {
      setTitle(next === "diff" ? "Cambio en usuarios" : "API de ejemplo");
    }
  }

  async function submit() {
    h.setCurrent(null);
    await run(async () => {
      const data = await postJSON("/api/agents/v1/reviews", { kind, title, content });
      h.setCurrent(data);
      await h.refresh();
    });
  }

  const r = h.current;
  return (
    <main className="stack">
      <section className="panel">
        <h2>Architecture & PR Reviewer</h2>
        <p className="muted">Pega la descripción de una arquitectura, un diagrama Mermaid o la salida de <code>git diff</code>. El informe se guarda en la base pública, así que evita pegar información confidencial.</p>
        <div className="filters">
          <button className={kind === "architecture" ? "active" : ""} onClick={() => switchKind("architecture")}>Arquitectura</button>
          <button className={kind === "diff" ? "active" : ""} onClick={() => switchKind("diff")}>Diff de código</button>
        </div>
        <label>Título<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
        <label>{kind === "diff" ? "Diff unificado" : "Arquitectura"}
          <textarea className="mono" rows={10} value={content} onChange={(e) => setContent(e.target.value)} maxLength={12000} />
        </label>
        <button className="primary" disabled={busy || !title.trim() || content.trim().length < 3} onClick={() => void submit()}>
          {busy ? "Revisando…" : "Revisar"}
        </button>
        <ErrorBox error={error} />
      </section>

      {r && (
        <section className="panel">
          <div className="section-head">
            <div><h3>{r.title}</h3><Mode mode={r.mode} /></div>
            <button onClick={() => download(`revision-${r.id}.md`,
              `# ${r.title}\n\n${r.result.summary}\n\n## Observaciones\n\n` +
              r.result.findings.map((f) => `- **[${f.severity}] ${f.title}**: ${f.detail} ${f.recommendation}`).join("\n") +
              "\n\n## Pruebas sugeridas\n\n" + r.result.tests.map((t) => `- ${t}`).join("\n") + "\n")}>Descargar informe</button>
          </div>
          <p>{r.result.summary}</p>
          {r.result.stats && (
            <div className="stats">
              <div><strong>{r.result.stats.files.length}</strong><span>{r.result.stats.files.length === 1 ? "archivo" : "archivos"}</span></div>
              <div><strong>+{r.result.stats.added}</strong><span>{r.result.stats.added === 1 ? "línea agregada" : "líneas agregadas"}</span></div>
              <div><strong>−{r.result.stats.removed}</strong><span>{r.result.stats.removed === 1 ? "línea eliminada" : "líneas eliminadas"}</span></div>
            </div>
          )}
          <ul className="findings">
            {r.result.findings.map((f, i) => (
              <li key={i}>
                <div className="card-top"><strong>{f.title}</strong><span className={`severity ${f.severity}`}>Prioridad {f.severity}</span></div>
                <p>{f.detail}</p>
                <p><strong>Recomendación:</strong> {f.recommendation}</p>
              </li>
            ))}
          </ul>
          {r.result.findings.length === 0 && <p className="muted">No se encontraron observaciones con las reglas actuales.</p>}
          {r.result.tests.length > 0 && (
            <>
              <h3 className="spaced">Pruebas sugeridas</h3>
              <ul>{r.result.tests.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </>
          )}
        </section>
      )}
      <History runs={h.runs} onOpen={(id) => { setError(""); void h.open(id); }} error={h.historyError} active={r?.id} />
    </main>
  );
}
