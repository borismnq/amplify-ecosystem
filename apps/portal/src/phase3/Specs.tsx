import { useEffect, useRef, useState } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { download, ErrorBox, errorText, formatDate, Mode, useAction } from "../phase2/common";
import "./specs.css";

const API = "/api/agents/v1";

interface Summary {
  id: number;
  createdAt: string;
  title: string;
  mode: string;
  kind?: string;
}
interface Run<T> extends Summary { result: T }

function useHistory<T>(listPath: string, itemPath: string) {
  const [items, setItems] = useState<Summary[]>([]);
  const [current, setCurrent] = useState<Run<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function refresh() {
    try {
      const data = await getJSON(API + listPath);
      setItems(data.items ?? []);
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, [listPath]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open(id: number): Promise<Run<T>> {
    const data: Run<T> = await getJSON(`${API}${itemPath}/${id}`);
    setCurrent(data);
    return data;
  }
  async function remove(id: number) {
    await sendJSON("DELETE", `${API}${itemPath}/${id}`);
    setCurrent((c) => c?.id === id ? null : c);
    await refresh();
  }
  return { items, current, setCurrent, loading, error, refresh, open, remove };
}

function History({ h, onOpen, disabled, empty }: {
  h: ReturnType<typeof useHistory<unknown>> | { items: Summary[]; current: Summary | null; loading: boolean; error: string; refresh: () => Promise<void>; remove: (id: number) => Promise<void> };
  onOpen: (id: number) => void;
  disabled: boolean;
  empty: string;
}) {
  const [error, setError] = useState("");
  async function remove(item: Summary) {
    if (!window.confirm(`¿Eliminar «${item.title}» del historial?`)) return;
    try {
      setError("");
      await h.remove(item.id);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <section className="panel">
      <div className="section-head">
        <h3>Historial</h3>
        <button disabled={disabled} onClick={() => void h.refresh()}>Actualizar</button>
      </div>
      <ErrorBox error={h.error || error} />
      {h.loading && <p className="muted" role="status">Cargando historial…</p>}
      {!h.loading && !h.error && h.items.length === 0 && <p className="muted">{empty}</p>}
      <ul className="history specs-history">
        {h.items.map((item) => (
            <li key={item.id} className="specs-history-item">
            <button className={h.current?.id === item.id ? "choice selected" : "choice"} disabled={disabled} onClick={() => onOpen(item.id)}>
              <strong>{item.title}</strong>
              <small>{formatDate(item.createdAt)}{item.kind ? ` · ${item.kind === "analysis" ? "Análisis" : "Migración"}` : ""}</small>
            </button>
            <button disabled={disabled} aria-label={`Eliminar ${item.title}`} onClick={() => void remove(item)}>Eliminar</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function downloadSql(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/sql;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ---------- A07 ----------

type SqlType = "text" | "integer" | "bigint" | "numeric" | "boolean" | "uuid" | "date" | "timestamptz" | "jsonb";
type Policy = "owner" | "public_read" | "tenant" | "private";
interface Column { name: string; type: SqlType; nullable: boolean; unique: boolean; default: string | null }
interface Definition {
  schemaName: string;
  table: string;
  columns: Column[];
  target: "postgres" | "amplify";
  policy: Policy;
  description: string;
  appRole: string;
  anonRole: string;
}
interface Finding {
  severity: "alta" | "media" | "baja";
  code: string;
  title: string;
  detail: string;
  recommendation: string;
  line: number;
  table: string;
}
interface Analysis {
  findings: Finding[];
  counts: Record<"alta" | "media" | "baja", number>;
  tables: Array<{ name: string; rls: boolean | null; forced: boolean; policies: number }>;
  statements: number;
}
interface Validation {
  valid: boolean;
  rolledBack: boolean;
  error: string | null;
  testedRls: boolean;
  passed?: boolean;
  checks: Array<{ actor: string; operation: string; expected: string; actual: string; passed: boolean }>;
}
interface SqlResult {
  kind: "migration" | "analysis";
  sql: string;
  definition?: Definition;
  filename?: string;
  notes?: string[];
  warnings?: string[];
  analysis?: Analysis;
  validation?: Validation | null;
  findings?: Finding[];
  counts?: Analysis["counts"];
  tables?: Analysis["tables"];
  statements?: number;
}

const TYPES: SqlType[] = ["text", "integer", "bigint", "numeric", "boolean", "uuid", "date", "timestamptz", "jsonb"];
const POLICIES: Record<Policy, { label: string; hint: string }> = {
  owner: { label: "Solo propietario", hint: "Cada usuario lee y modifica únicamente sus propias filas." },
  public_read: { label: "Lectura pública, escritura del propietario", hint: "Cualquier persona puede leer todas las filas. Solo el propietario puede crearlas, modificarlas o eliminarlas." },
  tenant: { label: "Por organización", hint: "Los miembros de una organización comparten la lectura y escritura de sus filas." },
  private: { label: "Privado, acceso denegado", hint: "Ningún rol de la aplicación puede acceder a la tabla. Solo la usan procesos administrativos." },
};
const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const validIdent = (s: string) => IDENT.test(s);

const INITIAL_SQL: Definition = {
  schemaName: "public",
  table: "notas",
  columns: [
    { name: "titulo", type: "text", nullable: false, unique: false, default: null },
    { name: "contenido", type: "text", nullable: true, unique: false, default: null },
  ],
  target: "postgres",
  policy: "owner",
  description: "",
  appRole: "app_user",
  anonRole: "app_anon",
};

const SAMPLE_UNSAFE = `CREATE TABLE public.clientes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL,
  correo text
);

CREATE TABLE public.pedidos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  total numeric NOT NULL
);
ALTER TABLE public.pedidos ENABLE ROW LEVEL SECURITY;
CREATE POLICY pedidos_todos ON public.pedidos FOR ALL USING (true);

UPDATE public.clientes SET nombre = 'Sin nombre';
DROP TABLE public.clientes_antiguos;`;

function automatic(policy: Policy): string[] {
  return ["id", ...(policy === "private" ? [] : ["owner_id"]), ...(policy === "tenant" ? ["tenant_id"] : []), "created_at"];
}

function definitionError(d: Definition): string {
  if (!validIdent(d.table)) return "El nombre de la tabla debe empezar con una letra minúscula y usar solo a-z, 0-9 y _ (máximo 63 caracteres).";
  if (!validIdent(d.schemaName)) return "El nombre del esquema no es válido.";
  if (d.target === "postgres") {
    if (!validIdent(d.appRole) || !validIdent(d.anonRole)) return "Los nombres de los roles no son válidos.";
    if (d.appRole === d.anonRole) return "El rol de aplicación y el rol anónimo deben ser distintos.";
  }
  const seen = new Set(automatic(d.policy));
  for (const c of d.columns) {
    if (!validIdent(c.name)) return `Nombre de columna inválido: «${c.name}». Usa minúsculas, números y guiones bajos, empezando con una letra.`;
    if (seen.has(c.name)) return `La columna «${c.name}» está repetida o se crea automáticamente.`;
    seen.add(c.name);
  }
  if (!d.columns.length && d.description.trim().length < 3) return "Agrega una columna o describe la tabla para inferir sus columnas.";
  return "";
}

function sameDefinition(a: Definition, b: Definition): boolean {
  const normalize = (d: Definition) => [
    d.schemaName, d.table, d.target, d.policy, d.description, d.appRole, d.anonRole,
    d.columns.map((c) => [c.name, c.type, c.nullable, c.unique, c.default]),
  ];
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function AnalysisView({ analysis }: { analysis: Analysis }) {
  return (
    <div>
      <div className="tags">
        <span className="pill">{analysis.statements} {analysis.statements === 1 ? "instrucción" : "instrucciones"}</span>
        <span className="pill">Prioridad alta: {analysis.counts.alta}</span>
        <span className="pill">Media: {analysis.counts.media}</span>
        <span className="pill">Baja: {analysis.counts.baja}</span>
      </div>
      {analysis.tables.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Tabla</th><th>RLS</th><th>Políticas</th></tr></thead>
            <tbody>
              {analysis.tables.map((t) => (
                <tr key={t.name}>
                  <td>{t.name}</td>
                  <td>{t.rls === null ? "No indicado" : t.rls ? (t.forced ? "Habilitado y forzado" : "Habilitado") : "Deshabilitado"}</td>
                  <td>{t.policies}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {analysis.findings.length === 0 ? (
        analysis.tables.length === 0
          ? <p className="muted">Este análisis no identificó tablas, por lo que no pudo comprobar políticas RLS. Pega una migración con CREATE TABLE o ALTER TABLE para revisarlas.</p>
          : <p className="pass">No se encontraron observaciones con las reglas actuales.</p>
      ) : (
        <ul className="findings">
          {analysis.findings.map((f, i) => (
            <li key={i}>
              <div className="card-top"><strong>{f.title}</strong><span className={`severity ${f.severity}`}>Prioridad {f.severity}</span></div>
              <p>{f.detail} <small>Línea {f.line}.</small></p>
              <p><strong>Recomendación:</strong> {f.recommendation}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SqlCopilot() {
  const [tab, setTab] = useState<"generate" | "analyze">("generate");
  const [d, setD] = useState<Definition>(INITIAL_SQL);
  const [analysisTitle, setAnalysisTitle] = useState("Revisión de migración");
  const [analysisSql, setAnalysisSql] = useState("");
  const [inference, setInference] = useState<{ mode: string; warnings: string[]; count: number } | null>(null);
  const h = useHistory<SqlResult>("/sql/history", "/sql/history");
  const { busy, error, setError, run } = useAction();

  function set<K extends keyof Definition>(key: K, value: Definition[K]) {
    setD((prev) => ({ ...prev, [key]: value }));
  }
  function setColumn(index: number, patch: Partial<Column>) {
    setD((prev) => ({ ...prev, columns: prev.columns.map((c, i) => i === index ? { ...c, ...patch } : c) }));
  }

  async function infer() {
    await run(async () => {
      const data = await postJSON(`${API}/sql/infer`, {
        description: d.description,
        table: validIdent(d.table) ? d.table : "",
      });
      setInference({ mode: data.mode, warnings: data.warnings ?? [], count: data.columns.length });
      if (data.columns.length) set("columns", data.columns);
    });
  }

  async function generate() {
    await run(async () => {
      const data: Run<SqlResult> = await postJSON(`${API}/sql/generate`, d);
      h.setCurrent(data);
      if (data.result.definition) setD(data.result.definition);
      await h.refresh();
    });
  }

  async function validate(testRls: boolean) {
    if (!h.current) return;
    const id = h.current.id;
    await run(async () => {
      h.setCurrent(await postJSON(`${API}/sql/${id}/validate`, { testRls }));
    });
  }

  async function analyze() {
    await run(async () => {
      const data = await postJSON(`${API}/sql/analyze`, { title: analysisTitle, sql: analysisSql });
      h.setCurrent(data);
      await h.refresh();
    });
  }

  async function open(id: number) {
    await run(async () => {
      const data = await h.open(id);
      setInference(null);
      if (data.result.kind === "migration" && data.result.definition) {
        setD(data.result.definition);
        setTab("generate");
      } else {
        setAnalysisSql(data.result.sql);
        setAnalysisTitle(data.title);
        setTab("analyze");
      }
    });
  }

  const formError = definitionError(d);
  const current = h.current;
  const r = current?.result;
  const changed = r?.kind === "migration" && !!r.definition && !sameDefinition(r.definition, d);

  return (
    <main className="stack specs">
      <section className="panel">
        <h2>SQL & RLS Copilot</h2>
        <p className="muted">Genera migraciones de PostgreSQL o Amplify Gen 3 con seguridad por filas (RLS) y revisa migraciones existentes. El historial se guarda en la base pública.</p>
        <div className="filters">
          <button className={tab === "generate" ? "active" : ""} disabled={busy} onClick={() => setTab("generate")}>Generar migración</button>
          <button className={tab === "analyze" ? "active" : ""} disabled={busy} onClick={() => setTab("analyze")}>Analizar SQL existente</button>
        </div>
      </section>

      {tab === "generate" && (
        <section className="panel">
          <fieldset className="specs-plain" disabled={busy}>
            <div className="two">
              <label>Destino
                <select value={d.target} onChange={(e) => {
                  const target = e.target.value as Definition["target"];
                  setD((prev) => ({ ...prev, target, schemaName: target === "amplify" ? "public" : prev.schemaName }));
                }}>
                  <option value="postgres">PostgreSQL</option>
                  <option value="amplify">Amplify Gen 3</option>
                </select>
              </label>
              <label>Política de acceso
                <select value={d.policy} onChange={(e) => set("policy", e.target.value as Policy)}>
                  {Object.entries(POLICIES).map(([key, p]) => <option key={key} value={key}>{p.label}</option>)}
                </select>
              </label>
            </div>
            <p className="muted">{POLICIES[d.policy].hint}</p>
            <div className="two">
              <label>Tabla
                <input className={validIdent(d.table) ? "" : "specs-invalid"} value={d.table} maxLength={63} onChange={(e) => set("table", e.target.value)} />
              </label>
              <label>Esquema
                <input value={d.schemaName} maxLength={63} disabled={d.target === "amplify"} onChange={(e) => set("schemaName", e.target.value)} />
              </label>
            </div>
            {d.target === "postgres" && (
              <div className="two">
                <label>Rol de usuarios autenticados<input value={d.appRole} maxLength={63} onChange={(e) => set("appRole", e.target.value)} /></label>
                <label>Rol de usuarios anónimos<input value={d.anonRole} maxLength={63} onChange={(e) => set("anonRole", e.target.value)} /></label>
              </div>
            )}

            <label>Descripción de la tabla (opcional)
              <textarea rows={3} value={d.description} maxLength={4000}
                placeholder="Tabla de reservas con nombre del cliente, fecha de reserva, cantidad de personas y teléfono opcional."
                onChange={(e) => set("description", e.target.value)} />
            </label>
            <div className="actions">
              <button disabled={busy || d.description.trim().length < 3} onClick={() => void infer()}>Inferir columnas de la descripción</button>
              {inference && <Mode mode={inference.mode} />}
            </div>
            {inference && (
              <p className="muted" role="status">
                {inference.count ? `Se infirieron ${inference.count} columnas. Revísalas antes de generar la migración.` : "No se reconocieron columnas. Enumera los campos separados por comas, por ejemplo: nombre, correo, precio."}
              </p>
            )}
            {inference?.warnings.map((w, i) => <p className="notice" key={i}>{w}</p>)}

            <fieldset>
              <legend>Columnas</legend>
              <p className="muted">Se crean automáticamente: {automatic(d.policy).join(", ")}.</p>
              {d.columns.length === 0 && <p className="muted">No hay columnas. Agrega una o infiérelas de la descripción.</p>}
              {d.columns.map((c, i) => (
                <div className="specs-column" key={i}>
                  <label>Nombre
                    <input aria-label={`Nombre de la columna ${i + 1}`} className={validIdent(c.name) ? "" : "specs-invalid"}
                      value={c.name} maxLength={63} onChange={(e) => setColumn(i, { name: e.target.value })} />
                  </label>
                  <label>Tipo
                    <select aria-label={`Tipo de la columna ${i + 1}`} value={c.type} onChange={(e) => setColumn(i, { type: e.target.value as SqlType })}>
                      {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                  <label>Valor predeterminado
                    <input aria-label={`Valor predeterminado de la columna ${i + 1}`} value={c.default ?? ""} maxLength={200}
                      placeholder="Ninguno" onChange={(e) => setColumn(i, { default: e.target.value === "" ? null : e.target.value })} />
                  </label>
                  <label className="specs-check"><input type="checkbox" checked={c.nullable} onChange={(e) => setColumn(i, { nullable: e.target.checked })} />Opcional</label>
                  <label className="specs-check"><input type="checkbox" checked={c.unique} onChange={(e) => setColumn(i, { unique: e.target.checked })} />Única</label>
                  <button aria-label={`Quitar columna ${i + 1}`} onClick={() => set("columns", d.columns.filter((_, j) => j !== i))}>Quitar</button>
                </div>
              ))}
              <div className="actions spaced">
                <button disabled={d.columns.length >= 40} onClick={() => {
                  let n = d.columns.length + 1;
                  while (d.columns.some((c) => c.name === `columna_${n}`)) n++;
                  set("columns", [...d.columns, { name: `columna_${n}`, type: "text", nullable: false, unique: false, default: null }]);
                }}>Agregar columna</button>
                {d.columns.length > 0 && <button onClick={() => set("columns", [])}>Quitar todas</button>}
              </div>
            </fieldset>
            {formError && <p className="error">{formError}</p>}
            <button className="primary" disabled={busy || !!formError} onClick={() => void generate()}>
              {busy ? "Procesando…" : "Generar y guardar migración"}
            </button>
          </fieldset>
        </section>
      )}

      {tab === "analyze" && (
        <section className="panel">
          <h3>Analizar una migración existente</h3>
          <p className="muted">El análisis revisa el texto SQL sin ejecutarlo. Evita pegar contraseñas u otros datos confidenciales.</p>
          <label>Título<input value={analysisTitle} maxLength={200} disabled={busy} onChange={(e) => setAnalysisTitle(e.target.value)} /></label>
          <label>SQL<textarea className="mono" rows={12} value={analysisSql} maxLength={60000} disabled={busy}
            placeholder="CREATE TABLE public.productos (...);" onChange={(e) => setAnalysisSql(e.target.value)} /></label>
          <div className="actions">
            <button className="primary" disabled={busy || !analysisSql.trim()} onClick={() => void analyze()}>{busy ? "Analizando…" : "Analizar y guardar"}</button>
            <button disabled={busy} onClick={() => setAnalysisSql(SAMPLE_UNSAFE)}>Cargar ejemplo con problemas</button>
          </div>
        </section>
      )}

      {(error || busy) && (
        <section className="panel">
          <ErrorBox error={error} />
          {busy && <p className="muted" role="status">Procesando la solicitud…</p>}
        </section>
      )}

      {current && r && ((tab === "generate" && r.kind === "migration") || (tab === "analyze" && r.kind === "analysis")) && (
        <section className="panel">
          <div className="section-head">
            <div><h3>{current.title}</h3><Mode mode={current.mode} /></div>
            <button onClick={() => downloadSql(r.filename || `migracion_${current.id}.sql`, r.sql)}>Descargar .sql</button>
          </div>
          {r.kind === "migration" ? (
            <>
              {changed && <p className="notice">El formulario tiene cambios que no están en esta migración. Genera una nueva para aplicarlos.</p>}
              {r.warnings?.map((w, i) => <p className="notice" key={i}>{w}</p>)}
              <pre className="code specs-pre">{r.sql}</pre>
              {r.notes && r.notes.length > 0 && <ul className="specs-list">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
              <div className="actions">
                <button disabled={busy} onClick={() => void validate(false)}>Validar migración</button>
                <button className="primary" disabled={busy} onClick={() => void validate(true)}>Validar y probar RLS</button>
              </div>
              <p className="muted">La prueba crea un esquema y roles temporales en db1 y revierte toda la transacción al terminar.</p>
              {r.validation && (
                <div className="decision" role="status">
                  <strong className={r.validation.valid && !r.validation.error && (!r.validation.testedRls || r.validation.passed) ? "pass" : "error"}>
                    {!r.validation.valid ? "La migración no es válida" :
                      r.validation.error ? "La migración es válida, pero la prueba se interrumpió" :
                      r.validation.testedRls ? (r.validation.passed ? "Migración válida y pruebas de RLS superadas" : "Algunas pruebas de RLS fallaron") :
                      "Migración válida"}
                  </strong>
                  {r.validation.error && <p className="error">{r.validation.error}</p>}
                  <p>{r.validation.rolledBack ? "La transacción se revirtió: no quedaron tablas, datos ni roles de prueba." : ""}</p>
                  {r.validation.checks.length > 0 && (
                    <div className="table-wrap spaced">
                      <p>{r.validation.checks.filter((c) => c.passed).length} de {r.validation.checks.length} comprobaciones correctas.</p>
                      <table>
                        <thead><tr><th>Usuario</th><th>Operación</th><th>Esperado</th><th>Obtenido</th><th>Resultado</th></tr></thead>
                        <tbody>
                          {r.validation.checks.map((c, i) => (
                            <tr key={i}>
                              <td>{c.actor}</td><td>{c.operation}</td><td>{c.expected}</td><td>{c.actual}</td>
                              <td className={c.passed ? "pass" : "error"}>{c.passed ? "Correcto" : "Falló"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              {r.analysis && (
                <details className="spaced">
                  <summary>Revisión de seguridad de esta migración ({r.analysis.findings.length})</summary>
                  <AnalysisView analysis={r.analysis} />
                </details>
              )}
            </>
          ) : (
            <AnalysisView analysis={{
              findings: r.findings ?? [], counts: r.counts ?? { alta: 0, media: 0, baja: 0 },
              tables: r.tables ?? [], statements: r.statements ?? 0,
            }} />
          )}
        </section>
      )}

      {!current && !busy && (
        <section className="panel"><p className="muted">{tab === "generate" ? "La migración generada aparecerá aquí." : "El resultado del análisis aparecerá aquí."}</p></section>
      )}
      <History h={h} disabled={busy} empty="Todavía no hay migraciones ni análisis guardados." onOpen={(id) => { setError(""); void open(id); }} />
    </main>
  );
}

// ---------- Especificaciones ----------

type TicketStatus = "pendiente" | "en_progreso" | "bloqueado" | "completado";
type ProjectStatus = "borrador" | "en_revision" | "listo" | "en_desarrollo" | "completado" | "archivado";
interface Criterion { text: string; done: boolean }
interface Ticket {
  id: string;
  title: string;
  description: string;
  priority: "alta" | "media" | "baja";
  status: TicketStatus;
  acceptance: Criterion[];
}
interface Question { text: string; resolved: boolean; answer: string }
interface UseCase { id: string; title: string; actor: string; steps: string[]; result: string }
interface Brief {
  summary: string;
  problem: string;
  audience: string;
  goals: string[];
  scope: string[];
  outOfScope: string[];
  requirements: string[];
  metrics: string[];
}
interface Content {
  brief: Brief;
  useCases: UseCase[];
  tickets: Ticket[];
  questions: Question[];
  notes: string;
}
interface VoiceResult extends Content {
  idea: string;
  audience: string;
  constraints: string;
  markdown: string;
  warnings: string[];
}
interface Project {
  id: number;
  title: string;
  status: ProjectStatus;
  source: "A10" | "markdown" | "manual";
  sourceId: number | null;
  mode: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  content: Content;
  readiness: { items: Array<{ id: string; label: string; done: boolean }>; completed: number; total: number; ready: boolean; percent: number };
  markdown: string;
  warnings?: string[];
}

const TICKET_STATUS: Record<TicketStatus, string> = {
  pendiente: "Pendiente", en_progreso: "En progreso", bloqueado: "Bloqueado", completado: "Completado",
};
const PROJECT_STATUS: Record<ProjectStatus, string> = {
  borrador: "Borrador", en_revision: "En revisión", listo: "Listo para desarrollar",
  en_desarrollo: "En desarrollo", completado: "Completado", archivado: "Archivado",
};
const TRANSFER_KEY = "amplify.productSpecs.lastTransferred";
let pendingTransfer: string | null = null;

interface SpeechResultEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionConstructor = new () => Recognition;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function speechError(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "No se pudo usar el micrófono. Permite el acceso en el navegador o escribe tu idea.";
    case "no-speech":
      return "No se detectó voz. Inténtalo de nuevo o escribe tu idea.";
    case "audio-capture":
      return "No se encontró un micrófono disponible. Conecta uno o escribe tu idea.";
    case "network":
      return "El servicio de dictado del navegador no está disponible. Puedes seguir escribiendo.";
    case "language-not-supported":
      return "Este navegador no admite el dictado en español de Perú. Escribe tu idea en el campo de texto.";
    case "aborted":
      return "";
    default:
      return "El dictado se interrumpió. Puedes volver a intentarlo o escribir tu idea.";
  }
}

function List({ items }: { items: string[] }) {
  if (!items.length) return <p className="muted">Sin definir.</p>;
  return <ul className="specs-list">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

const SAMPLE_IDEA = "Quiero crear una aplicación para estudiantes que permita registrar tareas, organizar horarios de estudio y enviar recordatorios. Los estudiantes podrán buscar sus tareas por curso y exportar un resumen semanal.";

export function VoiceSpec({ onOpenProduct }: { onOpenProduct?: () => void } = {}) {
  const [title, setTitle] = useState("");
  const [idea, setIdea] = useState("");
  const [audience, setAudience] = useState("");
  const [constraints, setConstraints] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [dictationError, setDictationError] = useState("");
  const [sent, setSent] = useState<Record<number, number>>({});
  const recognition = useRef<Recognition | null>(null);
  const h = useHistory<VoiceResult>("/voice-specs", "/voice-specs");
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    setSupported(recognitionConstructor() !== null);
    return () => {
      const rec = recognition.current;
      recognition.current = null;
      if (rec) {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try { rec.abort(); } catch { /* El dictado ya había terminado. */ }
      }
    };
  }, []);

  function startDictation() {
    const Ctor = recognitionConstructor();
    if (!Ctor) {
      setSupported(false);
      return;
    }
    setDictationError("");
    setInterim("");
    try {
      const rec = new Ctor();
      rec.lang = "es-PE";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        let finalText = "";
        let partial = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) finalText += result[0].transcript;
          else partial += result[0].transcript;
        }
        if (finalText.trim()) {
          setIdea((prev) => {
            const joined = prev + (prev && !/\s$/.test(prev) ? " " : "") + finalText.trim();
            if (joined.length > 10000) setDictationError("Se alcanzó el límite de 10 000 caracteres. El dictado se recortó.");
            return joined.slice(0, 10000);
          });
        }
        setInterim(partial);
      };
      rec.onerror = (event) => {
        setDictationError(speechError(event.error));
      };
      rec.onend = () => {
        if (recognition.current === rec) recognition.current = null;
        setListening(false);
        setInterim("");
      };
      recognition.current = rec;
      rec.start();
      setListening(true);
    } catch {
      recognition.current = null;
      setListening(false);
      setDictationError("No se pudo iniciar el dictado. Puedes escribir tu idea.");
    }
  }

  function stopDictation() {
    try { recognition.current?.stop(); } catch { /* Ya estaba detenido. */ }
  }

  async function generate() {
    await run(async () => {
      const data: Run<VoiceResult> = await postJSON(`${API}/voice-specs`, { idea, title, audience, constraints });
      h.setCurrent(data);
      await h.refresh();
    });
  }

  async function send(id: number) {
    await run(async () => {
      const project: Project = await postJSON(`${API}/voice-specs/${id}/send`, {});
      setSent((prev) => ({ ...prev, [id]: project.id }));
      try { sessionStorage.setItem(TRANSFER_KEY, String(project.id)); } catch { /* Almacenamiento no disponible. */ }
      onOpenProduct?.();
    });
  }

  async function open(id: number) {
    await run(async () => {
      const data = await h.open(id);
      setTitle(data.title);
      setIdea(data.result.idea);
      setAudience(data.result.audience ?? "");
      setConstraints(data.result.constraints ?? "");
    });
  }

  const current = h.current;
  const r = current?.result;

  return (
    <main className="stack specs">
      <section className="panel">
        <h2>Voice-to-Spec Builder</h2>
        <p className="muted">Dicta o escribe una idea para obtener un brief, casos de uso y tickets en Markdown. Las especificaciones se guardan en la base pública; para información privada, crea el proyecto directamente en Product-to-Dev Spec Hub.</p>
        <label>Título (opcional)<input value={title} maxLength={200} disabled={busy} onChange={(e) => setTitle(e.target.value)} placeholder="Se obtiene de la idea si lo dejas vacío" /></label>
        <label>Idea
          <textarea rows={7} value={idea} maxLength={10000} disabled={busy} onChange={(e) => setIdea(e.target.value)}
            placeholder="Describe qué quieres construir, para quién y qué acciones debe permitir." />
        </label>
        <div className="actions">
          {supported && !listening && <button disabled={busy} onClick={startDictation}>Dictar en español (Perú)</button>}
          {listening && <button onClick={stopDictation}>Detener dictado</button>}
          <button disabled={busy || listening} onClick={() => setIdea(SAMPLE_IDEA)}>Usar ejemplo</button>
          <small>{idea.length} / 10 000 caracteres</small>
        </div>
        {supported === false && <p className="notice">Este navegador no admite dictado por voz. Escribe o pega tu idea en el campo de texto.</p>}
        {listening && <p className="specs-listening" role="status">Escuchando… {interim && <span className="muted">{interim}</span>}</p>}
        <ErrorBox error={dictationError} />
        <div className="two">
          <label>Personas usuarias (opcional)<input value={audience} maxLength={500} disabled={busy} onChange={(e) => setAudience(e.target.value)} placeholder="Estudiantes universitarios" /></label>
          <label>Restricciones (opcional)<input value={constraints} maxLength={3000} disabled={busy} onChange={(e) => setConstraints(e.target.value)} placeholder="Usar PostgreSQL y funcionar en móviles" /></label>
        </div>
        <button className="primary" disabled={busy || listening || idea.trim().length < 10} onClick={() => void generate()}>
          {busy ? "Procesando…" : "Crear especificación"}
        </button>
        {busy && <p className="muted" role="status">Procesando la solicitud…</p>}
        <ErrorBox error={error} />
      </section>

      {current && r ? (
        <section className="panel">
          <div className="section-head">
            <div><h3>{current.title}</h3><Mode mode={current.mode} /></div>
            <div className="actions">
              <button onClick={() => download(`spec-${current.id}.md`, r.markdown)}>Descargar Markdown</button>
              <button className="primary" disabled={busy} onClick={() => void send(current.id)}>
                {sent[current.id] ? "Enviar otra copia a Product-to-Dev" : "Enviar a Product-to-Dev"}
              </button>
            </div>
          </div>
          {sent[current.id] && (
            <p className="pass" role="status">
              Se creó el proyecto #{sent[current.id]} en Product-to-Dev Spec Hub.{" "}
              {onOpenProduct
                ? <button onClick={onOpenProduct}>Abrir proyecto</button>
                : <a href="/product-specs">Abrir proyecto</a>}
            </p>
          )}
          {r.warnings?.map((w, i) => <p className="notice" key={i}>{w}</p>)}
          <h3 className="spaced">Resumen</h3>
          <p className="prewrap">{r.brief.summary}</p>
          <div className="two">
            <div><h3>Problema</h3><p className="prewrap">{r.brief.problem}</p></div>
            <div><h3>Personas usuarias</h3><p className="prewrap">{r.brief.audience}</p></div>
          </div>
          <div className="two">
            <div><h3>Alcance</h3><List items={r.brief.scope} /></div>
            <div><h3>Fuera de alcance</h3><List items={r.brief.outOfScope} /></div>
            <div><h3>Objetivos</h3><List items={r.brief.goals} /></div>
            <div><h3>Requisitos no funcionales</h3><List items={r.brief.requirements} /></div>
          </div>
          <h3>Métricas de éxito</h3><List items={r.brief.metrics} />

          <h3 className="spaced">Casos de uso</h3>
          <ul className="turns">
            {r.useCases.map((u) => (
              <li key={u.id}>
                <strong>{u.id}: {u.title}</strong>
                <small>{u.actor}</small>
                <ol className="specs-list">{u.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                <p>{u.result}</p>
              </li>
            ))}
          </ul>

          <h3 className="spaced">Tickets ({r.tickets.length})</h3>
          {r.tickets.map((t, i) => (
            <details className="specs-item" key={t.id} open={i === 0}>
              <summary>{t.id}: {t.title} · Prioridad {t.priority}</summary>
              <p className="prewrap">{t.description}</p>
              <strong>Criterios de aceptación</strong>
              <List items={t.acceptance.map((a) => a.text)} />
              <button onClick={() => {
                const body = `# ${t.id}: ${t.title}\n\n- Prioridad: ${t.priority}\n- Estado: ${TICKET_STATUS[t.status]}\n\n${t.description}\n\n## Criterios de aceptación\n\n${t.acceptance.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}\n`;
                download(`${t.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.md`, body);
              }}>Descargar ticket</button>
            </details>
          ))}
          <h3 className="spaced">Preguntas abiertas</h3>
          <List items={r.questions.map((qq) => qq.text)} />
          <details className="spaced">
            <summary>Ver Markdown completo</summary>
            <pre className="code specs-pre">{r.markdown}</pre>
          </details>
        </section>
      ) : (
        <section className="panel"><p className="muted">La especificación aparecerá aquí después de crearla o abrirla desde el historial.</p></section>
      )}
      <History h={h} disabled={busy} empty="Todavía no hay especificaciones guardadas." onOpen={(id) => { setError(""); void open(id); }} />
    </main>
  );
}

// ---------- A21 ----------

function LinesField({ label, value, onChange, rows = 3 }: { label: string; value: string[]; onChange: (v: string[]) => void; rows?: number }) {
  const [text, setText] = useState(value.join("\n"));
  const last = useRef(value.join("\n"));
  useEffect(() => {
    const joined = value.join("\n");
    if (joined !== last.current) {
      setText(joined);
      last.current = joined;
    }
  }, [value]);
  return (
    <label>{label}
      <textarea rows={rows} value={text} onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const items = next.split("\n").map((x) => x.trim()).filter(Boolean);
        last.current = items.join("\n");
        onChange(items);
      }} />
      <small>Un elemento por línea.</small>
    </label>
  );
}

interface ProjectSummary {
  id: number;
  title: string;
  status: ProjectStatus;
  source: Project["source"];
  updatedAt: string;
  tickets: number;
  readiness: number;
}
interface Draft { title: string; status: ProjectStatus; content: Content }

const SOURCE_LABELS: Record<Project["source"], string> = {
  A10: "Voice-to-Spec Builder",
  markdown: "Markdown importado",
  manual: "Creado desde cero",
};

function nextId(prefix: string, ids: string[]): string {
  let n = 1;
  while (ids.includes(`${prefix}-${String(n).padStart(2, "0")}`)) n++;
  return `${prefix}-${String(n).padStart(2, "0")}`;
}

function draftOf(p: Project): Draft {
  return { title: p.title, status: p.status, content: p.content };
}

export function ProductSpecs() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [voices, setVoices] = useState<Summary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [voiceError, setVoiceError] = useState("");
  const [source, setSource] = useState<"A10" | "markdown" | "manual">("A10");
  const [voiceId, setVoiceId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filter, setFilter] = useState<"todos" | ProjectStatus>("todos");
  const [ticketFilter, setTicketFilter] = useState<"todos" | TicketStatus>("todos");
  const [instructions, setInstructions] = useState("");
  const [notice, setNotice] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const { busy, error, setError, run } = useAction();

  const dirty = !!project && !!draft && JSON.stringify(draftOf(project)) !== JSON.stringify(draft);

  async function refresh() {
    try {
      const data = await getJSON(`${API}/product-specs`);
      setProjects(data.items ?? []);
      setLoadError("");
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  async function refreshVoices() {
    try {
      const data = await getJSON(`${API}/voice-specs`);
      setVoices(data.items ?? []);
      setVoiceError("");
    } catch (err) {
      setVoiceError(errorText(err));
    }
  }

  function show(p: Project | null) {
    setProject(p);
    setDraft(p ? draftOf(p) : null);
    setEditorKey((k) => k + 1);
  }

  useEffect(() => {
    let active = true;
    void refresh();
    void refreshVoices();
    let transferred: string | null = pendingTransfer;
    try {
      transferred = sessionStorage.getItem(TRANSFER_KEY) ?? pendingTransfer;
      sessionStorage.removeItem(TRANSFER_KEY);
    } catch { /* Almacenamiento no disponible. */ }
    // Conservar el destino durante el doble montaje de StrictMode.
    pendingTransfer = transferred;
    const id = transferred ?? new URLSearchParams(window.location.search).get("project");
    if (id && /^\d+$/.test(id)) {
      void run(async () => {
        const p: Project = await getJSON(`${API}/product-specs/${id}`);
        if (active) {
          pendingTransfer = null;
          show(p);
        }
      });
    } else {
      void (async () => {
        try {
          const data = await getJSON(`${API}/product-specs`);
          if (active && data.items?.length) {
            const p: Project = await getJSON(`${API}/product-specs/${data.items[0].id}`);
            if (active) {
              setProject((prev) => prev ?? p);
              setDraft((prev) => prev ?? draftOf(p));
            }
          }
        } catch { /* El error de carga se muestra en la lista. */ }
      })();
    }
    return () => { active = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function discardOk() {
    return !dirty || window.confirm("Hay cambios sin guardar. ¿Quieres descartarlos?");
  }

  async function open(id: number, force = false) {
    if (!force && !discardOk()) return;
    setNotice("");
    await run(async () => {
      show(await getJSON(`${API}/product-specs/${id}`));
      setTicketFilter("todos");
    });
  }

  async function create() {
    if (!discardOk()) return;
    await run(async () => {
      const body = source === "A10"
        ? { source, voiceId: Number(voiceId) }
        : source === "markdown"
          ? { source, title: newTitle, markdown }
          : { source, title: newTitle };
      const p: Project = await postJSON(`${API}/product-specs`, body);
      show(p);
      setNewTitle("");
      setMarkdown("");
      setTicketFilter("todos");
      setNotice("Proyecto creado.");
      await refresh();
    });
  }

  function update(patch: Partial<Content>) {
    setDraft((prev) => prev ? { ...prev, content: { ...prev.content, ...patch } } : prev);
    setNotice("");
  }
  function updateBrief<K extends keyof Brief>(key: K, value: Brief[K]) {
    setDraft((prev) => prev ? { ...prev, content: { ...prev.content, brief: { ...prev.content.brief, [key]: value } } } : prev);
    setNotice("");
  }
  function updateTicket(id: string, patch: Partial<Ticket>) {
    setDraft((prev) => prev ? {
      ...prev,
      content: { ...prev.content, tickets: prev.content.tickets.map((t) => t.id === id ? { ...t, ...patch } : t) },
    } : prev);
    setNotice("");
  }

  async function save(): Promise<Project | undefined> {
    if (!project || !draft) return undefined;
    const p: Project = await sendJSON("PUT", `${API}/product-specs/${project.id}`, { ...draft, version: project.version });
    show(p);
    await refresh();
    return p;
  }

  async function saveClick() {
    await run(async () => {
      const p = await save();
      if (p) setNotice(draft?.status === "listo" && p.status !== "listo"
        ? "Cambios guardados. El proyecto volvió a revisión porque la lista de preparación está incompleta."
        : "Cambios guardados.");
    });
  }

  async function refine() {
    if (!project) return;
    await run(async () => {
      const base = dirty ? await save() : project;
      if (!base) return;
      const p: Project = await postJSON(`${API}/product-specs/${base.id}/refine`, { version: base.version, instructions });
      show(p);
      setInstructions("");
      setNotice("Especificación refinada y guardada.");
      await refresh();
    });
  }

  async function remove() {
    if (!project || !window.confirm(`¿Eliminar el proyecto «${project.title}»? Esta acción no se puede deshacer.`)) return;
    await run(async () => {
      await sendJSON("DELETE", `${API}/product-specs/${project.id}`);
      show(null);
      setNotice("Proyecto eliminado.");
      await refresh();
    });
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 240000) {
      setError("El archivo es demasiado grande. Usa un Markdown de hasta 60 000 caracteres.");
      return;
    }
    try {
      const text = await file.text();
      if (text.length > 60000) {
        setError("El archivo supera los 60 000 caracteres.");
        return;
      }
      setMarkdown(text);
      setError("");
    } catch {
      setError("No se pudo leer el archivo.");
    }
  }

  const visible = projects.filter((p) => filter === "todos" || p.status === filter);
  const c = draft?.content;
  const canCreate = source === "A10" ? !!voiceId : source === "markdown" ? markdown.trim().length >= 3 : !!newTitle.trim();

  return (
    <main className="stack specs">
      <section className="panel">
        <h2>Product-to-Dev Spec Hub</h2>
        <p className="muted">Refina ideas y briefs antes de construir. Estos proyectos se guardan en tu base personal.</p>
        <div className="filters">
          {([
            ["A10", "Importar de Voice-to-Spec"],
            ["markdown", "Pegar Markdown"],
            ["manual", "Empezar desde cero"],
          ] as const).map(([key, label]) => (
            <button key={key} className={source === key ? "active" : ""} disabled={busy} onClick={() => { setSource(key); setError(""); }}>{label}</button>
          ))}
        </div>
        {source === "A10" && (
          <>
            <ErrorBox error={voiceError} />
            <label>Especificación guardada
              <select value={voiceId} disabled={busy} onChange={(e) => setVoiceId(e.target.value)}>
                <option value="">Selecciona una especificación</option>
                {voices.map((v) => <option key={v.id} value={v.id}>{v.title} · {formatDate(v.createdAt)}</option>)}
              </select>
            </label>
            {!voiceError && voices.length === 0 && <p className="muted">No hay especificaciones en Voice-to-Spec Builder. Puedes pegar Markdown o empezar desde cero.</p>}
            <div className="actions"><button disabled={busy} onClick={() => void refreshVoices()}>Actualizar especificaciones</button></div>
          </>
        )}
        {source !== "A10" && (
          <label>{source === "manual" ? "Título del proyecto" : "Título (opcional)"}
            <input value={newTitle} maxLength={200} disabled={busy} onChange={(e) => setNewTitle(e.target.value)} />
          </label>
        )}
        {source === "markdown" && (
          <>
            <label>Markdown
              <textarea className="mono" rows={8} value={markdown} maxLength={60000} disabled={busy}
                onChange={(e) => setMarkdown(e.target.value)}
                placeholder={"# Mi producto\n\n## Resumen\n...\n\n## Tickets\n\n### T-01: Primera tarea\n- [ ] Criterio de aceptación"} />
            </label>
            <label>Cargar archivo Markdown (opcional)
              <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" disabled={busy}
                onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            <p className="muted">Se reconocen secciones de resumen, problema, alcance, casos de uso, tickets y preguntas abiertas. Las demás secciones se conservan en las notas.</p>
          </>
        )}
        <div className="actions spaced">
          <button className="primary" disabled={busy || !canCreate} onClick={() => void create()}>
            {source === "manual" ? "Crear proyecto" : "Importar proyecto"}
          </button>
        </div>
      </section>

      {(error || busy || notice) && (
        <section className="panel">
          <ErrorBox error={error} />
          {busy && <p className="muted" role="status">Procesando la solicitud…</p>}
          {notice && <p className="pass" role="status">{notice}</p>}
        </section>
      )}

      <section className="panel">
        <div className="section-head">
          <h3>Proyectos</h3>
          <button disabled={busy} onClick={() => void refresh()}>Actualizar</button>
        </div>
        <label>Filtrar por estado
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="todos">Todos</option>
            {Object.entries(PROJECT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <ErrorBox error={loadError} />
        {loading && <p className="muted" role="status">Cargando proyectos…</p>}
        {!loading && !loadError && visible.length === 0 && (
          <p className="muted">{projects.length === 0 ? "Todavía no hay proyectos. Importa una especificación o crea uno desde cero." : "No hay proyectos con este estado."}</p>
        )}
        <ul className="history specs-history">
          {visible.map((p) => (
            <li key={p.id}>
              <button className={project?.id === p.id ? "choice selected" : "choice"} disabled={busy} onClick={() => void open(p.id)}>
                <strong>{p.title}</strong>
                <span>{PROJECT_STATUS[p.status]} · {p.tickets} tickets · {p.readiness}% preparado</span>
                <small>{SOURCE_LABELS[p.source]} · {formatDate(p.updatedAt)}</small>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {project && draft && c && (
        <div className="stack" key={editorKey}>
          <section className="panel">
            <div className="section-head">
              <div><h3>{project.title}</h3><Mode mode={project.mode} /></div>
              <div className="actions">
                <button className="primary" disabled={busy || !dirty || !draft.title.trim()} onClick={() => void saveClick()}>Guardar cambios</button>
                <button disabled={busy || !dirty} onClick={() => { show(project); setNotice(""); }}>Descartar cambios</button>
                <button disabled={busy || dirty} title={dirty ? "Guarda los cambios antes de exportar" : ""}
                  onClick={() => download(`proyecto-${project.id}.md`, project.markdown)}>Exportar para Grok Build</button>
                <button disabled={busy} onClick={() => void remove()}>Eliminar proyecto</button>
              </div>
            </div>
            {dirty && <p className="notice" role="status">Tienes cambios sin guardar. Guárdalos para actualizar la lista de preparación y exportar el documento.</p>}
            {project.warnings?.map((w, i) => <p className="notice" key={i}>{w}</p>)}
            <fieldset className="specs-plain" disabled={busy}>
              <div className="two">
                <label>Título<input value={draft.title} maxLength={200} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
                <label>Estado del proyecto
                  <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as ProjectStatus })}>
                    {Object.entries(PROJECT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
              </div>
              <label>Resumen<textarea rows={4} maxLength={12000} value={c.brief.summary} onChange={(e) => updateBrief("summary", e.target.value)} /></label>
              <div className="two">
                <label>Problema<textarea rows={3} maxLength={6000} value={c.brief.problem} onChange={(e) => updateBrief("problem", e.target.value)} /></label>
                <label>Personas usuarias<textarea rows={3} maxLength={2000} value={c.brief.audience} onChange={(e) => updateBrief("audience", e.target.value)} /></label>
                <LinesField label="Objetivos" value={c.brief.goals} onChange={(v) => updateBrief("goals", v)} />
                <LinesField label="Alcance" value={c.brief.scope} onChange={(v) => updateBrief("scope", v)} />
                <LinesField label="Fuera de alcance" value={c.brief.outOfScope} onChange={(v) => updateBrief("outOfScope", v)} />
                <LinesField label="Requisitos no funcionales" value={c.brief.requirements} onChange={(v) => updateBrief("requirements", v)} />
              </div>
              <LinesField label="Métricas de éxito" value={c.brief.metrics} onChange={(v) => updateBrief("metrics", v)} />
            </fieldset>
          </section>

          <section className="panel">
            <h3>Preparación para desarrollar</h3>
            <p>{project.readiness.completed} de {project.readiness.total} condiciones completas ({project.readiness.percent}%).</p>
            <progress value={project.readiness.completed} max={project.readiness.total} aria-label="Preparación del proyecto" />
            <ul className="specs-list">
              {project.readiness.items.map((item) => (
                <li key={item.id} className={item.done ? "pass" : ""}>{item.done ? "✓" : "○"} {item.label}</li>
              ))}
            </ul>
            <label>Indicaciones para refinar (opcional)
              <textarea rows={2} value={instructions} maxLength={3000} disabled={busy} onChange={(e) => setInstructions(e.target.value)}
                placeholder="Por ejemplo: la primera versión debe funcionar sin conexión." />
            </label>
            <button disabled={busy || (!c.brief.summary.trim() && c.tickets.length === 0)} onClick={() => void refine()}>
              {dirty ? "Guardar y refinar" : "Refinar especificación"}
            </button>
            <p className="muted">En modo local se completan las secciones vacías y los criterios de aceptación que faltan, conservando el contenido existente.</p>
          </section>

          <section className="panel">
            <h3>Casos de uso ({c.useCases.length})</h3>
            <fieldset className="specs-plain" disabled={busy}>
              {c.useCases.length === 0 && <p className="muted">No hay casos de uso. Agrega uno o refina la especificación.</p>}
              {c.useCases.map((u) => {
                const change = (patch: Partial<UseCase>) => update({ useCases: c.useCases.map((x) => x.id === u.id ? { ...x, ...patch } : x) });
                return (
                  <details className="specs-item" key={u.id}>
                    <summary>{u.id}: {u.title || "Caso de uso sin título"}</summary>
                    <div className="two">
                      <label>Título<input value={u.title} maxLength={300} onChange={(e) => change({ title: e.target.value })} /></label>
                      <label>Actor<input value={u.actor} maxLength={300} onChange={(e) => change({ actor: e.target.value })} /></label>
                    </div>
                    <LinesField label="Pasos" value={u.steps} onChange={(steps) => change({ steps })} />
                    <label>Resultado<input value={u.result} maxLength={2000} onChange={(e) => change({ result: e.target.value })} /></label>
                    <button onClick={() => update({ useCases: c.useCases.filter((x) => x.id !== u.id) })}>Eliminar caso de uso</button>
                  </details>
                );
              })}
              <button disabled={c.useCases.length >= 40} onClick={() => update({
                useCases: [...c.useCases, { id: nextId("UC", c.useCases.map((u) => u.id)), title: "", actor: c.brief.audience.slice(0, 300), steps: [], result: "" }],
              })}>Agregar caso de uso</button>
            </fieldset>
          </section>

          <section className="panel">
            <div className="section-head">
              <h3>Tickets ({c.tickets.filter((t) => t.status === "completado").length}/{c.tickets.length} completados)</h3>
              <button disabled={busy || c.tickets.length >= 80} onClick={() => {
                setTicketFilter("todos");
                update({ tickets: [...c.tickets, {
                  id: nextId("T", c.tickets.map((t) => t.id)), title: "", description: "",
                  priority: "media", status: "pendiente", acceptance: [],
                }] });
              }}>Agregar ticket</button>
            </div>
            <label>Filtrar tickets
              <select value={ticketFilter} onChange={(e) => setTicketFilter(e.target.value as typeof ticketFilter)}>
                <option value="todos">Todos</option>
                {Object.entries(TICKET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {c.tickets.length === 0 && <p className="muted">No hay tickets. Agrega el primero para dividir el trabajo.</p>}
            {c.tickets.length > 0 && !c.tickets.some((t) => ticketFilter === "todos" || t.status === ticketFilter) && (
              <p className="muted">No hay tickets con este estado.</p>
            )}
            <fieldset className="specs-plain" disabled={busy}>
              {c.tickets.filter((t) => ticketFilter === "todos" || t.status === ticketFilter).map((t) => (
                <div className="specs-item" key={t.id}>
                  <div className="card-top">
                    <strong>{t.id}</strong>
                    <span>{t.acceptance.filter((a) => a.done).length}/{t.acceptance.length} criterios cumplidos</span>
                  </div>
                  <label>Título del ticket<input value={t.title} maxLength={300} onChange={(e) => updateTicket(t.id, { title: e.target.value })} /></label>
                  <div className="two">
                    <label>Estado
                      <select value={t.status} onChange={(e) => updateTicket(t.id, { status: e.target.value as TicketStatus })}>
                        {Object.entries(TICKET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </label>
                    <label>Prioridad
                      <select value={t.priority} onChange={(e) => updateTicket(t.id, { priority: e.target.value as Ticket["priority"] })}>
                        <option value="alta">Alta</option><option value="media">Media</option><option value="baja">Baja</option>
                      </select>
                    </label>
                  </div>
                  <label>Descripción<textarea rows={2} maxLength={6000} value={t.description} onChange={(e) => updateTicket(t.id, { description: e.target.value })} /></label>
                  <strong>Criterios de aceptación</strong>
                  {t.acceptance.length === 0 && <p className="muted">Agrega al menos un criterio verificable.</p>}
                  {t.acceptance.map((a, i) => (
                    <div className="specs-criterion" key={i}>
                      <input type="checkbox" aria-label={`Criterio ${i + 1} de ${t.id} cumplido`} checked={a.done}
                        onChange={(e) => updateTicket(t.id, { acceptance: t.acceptance.map((x, j) => j === i ? { ...x, done: e.target.checked } : x) })} />
                      <input aria-label={`Criterio ${i + 1} de ${t.id}`} value={a.text} maxLength={2000}
                        onChange={(e) => updateTicket(t.id, { acceptance: t.acceptance.map((x, j) => j === i ? { ...x, text: e.target.value } : x) })} />
                      <button aria-label={`Quitar criterio ${i + 1} de ${t.id}`}
                        onClick={() => updateTicket(t.id, { acceptance: t.acceptance.filter((_, j) => j !== i) })}>Quitar</button>
                    </div>
                  ))}
                  <div className="actions">
                    <button disabled={t.acceptance.length >= 30} onClick={() => updateTicket(t.id, { acceptance: [...t.acceptance, { text: "", done: false }] })}>Agregar criterio</button>
                    <button onClick={() => {
                      if (window.confirm(`¿Eliminar el ticket ${t.id}?`)) update({ tickets: c.tickets.filter((x) => x.id !== t.id) });
                    }}>Eliminar ticket</button>
                  </div>
                </div>
              ))}
            </fieldset>
          </section>

          <section className="panel">
            <h3>Preguntas abiertas pendientes: {c.questions.filter((qq) => !qq.resolved).length}</h3>
            <fieldset className="specs-plain" disabled={busy}>
              {c.questions.length === 0 && <p className="muted">No hay preguntas registradas.</p>}
              {c.questions.map((qq, i) => {
                const change = (patch: Partial<Question>) => update({ questions: c.questions.map((x, j) => j === i ? { ...x, ...patch } : x) });
                return (
                  <div className="specs-item" key={i}>
                    <label>Pregunta<input value={qq.text} maxLength={2000} onChange={(e) => change({ text: e.target.value })} /></label>
                    <label>Respuesta o decisión<textarea rows={2} maxLength={4000} value={qq.answer} onChange={(e) => change({ answer: e.target.value })} /></label>
                    <div className="actions">
                      <label className="specs-check"><input type="checkbox" checked={qq.resolved} onChange={(e) => change({ resolved: e.target.checked })} />Resuelta</label>
                      <button onClick={() => update({ questions: c.questions.filter((_, j) => j !== i) })}>Eliminar pregunta</button>
                    </div>
                  </div>
                );
              })}
              <button disabled={c.questions.length >= 60} onClick={() => update({ questions: [...c.questions, { text: "", resolved: false, answer: "" }] })}>Agregar pregunta</button>
              <label>Notas adicionales<textarea rows={4} maxLength={30000} value={c.notes} onChange={(e) => update({ notes: e.target.value })} /></label>
            </fieldset>
          </section>

          <section className="panel">
            <div className="actions">
              <button className="primary" disabled={busy || !dirty || !draft.title.trim()} onClick={() => void saveClick()}>Guardar cambios</button>
              <button disabled={busy || dirty} onClick={() => download(`proyecto-${project.id}.md`, project.markdown)}>Exportar para Grok Build</button>
            </div>
            <details className="spaced">
              <summary>Ver documento guardado para Grok Build</summary>
              <pre className="code specs-pre">{project.markdown}</pre>
            </details>
          </section>
        </div>
      )}
    </main>
  );
}
