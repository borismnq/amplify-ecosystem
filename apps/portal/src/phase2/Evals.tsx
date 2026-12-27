import { useEffect, useState } from "react";
import { getJSON, postJSON } from "../api";
import { ErrorBox, errorText, formatDate, Mode, useAction } from "./common";

interface Prompt { id: number; name: string; version: number; template: string; createdAt: string }
type Check = "contains" | "not_contains" | "json" | "max_words";
interface Case { input: string; check: Check; expected: string }
interface Variant {
  label: string;
  prompt: Prompt;
  passed: number;
  total: number;
  score: number;
  avgLatencyMs: number;
  results: Array<Case & { output: string; passed: boolean; latencyMs: number; cached: boolean; model: string }>;
}
interface Evaluation { id: number; name: string; createdAt: string; result: { variants: Variant[]; winner: string; mode: string } }

const CHECKS: Record<Check, string> = {
  contains: "Contiene todas estas palabras",
  not_contains: "No contiene estas palabras",
  json: "Es JSON válido",
  max_words: "Máximo de palabras",
};

const initialCases: Case[] = [
  { input: "PostgreSQL guarda los datos. Lambda ejecuta los servicios. Amplify publica el frontend.", check: "contains", expected: "PostgreSQL, Lambda" },
  { input: "El gateway registra cada llamada al modelo y reutiliza las respuestas guardadas en caché para reducir el consumo.", check: "max_words", expected: "8" },
];

export default function Evals() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [evals, setEvals] = useState<Evaluation[]>([]);
  const [current, setCurrent] = useState<Evaluation | null>(null);
  const [name, setName] = useState("Resumen técnico");
  const [template, setTemplate] = useState("Resume en máximo 8 palabras: {{input}}");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [cases, setCases] = useState<Case[]>(initialCases);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const { busy, error, setError, run } = useAction();

  async function load() {
    try {
      const [p, e] = await Promise.all([getJSON("/api/evals/v1/prompts"), getJSON("/api/evals/v1/evaluations")]);
      const list: Prompt[] = p.prompts ?? [];
      setPrompts(list);
      setEvals(e.evaluations ?? []);
      const sorted = [...list].sort((x, y) => x.id - y.id);
      setA((prev) => prev || (sorted[0] ? String(sorted[0].id) : ""));
      setB((prev) => prev || (sorted[1] ? String(sorted[1].id) : ""));
      setLoadError("");
      return list;
    } catch (err) {
      setLoadError(errorText(err));
      return [];
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function save() {
    await run(async () => {
      const created: Prompt = await postJSON("/api/evals/v1/prompts", { name, template });
      await load();
      if (!a) setA(String(created.id));
      else if (!b && a !== String(created.id)) setB(String(created.id));
    });
  }

  async function createExamples() {
    await run(async () => {
      const first: Prompt = await postJSON("/api/evals/v1/prompts", { name: "Resumen técnico", template: "Resume en máximo 8 palabras: {{input}}" });
      const second: Prompt = await postJSON("/api/evals/v1/prompts", { name: "Resumen técnico", template: "Devuelve una lista con viñetas: {{input}}" });
      await load();
      setA(String(first.id));
      setB(String(second.id));
    });
  }

  async function compare() {
    if (a === b) {
      setError("Elige dos versiones de prompt distintas.");
      return;
    }
    await run(async () => {
      const data = await postJSON("/api/evals/v1/evaluations", { promptA: Number(a), promptB: Number(b), cases });
      setCurrent(data);
      await load();
    });
  }

  function updateCase(i: number, patch: Partial<Case>) {
    setCases(cases.map((c, j) => j === i ? { ...c, ...patch } : c));
  }

  const label = (p: Prompt) => `${p.name} · v${p.version}`;
  const find = (id: string) => prompts.find((p) => String(p.id) === id);

  return (
    <main className="stack">
      <section className="panel">
        <h2>Prompt & Eval Studio</h2>
        <p className="muted">Guarda versiones de un prompt y compáralas con los mismos casos de prueba. Usa <code>{"{{input}}"}</code> donde debe ir la entrada. En modo local se reconocen instrucciones como «resume», «lista», «JSON», «palabras clave» y «máximo N palabras».</p>
        {loading && <p className="muted">Cargando…</p>}
        <ErrorBox error={loadError} />
        {!loading && !loadError && prompts.length === 0 && (
          <p><button disabled={busy} onClick={() => void createExamples()}>Crear dos versiones de ejemplo</button></p>
        )}
      </section>

      <div className="split">
        <section>
          <h3>Nueva versión</h3>
          <label>Nombre del prompt<input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
          <label>Plantilla<textarea rows={5} value={template} onChange={(e) => setTemplate(e.target.value)} maxLength={3000} /></label>
          <button disabled={busy || !name.trim() || !template.trim()} onClick={() => void save()}>Guardar versión</button>
          <h3 className="spaced">Versiones guardadas</h3>
          {prompts.length === 0 && <p className="muted">Aún no hay prompts guardados.</p>}
          <ul className="choices">
            {prompts.map((p) => (
              <li key={p.id}>
                <button className="choice" onClick={() => { setName(p.name); setTemplate(p.template); }}>
                  <strong>{label(p)}</strong><span>{p.template}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3>Comparación A/B</h3>
          <div className="two">
            <label>Variante A
              <select value={a} onChange={(e) => setA(e.target.value)}>
                <option value="">Selecciona</option>
                {prompts.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
              </select>
            </label>
            <label>Variante B
              <select value={b} onChange={(e) => setB(e.target.value)}>
                <option value="">Selecciona</option>
                {prompts.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
              </select>
            </label>
          </div>
          {find(a) && <p className="muted"><strong>A:</strong> {find(a)!.template}</p>}
          {find(b) && <p className="muted"><strong>B:</strong> {find(b)!.template}</p>}

          {cases.map((c, i) => (
            <fieldset key={i}>
              <legend>Caso {i + 1}</legend>
              <label>Entrada<textarea rows={2} value={c.input} onChange={(e) => updateCase(i, { input: e.target.value })} maxLength={2000} /></label>
              <div className="two">
                <label>Comprobación
                  <select value={c.check} onChange={(e) => updateCase(i, { check: e.target.value as Check })}>
                    {Object.entries(CHECKS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                {c.check !== "json" && (
                  <label>{c.check === "max_words" ? "Número de palabras" : "Palabras separadas por comas"}
                    <input value={c.expected} onChange={(e) => updateCase(i, { expected: e.target.value })} maxLength={500} />
                  </label>
                )}
              </div>
              {cases.length > 1 && <button disabled={busy} onClick={() => setCases(cases.filter((_, j) => j !== i))}>Quitar caso</button>}
            </fieldset>
          ))}
          <div className="actions">
            <button disabled={busy || cases.length >= 8} onClick={() => setCases([...cases, { input: "", check: "contains", expected: "" }])}>Agregar caso</button>
            <button className="primary" disabled={busy || !a || !b || cases.some((c) => !c.input.trim())} onClick={() => void compare()}>
              {busy ? "Procesando…" : "Ejecutar comparación"}
            </button>
          </div>
          <ErrorBox error={error} />
        </section>
      </div>

      {current && (
        <section className="panel">
          <div className="section-head">
            <div>
              <h3>{current.result.winner === "empate" ? "Resultado: empate" : `Resultado: gana la variante ${current.result.winner}`}</h3>
              <Mode mode={current.result.mode} />
            </div>
            <small>{formatDate(current.createdAt)}</small>
          </div>
          <div className="two spaced">
            {current.result.variants.map((v) => (
              <div key={v.label}>
                <h3>{v.label} · {label(v.prompt)}</h3>
                <p className="muted">{v.passed} de {v.total} casos aprobados ({v.score}%) · latencia media {v.avgLatencyMs} ms</p>
                <ul className="findings">
                  {v.results.map((r, i) => (
                    <li key={i}>
                      <strong className={r.passed ? "pass" : "error"}>Caso {i + 1}: {r.passed ? "aprobado" : "fallido"}</strong>
                      <pre className="code">{r.output}</pre>
                      <small>{CHECKS[r.check as Check]}{r.check !== "json" ? `: ${r.expected}` : ""}</small>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="panel">
        <h3>Comparaciones anteriores</h3>
        {evals.length === 0 ? <p className="muted">Todavía no hay comparaciones.</p> : (
          <ul className="history">
            {evals.map((e) => (
              <li key={e.id}>
                <button className={current?.id === e.id ? "choice selected" : "choice"} onClick={() => setCurrent(e)}>
                  <strong>{e.name}</strong>
                  <small>{formatDate(e.createdAt)} · {e.result.winner === "empate" ? "empate" : `gana ${e.result.winner}`}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
