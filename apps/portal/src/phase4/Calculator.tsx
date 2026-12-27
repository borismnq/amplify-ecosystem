import { useMemo, useRef, useState } from "react";
import { getJSON } from "../api";
import { download, ErrorBox, Mode } from "../phase2/common";
import { limaDate } from "./contract";
import {
  calculate, calculatorReport, defaultScenario, formatNumber, importTraceSummary,
  LIMITS, money, newBackend, newBranch, newLlm, plural, PRICE_NOTE, PRICES,
  readScenarios, USAGE_FIELDS, writeScenarios,
  type Backend, type LlmRow, type PriceKey, type SavedScenario, type Scenario, type UsageKey,
} from "./calculator";

function NumberField({ label, value, onChange, max, integer = false }: {
  label: string; value: string; onChange: (value: string) => void; max?: number; integer?: boolean;
}) {
  const n = Number(value);
  const invalid = value.trim() === "" || !Number.isFinite(n) || n < 0 || (max !== undefined && n > max) || (integer && !Number.isInteger(n));
  return (
    <label>
      {label}
      <input
        type="number"
        inputMode="decimal"
        min={0}
        max={max}
        step={integer ? 1 : "any"}
        value={value}
        aria-invalid={invalid}
        className={invalid ? "tools-invalid" : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export default function Calculator() {
  const [s, setS] = useState<Scenario>(defaultScenario);
  const [saved, setSaved] = useState<SavedScenario[]>(() => {
    try {
      return readScenarios(window.localStorage);
    } catch {
      return [];
    }
  });
  const [storageError, setStorageError] = useState(() => {
    try {
      readScenarios(window.localStorage);
      return "";
    } catch (err) {
      return err instanceof Error ? err.message : "No se pudo acceder al almacenamiento local.";
    }
  });
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState("");
  const [traceNotice, setTraceNotice] = useState("");
  const traceVersion = useRef(0);

  const output = useMemo(() => {
    try {
      return { calculation: calculate(s), error: "" };
    } catch (err) {
      return { calculation: null, error: err instanceof Error ? err.message : "No se pudo calcular el escenario." };
    }
  }, [s]);
  const c = output.calculation;

  function usage(key: UsageKey, value: string) {
    setS((prev) => ({ ...prev, usage: { ...prev.usage, [key]: value } }));
  }
  function field(key: UsageKey) {
    const f = USAGE_FIELDS[key];
    return <NumberField key={key} label={f.label} value={s.usage[key]} integer={"integer" in f && f.integer} onChange={(v) => usage(key, v)} />;
  }
  function updateBackend(id: string, patch: Partial<Backend>) {
    setS((prev) => ({ ...prev, backends: prev.backends.map((b) => b.id === id ? { ...b, ...patch } : b) }));
  }
  function updateLlm(id: string, patch: Partial<LlmRow>) {
    setS((prev) => ({ ...prev, llm: prev.llm.map((r) => r.id === id ? { ...r, ...patch } : r) }));
  }

  function cancelTrace() {
    traceVersion.current++;
    setTraceLoading(false);
    setTraceError("");
    setTraceNotice("");
  }

  async function loadTrace() {
    const version = ++traceVersion.current;
    setTraceLoading(true);
    setTraceError("");
    setTraceNotice("");
    try {
      const data: unknown = await getJSON("/api/evals/v1/trace-summary");
      if (version !== traceVersion.current) return;
      // Valida antes de modificar el estado.
      importTraceSummary(data, []);
      const rows = importTraceSummary(data, s.llm);
      if (!rows.length) {
        setTraceNotice("No hay llamadas registradas en los últimos 30 días. Se conservaron las filas actuales de LLM.");
        return;
      }
      setS((prev) => ({ ...prev, llm: importTraceSummary(data, prev.llm) }));
      setTraceNotice(`Se ${rows.length === 1 ? "cargó 1 fila" : `cargaron ${rows.length} filas`} con el uso de los últimos 30 días. El resumen solo informa el total de tokens: se colocó ese total como entrada y se conservaron tus precios. Ajusta la distribución entre entrada y salida si la conoces.`);
    } catch (err) {
      if (version !== traceVersion.current) return;
      const message = err instanceof TypeError ? "No se pudo conectar con el servicio." : err instanceof Error ? err.message : "Ocurrió un error inesperado.";
      setTraceError(`${message} Puedes seguir usando la calculadora con valores manuales.`);
    } finally {
      if (version === traceVersion.current) setTraceLoading(false);
    }
  }

  function save() {
    setNotice("");
    setStorageError("");
    const trimmed = name.trim();
    if (!trimmed) {
      setStorageError("Escribe un nombre para guardar el escenario.");
      return;
    }
    try {
      calculate(s);
      const current = readScenarios(window.localStorage);
      const exists = current.some((x) => x.name === trimmed);
      const entry = { name: trimmed, savedAt: new Date().toISOString(), scenario: s };
      const next = exists ? current.map((x) => x.name === trimmed ? entry : x) : [...current, entry];
      writeScenarios(window.localStorage, next);
      setSaved(next);
      setSelected(trimmed);
      setNotice(exists ? `Se actualizó el escenario «${trimmed}».` : `Se guardó el escenario «${trimmed}» en este navegador.`);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "No se pudo guardar el escenario.");
    }
  }

  function load() {
    setNotice("");
    setStorageError("");
    try {
      const current = readScenarios(window.localStorage);
      setSaved(current);
      const entry = current.find((x) => x.name === selected);
      if (!entry) throw new Error("El escenario seleccionado ya no está disponible.");
      cancelTrace();
      setS(entry.scenario);
      setName(entry.name);
      setNotice(`Se cargó el escenario «${entry.name}».`);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "No se pudo cargar el escenario.");
    }
  }

  function remove() {
    setNotice("");
    setStorageError("");
    try {
      const current = readScenarios(window.localStorage);
      const next = current.filter((x) => x.name !== selected);
      writeScenarios(window.localStorage, next);
      setSaved(next);
      setSelected("");
      setNotice(`Se eliminó el escenario «${selected}».`);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : "No se pudo eliminar el escenario.");
    }
  }

  return (
    <main className="stack tools">
      <section className="panel">
        <div className="section-head">
          <div>
            <p className="eyebrow">A14</p>
            <h2>Calculadora de Amplify Basic y LLM</h2>
          </div>
          <Mode mode="local" />
        </div>
        <p>Estima el consumo mensual frente a las cuotas de Amplify Basic, Lambda y tu presupuesto de tokens. Los resultados se actualizan al editar los valores.</p>
        <p className="notice">{PRICE_NOTE}</p>
        <div className="actions">
          <button onClick={() => { cancelTrace(); setS(defaultScenario()); }}>Restablecer ejemplo</button>
          <button className="primary" disabled={!c} onClick={() => { if (c) download("estimacion-amplify-llm.md", calculatorReport(s, c)); }}>Descargar informe Markdown</button>
        </div>
      </section>

      <section className="panel" aria-live="polite">
        <h2>Resumen mensual</h2>
        {output.error && (
          <div className="tools-error">
            <ErrorBox error={"Corrige los campos para ver la estimación.\n" + output.error} />
          </div>
        )}
        {c && (
          <>
            <div className="stats">
              <div><strong>{money(c.infraCost)}</strong><span>infraestructura sobre las cuotas gratuitas</span></div>
              <div><strong>{money(c.llmCost)}</strong><span>costo estimado de LLM</span></div>
              <div><strong>{money(c.totalCost)}</strong><span>total mensual estimado</span></div>
            </div>
            {c.warnings.length > 0 ? (
              <ul className="plain tools-warnings">
                {c.warnings.map((w, i) => <li key={i} className={w.severity === "exceeded" ? "error" : "tools-warning"}>{w.message}</li>)}
              </ul>
            ) : <p className="pass">El consumo está dentro de los límites y por debajo del 80 % de cada cuota.</p>}
            <div className="table-wrap">
              <table className="tools-table">
                <thead>
                  <tr><th>Recurso</th><th>Uso mensual</th><th>Límite</th><th>Exceso</th><th>Costo estimado</th></tr>
                </thead>
                <tbody>
                  {c.metrics.map((m) => (
                    <tr key={m.key} className={`tools-${m.status}`}>
                      <td>
                        {m.label}
                        <progress max={100} value={Number.isFinite(m.percent) ? Math.min(100, m.percent) : 100} aria-label={`Uso de ${m.label}`} />
                      </td>
                      <td>{formatNumber(m.used)} {m.unit}</td>
                      <td>{formatNumber(m.limit)} {m.unit}</td>
                      <td>{formatNumber(m.excess)} {m.unit}</td>
                      <td>{m.cost === null ? "—" : money(m.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">Las advertencias aparecen desde el 80 % de cada límite. El almacenamiento se cobra según el exceso total de la cuenta; el límite de cada rama se muestra por separado.</p>
          </>
        )}
      </section>

      <section className="panel">
        <h2>Aplicaciones, compilación y SSR</h2>
        <p className="muted">Toda la cuenta comparte 5 vCPU-horas y 400 GB-horas al mes para compilaciones y SSR. El plan incluye 25 aplicaciones.</p>
        <div className="tools-fields">{field("apps")}</div>
        <label className="tools-check">
          <input type="checkbox" checked={s.prebuilt} onChange={(e) => setS((prev) => ({ ...prev, prebuilt: e.target.checked }))} />
          Desplegar aplicaciones precompiladas
        </label>
        <p className="muted">Los despliegues precompilados consumen 0 horas de compilación de Amplify. El consumo de SSR se mantiene.</p>
        <div className="two">
          <fieldset>
            <legend>Compilación</legend>
            <div className="tools-fields">{field("buildHours")}{field("buildCpu")}{field("buildMemory")}</div>
          </fieldset>
          <fieldset>
            <legend>SSR</legend>
            <div className="tools-fields">{field("ssrHours")}{field("ssrCpu")}{field("ssrMemory")}</div>
          </fieldset>
        </div>
        {c && (
          <p className="code">
            Compilación: {formatNumber(c.buildCpu)} vCPU-horas y {formatNumber(c.buildMemory)} GB-horas.
            {" "}SSR: {formatNumber(c.ssrCpu)} vCPU-horas y {formatNumber(c.ssrMemory)} GB-horas.
            {s.prebuilt && ` El despliegue precompilado evita ${formatNumber(c.savedBuildCpu)} vCPU-horas y ${formatNumber(c.savedBuildMemory)} GB-horas.`}
          </p>
        )}
      </section>

      <section className="panel">
        <h2>Backends</h2>
        <p className="muted">El plan incluye 2 backends, cada uno con 100 BCU-horas al mes. Un backend activo consume al menos 0,5 BCU, por lo que 100 BCU-horas equivalen a unas 200 horas activo. Duerme después de 5 minutos sin tráfico y se pausa tras 7 días de inactividad.</p>
        {s.backends.length === 0 && <p className="muted">No hay backends en este escenario.</p>}
        {s.backends.map((b, i) => {
          const r = c?.backends.find((x) => x.id === b.id);
          return (
            <fieldset key={b.id}>
              <legend>Backend {i + 1}</legend>
              <div className="tools-fields">
                <label>Nombre<input value={b.name} onChange={(e) => updateBackend(b.id, { name: e.target.value })} /></label>
                <NumberField label="Horas con tráfico al mes" value={b.activeHours} max={730} onChange={(v) => updateBackend(b.id, { activeHours: v })} />
                <NumberField label="Periodos de actividad al mes" value={b.sessions} integer onChange={(v) => updateBackend(b.id, { sessions: v })} />
                <NumberField label="BCU mientras está activo" value={b.bcu} onChange={(v) => updateBackend(b.id, { bcu: v })} />
                <NumberField label="Días desde la última actividad" value={b.inactiveDays} onChange={(v) => updateBackend(b.id, { inactiveDays: v })} />
              </div>
              {r && <p className="muted">{formatNumber(r.awakeHours)} horas activo, incluidos {LIMITS.sleepMinutes} minutos de espera por periodo · {formatNumber(r.bcuHours)} BCU-horas{r.paused ? " · en pausa" : ""}</p>}
              <button onClick={() => setS((prev) => ({ ...prev, backends: prev.backends.filter((x) => x.id !== b.id) }))}>Quitar backend {i + 1}</button>
            </fieldset>
          );
        })}
        <p className="muted">Cada periodo de actividad termina con 5 minutos de espera. Si tus horas ya incluyen esa espera, ingresa 0 periodos. Se estima un mes de 730 horas.</p>
        <button onClick={() => setS((prev) => ({ ...prev, backends: [...prev.backends, newBackend(prev.backends.length + 1)] }))}>Agregar backend</button>
      </section>

      <section className="panel">
        <h2>Almacenamiento, CDN y Lambda</h2>
        <h3>Base de datos</h3>
        <p className="muted">Cada rama incluye 1 GiB y la cuenta incluye 2 GB en total. Para sumar el consumo de la cuenta se convierte 1 GiB a 1,073741824 GB.</p>
        {s.branches.length === 0 && <p className="muted">No hay ramas de base de datos en este escenario.</p>}
        {s.branches.map((b, i) => (
          <div className="tools-branch" key={b.id}>
            <label>Rama {i + 1}<input value={b.name} onChange={(e) => setS((prev) => ({ ...prev, branches: prev.branches.map((x) => x.id === b.id ? { ...x, name: e.target.value } : x) }))} /></label>
            <NumberField label="Almacenamiento (GiB)" value={b.storage} onChange={(v) => setS((prev) => ({ ...prev, branches: prev.branches.map((x) => x.id === b.id ? { ...x, storage: v } : x) }))} />
            <button onClick={() => setS((prev) => ({ ...prev, branches: prev.branches.filter((x) => x.id !== b.id) }))}>Quitar rama {i + 1}</button>
          </div>
        ))}
        <button onClick={() => setS((prev) => ({ ...prev, branches: [...prev.branches, newBranch(prev.branches.length + 1)] }))}>Agregar rama</button>
        <h3 className="spaced">CDN</h3>
        <div className="tools-fields">{field("cdnGB")}{field("cdnRequests")}</div>
        <h3 className="spaced">Lambda</h3>
        <p className="muted">La capa gratuita incluye 1 millón de invocaciones y 400 000 GB-segundos al mes. Los GB-segundos se calculan multiplicando las invocaciones por su duración y por la memoria asignada.</p>
        <div className="tools-fields">{field("lambdaRequests")}{field("lambdaDuration")}{field("lambdaMemory")}</div>
      </section>

      <section className="panel">
        <h2>Uso de LLM</h2>
        <p className="muted">Los precios de cada fila son USD por millón de tokens. Los valores iniciales son hipotéticos y editables.</p>
        <div className="tools-fields">{field("tokenBudget")}{field("moneyBudget")}</div>
        <div className="actions">
          <button disabled={traceLoading} onClick={() => void loadTrace()}>{traceLoading ? "Cargando uso real…" : "Cargar uso real de los últimos 30 días"}</button>
        </div>
        <p className="muted">Esta acción opcional reemplaza las filas de LLM por el resumen del servicio de evaluaciones. La calculadora funciona sin conexión a ese servicio.</p>
        {traceLoading && <p role="status" className="muted">Consultando el resumen de llamadas…</p>}
        <ErrorBox error={traceError} />
        {traceNotice && <p className="notice" role="status">{traceNotice}</p>}
        {s.llm.length === 0 && <p className="muted">No hay filas de uso de LLM. Agrega una para estimar tokens y costos.</p>}
        {s.llm.map((r, i) => {
          const result = c?.llm.find((x) => x.id === r.id);
          return (
            <fieldset key={r.id}>
              <legend>LLM {i + 1}</legend>
              <div className="tools-fields">
                <label>Nombre o modelo<input value={r.name} onChange={(e) => updateLlm(r.id, { name: e.target.value })} /></label>
                <NumberField label="Llamadas al mes" value={r.calls} integer onChange={(v) => updateLlm(r.id, { calls: v })} />
                <NumberField label="Tokens de entrada por llamada" value={r.input} onChange={(v) => updateLlm(r.id, { input: v })} />
                <NumberField label="Tokens de salida por llamada" value={r.output} onChange={(v) => updateLlm(r.id, { output: v })} />
                <NumberField label="Aciertos de caché (%)" value={r.cache} max={100} onChange={(v) => updateLlm(r.id, { cache: v })} />
                <label>
                  Tipo de caché
                  <select value={r.cacheMode} onChange={(e) => updateLlm(r.id, { cacheMode: e.target.value as LlmRow["cacheMode"] })}>
                    <option value="response">Respuesta completa: sin costo</option>
                    <option value="input">Solo entrada: tarifa de caché</option>
                  </select>
                </label>
                <NumberField label="Precio de entrada (USD/millón)" value={r.inputPrice} onChange={(v) => updateLlm(r.id, { inputPrice: v })} />
                <NumberField label="Precio de entrada en caché (USD/millón)" value={r.cachedPrice} onChange={(v) => updateLlm(r.id, { cachedPrice: v })} />
                <NumberField label="Precio de salida (USD/millón)" value={r.outputPrice} onChange={(v) => updateLlm(r.id, { outputPrice: v })} />
              </div>
              {result && <p className="muted">{formatNumber(result.totalTokens)} tokens · {money(result.cost)} · ahorro por caché: {money(result.savings)}</p>}
              <button onClick={() => setS((prev) => ({ ...prev, llm: prev.llm.filter((x) => x.id !== r.id) }))}>Quitar fila de LLM {i + 1}</button>
            </fieldset>
          );
        })}
        <button onClick={() => setS((prev) => ({ ...prev, llm: [...prev.llm, newLlm(prev.llm.length + 1)] }))}>Agregar fila de LLM</button>
        {c && (
          <p className="code">
            Total: {formatNumber(c.tokens)} tokens de un presupuesto de {formatNumber(Number(s.usage.tokenBudget))}.
            {" "}La caché evita {formatNumber(c.savedTokens)} tokens y ahorra {money(c.llmSavings)}.
            {" "}El costo de LLM se calcula sin cuota gratuita.
          </p>
        )}
      </section>

      <section className="panel">
        <details>
          <summary>Editar precios unitarios de infraestructura (USD)</summary>
          <p className="notice spaced">{PRICE_NOTE}</p>
          <div className="tools-fields">
            {(Object.keys(PRICES) as PriceKey[]).map((key) => (
              <NumberField key={key} label={PRICES[key].label} value={s.prices[key]} onChange={(v) => setS((prev) => ({ ...prev, prices: { ...prev.prices, [key]: v } }))} />
            ))}
          </div>
          <button onClick={() => setS((prev) => ({ ...prev, prices: defaultScenario().prices }))}>Restablecer precios de infraestructura</button>
        </details>
      </section>

      <section className="panel">
        <h2>Escenarios guardados</h2>
        <p className="muted">Los escenarios se guardan solo en este navegador. Guardar con un nombre existente actualiza ese escenario.</p>
        <div className="inline">
          <label>Nombre del escenario<input value={name} maxLength={100} placeholder="Por ejemplo, producción en enero" onChange={(e) => setName(e.target.value)} /></label>
          <button onClick={save} disabled={!c}>Guardar escenario</button>
        </div>
        {saved.length > 0 ? (
          <div className="inline">
            <label>
              Escenario guardado ({plural(saved.length, "escenario", "escenarios")})
              <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                <option value="">Selecciona un escenario</option>
                {saved.map((x) => <option key={x.name} value={x.name}>{x.name} · {limaDate(x.savedAt)}</option>)}
              </select>
            </label>
            <button disabled={!selected} onClick={load}>Cargar escenario</button>
            <button disabled={!selected} onClick={remove}>Eliminar escenario</button>
          </div>
        ) : <p className="muted">Todavía no hay escenarios guardados.</p>}
        <ErrorBox error={storageError} />
        {notice && <p className="pass" role="status">{notice}</p>}
      </section>
    </main>
  );
}
