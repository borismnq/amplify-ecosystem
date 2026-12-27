import { useEffect, useState } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { download, ErrorBox, errorText, formatDate, Mode, useAction } from "./common";

type Status = "guardada" | "postulada" | "entrevista" | "oferta" | "descartada";
const STATUSES: Status[] = ["guardada", "postulada", "entrevista", "oferta", "descartada"];

interface Fit { score: number | null; matched: string[]; missing: string[] }
interface Job {
  id: number;
  title: string;
  company: string;
  url: string;
  description: string;
  status: Status;
  notes: string;
  updatedAt: string;
  fit: Fit;
}
interface Version { id: number; jobId: number; body: string; mode: string; createdAt: string }

const SAMPLE_CV = `# CV de ejemplo

## Experiencia
- Organicé reuniones semanales del equipo de desarrollo.
- Construí APIs en Python con FastAPI y PostgreSQL.
- Desplegué servicios en AWS Lambda con Docker.
- Implementé un sistema RAG con agentes de IA y búsqueda vectorial.

## Habilidades
- TypeScript, React, GitHub Actions`;

function FitView({ fit }: { fit: Fit }) {
  if (fit.score === null) return <p className="muted">Guarda tu CV maestro para calcular la afinidad.</p>;
  return (
    <div>
      <p><strong>{fit.score}%</strong> de afinidad</p>
      <div className="tags">
        {fit.matched.map((s) => <span key={s} className="pill live">✓ {s}</span>)}
        {fit.missing.map((s) => <span key={s} className="pill">Falta: {s}</span>)}
      </div>
    </div>
  );
}

const emptyJob = { title: "", company: "", url: "", description: "" };

export function Jobs({ onTailor }: { onTailor: (id: number) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [hasCV, setHasCV] = useState(true);
  const [form, setForm] = useState(emptyJob);
  const [filter, setFilter] = useState<"todas" | Status>("todas");
  const [sort, setSort] = useState<"recent" | "fit">("recent");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const { busy, error, run } = useAction();

  async function load() {
    try {
      const data = await getJSON("/api/agents/v1/career/jobs");
      setJobs(data.jobs ?? []);
      setHasCV(data.hasCV);
      setLoadError("");
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  async function create() {
    await run(async () => {
      await postJSON("/api/agents/v1/career/jobs", form);
      setForm(emptyJob);
      await load();
    });
  }

  async function patch(id: number, body: Partial<Pick<Job, "status" | "notes">>) {
    await run(async () => {
      await sendJSON("PATCH", `/api/agents/v1/career/jobs/${id}`, body);
      await load();
    });
  }

  async function remove(job: Job) {
    if (!window.confirm(`¿Eliminar la vacante «${job.title}» y sus versiones de CV?`)) return;
    await run(async () => {
      await sendJSON("DELETE", `/api/agents/v1/career/jobs/${job.id}`);
      if (selected === job.id) setSelected(null);
      await load();
    });
  }

  const visible = jobs.filter((j) => filter === "todas" || j.status === filter);
  if (sort === "fit") visible.sort((x, y) => (y.fit.score ?? -1) - (x.fit.score ?? -1));
  const detail = jobs.find((j) => j.id === selected);

  return (
    <main className="stack">
      <section className="panel">
        <h2>Job Pipeline & Fit Scorer</h2>
        <p className="muted">Registra vacantes y sigue cada postulación. La afinidad compara las habilidades de la vacante con tu CV maestro. Estos datos se guardan en la base personal.</p>
        {!hasCV && <p className="notice">Todavía no guardaste tu CV maestro. Puedes agregarlo en CV Tailor Studio.</p>}
        <div className="stats five">
          {STATUSES.map((s) => <div key={s}><strong>{jobs.filter((j) => j.status === s).length}</strong><span>{s}</span></div>)}
        </div>
      </section>

      <div className="split">
        <section>
          <h3>Nueva vacante</h3>
          <div className="two">
            <label>Puesto<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={200} /></label>
            <label>Empresa<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} maxLength={200} /></label>
          </div>
          <label>Enlace (opcional)<input type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" maxLength={1000} /></label>
          <label>Descripción y requisitos<textarea rows={7} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={12000} /></label>
          <div className="actions">
            <button className="primary" disabled={busy || !form.title.trim() || !form.company.trim() || form.description.trim().length < 10} onClick={() => void create()}>Guardar vacante</button>
            <button disabled={busy} onClick={() => setForm({
              title: "AI Engineer",
              company: "Empresa de ejemplo",
              url: "",
              description: "Buscamos un ingeniero remoto con Python, RAG, agentes de IA, AWS y Kubernetes. Experiencia con PostgreSQL y Docker.",
            })}>Usar ejemplo</button>
          </div>
          <ErrorBox error={error} />
        </section>

        <section>
          <h3>Vacantes</h3>
          <div className="two">
            <label>Estado
              <select value={filter} onChange={(e) => setFilter(e.target.value as "todas" | Status)}>
                <option value="todas">Todas</option>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label>Orden
              <select value={sort} onChange={(e) => setSort(e.target.value as "recent" | "fit")}>
                <option value="recent">Actualizadas recientemente</option>
                <option value="fit">Mayor afinidad</option>
              </select>
            </label>
          </div>
          {loading && <p className="muted">Cargando vacantes…</p>}
          <ErrorBox error={loadError} />
          {!loading && !loadError && visible.length === 0 && <p className="muted">{jobs.length === 0 ? "Aún no hay vacantes. Agrega la primera con el formulario." : "No hay vacantes con este estado."}</p>}
          <ul className="choices">
            {visible.map((j) => (
              <li key={j.id}>
                <button className={selected === j.id ? "choice selected" : "choice"} onClick={() => { setSelected(j.id); setNotes(j.notes); }}>
                  <strong>{j.title}</strong>
                  <span>{j.company} · {j.status}{j.fit.score !== null ? ` · ${j.fit.score}% de afinidad` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {detail && (
        <section className="panel">
          <div className="section-head">
            <div><h3>{detail.title}</h3><p className="muted">{detail.company} · actualizada {formatDate(detail.updatedAt)}</p></div>
            <div className="actions">
              {detail.url && <a href={detail.url} target="_blank" rel="noopener noreferrer">Ver publicación</a>}
              <button className="primary" onClick={() => onTailor(detail.id)}>Adaptar CV</button>
              <button disabled={busy} onClick={() => void remove(detail)}>Eliminar</button>
            </div>
          </div>
          <FitView fit={detail.fit} />
          <p className="prewrap">{detail.description}</p>
          <label>Estado de la postulación
            <select disabled={busy} value={detail.status} onChange={(e) => void patch(detail.id, { status: e.target.value as Status })}>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label>Notas<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></label>
          <button disabled={busy || notes === detail.notes} onClick={() => void patch(detail.id, { notes })}>Guardar notas</button>
        </section>
      )}
    </main>
  );
}

export function CVStudio({ initialJob, onJobs }: { initialJob: number | null; onJobs: () => void }) {
  const [cv, setCV] = useState("");
  const [savedCV, setSavedCV] = useState("");
  const [cvSkills, setCVSkills] = useState<string[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobId, setJobId] = useState<number | null>(initialJob);
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionId, setVersionId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    (async () => {
      try {
        const [c, j] = await Promise.all([getJSON("/api/agents/v1/career/cv"), getJSON("/api/agents/v1/career/jobs")]);
        setCV(c.body);
        setSavedCV(c.body);
        setCVSkills(c.skills ?? []);
        setJobs(j.jobs ?? []);
        if (initialJob === null && j.jobs?.length) setJobId(j.jobs[0].id);
      } catch (err) {
        setError(errorText(err));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function show(v: Version | undefined) {
    setVersionId(v?.id ?? null);
    setDraft(v?.body ?? "");
  }

  useEffect(() => {
    if (jobId === null) {
      setVersions([]);
      show(undefined);
      return;
    }
    let active = true;
    getJSON(`/api/agents/v1/career/jobs/${jobId}/versions`)
      .then((data) => {
        if (!active) return;
        setVersions(data.versions ?? []);
        show(data.versions?.[0]);
      })
      .catch((err) => { if (active) setError(errorText(err)); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  async function saveCV() {
    await run(async () => {
      const data = await sendJSON("PUT", "/api/agents/v1/career/cv", { body: cv });
      setCV(data.body);
      setSavedCV(data.body);
      setCVSkills(data.skills ?? []);
      const j = await getJSON("/api/agents/v1/career/jobs");
      setJobs(j.jobs ?? []);
      setMessage("CV maestro guardado.");
    });
  }

  async function generate() {
    if (jobId === null) return;
    await run(async () => {
      const v: Version = await postJSON(`/api/agents/v1/career/jobs/${jobId}/tailor`, {});
      setVersions((prev) => [v, ...prev]);
      show(v);
      setMessage("Se creó una nueva versión del CV.");
    });
  }

  async function saveEdit() {
    if (jobId === null) return;
    await run(async () => {
      const v: Version = await postJSON(`/api/agents/v1/career/jobs/${jobId}/versions`, { body: draft });
      setVersions((prev) => [v, ...prev]);
      show(v);
      setMessage("Edición guardada como nueva versión.");
    });
  }

  const job = jobs.find((j) => j.id === jobId);
  const version = versions.find((v) => v.id === versionId);

  return (
    <main className="stack">
      <section className="panel">
        <h2>CV Tailor Studio</h2>
        <p className="muted">Adapta tu CV a una vacante reordenando las viñetas de cada sección según su relevancia. La versión generada conserva el texto original y no agrega experiencia.</p>
        {loading && <p className="muted">Cargando…</p>}
        {message && <p role="status" className="pass">{message}</p>}
        <ErrorBox error={error} />
      </section>
      <div className="split">
        <section>
          <h3>CV maestro</h3>
          <label>Contenido en Markdown<textarea rows={16} className="mono" value={cv} onChange={(e) => setCV(e.target.value)} maxLength={12000} /></label>
          <div className="actions">
            <button className="primary" disabled={busy || loading || cv.trim().length < 10 || cv === savedCV} onClick={() => void saveCV()}>Guardar CV maestro</button>
            {!cv && <button disabled={busy || loading} onClick={() => setCV(SAMPLE_CV)}>Usar CV de ejemplo</button>}
          </div>
          {cvSkills.length > 0 && (
            <>
              <h3 className="spaced">Habilidades detectadas</h3>
              <div className="tags">{cvSkills.map((s) => <span key={s} className="pill">{s}</span>)}</div>
            </>
          )}
        </section>
        <section>
          <h3>CV para una vacante</h3>
          {!loading && jobs.length === 0 && (
            <p className="muted">Primero registra una vacante. <button onClick={onJobs}>Ir a vacantes</button></p>
          )}
          {jobs.length > 0 && (
            <>
              <label>Vacante
                <select value={jobId ?? ""} onChange={(e) => { setJobId(Number(e.target.value)); setMessage(""); }}>
                  {jobs.map((j) => <option key={j.id} value={j.id}>{j.title} · {j.company}</option>)}
                </select>
              </label>
              {job && <FitView fit={job.fit} />}
              <div className="actions spaced">
                <button className="primary" disabled={busy || !savedCV || cv !== savedCV} onClick={() => void generate()}>
                  {busy ? "Procesando…" : "Generar CV adaptado"}
                </button>
              </div>
              {cv !== savedCV && <p className="muted">Guarda los cambios del CV maestro antes de generar una versión.</p>}
            </>
          )}
          {version && (
            <>
              <label>Versiones guardadas
                <select value={version.id} onChange={(e) => show(versions.find((v) => v.id === Number(e.target.value)))}>
                  {versions.map((v) => <option key={v.id} value={v.id}>#{v.id} · {formatDate(v.createdAt)} · {v.mode}</option>)}
                </select>
              </label>
              <Mode mode={version.mode} />
              <label>Contenido de esta versión<textarea rows={14} className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={12000} /></label>
              <div className="actions">
                <button disabled={busy || !draft.trim() || draft === version.body} onClick={() => void saveEdit()}>Guardar edición</button>
                <button onClick={() => download(`cv-${job?.id ?? "version"}-${version.id}.md`, draft)}>Descargar Markdown</button>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
