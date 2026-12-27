import { useRef, useState } from "react";
import { download, ErrorBox, Mode } from "../phase2/common";
import {
  compareDocuments, CONTEXT_LABELS, limaDate, MAX_FILE_BYTES, SEVERITY_LABELS,
  contractReport, type DiffResult, type SchemaContext, type Severity,
} from "./contract";
import { example, type ExampleKind } from "./examples";

type Side = "before" | "after";

export default function ContractDiff() {
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("");
  const [context, setContext] = useState<SchemaContext>("request");
  const [kind, setKind] = useState<ExampleKind>("api");
  const [result, setResult] = useState<DiffResult | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Severity | "all">("all");
  const [loading, setLoading] = useState<Record<Side, boolean>>({ before: false, after: false });
  const versions = useRef({ before: 0, after: 0 });

  function invalidate() {
    setResult(null);
    setError("");
  }

  function setSide(side: Side, value: string) {
    if (side === "before") setBefore(value);
    else setAfter(value);
  }

  function edit(side: Side, value: string) {
    versions.current[side]++;
    setLoading((l) => ({ ...l, [side]: false }));
    setSide(side, value);
    invalidate();
  }

  function compare(a = before, b = after, ctx = context) {
    invalidate();
    try {
      setResult(compareDocuments(a, b, ctx));
      setFilter("all");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron comparar los documentos.");
    }
  }

  function cancelLoads() {
    versions.current.before++;
    versions.current.after++;
    setLoading({ before: false, after: false });
  }

  function loadExample(breaking: boolean) {
    cancelLoads();
    const e = example(kind, breaking);
    setBefore(e.before);
    setAfter(e.after);
    compare(e.before, e.after);
  }

  async function upload(side: Side, file: File | undefined) {
    if (!file) return;
    const version = ++versions.current[side];
    invalidate();
    const name = side === "before" ? "Documento anterior" : "Documento nuevo";
    if (file.size > MAX_FILE_BYTES) {
      setSide(side, "");
      setLoading((l) => ({ ...l, [side]: false }));
      setError(`${name}: el archivo supera el límite de 5 MB.`);
      return;
    }
    setLoading((l) => ({ ...l, [side]: true }));
    try {
      const text = await file.text();
      if (versions.current[side] !== version) return;
      setSide(side, text);
      invalidate();
    } catch {
      if (versions.current[side] !== version) return;
      setSide(side, "");
      invalidate();
      setError(`${name}: no se pudo leer el archivo «${file.name}».`);
    } finally {
      if (versions.current[side] === version) setLoading((l) => ({ ...l, [side]: false }));
    }
  }

  function swap() {
    cancelLoads();
    setBefore(after);
    setAfter(before);
    invalidate();
    if (before.trim() && after.trim()) compare(after, before);
  }

  function clear() {
    cancelLoads();
    setBefore("");
    setAfter("");
    setFilter("all");
    invalidate();
  }

  const busy = loading.before || loading.after;
  const count = (s: Severity) => result?.changes.filter((c) => c.severity === s).length ?? 0;
  const visible = result?.changes.filter((c) => filter === "all" || c.severity === filter) ?? [];

  return (
    <main className="stack tools">
      <section className="panel">
        <div className="section-head">
          <div>
            <p className="eyebrow">A13</p>
            <h2>Comparar contratos de API</h2>
          </div>
          <Mode mode="local" />
        </div>
        <p>Compara dos documentos OpenAPI 3.x, Swagger 2.0 o JSON Schema para encontrar cambios que afectan a los clientes. Los documentos se procesan únicamente en este navegador.</p>
        <div className="inline">
          <label>
            Tipo de ejemplo
            <select value={kind} onChange={(e) => setKind(e.target.value as ExampleKind)}>
              <option value="api">OpenAPI en YAML</option>
              <option value="schema">JSON Schema en JSON</option>
            </select>
          </label>
          <button onClick={() => loadExample(false)}>Ejemplo compatible</button>
          <button onClick={() => loadExample(true)}>Ejemplo con cambios incompatibles</button>
          <label>
            Contexto para JSON Schema
            <select value={context} onChange={(e) => {
              const next = e.target.value as SchemaContext;
              setContext(next);
              invalidate();
            }}>
              <option value="request">Solicitud</option>
              <option value="response">Respuesta</option>
              <option value="both">Solicitud y respuesta</option>
            </select>
          </label>
        </div>
        <p className="muted">En OpenAPI y Swagger, el contexto se obtiene de cada operación. El selector de contexto solo se aplica a JSON Schema.</p>
      </section>

      <section className="panel">
        <div className="two">
          {(["before", "after"] as const).map((side) => (
            <div className="tools-editor" key={side}>
              <label>
                {side === "before" ? "Documento anterior" : "Documento nuevo"}
                <textarea
                  className="mono"
                  rows={16}
                  spellCheck={false}
                  placeholder={side === "before" ? "Pega aquí la versión actual en JSON o YAML" : "Pega aquí la versión propuesta en JSON o YAML"}
                  value={side === "before" ? before : after}
                  onChange={(e) => edit(side, e.target.value)}
                />
              </label>
              <label>
                Subir archivo {side === "before" ? "anterior" : "nuevo"} (.json, .yaml, .yml)
                <input
                  type="file"
                  accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
                  onChange={(e) => {
                    void upload(side, e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
              {loading[side] && <p className="muted" role="status">Leyendo archivo…</p>}
            </div>
          ))}
        </div>
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => compare()}>Comparar documentos</button>
          <button disabled={busy || (!before && !after)} onClick={swap}>Intercambiar</button>
          <button disabled={!busy && !before && !after && !error} onClick={clear}>Limpiar</button>
        </div>
        {error && <div className="tools-error"><ErrorBox error={error} /></div>}
      </section>

      <section className="panel" aria-live="polite">
        <div className="section-head">
          <h2>Resultado de la comparación</h2>
          {result && (
            <button onClick={() => download("comparacion-contratos.md", contractReport(result, filter))}>
              Descargar informe Markdown
            </button>
          )}
        </div>
        {!result && <p className="muted">{error ? "Corrige el error y vuelve a comparar los documentos." : "Carga un ejemplo o ingresa dos documentos y pulsa «Comparar documentos»."}</p>}
        {result && (
          <>
            <p className="muted">{result.beforeKind} → {result.afterKind} · {limaDate(result.createdAt)}</p>
            <div className="stats">
              <div><strong className={count("breaking") ? "error" : ""}>{count("breaking")}</strong><span>{count("breaking") === 1 ? "cambio incompatible" : "cambios incompatibles"}</span></div>
              <div><strong>{count("warning")}</strong><span>{count("warning") === 1 ? "advertencia" : "advertencias"}</span></div>
              <div><strong>{count("info")}</strong><span>{count("info") === 1 ? "cambio compatible" : "cambios compatibles"}</span></div>
            </div>
            <div className="filters spaced" role="group" aria-label="Filtrar por severidad">
              <button className={filter === "all" ? "active" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>Todos ({result.changes.length})</button>
              {(["breaking", "warning", "info"] as const).map((s) => (
                <button key={s} className={filter === s ? "active" : ""} aria-pressed={filter === s} onClick={() => setFilter(s)}>
                  {s === "breaking" ? "Incompatibles" : s === "warning" ? "Advertencias" : "Compatibles"} ({count(s)})
                </button>
              ))}
            </div>
            {result.changes.length === 0 && <p className="pass">No se detectaron cambios entre los documentos.</p>}
            {result.changes.length > 0 && visible.length === 0 && <p className="muted">No hay cambios con la severidad seleccionada.</p>}
            {visible.length > 0 && (
              <ul className="findings">
                {visible.map((c, i) => (
                  <li key={i}>
                    <div className="tags">
                      <span className={`severity ${c.severity === "breaking" ? "alta" : c.severity === "warning" ? "media" : "baja"}`}>{SEVERITY_LABELS[c.severity]}</span>
                      <span className="pill">{CONTEXT_LABELS[c.context]}</span>
                    </div>
                    <p><strong>{c.message}</strong></p>
                    <p className="mono tools-break">{c.location}</p>
                    {(c.before !== undefined || c.after !== undefined) && (
                      <p className="code mono">{c.before ?? "—"} → {c.after ?? "—"}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="muted">El informe descargado incluye los cambios del filtro seleccionado.</p>
          </>
        )}
      </section>
    </main>
  );
}
