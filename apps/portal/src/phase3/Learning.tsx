import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { download, ErrorBox, errorText, formatDate, Mode, useAction } from "../phase2/common";
import "./learning.css";

interface Props {
  onNavigate?: (path: string) => void;
}

function Nav({ path, onNavigate, children }: Props & { path: string; children: ReactNode }) {
  return (
    <a
      href={path}
      onClick={(e) => {
        if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          onNavigate(path);
        }
      }}
    >
      {children}
    </a>
  );
}

type Category = "system" | "coding" | "ai" | "mixed";
const CATEGORIES: Record<Category, string> = {
  system: "System Design",
  coding: "Python/Go",
  ai: "Agentes de IA",
  mixed: "Mixto",
};

interface CoachJob {
  id: number;
  title: string;
  company: string;
  status: string;
  gaps: string[];
  matched: string[];
}
interface Feedback {
  score: number;
  summary: string;
  rubric: { criterion: string; score: number; max: number }[];
  strengths: string[];
  missing: string[];
  reference: string;
  mode: string;
}
interface Question {
  index: number;
  category: Category;
  question: string;
  focus: string | null;
  tags: string[];
  hints: string[];
  hintsLeft: number;
  answer: string | null;
  draft: string;
  feedback: Feedback | null;
}
interface Report {
  score: number;
  summary: string;
  answered: number;
  total: number;
  hints: number;
  categories: { category: Category; score: number; count: number }[];
  strengths: string[];
  improvements: string[];
  reviewTopics: string[];
  mode: string;
}
interface Session {
  id: number;
  createdAt: string;
  updatedAt: string;
  job: CoachJob | null;
  category: Category;
  gaps: string[];
  status: "active" | "finished";
  currentIndex: number;
  total: number;
  questions: Question[];
  report: Report | null;
  noteId: number | null;
  mode: string;
}
interface HistoryItem {
  id: number;
  createdAt: string;
  updatedAt: string;
  job: CoachJob | null;
  category: Category;
  status: "active" | "finished";
  total: number;
  answered: number;
  score: number | null;
  noteId: number | null;
}

const COACH = "/api/agents/v1/coach";
const READING = "/api/rag/v1/reading";

function FeedbackView({ feedback }: { feedback: Feedback }) {
  return (
    <div className="spaced">
      <div className="section-head">
        <h3>Comentarios · {feedback.score}/100</h3>
        <Mode mode={feedback.mode} />
      </div>
      <p>{feedback.summary}</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Criterio</th><th>Puntuación</th></tr></thead>
          <tbody>
            {feedback.rubric.map((r, i) => (
              <tr key={i}><td>{r.criterion}</td><td>{r.score}/{r.max}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {feedback.mode === "local" && (
        <p><small>La evaluación local detecta conceptos mencionados en tu respuesta. Compara también tu razonamiento con la respuesta de referencia.</small></p>
      )}
      <div className="two">
        <div>
          <h4>Fortalezas</h4>
          {feedback.strengths.length ? <ul className="plain">{feedback.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">No se identificaron fortalezas concretas en esta respuesta.</p>}
        </div>
        <div>
          <h4>Puntos por completar</h4>
          {feedback.missing.length ? <ul className="plain">{feedback.missing.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">Cubres todos los criterios de la rúbrica.</p>}
        </div>
      </div>
      <h4>Respuesta de referencia</h4>
      <p className="prewrap decision">{feedback.reference}</p>
    </div>
  );
}

interface DraftHandle {
  flush: () => Promise<void>;
  cancel: () => void;
  restore: () => void;
}

function AnswerBox({
  sessionId, question, busy, onSubmit, onHint, draftRef,
}: {
  sessionId: number;
  question: Question;
  busy: boolean;
  onSubmit: (answer: string) => void;
  onHint: () => void;
  draftRef: RefObject<DraftHandle | null>;
}) {
  const [text, setText] = useState(question.draft);
  const [status, setStatus] = useState("");
  const latest = useRef(question.draft);
  const saved = useRef(question.draft);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const cancelled = useRef(false);

  function flush(): Promise<void> {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const task = chain.current.then(async () => {
      if (cancelled.current || latest.current === saved.current) return;
      const value = latest.current;
      setStatus("Guardando borrador…");
      try {
        await sendJSON("PUT", `${COACH}/sessions/${sessionId}/draft`, { index: question.index, draft: value });
        saved.current = value;
        setStatus("Borrador guardado");
      } catch {
        setStatus("No se pudo guardar el borrador. Conserva esta página abierta o vuelve a intentarlo.");
      }
    });
    chain.current = task;
    return task;
  }

  useEffect(() => {
    draftRef.current = {
      flush,
      cancel: () => {
        cancelled.current = true;
        if (timer.current) clearTimeout(timer.current);
      },
      restore: () => {
        cancelled.current = false;
        void flush();
      },
    };
    return () => {
      void flush();
      draftRef.current = null;
    };
    // El componente se monta una vez por pregunta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      {question.hints.length > 0 && (
        <div className="decision">
          <strong>Pistas</strong>
          <ol className="plain">{question.hints.map((h, i) => <li key={i}>{h}</li>)}</ol>
        </div>
      )}
      <label>
        Tu respuesta
        <textarea
          rows={9}
          maxLength={8000}
          value={text}
          disabled={busy}
          placeholder="Explica tu propuesta, justifica tus decisiones y menciona alternativas o riesgos."
          onChange={(e) => {
            setText(e.target.value);
            latest.current = e.target.value;
            setStatus("Cambios sin guardar");
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => void flush(), 800);
          }}
        />
      </label>
      <div className="actions">
        <button className="primary" disabled={busy || !text.trim()} onClick={() => onSubmit(text)}>
          {busy ? "Procesando…" : "Enviar respuesta"}
        </button>
        <button disabled={busy || question.hintsLeft === 0} onClick={onHint}>
          {question.hintsLeft === 0 ? "Sin más pistas" : `Ver pista (${question.hintsLeft} disponibles)`}
        </button>
        <small aria-live="polite">{status}</small>
      </div>
    </div>
  );
}

function reportText(s: Session): string {
  const r = s.report;
  if (!r) return "";
  const lines = [
    `# Informe de entrevista: ${CATEGORIES[s.category]}`,
    "",
    s.job ? `Vacante: ${s.job.title} en ${s.job.company}` : "Práctica general",
    `Puntuación: ${r.score}/100`,
    `Preguntas respondidas: ${r.answered} de ${r.total}`,
    "",
    r.summary,
    "",
  ];
  if (r.reviewTopics.length) lines.push(`Temas para repasar: ${r.reviewTopics.join(", ")}`, "");
  for (const q of s.questions) {
    if (!q.feedback) continue;
    lines.push(
      `## Pregunta ${q.index + 1}`, "", q.question, "",
      `Puntuación: ${q.feedback.score}/100`, "",
      "### Mi respuesta", "", q.answer ?? "", "",
      "### Comentarios", "", q.feedback.summary, "",
      "### Respuesta de referencia", "", q.feedback.reference, "",
    );
  }
  return lines.join("\n");
}

export function Coach({ onNavigate }: Props = {}) {
  const [jobs, setJobs] = useState<CoachJob[]>([]);
  const [hasCV, setHasCV] = useState(true);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [jobId, setJobId] = useState("");
  const [category, setCategory] = useState<Category>("system");
  const [count, setCount] = useState(3);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const { busy, error, setError, run } = useAction();
  const draft = useRef<DraftHandle | null>(null);
  const activeRef = useRef<HTMLElement | null>(null);

  async function load() {
    try {
      const [j, h] = await Promise.all([getJSON(`${COACH}/jobs`), getJSON(`${COACH}/sessions`)]);
      setJobs(j.jobs ?? []);
      setHasCV(j.hasCV);
      setHistory(h.sessions ?? []);
      setLoadError("");
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function refreshHistory() {
    const h = await getJSON(`${COACH}/sessions`);
    setHistory(h.sessions ?? []);
  }

  function show(s: Session | null, scroll = false) {
    setSession(s);
    if (scroll && s) {
      requestAnimationFrame(() => activeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  async function start() {
    await run(async () => {
      await draft.current?.flush();
      const s: Session = await postJSON(`${COACH}/sessions`, {
        jobId: jobId ? Number(jobId) : null,
        category,
        count,
      });
      show(s, true);
      await refreshHistory();
    });
  }

  async function open(id: number) {
    if (session?.id === id) {
      show(session, true);
      return;
    }
    await run(async () => {
      await draft.current?.flush();
      const s: Session = await getJSON(`${COACH}/sessions/${id}`);
      show(s, true);
    });
  }

  async function act(path: string, body?: unknown) {
    if (!session) return;
    await run(async () => {
      if (path === "answer") {
        await draft.current?.flush();
        draft.current?.cancel();
      } else {
        await draft.current?.flush();
      }
      try {
        const s: Session = await postJSON(`${COACH}/sessions/${session.id}/${path}`, body ?? {});
        show(s);
        await refreshHistory();
      } catch (err) {
        // Recuperar el estado persistido si otra operación cambió la sesión.
        if (path === "answer") {
          try {
            const current: Session = await getJSON(`${COACH}/sessions/${session.id}`);
            if (current.questions[session.currentIndex]?.feedback || current.status === "finished") {
              show(current);
            }
          } catch {
            // Conservar el error original.
          }
          draft.current?.restore();
        }
        throw err;
      }
    });
  }

  async function remove(id: number) {
    if (!window.confirm("¿Eliminar esta sesión de práctica? Los informes que ya guardaste en Second Brain se conservarán.")) return;
    await run(async () => {
      if (session?.id === id) draft.current?.cancel();
      await sendJSON("DELETE", `${COACH}/sessions/${id}`);
      if (session?.id === id) show(null);
      await refreshHistory();
    });
  }

  async function close() {
    await draft.current?.flush();
    setError("");
    show(null);
    void refreshHistory().catch((err) => setError(errorText(err)));
  }

  const selectedJob = jobs.find((j) => String(j.id) === jobId);
  const current = session?.questions[session.currentIndex];
  const answered = session?.questions.filter((q) => q.feedback).length ?? 0;

  return (
    <main className="stack learning">
      <section className="panel">
        <div className="section-head">
          <div>
            <h2>System Design & AI Coach</h2>
            <p className="muted">Practica entrevistas técnicas con preguntas centradas en las habilidades que te faltan para cada vacante. Tus sesiones se guardan en la base personal.</p>
          </div>
          <div className="actions">
            <Nav path="/jobs" onNavigate={onNavigate}>Ver vacantes</Nav>
            <Nav path="/cv" onNavigate={onNavigate}>Ver CV</Nav>
          </div>
        </div>
        {loading && <p className="muted">Cargando vacantes y sesiones…</p>}
        <ErrorBox error={loadError} />
        {loadError && <button onClick={() => { setLoading(true); void load(); }}>Reintentar carga</button>}
        <div className="two">
          <label>
            Vacante
            <select value={jobId} onChange={(e) => setJobId(e.target.value)} disabled={busy || loading}>
              <option value="">Práctica general</option>
              {jobs.map((j) => <option key={j.id} value={j.id}>{j.title} · {j.company}</option>)}
            </select>
          </label>
          <label>
            Categoría
            <select value={category} onChange={(e) => setCategory(e.target.value as Category)} disabled={busy}>
              {Object.entries(CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <label>
          Número de preguntas
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} disabled={busy}>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {!loading && !loadError && !hasCV && (
          <p className="notice">Todavía no guardaste tu CV maestro. Sin él, todas las habilidades de la vacante aparecen como brechas. <Nav path="/cv" onNavigate={onNavigate}>Agregar CV</Nav></p>
        )}
        {!loading && !loadError && jobs.length === 0 && (
          <p className="muted">Aún no hay vacantes registradas. Puedes practicar de forma general o <Nav path="/jobs" onNavigate={onNavigate}>agregar una vacante</Nav>.</p>
        )}
        {selectedJob && (
          <div>
            <h3>Brechas detectadas</h3>
            {selectedJob.gaps.length > 0 ? (
              <>
                <div className="tags">{selectedJob.gaps.map((g) => <span className="pill" key={g}>{g}</span>)}</div>
                <small>Las preguntas darán prioridad a estas habilidades.</small>
              </>
            ) : <p className="muted">No se detectaron brechas para esta vacante. La práctica se centrará en sus habilidades y en preguntas generales.</p>}
          </div>
        )}
        <div className="actions spaced">
          <button className="primary" disabled={busy || loading || !!loadError} onClick={() => void start()}>
            {busy && !session ? "Procesando…" : "Comenzar entrevista"}
          </button>
        </div>
      </section>

      <ErrorBox error={error} />

      {session && (
        <section className="panel" ref={activeRef}>
          <div className="section-head">
            <div>
              <h3>{session.status === "finished" ? "Informe final" : "Entrevista en curso"} · {CATEGORIES[session.category]}</h3>
              <p className="muted">{session.job ? `${session.job.title} · ${session.job.company}` : "Práctica general"} · {formatDate(session.createdAt)}</p>
            </div>
            <button disabled={busy} onClick={() => void close()}>Cerrar sesión</button>
          </div>
          {session.gaps.length > 0 && (
            <div className="tags">{session.gaps.map((g) => <span className="pill" key={g}>Brecha: {g}</span>)}</div>
          )}

          {session.status === "active" && current && (
            <>
              <p><strong>Pregunta {session.currentIndex + 1} de {session.total}</strong> · {CATEGORIES[current.category]}{current.focus ? ` · Enfoque: ${current.focus}` : ""}</p>
              <progress value={answered} max={session.total} aria-label="Progreso de la entrevista" />
              <p className="learning-question">{current.question}</p>
              {!current.feedback ? (
                <AnswerBox
                  key={`${session.id}-${current.index}`}
                  sessionId={session.id}
                  question={current}
                  busy={busy}
                  draftRef={draft}
                  onSubmit={(answer) => void act("answer", { index: current.index, answer })}
                  onHint={() => void act("hint", { index: current.index })}
                />
              ) : (
                <>
                  <h4>Tu respuesta</h4>
                  <p className="prewrap">{current.answer}</p>
                  <FeedbackView feedback={current.feedback} />
                  <div className="actions spaced">
                    <button className="primary" disabled={busy} onClick={() => void act("next", { index: current.index })}>
                      {session.currentIndex + 1 < session.total ? "Siguiente pregunta" : "Ver informe final"}
                    </button>
                  </div>
                </>
              )}
              {answered > 0 && (
                <details>
                  <summary>Respuestas anteriores y finalización</summary>
                  <ul className="learning-list">
                    {session.questions.filter((q) => q.feedback).map((q) => (
                      <li key={q.index}>
                        <strong>Pregunta {q.index + 1} · {q.feedback!.score}/100</strong>
                        <p>{q.question}</p>
                      </li>
                    ))}
                  </ul>
                  <button disabled={busy} onClick={() => {
                    if (window.confirm("¿Finalizar ahora la entrevista con las respuestas enviadas?")) void act("finish");
                  }}>Finalizar entrevista anticipadamente</button>
                </details>
              )}
            </>
          )}

          {session.status === "finished" && session.report && (
            <>
              <div className="inline">
                <p className="learning-score">{session.report.score}/100</p>
                <Mode mode={session.report.mode} />
              </div>
              <p>{session.report.summary}</p>
              <div className="stats">
                <div><strong>{session.report.answered}/{session.report.total}</strong><span>preguntas respondidas</span></div>
                <div><strong>{session.report.hints}</strong><span>pistas utilizadas</span></div>
                <div><strong>{session.report.reviewTopics.length}</strong><span>temas para repasar</span></div>
              </div>
              <h4>Resultado por categoría</h4>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Categoría</th><th>Preguntas</th><th>Puntuación</th></tr></thead>
                  <tbody>
                    {session.report.categories.map((c) => (
                      <tr key={c.category}><td>{CATEGORIES[c.category]}</td><td>{c.count}</td><td>{c.score}/100</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {session.report.reviewTopics.length > 0 && (
                <>
                  <h4>Temas para repasar</h4>
                  <div className="tags">{session.report.reviewTopics.map((t) => <span className="pill" key={t}>{t}</span>)}</div>
                </>
              )}
              <div className="two">
                <div>
                  <h4>Fortalezas</h4>
                  {session.report.strengths.length ? <ul className="plain">{session.report.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">Aún no se identificaron fortalezas concretas.</p>}
                </div>
                <div>
                  <h4>Próximos pasos</h4>
                  {session.report.improvements.length ? <ul className="plain">{session.report.improvements.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">Continúa practicando con otras preguntas.</p>}
                </div>
              </div>
              <div className="actions spaced">
                {session.noteId ? (
                  <span className="inline"><span className="pass">Informe guardado en Second Brain.</span> <Nav path="/brain" onNavigate={onNavigate}>Abrir Second Brain</Nav></span>
                ) : (
                  <button className="primary" disabled={busy} onClick={() => void act("save")}>{busy ? "Guardando…" : "Guardar informe en Second Brain"}</button>
                )}
                <button onClick={() => download(`entrevista-${session.id}.md`, reportText(session))}>Descargar Markdown</button>
              </div>
              <h4 className="spaced">Detalle de las respuestas</h4>
              {session.questions.filter((q) => q.feedback).map((q) => (
                <details key={q.index}>
                  <summary>Pregunta {q.index + 1} · {q.feedback!.score}/100 · {q.question}</summary>
                  <h4>Tu respuesta</h4>
                  <p className="prewrap">{q.answer}</p>
                  <FeedbackView feedback={q.feedback!} />
                </details>
              ))}
            </>
          )}
        </section>
      )}

      <section className="panel">
        <h3>Historial de entrevistas</h3>
        {loading && <p className="muted">Cargando historial…</p>}
        {!loading && !loadError && history.length === 0 && <p className="muted">Todavía no hiciste ninguna entrevista de práctica. Comienza una para ver aquí tu progreso.</p>}
        <ul className="learning-list">
          {history.map((h) => (
            <li key={h.id} className="learning-item">
              <div>
                <strong>{CATEGORIES[h.category]} · {h.job ? `${h.job.title} en ${h.job.company}` : "Práctica general"}</strong>
                <p><small>{formatDate(h.updatedAt)} · {h.answered}/{h.total} respuestas · {h.status === "finished" ? `Finalizada · ${h.score}/100` : "Sin terminar"}</small></p>
              </div>
              <div className="actions">
                <button disabled={busy} onClick={() => void open(h.id)}>{h.status === "active" ? "Continuar" : "Ver informe"}</button>
                <button disabled={busy} onClick={() => void remove(h.id)}>Eliminar</button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

type ReadStatus = "unread" | "read" | "archived";
type Filter = "all" | ReadStatus;
const READ_LABELS: Record<ReadStatus, string> = {
  unread: "Sin leer",
  read: "Leído",
  archived: "Archivado",
};

interface Article {
  id: number;
  createdAt: string;
  updatedAt: string;
  url: string;
  finalUrl: string;
  title: string;
  summary: string;
  topics: string[];
  mode: string;
  source: "web" | "manual";
  status: ReadStatus;
  indexStatus: "pending" | "indexed" | "failed" | "removed";
  indexError: string;
  noteId: number | null;
  length: number;
  content?: string;
}
interface BriefArticle {
  id: number;
  title: string;
  url: string;
  summary: string;
  status: ReadStatus;
  topics: string[];
}
interface Brief {
  id: number;
  createdAt: string;
  day: string;
  mode: string;
  summary: string;
  recent: BriefArticle[];
  unread: BriefArticle[];
  jobs: { id: number; title: string; company: string; status: string; notes: string; gaps: string[]; action: string }[];
  topics: string[];
  priorities: string[];
  context: string;
  includePersonal: boolean;
  personal: string[];
  counts: { recent: number; unread: number; jobs: number };
}

function briefText(b: Brief): string {
  const lines = [`# Resumen diario · ${b.day}`, "", b.summary, ""];
  if (b.priorities.length) lines.push("## Prioridades", "", ...b.priorities.map((p) => `- ${p}`), "");
  lines.push("## Lecturas recientes", "");
  lines.push(...(b.recent.length ? b.recent.map((a) => `- ${a.title}: ${a.summary}${a.url ? ` (${a.url})` : ""}`) : ["Sin lecturas recientes."]), "");
  lines.push("## Lecturas pendientes", "");
  lines.push(...(b.unread.length ? b.unread.map((a) => `- ${a.title}: ${a.summary}${a.url ? ` (${a.url})` : ""}`) : ["Sin lecturas pendientes."]), "");
  lines.push("## Vacantes pendientes", "");
  lines.push(...(b.jobs.length ? b.jobs.map((j) => `- ${j.title} en ${j.company} (${j.status}). ${j.action}.`) : ["Sin vacantes pendientes."]), "");
  if (b.context || b.personal.length) {
    lines.push("## Contexto personal", "");
    if (b.context) lines.push(b.context, "");
    lines.push(...b.personal.map((p) => `- ${p}`));
  }
  return lines.join("\n");
}

function IndexLabel({ article }: { article: Article }) {
  switch (article.indexStatus) {
    case "indexed": return <span className="pill live">En Second Brain</span>;
    case "failed": return <span className="pill severity alta">Error de indexación</span>;
    case "removed": return <span className="pill">Nota eliminada de Second Brain</span>;
    default: return <span className="pill">Indexación pendiente</span>;
  }
}

export function Reading({ onNavigate }: Props = {}) {
  const [articles, setArticles] = useState<Article[]>([]);
  const [counts, setCounts] = useState<Record<Filter, number>>({ all: 0, unread: 0, read: 0, archived: 0 });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<Article | null>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [manual, setManual] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteNote, setDeleteNote] = useState(false);
  const [briefs, setBriefs] = useState<Brief[]>([]);
  const [briefId, setBriefId] = useState<number | null>(null);
  const [context, setContext] = useState("");
  const [includePersonal, setIncludePersonal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [briefError, setBriefError] = useState("");
  const [briefLoading, setBriefLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const { busy, error, setError, run } = useAction();
  const requestId = useRef(0);
  const detailRef = useRef<HTMLElement | null>(null);

  async function load(f: Filter = filter, q: string = search) {
    const id = ++requestId.current;
    try {
      const params = new URLSearchParams({ status: f });
      if (q.trim()) params.set("q", q.trim());
      const data = await getJSON(`${READING}/articles?${params.toString()}`);
      if (id !== requestId.current) return;
      setArticles(data.articles ?? []);
      setCounts(data.counts);
      setLoadError("");
    } catch (err) {
      if (id === requestId.current) setLoadError(errorText(err));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  async function loadBriefs() {
    try {
      const data = await getJSON(`${READING}/briefs`);
      const list: Brief[] = data.briefs ?? [];
      setBriefs(list);
      setBriefId((prev) => prev !== null && list.some((b) => b.id === prev) ? prev : list[0]?.id ?? null);
      setBriefError("");
    } catch (err) {
      setBriefError(errorText(err));
    } finally {
      setBriefLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    const timer = setTimeout(() => void load(filter, search), search ? 250 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, search]);

  useEffect(() => { void loadBriefs(); }, []);

  function showDetail(a: Article | null, scroll = false) {
    setDetail(a);
    setDeleting(false);
    setDeleteNote(false);
    if (a && scroll) requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  async function add() {
    setNotice("");
    setFetchError("");
    await run(async () => {
      try {
        const body = manual
          ? { url: url.trim(), title: title.trim(), content }
          : { url: url.trim(), title: title.trim() };
        const a: Article = await postJSON(`${READING}/articles`, body);
        setUrl("");
        setTitle("");
        setContent("");
        setManual(false);
        showDetail(a, true);
        setNotice(a.indexStatus === "indexed"
          ? "Artículo guardado e indexado en Second Brain."
          : "Artículo guardado, pero no se pudo indexar en Second Brain. Puedes reintentar la indexación.");
        await load();
      } catch (err) {
        if (!manual) {
          const message = errorText(err);
          if (!message.startsWith("Este artículo ya está")) {
            setManual(true);
            if (message.startsWith("No se permiten enlaces")) setUrl("");
            setFetchError(`${message} Puedes pegar el contenido manualmente o corregir el enlace e intentarlo de nuevo.`);
            return;
          }
        }
        throw err;
      }
    });
  }

  async function open(id: number) {
    setNotice("");
    await run(async () => {
      const a: Article = await getJSON(`${READING}/articles/${id}`);
      showDetail(a, true);
    });
  }

  async function change(id: number, status: ReadStatus) {
    await run(async () => {
      const a: Article = await sendJSON("PATCH", `${READING}/articles/${id}`, { status });
      if (detail?.id === id) setDetail(a);
      await load();
    });
  }

  async function reindex(id: number) {
    await run(async () => {
      const a: Article = await postJSON(`${READING}/articles/${id}/index`, {});
      if (detail?.id === id) setDetail(a);
      setNotice(a.indexStatus === "indexed" ? "Artículo indexado en Second Brain." : "La indexación volvió a fallar. El artículo sigue guardado.");
      await load();
    });
  }

  async function remove() {
    if (!detail) return;
    await run(async () => {
      await sendJSON("DELETE", `${READING}/articles/${detail.id}?deleteNote=${deleteNote ? "true" : "false"}`);
      showDetail(null);
      setNotice(deleteNote ? "Artículo eliminado junto con su nota de Second Brain." : "Artículo eliminado de la cola de lectura.");
      await load();
    });
  }

  async function generateBrief() {
    await run(async () => {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Lima";
      const b: Brief = await postJSON(`${READING}/briefs`, { context, includePersonal, timezone: zone });
      setBriefs((prev) => [b, ...prev.filter((x) => x.id !== b.id)].slice(0, 30));
      setBriefId(b.id);
      setBriefError("");
    });
  }

  async function removeBrief(id: number) {
    if (!window.confirm("¿Eliminar este resumen diario?")) return;
    await run(async () => {
      await sendJSON("DELETE", `${READING}/briefs/${id}`);
      setBriefId(null);
      await loadBriefs();
    });
  }

  const brief = briefs.find((b) => b.id === briefId) ?? null;
  const canAdd = manual ? content.trim().length >= 40 : url.trim().length > 0;

  function briefReadings(items: BriefArticle[], empty: string) {
    if (!items.length) return <p className="muted">{empty}</p>;
    return (
      <ul className="learning-list">
        {items.map((a) => (
          <li key={a.id}>
            <strong>{a.title}</strong>
            <p>{a.summary}</p>
            {a.url && <a href={a.url} target="_blank" rel="noopener noreferrer">Abrir fuente original</a>}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <main className="stack learning">
      <section className="panel">
        <div className="section-head">
          <div>
            <h2>Daily Brief & Reading Queue</h2>
            <p className="muted">Guarda artículos para leer después. Cada artículo se resume y se indexa automáticamente en tu Second Brain personal.</p>
          </div>
          <div className="actions">
            <Nav path="/brain" onNavigate={onNavigate}>Abrir Second Brain</Nav>
            <Nav path="/jobs" onNavigate={onNavigate}>Ver vacantes</Nav>
          </div>
        </div>
        <div className="stats">
          <div><strong>{counts.unread}</strong><span>sin leer</span></div>
          <div><strong>{counts.read}</strong><span>leídos</span></div>
          <div><strong>{counts.archived}</strong><span>archivados</span></div>
        </div>
      </section>

      <div className="two">
        <section className="panel">
          <h3>Agregar lectura</h3>
          <div className="filters">
            <button className={!manual ? "active" : ""} disabled={busy} onClick={() => {
              if (manual && !fetchError) {
                setUrl("");
                setTitle("");
                setContent("");
              }
              setManual(false);
              setFetchError("");
              setError("");
            }}>Desde un enlace</button>
            <button className={manual ? "active" : ""} disabled={busy} onClick={() => { setManual(true); setError(""); }}>Pegar contenido</button>
          </div>
          {fetchError && <p className="error" role="alert">{fetchError}</p>}
          <form autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (canAdd && !busy) void add(); }}>
            <label>
              {manual ? "Enlace (opcional)" : "Enlace del artículo"}
              <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://ejemplo.com/articulo" maxLength={2000} disabled={busy} />
            </label>
            <label>
              Título (opcional)
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={busy} placeholder={manual ? "Título de la lectura" : "Se obtiene de la página"} />
            </label>
            {manual && (
              <label>
                Contenido del artículo
                <textarea rows={8} value={content} onChange={(e) => setContent(e.target.value)} maxLength={60000} disabled={busy} placeholder="Pega aquí el texto del artículo." />
              </label>
            )}
            <div className="actions">
              <button type="submit" className="primary" disabled={busy || !canAdd}>
                {busy ? "Procesando…" : manual ? "Guardar contenido" : "Extraer y guardar"}
              </button>
            </div>
          </form>
          {busy && <p className="muted learning-status" role="status">Procesando la solicitud…</p>}
        </section>

        <section className="panel">
          <h3>Resumen diario</h3>
          <p className="muted">Reúne las lecturas de los últimos 7 días, los artículos sin leer y tus vacantes pendientes.</p>
          <label>
            Contexto personal (opcional)
            <textarea rows={3} value={context} onChange={(e) => setContext(e.target.value)} maxLength={3000} disabled={busy} placeholder="Por ejemplo: hoy tengo una hora para estudiar y mañana una entrevista." />
          </label>
          <label className="learning-check">
            <input type="checkbox" checked={includePersonal} onChange={(e) => setIncludePersonal(e.target.checked)} disabled={busy} />
            Incluir mi CV, notas recientes de Second Brain y entrevistas pendientes
          </label>
          <button className="primary" disabled={busy} onClick={() => void generateBrief()}>{busy ? "Procesando…" : "Generar resumen diario"}</button>
        </section>
      </div>

      <ErrorBox error={error} />
      {notice && <p className="notice" role="status">{notice}</p>}

      {detail && (
        <section className="panel" ref={detailRef}>
          <div className="section-head">
            <div>
              <h3>{detail.title}</h3>
              <small>{formatDate(detail.createdAt)} · {READ_LABELS[detail.status]} · {detail.source === "manual" ? "Contenido pegado" : "Extraído de la web"}</small>
            </div>
            <button disabled={busy} onClick={() => showDetail(null)}>Cerrar lectura</button>
          </div>
          <div className="tags"><IndexLabel article={detail} /><Mode mode={detail.mode} /></div>
          {detail.url && <p><a href={detail.url} target="_blank" rel="noopener noreferrer">Abrir fuente original</a></p>}
          {detail.indexStatus === "failed" && <p className="error">{detail.indexError || "No se pudo indexar el artículo."}</p>}
          <h4>Resumen</h4>
          <p className="prewrap">{detail.summary}</p>
          {detail.topics.length > 0 && <div className="tags">{detail.topics.map((t) => <span className="pill" key={t}>{t}</span>)}</div>}
          <div className="actions">
            {detail.status !== "read" && <button className="primary" disabled={busy} onClick={() => void change(detail.id, "read")}>Marcar como leído</button>}
            {detail.status !== "unread" && <button disabled={busy} onClick={() => void change(detail.id, "unread")}>Marcar como sin leer</button>}
            {detail.status !== "archived" && <button disabled={busy} onClick={() => void change(detail.id, "archived")}>Archivar</button>}
            {detail.indexStatus !== "indexed" && <button disabled={busy} onClick={() => void reindex(detail.id)}>Reintentar indexación</button>}
            {detail.indexStatus === "indexed" && <Nav path="/brain" onNavigate={onNavigate}>Ver en Second Brain</Nav>}
            <button disabled={busy} onClick={() => { setDeleting(true); setDeleteNote(false); }}>Eliminar</button>
          </div>
          {deleting && (
            <div className="learning-delete">
              <p>¿Eliminar «{detail.title}» de tu cola de lectura?</p>
              {(detail.noteId !== null || detail.indexStatus === "failed" || detail.indexStatus === "pending") && (
                <label className="learning-check">
                  <input type="checkbox" checked={deleteNote} onChange={(e) => setDeleteNote(e.target.checked)} disabled={busy} />
                  Eliminar también la nota de Second Brain
                </label>
              )}
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => void remove()}>Confirmar eliminación</button>
                <button disabled={busy} onClick={() => setDeleting(false)}>Cancelar</button>
              </div>
            </div>
          )}
          <details key={detail.id}>
            <summary>Leer contenido completo ({detail.length.toLocaleString("es-PE")} caracteres)</summary>
            <div className="code learning-content">{detail.content}</div>
          </details>
          {detail.length > 18000 && <small>Si el texto es muy largo, Second Brain indexa hasta 20 000 caracteres. Aquí se conserva el contenido guardado completo.</small>}
        </section>
      )}

      <section className="panel">
        <h3>Cola de lectura</h3>
        <div className="inline">
          <label>
            Estado
            <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              <option value="all">Todas ({counts.all})</option>
              <option value="unread">Sin leer ({counts.unread})</option>
              <option value="read">Leídas ({counts.read})</option>
              <option value="archived">Archivadas ({counts.archived})</option>
            </select>
          </label>
          <label>
            Buscar
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} placeholder="Título, contenido o enlace" />
          </label>
        </div>
        {loading && <p className="muted">Cargando lecturas…</p>}
        <ErrorBox error={loadError} />
        {loadError && <button onClick={() => void load()}>Reintentar carga</button>}
        {!loading && !loadError && articles.length === 0 && (
          <p className="muted">{counts.all === 0 ? "Tu cola está vacía. Agrega un enlace o pega el contenido de un artículo para comenzar." : "No hay lecturas que coincidan con el filtro."}</p>
        )}
        <ul className="learning-list">
          {articles.map((a) => (
            <li key={a.id}>
              <div className="learning-item">
                <div>
                  <strong>{a.title}</strong>
                  <p><small>{formatDate(a.createdAt)} · {READ_LABELS[a.status]}</small></p>
                  <p>{a.summary}</p>
                  <div className="tags"><IndexLabel article={a} />{a.topics.slice(0, 5).map((t) => <span className="pill" key={t}>{t}</span>)}</div>
                </div>
                <div className="actions">
                  <button disabled={busy} onClick={() => void open(a.id)}>Abrir</button>
                  {a.status === "unread"
                    ? <button disabled={busy} onClick={() => void change(a.id, "read")}>Marcar como leído</button>
                    : <button disabled={busy} onClick={() => void change(a.id, "unread")}>Marcar como sin leer</button>}
                  {a.status !== "archived" && <button disabled={busy} onClick={() => void change(a.id, "archived")}>Archivar</button>}
                  {a.indexStatus !== "indexed" && <button disabled={busy} onClick={() => void reindex(a.id)}>Reintentar indexación</button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <div className="section-head">
          <h3>{brief ? `Resumen del ${brief.day}` : "Resúmenes guardados"}</h3>
          {brief && <Mode mode={brief.mode} />}
        </div>
        {briefLoading && <p className="muted">Cargando resúmenes…</p>}
        <ErrorBox error={briefError} />
        {briefError && <button onClick={() => void loadBriefs()}>Reintentar carga</button>}
        {!briefLoading && !briefError && !brief && <p className="muted">Todavía no generaste un resumen diario. Usa «Generar resumen diario» para crear el primero.</p>}
        {brief && (
          <>
            <div className="inline">
              <label>
                Resumen guardado
                <select value={brief.id} onChange={(e) => setBriefId(Number(e.target.value))}>
                  {briefs.map((b) => <option key={b.id} value={b.id}>{formatDate(b.createdAt)} · {b.counts.unread} sin leer · {b.counts.jobs} vacantes</option>)}
                </select>
              </label>
              <button onClick={() => download(`resumen-${brief.day}.md`, briefText(brief))}>Descargar Markdown</button>
              <button disabled={busy} onClick={() => void removeBrief(brief.id)}>Eliminar resumen</button>
            </div>
            <p className="prewrap decision">{brief.summary}</p>
            {brief.priorities.length > 0 && (
              <>
                <h4>Prioridades sugeridas</h4>
                <ol className="plain">{brief.priorities.map((p, i) => <li key={i}>{p}</li>)}</ol>
              </>
            )}
            <div className="two">
              <div>
                <h4>Lecturas recientes ({brief.counts.recent})</h4>
                {briefReadings(brief.recent, "No guardaste lecturas en los últimos 7 días.")}
              </div>
              <div>
                <h4>Pendientes de leer ({brief.counts.unread})</h4>
                {briefReadings(brief.unread, "No tienes lecturas pendientes.")}
              </div>
            </div>
            <h4>Vacantes pendientes ({brief.counts.jobs})</h4>
            {brief.jobs.length === 0 ? <p className="muted">No tienes vacantes pendientes.</p> : (
              <ul className="learning-list">
                {brief.jobs.map((j) => (
                  <li key={j.id}>
                    <strong>{j.title} · {j.company}</strong>
                    <p>{j.status} · {j.action}</p>
                    {j.gaps.length > 0 && <p><small>Brechas: {j.gaps.join(", ")}</small></p>}
                    {j.notes && <p className="prewrap"><small>Notas: {j.notes}</small></p>}
                  </li>
                ))}
              </ul>
            )}
            <Nav path="/jobs" onNavigate={onNavigate}>Ir a vacantes</Nav>
            {(brief.context || brief.personal.length > 0) && (
              <>
                <h4>Contexto personal</h4>
                {brief.context && <p className="prewrap">{brief.context}</p>}
                {brief.personal.length > 0 && <ul className="plain">{brief.personal.map((p, i) => <li key={i}>{p}</li>)}</ul>}
              </>
            )}
          </>
        )}
      </section>
    </main>
  );
}
