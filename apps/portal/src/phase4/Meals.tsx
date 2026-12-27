import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { ErrorBox, errorText, Mode, useAction } from "../phase2/common";
import "./health.css";

type Slot = "desayuno" | "almuerzo" | "cena" | "snack";
const SLOTS: Record<Slot, string> = {
  desayuno: "Desayuno", almuerzo: "Almuerzo", cena: "Cena", snack: "Snack",
};
const API = "/api/agents/v1/meals";

interface Settings {
  sodiumLimit: number;
  servings: number;
  excluded: string[];
  diet: "todas" | "vegetariana" | "vegana";
  peruvian: boolean;
  quick: boolean;
  favorites: string[];
  adaptToHealth: boolean;
  startDate: string | null;
}
interface Ingredient { key: string; name: string; amount: number; unit: string }
interface Meal {
  id: string;
  slot: Slot;
  name: string;
  sodium: number;
  calories: number;
  peruvian: boolean;
  quick: boolean;
  preparation: string;
  ingredients: Ingredient[];
}
interface Week {
  count: number;
  pressureCount: number;
  systolic: number | null;
  diastolic: number | null;
  weight: number | null;
  ankleTotal: number;
  category: { key: string; label: string } | null;
}
interface Context {
  week: Week;
  month: Week;
  latestPressure: { recordedAt: string; systolic: number; diastolic: number } | null;
  latestWeight: number | null;
  severe: boolean;
  adapted: boolean;
  effectiveLimit: number;
  notes: string[];
}
interface Plan {
  id: number | null;
  title: string;
  settings: Settings;
  days: { date: string; meals: Meal[]; sodium: number; calories: number }[];
  health: Context;
  mode: string;
  notice: string | null;
  averageSodium: number;
  averageCalories: number;
  shopping: Ingredient[];
  checked: string[];
}
interface HistoryItem {
  id: number;
  title: string;
  createdAt: string;
  mode: string;
  servings: number;
}
interface Suggestions {
  mode: string;
  notice: string | null;
  suggestions: { day: number; slot: Slot; meal: Meal; source: string }[];
}
interface Form {
  sodiumLimit: string;
  servings: string;
  excluded: string;
  diet: Settings["diet"];
  peruvian: boolean;
  quick: boolean;
  favorites: string;
  adaptToHealth: boolean;
  startDate: string;
  useLLM: boolean;
}

function today() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function initialForm(): Form {
  return {
    sodiumLimit: "2000", servings: "1", excluded: "", diet: "todas",
    peruvian: true, quick: false, favorites: "", adaptToHealth: true,
    startDate: today(), useLLM: false,
  };
}
function formOf(s: Settings): Form {
  return {
    sodiumLimit: String(s.sodiumLimit), servings: String(s.servings),
    excluded: s.excluded.join(", "), diet: s.diet, peruvian: s.peruvian,
    quick: s.quick, favorites: s.favorites.join(", "), adaptToHealth: s.adaptToHealth,
    startDate: s.startDate ?? today(), useLLM: false,
  };
}
function list(value: string) {
  return [...new Set(value.split(/[,\n]/).map((v) => v.trim()).filter(Boolean))];
}
function n(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("es-PE", { maximumFractionDigits: 1 });
}
function day(value: string) {
  const label = new Date(`${value}T12:00:00-05:00`).toLocaleDateString("es-PE", {
    timeZone: "America/Lima", weekday: "long", day: "numeric", month: "long",
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}
function timestamp(value: string) {
  return new Date(value).toLocaleString("es-PE", {
    timeZone: "America/Lima", dateStyle: "short", timeStyle: "short",
  });
}
function quantity(i: Ingredient) {
  if (i.amount >= 1000) return `${n(i.amount / 1000)} ${i.unit === "ml" ? "l" : "kg"}`;
  return `${n(i.amount)} ${i.unit}`;
}
function content(p: Plan) {
  return {
    settings: p.settings,
    days: p.days.map((d) => d.meals.map((m) => m.id)),
    mode: p.mode,
    checked: p.checked,
  };
}
function reference(p: Plan) {
  return p.id != null ? { planId: p.id } : { content: content(p) };
}
function parse(f: Form): Settings & { useLLM: boolean } {
  const sodiumLimit = Number(f.sodiumLimit);
  const servings = Number(f.servings);
  if (!Number.isInteger(sodiumLimit) || sodiumLimit < 300 || sodiumLimit > 2300) {
    throw new Error("Ingresa un límite diario de sodio entre 300 y 2300 mg, en números enteros.");
  }
  if (!Number.isInteger(servings) || servings < 1 || servings > 12) {
    throw new Error("Ingresa entre 1 y 12 porciones, en números enteros.");
  }
  const excluded = list(f.excluded), favorites = list(f.favorites);
  if (excluded.length > 30 || favorites.length > 20) throw new Error("Ingresa hasta 30 ingredientes excluidos y hasta 20 preferencias.");
  if ([...excluded, ...favorites].some((v) => v.length > 60)) throw new Error("Cada ingrediente o preferencia puede tener hasta 60 caracteres.");
  if (!f.startDate) throw new Error("Selecciona la fecha de inicio del menú.");
  return {
    sodiumLimit, servings, excluded, favorites, diet: f.diet,
    peruvian: f.peruvian, quick: f.quick, adaptToHealth: f.adaptToHealth,
    startDate: f.startDate, useLLM: f.useLLM,
  };
}

export default function Meals({ onNavigate }: { onNavigate?: (path: string) => void }) {
  const [form, setForm] = useState<Form>(initialForm);
  const [context, setContext] = useState<Context | null>(null);
  const [contextError, setContextError] = useState("");
  const [contextLoading, setContextLoading] = useState(true);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [title, setTitle] = useState("");
  const [selectedDay, setSelectedDay] = useState(0);
  const [showShopping, setShowShopping] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const action = useAction();
  const planRef = useRef<HTMLElement>(null);

  async function loadContext() {
    setContextLoading(true);
    setContextError("");
    try {
      setContext(await getJSON(`${API}/context`));
    } catch (err) {
      setContext(null);
      setContextError(errorText(err));
    } finally {
      setContextLoading(false);
    }
  }
  async function loadHistory() {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const result = await getJSON(`${API}/plans`);
      setHistory(result.plans);
    } catch (err) {
      setHistoryError(errorText(err));
    } finally {
      setHistoryLoading(false);
    }
  }
  useEffect(() => {
    void loadContext();
    void loadHistory();
  }, []);

  function set<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }
  function show(p: Plan) {
    setPlan(p);
    setTitle(p.title);
    setSelectedDay(0);
    setSuggestions(null);
    setShowShopping(false);
  }
  function clear() {
    setStatus("");
    action.setError("");
  }

  async function generate(e: FormEvent) {
    e.preventDefault();
    clear();
    setPlan(null);
    setSuggestions(null);
    setShowShopping(false);
    await action.run(async () => {
      const settings = parse(form);
      const result: Plan = await postJSON(`${API}/generate`, settings);
      show(result);
      setContext(result.health);
      setContextError("");
      setStatus("Menú generado. Guárdalo para volver a abrirlo más adelante.");
    });
  }

  async function swap(dayIndex: number, slot: Slot, recipeId?: string) {
    if (!plan) return;
    clear();
    setSuggestions(null);
    await action.run(async () => {
      const result: Plan = await postJSON(`${API}/swap`, {
        ...reference(plan), day: dayIndex, slot, ...(recipeId ? { recipeId } : {}),
      });
      setPlan(result);
      setStatus(result.id != null ? "Comida cambiada y menú guardado actualizado." : "Comida cambiada.");
    });
  }

  async function save() {
    if (!plan) return;
    clear();
    await action.run(async () => {
      if (!title.trim()) throw new Error("Escribe un nombre para guardar el menú.");
      const result: Plan = await postJSON(`${API}/plans`, { title: title.trim(), content: content(plan) });
      setPlan(result);
      setTitle(result.title);
      setStatus("Menú guardado.");
      await loadHistory();
    });
  }

  async function open(id: number) {
    clear();
    setPlan(null);
    setSuggestions(null);
    setShowShopping(false);
    await action.run(async () => {
      const result: Plan = await getJSON(`${API}/plans/${id}`);
      show(result);
      setForm(formOf(result.settings));
      setStatus("Menú guardado abierto.");
      setTimeout(() => planRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
    });
  }

  async function remove(id: number) {
    clear();
    await action.run(async () => {
      await sendJSON("DELETE", `${API}/plans/${id}`);
      if (plan?.id === id) {
        setPlan(null);
        setSuggestions(null);
        setShowShopping(false);
      }
      setDeleting(null);
      setStatus("Menú eliminado.");
      await loadHistory();
    });
  }

  async function suggest() {
    if (!plan) return;
    clear();
    setSuggestions(null);
    await action.run(async () => {
      setSuggestions(await postJSON(`${API}/suggestions`, { ...reference(plan), day: selectedDay }));
    });
  }

  async function toggle(key: string) {
    if (!plan) return;
    clear();
    const checked = plan.checked.includes(key) ? plan.checked.filter((k) => k !== key) : [...plan.checked, key];
    if (plan.id == null) {
      setPlan({ ...plan, checked });
      return;
    }
    setPlan({ ...plan, checked });
    await action.run(async () => {
      try {
        const result = await sendJSON("PUT", `${API}/plans/${plan.id}/shopping`, { checked });
        setPlan((p) => p ? { ...p, checked: result.checked } : p);
      } catch (err) {
        setPlan((p) => p ? { ...p, checked: plan.checked } : p);
        throw err;
      }
    });
  }

  function downloadShopping() {
    if (!plan) return;
    const lines = [
      `Lista de compras · ${plan.title}`,
      `Semana desde el ${day(plan.days[0].date)} · ${plan.settings.servings} ${plan.settings.servings === 1 ? "porción" : "porciones"}`,
      "",
      ...plan.shopping.map((i) => `[${plan.checked.includes(i.key) ? "x" : " "}] ${i.name}: ${quantity(i)}`),
      "",
      "Prepara las comidas sin añadir sal. Revisa las etiquetas de los productos.",
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `compras-${plan.days[0].date}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const current = plan?.days[selectedDay];

  return (
    <main className="stack health">
      <section className="panel">
        <div className="section-head">
          <div><p className="eyebrow">A23 · Personal</p><h2>Meal Planner Bajo en Sodio</h2></div>
          <Mode mode={plan?.mode ?? "local"} />
        </div>
        <p>Organiza siete días de comidas bajas en sodio, sin carne roja, con platos peruanos y otras opciones caseras.</p>
        <p><small>Los valores nutricionales son estimados. Este menú es orientativo y no reemplaza el consejo de un médico o nutricionista.</small></p>
      </section>

      <section className="panel">
        <div className="section-head">
          <h3>Tu salud en los últimos 7 días</h3>
          <div className="actions">
            <button onClick={() => void loadContext()} disabled={contextLoading || action.busy}>Actualizar</button>
            <a href="/health-monitor" onClick={(e) => {
              if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                onNavigate("/health-monitor");
              }
            }}>Abrir monitor de salud</a>
          </div>
        </div>
        {contextLoading && <p className="muted" role="status">Cargando datos de salud…</p>}
        <ErrorBox error={contextError} />
        {context && !contextLoading && (
          <>
            <div className="stats">
              <div><strong>{context.week.systolic == null ? "—" : `${n(context.week.systolic)}/${n(context.week.diastolic)}`}</strong><span>Presión promedio (mmHg)</span></div>
              <div><strong>{context.latestWeight == null ? "—" : `${n(context.latestWeight)} kg`}</strong><span>Último peso registrado en 30 días</span></div>
              <div><strong>{n(context.week.ankleTotal)} min</strong><span>Ejercicio de tobillo</span></div>
            </div>
            {context.week.category && <p className="health-status">Categoría del promedio: <span className={`pill health-badge health-${context.week.category.key}`}>{context.week.category.label}</span></p>}
            {context.severe && <p className="health-alert" role="alert">Registraste una presión muy alta esta semana. Si persiste, contacta a un profesional de salud; si tienes síntomas de alarma, llama a emergencias.</p>}
            <p>{context.week.count === 0 ? "No hay registros de salud en los últimos 7 días. Puedes generar un menú con tus propias preferencias." : context.adapted ? "Al generar un menú adaptado, se priorizarán las comidas con menos sodio." : "El menú se generará según el límite de sodio y las preferencias que elijas."}</p>
          </>
        )}
      </section>

      <section className="panel">
        <h3>Configurar menú semanal</h3>
        <form onSubmit={(e) => void generate(e)} noValidate>
          <fieldset disabled={action.busy}>
            <legend>Preferencias</legend>
            <div className="two">
              <div>
                <label>Límite diario de sodio por persona (mg)
                  <input type="number" min="300" max="2300" step="1" value={form.sodiumLimit} onChange={(e) => set("sodiumLimit", e.target.value)} />
                </label>
                <div className="actions">
                  {[1500, 2000].map((v) => <button type="button" key={v} className={form.sodiumLimit === String(v) ? "active" : ""} aria-pressed={form.sodiumLimit === String(v)} onClick={() => set("sodiumLimit", String(v))}>{v} mg</button>)}
                </div>
              </div>
              <div>
                <label>Porciones<input type="number" min="1" max="12" step="1" value={form.servings} onChange={(e) => set("servings", e.target.value)} /></label>
                <label>Fecha de inicio<input type="date" value={form.startDate} onChange={(e) => set("startDate", e.target.value)} /></label>
              </div>
            </div>
            <div className="two">
              <label>Ingredientes excluidos
                <textarea rows={2} value={form.excluded} onChange={(e) => set("excluded", e.target.value)} placeholder="Por ejemplo: cebolla, lácteos, pescado" />
              </label>
              <label>Ingredientes o platos preferidos
                <textarea rows={2} value={form.favorites} onChange={(e) => set("favorites", e.target.value)} placeholder="Por ejemplo: quinua, pollo, lentejas" />
              </label>
            </div>
            <p><small>Separa los ingredientes con comas. También puedes excluir grupos como gluten, lácteos, huevo, pescado, soya o frutos secos.</small></p>
            <label>Tipo de alimentación
              <select value={form.diet} onChange={(e) => set("diet", e.target.value as Settings["diet"])}>
                <option value="todas">Aves, pescado y opciones vegetales</option>
                <option value="vegetariana">Vegetariana</option>
                <option value="vegana">Vegana</option>
              </select>
            </label>
            <label className="health-check"><input type="checkbox" checked={form.peruvian} onChange={(e) => set("peruvian", e.target.checked)} />Preferir platos peruanos</label>
            <label className="health-check"><input type="checkbox" checked={form.quick} onChange={(e) => set("quick", e.target.checked)} />Preferir preparaciones rápidas</label>
            <label className="health-check"><input type="checkbox" checked={form.adaptToHealth} onChange={(e) => set("adaptToHealth", e.target.checked)} />Adaptar el menú a mis registros recientes de salud</label>
            <label className="health-check"><input type="checkbox" checked={form.useLLM} onChange={(e) => set("useLLM", e.target.checked)} />Usar sugerencias de IA al generar (opcional)</label>
          </fieldset>
          <button className="primary" type="submit" disabled={action.busy}>{action.busy ? "Procesando…" : "Generar menú de 7 días"}</button>
        </form>
        <ErrorBox error={action.error} />
        {status && <p className="health-status" role="status">{status}</p>}
      </section>

      {!plan && !action.busy && !action.error && <section className="panel"><p className="muted">Genera un menú nuevo o abre uno de tus menús guardados.</p></section>}

      {plan && current && (
        <>
          <section className="panel" ref={planRef}>
            <div className="section-head">
              <h3>{plan.title}</h3>
              <span className="pill">{plan.id != null ? "Guardado" : "Sin guardar"}</span>
            </div>
            <div className="decision">
              {plan.health.notes.map((note) => <p key={note}>{note}</p>)}
            </div>
            {plan.notice && <p className="health-info">{plan.notice}</p>}
            <div className="stats">
              <div><strong>{n(plan.averageSodium)} mg</strong><span>Sodio promedio diario por persona</span></div>
              <div><strong>{n(plan.health.effectiveLimit)} mg</strong><span>Límite diario de este menú</span></div>
              <div><strong>{n(plan.averageCalories)} kcal</strong><span>Calorías promedio diarias por persona</span></div>
            </div>
            <p className="health-status"><small>Nutrición por persona. Ingredientes para {plan.settings.servings} {plan.settings.servings === 1 ? "porción" : "porciones"}. Todas las recetas se preparan sin sal añadida; revisa las etiquetas, porque los productos envasados pueden aportar más sodio.</small></p>
            <div className="filters health-days" aria-label="Días del menú">
              {plan.days.map((d, i) => (
                <button key={d.date} className={selectedDay === i ? "active" : ""} aria-pressed={selectedDay === i} disabled={action.busy} onClick={() => { setSelectedDay(i); setSuggestions(null); }}>
                  {new Date(`${d.date}T12:00:00-05:00`).toLocaleDateString("es-PE", { timeZone: "America/Lima", weekday: "short", day: "numeric" })}
                </button>
              ))}
            </div>
            <div className="section-head spaced">
              <h3>{day(current.date)}</h3>
              <small>{n(current.sodium)} mg de sodio · {n(current.calories)} kcal</small>
            </div>
            <div className="two">
              {current.meals.map((m) => (
                <article className="health-meal" key={m.slot}>
                  <div className="section-head">
                    <p className="eyebrow">{SLOTS[m.slot]}</p>
                    <button disabled={action.busy} onClick={() => void swap(selectedDay, m.slot)} aria-label={`Cambiar ${SLOTS[m.slot].toLowerCase()}`}>Cambiar</button>
                  </div>
                  <h4>{m.name}</h4>
                  <p><small>{n(m.sodium)} mg de sodio · {n(m.calories)} kcal</small></p>
                  <div className="tags">
                    {m.peruvian && <span className="pill">Peruano</span>}
                    {m.quick && <span className="pill">Rápido</span>}
                  </div>
                  <details>
                    <summary>Ingredientes y preparación</summary>
                    <ul className="plain">{m.ingredients.map((i) => <li key={i.key}>{i.name}: {quantity(i)}</li>)}</ul>
                    <p>{m.preparation}</p>
                  </details>
                </article>
              ))}
            </div>
            <div className="actions spaced">
              <button disabled={action.busy} onClick={() => void suggest()}>Sugerir alternativas para este día</button>
              <button disabled={action.busy} onClick={() => setShowShopping((v) => !v)}>{showShopping ? "Ocultar lista de compras" : "Generar lista de compras"}</button>
            </div>
            {suggestions && (
              <div className="spaced">
                <div className="section-head"><h3>Alternativas sugeridas</h3><Mode mode={suggestions.mode} /></div>
                {suggestions.notice && <p className="health-info">{suggestions.notice}</p>}
                <ul className="health-list">
                  {suggestions.suggestions.map((s) => (
                    <li className="health-item" key={s.slot}>
                      <div><strong>{SLOTS[s.slot]}: {s.meal.name}</strong><p><small>{n(s.meal.sodium)} mg de sodio · {n(s.meal.calories)} kcal</small></p></div>
                      <button disabled={action.busy} onClick={() => void swap(s.day, s.slot, s.meal.id)}>Usar esta opción</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan.id == null && (
              <div className="inline spaced">
                <label>Nombre del menú<input maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} disabled={action.busy} /></label>
                <button className="primary" disabled={action.busy} onClick={() => void save()}>Guardar menú</button>
              </div>
            )}
          </section>

          {showShopping && (
            <section className="panel">
              <div className="section-head">
                <h3>Lista de compras</h3>
                <button onClick={downloadShopping}>Descargar lista</button>
              </div>
              <p className="muted">{plan.checked.length} de {plan.shopping.length} {plan.shopping.length === 1 ? "ingrediente comprado" : "ingredientes comprados"}. Cantidades para toda la semana.</p>
              <ul className="health-list">
                {plan.shopping.map((i) => (
                  <li key={i.key}>
                    <label className={`health-check ${plan.checked.includes(i.key) ? "health-done" : ""}`}>
                      <input type="checkbox" checked={plan.checked.includes(i.key)} disabled={action.busy} onChange={() => void toggle(i.key)} />
                      <span>{i.name} — {quantity(i)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <section className="panel">
        <h3>Menús guardados</h3>
        {historyLoading && <p className="muted" role="status">Cargando menús guardados…</p>}
        {historyError && <><ErrorBox error={historyError} /><button onClick={() => void loadHistory()}>Reintentar</button></>}
        {!historyLoading && !historyError && history.length === 0 && <p className="muted">Aún no tienes menús guardados.</p>}
        <ul className="health-list">
          {history.map((h) => (
            <li key={h.id}>
              <div className="health-item">
                <div><strong>{h.title}</strong><p><small>Guardado el {timestamp(h.createdAt)} · {h.servings} {h.servings === 1 ? "porción" : "porciones"}</small></p></div>
                <div className="actions">
                  <button disabled={action.busy} onClick={() => void open(h.id)}>Abrir</button>
                  <button disabled={action.busy} onClick={() => setDeleting(h.id)}>Eliminar</button>
                </div>
              </div>
              {deleting === h.id && (
                <div className="health-confirm">
                  <p>¿Eliminar el menú «{h.title}»?</p>
                  <div className="actions">
                    <button className="primary" disabled={action.busy} onClick={() => void remove(h.id)}>Sí, eliminar</button>
                    <button disabled={action.busy} onClick={() => setDeleting(null)}>Cancelar</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
