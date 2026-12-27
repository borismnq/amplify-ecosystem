import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { ErrorBox, errorText, Mode, useAction } from "../phase2/common";
import "./health.css";

interface Props {
  onNavigate?: (path: string) => void;
}

const HEALTH = "/api/agents/v1/health-log";
const QUEUE = "amplify-health-pending-v1";
const SEVERE = "Lectura muy alta. Espera al menos 1 minuto y vuelve a medir. Si sigue igual de alta, contacta a un profesional de salud lo antes posible. Si tienes dolor en el pecho, falta de aire, dolor de espalda, adormecimiento, debilidad, cambios en la visión o dificultad para hablar, llama de inmediato a emergencias (106 en Perú).";

interface Category { key: string; label: string; warning: string | null }
interface Habits {
  sleepHours: number | null;
  waterGlasses: number | null;
  noAddedSalt: boolean | null;
  custom: string[];
}
interface EntryInput {
  recordedAt: string;
  clientId?: string;
  systolic: number | null;
  diastolic: number | null;
  pulse: number | null;
  weight: number | null;
  ankleMinutes: number | null;
  ankleExercise: string;
  habits: Habits;
  notes: string;
}
interface Entry extends EntryInput { id: number; category: Category | null }
interface Summary {
  days: number;
  from: string;
  to: string;
  count: number;
  recordedDays: number;
  pressureCount: number;
  systolic: number | null;
  diastolic: number | null;
  pulse: number | null;
  weight: number | null;
  weightChange: number | null;
  ankleTotal: number;
  ankleAverage: number | null;
  sleepHours: number | null;
  waterGlasses: number | null;
  noAddedSaltDays: number;
  category: Category | null;
}
interface HealthData {
  entries: Entry[];
  total: number;
  recent: Entry[];
  summaries: Record<"7" | "30", Summary>;
  latestPressure: Entry | null;
}
interface Pending { data: EntryInput & { clientId: string }; error?: string }

function Nav({ path, onNavigate, children }: Props & { path: string; children: ReactNode }) {
  return (
    <a href={path} onClick={(e) => {
      if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        onNavigate(path);
      }
    }}>{children}</a>
  );
}

function num(value: number | null | undefined, digits = 1): string {
  return value == null ? "—" : value.toLocaleString("es-PE", { maximumFractionDigits: digits });
}
function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
function dateTime(value: string): string {
  return new Date(value).toLocaleString("es-PE", {
    timeZone: "America/Lima", dateStyle: "short", timeStyle: "short",
  });
}
function dayLabel(value: string, long = false): string {
  return new Date(`${value}T12:00:00-05:00`).toLocaleDateString("es-PE", {
    timeZone: "America/Lima",
    ...(long ? { weekday: "long" as const, day: "numeric" as const, month: "long" as const } : { day: "numeric" as const, month: "short" as const }),
  });
}
function limaDay(value: string | Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function limaInput(value: string | Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Lima", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${limaDay(value)}T${get("hour")}:${get("minute")}`;
}
function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function saveFile(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function classify(s: number, d: number): Category {
  if (s > 180 || d > 120) return { key: "severe", label: "Hipertensión grave", warning: SEVERE };
  if (s >= 140 || d >= 90) return { key: "stage2", label: "Hipertensión etapa 2", warning: null };
  if (s >= 130 || d >= 80) return { key: "stage1", label: "Hipertensión etapa 1", warning: null };
  if (s >= 120) return { key: "elevated", label: "Elevada", warning: null };
  return { key: "normal", label: "Normal", warning: null };
}
function Badge({ category }: { category: Category | null }) {
  return category ? <span className={`pill health-badge health-${category.key}`}>{category.label}</span> : <>—</>;
}
function pressure(s: number | null | undefined, d: number | null | undefined): string {
  return s == null || d == null ? "—" : `${num(s)}/${num(d)}`;
}

interface Form {
  recordedAt: string;
  systolic: string;
  diastolic: string;
  pulse: string;
  weight: string;
  ankleMinutes: string;
  ankleExercise: string;
  sleepHours: string;
  waterGlasses: string;
  noAddedSalt: string;
  custom: string;
  notes: string;
}
function emptyForm(): Form {
  return {
    recordedAt: limaInput(), systolic: "", diastolic: "", pulse: "", weight: "",
    ankleMinutes: "", ankleExercise: "", sleepHours: "", waterGlasses: "",
    noAddedSalt: "", custom: "", notes: "",
  };
}
function formOf(e: Entry): Form {
  const str = (v: number | null) => v == null ? "" : String(v);
  return {
    recordedAt: limaInput(e.recordedAt),
    systolic: str(e.systolic), diastolic: str(e.diastolic), pulse: str(e.pulse),
    weight: str(e.weight), ankleMinutes: str(e.ankleMinutes), ankleExercise: e.ankleExercise,
    sleepHours: str(e.habits.sleepHours), waterGlasses: str(e.habits.waterGlasses),
    noAddedSalt: e.habits.noAddedSalt == null ? "" : e.habits.noAddedSalt ? "yes" : "no",
    custom: e.habits.custom.join(", "), notes: e.notes,
  };
}
function splitList(value: string): string[] {
  return [...new Set(value.split(/[,\n]/).map((v) => v.trim()).filter(Boolean))];
}
function parseForm(f: Form): EntryInput {
  function read(key: keyof Form, label: string, min: number, max: number, integer = true): number | null {
    const raw = f[key].trim();
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`${label}: ingresa ${integer ? "un número entero" : "un número"} entre ${min} y ${max}.`);
    }
    return value;
  }
  const systolic = read("systolic", "Sistólica", 50, 300);
  const diastolic = read("diastolic", "Diastólica", 30, 200);
  const pulse = read("pulse", "Pulso", 20, 250);
  const weight = read("weight", "Peso", 20, 400, false);
  const ankleMinutes = read("ankleMinutes", "Ejercicio de tobillo", 0, 600);
  const sleepHours = read("sleepHours", "Sueño", 0, 24, false);
  const waterGlasses = read("waterGlasses", "Agua", 0, 40);
  if ((systolic == null) !== (diastolic == null)) throw new Error("Ingresa la presión sistólica y la diastólica juntas.");
  if (systolic != null && diastolic != null && systolic <= diastolic) throw new Error("La presión sistólica debe ser mayor que la diastólica.");
  const recorded = new Date(`${f.recordedAt}:00-05:00`);
  if (!f.recordedAt || Number.isNaN(recorded.getTime())) throw new Error("Ingresa una fecha y hora válidas.");
  if (recorded.getTime() > Date.now() + 5 * 60_000) throw new Error("La fecha del registro no puede estar en el futuro.");
  const custom = splitList(f.custom);
  if (custom.length > 10 || custom.some((c) => c.length > 80)) throw new Error("Ingresa hasta 10 hábitos adicionales, de máximo 80 caracteres cada uno.");
  if (f.notes.length > 2000) throw new Error("Las notas pueden tener hasta 2000 caracteres.");
  const noAddedSalt = f.noAddedSalt === "" ? null : f.noAddedSalt === "yes";
  if ([systolic, pulse, weight, ankleMinutes, sleepHours, waterGlasses, noAddedSalt].every((v) => v == null) && !custom.length) {
    throw new Error("Ingresa al menos una medición, ejercicio o hábito.");
  }
  return {
    recordedAt: recorded.toISOString(), systolic, diastolic, pulse, weight, ankleMinutes,
    ankleExercise: f.ankleExercise.trim(),
    habits: { sleepHours, waterGlasses, noAddedSalt, custom },
    notes: f.notes.trim(),
  };
}

function readQueue(): Pending[] {
  try {
    const value = JSON.parse(localStorage.getItem(QUEUE) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
function writeQueue(items: Pending[]) {
  localStorage.setItem(QUEUE, JSON.stringify(items));
}
async function queueLock<T>(fn: () => Promise<T> | T): Promise<T> {
  if (navigator.locks) return await navigator.locks.request(QUEUE, fn);
  return await fn();
}

type Metric = "pressure" | "weight" | "ankleMinutes" | "pulse";
const METRICS: Record<Metric, { label: string; unit: string }> = {
  pressure: { label: "Presión arterial", unit: "mmHg" },
  weight: { label: "Peso", unit: "kg" },
  ankleMinutes: { label: "Ejercicio de tobillo", unit: "min" },
  pulse: { label: "Pulso", unit: "lpm" },
};

function Chart({ entries, days, metric }: { entries: Entry[]; days: number; metric: Metric }) {
  const [end] = useState(() => limaDay(new Date()));
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date(`${end}T12:00:00-05:00`);
    d.setUTCDate(d.getUTCDate() - (days - 1 - i));
    return limaDay(d);
  });
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const key = limaDay(e.recordedAt);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  function values(key: "systolic" | "diastolic" | "weight" | "ankleMinutes" | "pulse") {
    return dates.flatMap((date, index) => {
      const vals = (groups.get(date) ?? []).map((e) => e[key]).filter((v): v is number => v != null);
      if (!vals.length) return [];
      const sum = vals.reduce((a, b) => a + b, 0);
      return [{ index, date, value: key === "ankleMinutes" ? sum : sum / vals.length }];
    });
  }
  const series = metric === "pressure"
    ? [
        { name: "Sistólica", color: "#9b452c", data: values("systolic") },
        { name: "Diastólica", color: "#315f78", data: values("diastolic") },
      ]
    : [{ name: METRICS[metric].label, color: "#7a4e2d", data: values(metric) }];
  const all = series.flatMap((s) => s.data.map((d) => d.value));
  if (!all.length) return <p className="muted">No hay datos de {METRICS[metric].label.toLowerCase()} en los últimos {days} días.</p>;

  const width = 640, height = 250, left = 48, right = 18, top = 18, bottom = 38;
  let min = Math.min(...all), max = Math.max(...all);
  if (metric === "ankleMinutes") min = 0;
  const padding = Math.max((max - min) * 0.15, metric === "weight" ? 1 : 5);
  min = metric === "ankleMinutes" ? 0 : Math.max(0, Math.floor(min - padding));
  max = Math.ceil(max + padding);
  const x = (i: number) => left + (days === 1 ? 0 : i / (days - 1)) * (width - left - right);
  const y = (v: number) => top + (1 - (v - min) / (max - min)) * (height - top - bottom);
  const ticks = Array.from({ length: 5 }, (_, i) => min + (max - min) * i / 4);
  const labels = [...new Set([0, Math.floor((days - 1) / 2), days - 1])];

  return (
    <figure className="health-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${METRICS[metric].label}, últimos ${days} días`}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} stroke="#e4dccf" />
            <text x={left - 8} y={y(t) + 4} textAnchor="end">{num(t, 0)}</text>
          </g>
        ))}
        {labels.map((i, n) => (
          <text key={i} x={x(i)} y={height - 10} textAnchor={n === 0 ? "start" : n === labels.length - 1 ? "end" : "middle"}>{dayLabel(dates[i])}</text>
        ))}
        {series.map((s) => (
          <g key={s.name}>
            <polyline fill="none" stroke={s.color} strokeWidth="2.5" points={s.data.map((d) => `${x(d.index)},${y(d.value)}`).join(" ")} />
            {s.data.map((d) => (
              <circle key={d.date} cx={x(d.index)} cy={y(d.value)} r="4.5" fill={s.color}>
                <title>{`${dayLabel(d.date)} · ${s.name}: ${num(d.value)} ${METRICS[metric].unit}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      <figcaption>
        <span className="tags">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name} ({METRICS[metric].unit})</span>)}</span>
        <small>{metric === "ankleMinutes" ? "Total por día." : "Promedio por día."}</small>
      </figcaption>
    </figure>
  );
}

export function HealthMonitor({ onNavigate }: Props) {
  const [data, setData] = useState<HealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<Form>(emptyForm);
  const [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [savedWarning, setSavedWarning] = useState<Entry | null>(null);
  const [period, setPeriod] = useState<"7" | "30">("7");
  const [metric, setMetric] = useState<Metric>("pressure");
  const [offset, setOffset] = useState(0);
  const [pending, setPending] = useState<Pending[]>(readQueue);
  const [online, setOnline] = useState(() => navigator.onLine);
  const action = useAction();
  const formRef = useRef<HTMLElement>(null);
  const requestId = useRef(0);
  const offsetRef = useRef(0);
  const syncing = useRef<Promise<void> | null>(null);

  async function load(nextOffset = offsetRef.current) {
    const id = ++requestId.current;
    offsetRef.current = nextOffset;
    setOffset(nextOffset);
    setLoading(true);
    try {
      let result: HealthData = await getJSON(`${HEALTH}/entries?limit=20&offset=${nextOffset}`);
      if (nextOffset > 0 && nextOffset >= result.total) {
        const last = Math.max(0, Math.floor((result.total - 1) / 20) * 20);
        result = await getJSON(`${HEALTH}/entries?limit=20&offset=${last}`);
        if (id === requestId.current) {
          offsetRef.current = last;
          setOffset(last);
        }
      }
      if (id === requestId.current) {
        setData(result);
        setLoadError("");
      }
    } catch (err) {
      if (id === requestId.current) {
        setData(null);
        setLoadError(navigator.onLine ? errorText(err) : "Estás sin conexión. Puedes registrar nuevas mediciones; se guardarán en este dispositivo hasta recuperar la conexión.");
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  async function sync() {
    if (syncing.current) return syncing.current;
    const task = (async () => {
      let sent = 0;
      let warning: Entry | null = null;
      try {
        await queueLock(async () => {
          for (const item of readQueue()) {
            try {
              const saved: Entry = await postJSON(`${HEALTH}/entries`, item.data);
              writeQueue(readQueue().filter((p) => p.data.clientId !== item.data.clientId));
              sent++;
              if (saved.category?.warning) warning = saved;
            } catch (err) {
              if (err instanceof TypeError) break;
              writeQueue(readQueue().map((p) => p.data.clientId === item.data.clientId ? { ...p, error: errorText(err) } : p));
            }
          }
        });
      } catch (err) {
        action.setError(errorText(err));
      } finally {
        setPending(readQueue());
      }
      if (sent) {
        setStatus(sent === 1 ? "Se sincronizó 1 registro pendiente." : `Se sincronizaron ${sent} registros pendientes.`);
        if (warning) setSavedWarning(warning);
      }
    })();
    syncing.current = task;
    try {
      await task;
    } finally {
      syncing.current = null;
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      if (navigator.onLine) await sync();
      if (active) await load(0);
    })();
    const onOnline = () => {
      setOnline(true);
      void sync().then(() => { if (active) void load(); });
    };
    const onOffline = () => setOnline(false);
    const onStorage = (e: StorageEvent) => { if (e.key === QUEUE) setPending(readQueue()); };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
    // La carga inicial y los eventos de conexión se registran una sola vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function set(key: keyof Form, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }
  function clearResults() {
    setStatus("");
    setSavedWarning(null);
    action.setError("");
  }
  async function enqueue(input: EntryInput & { clientId: string }) {
    await queueLock(() => {
      const items = readQueue();
      if (!items.some((p) => p.data.clientId === input.clientId)) items.push({ data: input });
      writeQueue(items);
    });
    setPending(readQueue());
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    clearResults();
    await action.run(async () => {
      const input = parseForm(form);
      if (editing != null) {
        const saved: Entry = await sendJSON("PUT", `${HEALTH}/entries/${editing}`, input);
        setSavedWarning(saved.category?.warning ? saved : null);
        setStatus("Registro actualizado.");
      } else {
        const create = { ...input, clientId: uuid() };
        let queued = !navigator.onLine;
        if (!queued) {
          try {
            const saved: Entry = await postJSON(`${HEALTH}/entries`, create);
            setSavedWarning(saved.category?.warning ? saved : null);
            setStatus("Registro guardado.");
          } catch (err) {
            if (!(err instanceof TypeError)) throw err;
            queued = true;
          }
        }
        if (queued) {
          try {
            await enqueue(create);
          } catch {
            throw new Error("No se pudo guardar el registro en este dispositivo. Conserva los datos del formulario e inténtalo cuando tengas conexión.");
          }
          setStatus("Registro pendiente de sincronización, guardado en este dispositivo.");
        }
      }
      setEditing(null);
      setForm(emptyForm());
      if (navigator.onLine) await load(0);
    });
  }

  function edit(e: Entry) {
    clearResults();
    setEditing(e.id);
    setDeleting(null);
    setForm(formOf(e));
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function remove(id: number) {
    clearResults();
    await action.run(async () => {
      await sendJSON("DELETE", `${HEALTH}/entries/${id}`);
      setDeleting(null);
      if (editing === id) {
        setEditing(null);
        setForm(emptyForm());
      }
      setStatus("Registro eliminado.");
      await load();
    });
  }
  async function discard(id: string) {
    await action.run(async () => {
      await queueLock(() => writeQueue(readQueue().filter((p) => p.data.clientId !== id)));
      setPending(readQueue());
      setStatus("Registro pendiente descartado.");
    });
  }
  async function exportCSV() {
    clearResults();
    await action.run(async () => {
      const res = await fetch(`${HEALTH}/export.csv`, { cache: "no-store" });
      if (!res.ok) throw new Error("No se pudo exportar el historial. Inténtalo de nuevo.");
      saveFile(`salud-${limaDay(new Date())}.csv`, await res.blob(), "text/csv;charset=utf-8");
      setStatus("Historial exportado en CSV.");
    });
  }

  const sys = Number(form.systolic), dia = Number(form.diastolic);
  const preview = form.systolic && form.diastolic && Number.isFinite(sys) && Number.isFinite(dia) && sys > dia && sys >= 50 && sys <= 300 && dia >= 30 && dia <= 200
    ? classify(sys, dia) : null;
  const latest = data?.latestPressure;
  const pendingSevere = pending.some((p) => (p.data.systolic ?? 0) > 180 || (p.data.diastolic ?? 0) > 120);
  const warnings = new Map<number, Entry>();
  if (latest?.category?.warning) warnings.set(latest.id, latest);
  if (savedWarning) warnings.set(savedWarning.id, savedWarning);

  return (
    <main className="stack health">
      <section className="panel">
        <div className="section-head">
          <div>
            <p className="eyebrow">A22 · Personal</p>
            <h2>Monitor de Presión y Hábitos</h2>
          </div>
          <Mode mode="local" />
        </div>
        <p>Registra tu presión arterial, peso, ejercicio suave de tobillo y hábitos diarios. Las fechas se muestran en la hora de Lima.</p>
        <p><small>Esta aplicación es un registro personal y no reemplaza el consejo, el diagnóstico ni el tratamiento médico.</small></p>
        <div className="actions">
          <button onClick={() => void exportCSV()} disabled={action.busy || !data?.total}>Exportar CSV</button>
          <button onClick={() => void sync().then(() => load())} disabled={loading || action.busy}>Actualizar</button>
          <Nav path="/meals" onNavigate={onNavigate}>Ir al planificador de comidas</Nav>
        </div>
        {!online && <p className="health-info" role="status">Sin conexión. Los registros nuevos se guardarán en este dispositivo.</p>}
      </section>

      {[...warnings.values()].map((e) => (
        <section className="panel health-alert" role="alert" key={e.id}>
          <h3>Presión muy alta: {e.systolic}/{e.diastolic} mmHg</h3>
          <p>{dateTime(e.recordedAt).replace(/\.$/, "")}. {e.category?.warning}</p>
        </section>
      ))}
      {pendingSevere && <section className="panel health-alert" role="alert"><h3>Hay una lectura muy alta pendiente de sincronización</h3><p>{SEVERE}</p></section>}

      <section className="panel" ref={formRef}>
        <h3>{editing != null ? "Editar registro" : "Nuevo registro"}</h3>
        <p className="muted">Completa las mediciones que tengas. Puedes guardar más de un registro al día.</p>
        <form onSubmit={(e) => void submit(e)} noValidate>
          <fieldset disabled={action.busy}>
            <legend>Mediciones</legend>
            <div className="health-fields">
              <label>Fecha y hora (Lima)<input type="datetime-local" value={form.recordedAt} onChange={(e) => set("recordedAt", e.target.value)} required /></label>
              <label>Sistólica (mmHg)<input type="number" inputMode="numeric" min="50" max="300" step="1" placeholder="120" value={form.systolic} onChange={(e) => set("systolic", e.target.value)} /></label>
              <label>Diastólica (mmHg)<input type="number" inputMode="numeric" min="30" max="200" step="1" placeholder="80" value={form.diastolic} onChange={(e) => set("diastolic", e.target.value)} /></label>
              <label>Pulso (lpm)<input type="number" inputMode="numeric" min="20" max="250" step="1" placeholder="70" value={form.pulse} onChange={(e) => set("pulse", e.target.value)} /></label>
              <label>Peso (kg)<input type="number" inputMode="decimal" min="20" max="400" step="0.1" placeholder="70.5" value={form.weight} onChange={(e) => set("weight", e.target.value)} /></label>
            </div>
            {preview && <p>Categoría de esta lectura: <Badge category={preview} /></p>}
            {preview?.warning && <p className="health-alert" role="alert">{preview.warning}</p>}
          </fieldset>
          <fieldset disabled={action.busy}>
            <legend>Ejercicio de bajo impacto para el tobillo</legend>
            <div className="two">
              <label>Duración (minutos)<input type="number" inputMode="numeric" min="0" max="600" step="1" value={form.ankleMinutes} onChange={(e) => set("ankleMinutes", e.target.value)} /></label>
              <label>Tipo de ejercicio
                <select value={form.ankleExercise} onChange={(e) => set("ankleExercise", e.target.value)}>
                  <option value="">Sin especificar</option>
                  <option>Círculos de tobillo</option>
                  <option>Flexión y extensión de tobillo</option>
                  <option>Elevación de talones con apoyo</option>
                  <option>Caminata suave</option>
                  <option>Otro ejercicio suave</option>
                  {form.ankleExercise && !["Círculos de tobillo", "Flexión y extensión de tobillo", "Elevación de talones con apoyo", "Caminata suave", "Otro ejercicio suave"].includes(form.ankleExercise) && <option>{form.ankleExercise}</option>}
                </select>
              </label>
            </div>
          </fieldset>
          <details open={editing != null ? true : undefined}>
            <summary>Hábitos y notas (opcional)</summary>
            <fieldset disabled={action.busy}>
              <legend>Hábitos</legend>
              <div className="health-fields">
                <label>Sueño (horas)<input type="number" min="0" max="24" step="0.5" value={form.sleepHours} onChange={(e) => set("sleepHours", e.target.value)} /></label>
                <label>Agua (vasos)<input type="number" min="0" max="40" step="1" value={form.waterGlasses} onChange={(e) => set("waterGlasses", e.target.value)} /></label>
                <label>Comidas sin sal añadida
                  <select value={form.noAddedSalt} onChange={(e) => set("noAddedSalt", e.target.value)}>
                    <option value="">Sin registrar</option><option value="yes">Sí</option><option value="no">No</option>
                  </select>
                </label>
              </div>
              <label>Otros hábitos (separados por comas)<input value={form.custom} onChange={(e) => set("custom", e.target.value)} placeholder="Comí fruta, descansé después de almorzar" /></label>
              <label>Notas<textarea rows={3} maxLength={2000} value={form.notes} onChange={(e) => set("notes", e.target.value)} /></label>
            </fieldset>
          </details>
          <ErrorBox error={action.error} />
          {status && <p className="health-status" role="status">{status}</p>}
          <div className="actions">
            <button className="primary" type="submit" disabled={action.busy}>{action.busy ? "Guardando…" : editing != null ? "Guardar cambios" : "Guardar registro"}</button>
            {editing != null && <button type="button" disabled={action.busy} onClick={() => { setEditing(null); setForm(emptyForm()); clearResults(); }}>Cancelar edición</button>}
          </div>
        </form>
      </section>

      {pending.length > 0 && (
        <section className="panel">
          <div className="section-head">
            <h3>{count(pending.length, "registro pendiente", "registros pendientes")}</h3>
            <button disabled={action.busy || !online} onClick={() => void action.run(async () => { await sync(); await load(0); })}>Sincronizar ahora</button>
          </div>
          <p className="muted">Estos registros están guardados solo en este navegador y se enviarán automáticamente al recuperar la conexión.</p>
          <ul className="health-list">
            {pending.map((p) => (
              <li key={p.data.clientId} className="health-item">
                <div>
                  <strong>{dateTime(p.data.recordedAt)}</strong>
                  <p>Presión: {pressure(p.data.systolic, p.data.diastolic)} · Peso: {num(p.data.weight)} kg · Tobillo: {num(p.data.ankleMinutes)} min</p>
                  {p.error && <p className="error">{p.error}</p>}
                </div>
                <button disabled={action.busy} onClick={() => void discard(p.data.clientId)}>Descartar</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loading && <p className="muted" role="status">Cargando registros de salud…</p>}
      {loadError && <section className="panel"><p className="error" role="alert">{loadError}</p><button onClick={() => void load()}>Reintentar</button></section>}

      {data && (
        <>
          <section className="panel">
            <h3>Promedios</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Medición</th><th>Últimos 7 días</th><th>Últimos 30 días</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Presión (mmHg)</th>{(["7", "30"] as const).map((p) => <td key={p}>{pressure(data.summaries[p].systolic, data.summaries[p].diastolic)} {data.summaries[p].category && <div><Badge category={data.summaries[p].category} /></div>}</td>)}</tr>
                  <tr><th scope="row">Pulso (lpm)</th>{(["7", "30"] as const).map((p) => <td key={p}>{num(data.summaries[p].pulse)}</td>)}</tr>
                  <tr><th scope="row">Peso (kg)</th>{(["7", "30"] as const).map((p) => <td key={p}>{num(data.summaries[p].weight)}</td>)}</tr>
                  <tr><th scope="row">Cambio de peso (kg)</th>{(["7", "30"] as const).map((p) => { const v = data.summaries[p].weightChange; return <td key={p}>{v == null ? "—" : `${v > 0 ? "+" : ""}${num(v)}`}</td>; })}</tr>
                  <tr><th scope="row">Ejercicio de tobillo</th>{(["7", "30"] as const).map((p) => <td key={p}>{data.summaries[p].ankleAverage == null ? "—" : `${num(data.summaries[p].ankleTotal)} min en total`}</td>)}</tr>
                  <tr><th scope="row">Sueño (horas)</th>{(["7", "30"] as const).map((p) => <td key={p}>{num(data.summaries[p].sleepHours)}</td>)}</tr>
                  <tr><th scope="row">Agua (vasos)</th>{(["7", "30"] as const).map((p) => <td key={p}>{num(data.summaries[p].waterGlasses)}</td>)}</tr>
                  <tr><th scope="row">Días sin sal añadida</th>{(["7", "30"] as const).map((p) => <td key={p}>{count(data.summaries[p].noAddedSaltDays, "día", "días")}</td>)}</tr>
                  <tr><th scope="row">Registros</th>{(["7", "30"] as const).map((p) => <td key={p}>{count(data.summaries[p].count, "registro", "registros")}</td>)}</tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="section-head">
              <h3>Evolución</h3>
              <div className="actions">
                {(["7", "30"] as const).map((p) => <button key={p} className={period === p ? "active" : ""} aria-pressed={period === p} onClick={() => setPeriod(p)}>{p} días</button>)}
              </div>
            </div>
            <label>Mostrar
              <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
                {Object.entries(METRICS).map(([key, m]) => <option key={key} value={key}>{m.label}</option>)}
              </select>
            </label>
            <Chart entries={data.recent} days={Number(period)} metric={metric} />
          </section>

          <section className="panel">
            <div className="section-head"><h3>Historial</h3><small>{count(data.total, "registro", "registros")}</small></div>
            {data.entries.length === 0 && <p className="muted">Todavía no hay registros. Agrega tu primera medición para ver tus promedios y gráficos.</p>}
            <ul className="health-list">
              {data.entries.map((e) => (
                <li key={e.id}>
                  <div className="health-item">
                    <div>
                      <strong>{dateTime(e.recordedAt)}</strong>
                      <div className="tags">
                        {e.systolic != null && <span>{e.systolic}/{e.diastolic} mmHg</span>}
                        {e.category && <Badge category={e.category} />}
                        {e.pulse != null && <span>Pulso: {e.pulse} lpm</span>}
                        {e.weight != null && <span>{num(e.weight)} kg</span>}
                        {e.ankleMinutes != null && <span>Tobillo: {e.ankleMinutes} min{e.ankleExercise ? ` (${e.ankleExercise.toLowerCase()})` : ""}</span>}
                      </div>
                      <HabitText habits={e.habits} />
                      {e.notes && <p className="prewrap">{e.notes}</p>}
                    </div>
                    <div className="actions">
                      <button disabled={action.busy} onClick={() => edit(e)}>Editar</button>
                      <button disabled={action.busy} onClick={() => setDeleting(e.id)}>Eliminar</button>
                    </div>
                  </div>
                  {deleting === e.id && (
                    <div className="health-confirm">
                      <p>¿Eliminar este registro del {dateTime(e.recordedAt)}?</p>
                      <div className="actions">
                        <button className="primary" disabled={action.busy} onClick={() => void remove(e.id)}>Sí, eliminar</button>
                        <button disabled={action.busy} onClick={() => setDeleting(null)}>Cancelar</button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {data.total > 20 && (
              <div className="actions">
                <button disabled={loading || offset === 0} onClick={() => void load(Math.max(0, offset - 20))}>Anteriores más recientes</button>
                <small>{offset + 1}–{Math.min(offset + 20, data.total)} de {data.total}</small>
                <button disabled={loading || offset + 20 >= data.total} onClick={() => void load(offset + 20)}>Ver más antiguos</button>
              </div>
            )}
          </section>
        </>
      )}

      <section className="panel">
        <details>
          <summary>Categorías de presión arterial para adultos (AHA)</summary>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Categoría</th><th>Sistólica (mmHg)</th><th>Diastólica (mmHg)</th></tr></thead>
              <tbody>
                <tr><td>Normal</td><td>Menos de 120</td><td>y menos de 80</td></tr>
                <tr><td>Elevada</td><td>120–129</td><td>y menos de 80</td></tr>
                <tr><td>Hipertensión etapa 1</td><td>130–139</td><td>u 80–89</td></tr>
                <tr><td>Hipertensión etapa 2</td><td>140 o más</td><td>o 90 o más</td></tr>
                <tr><td>Hipertensión grave</td><td>Más de 180</td><td>y/o más de 120</td></tr>
              </tbody>
            </table>
          </div>
          <p><small>Según la American Heart Association. Si los dos valores corresponden a categorías distintas, se muestra la más alta. Solo un profesional de salud puede confirmar un diagnóstico.</small></p>
        </details>
      </section>
    </main>
  );
}

function HabitText({ habits: h }: { habits: Habits }) {
  const parts: string[] = [];
  if (h.sleepHours != null) parts.push(`Sueño: ${num(h.sleepHours)} h`);
  if (h.waterGlasses != null) parts.push(`Agua: ${count(h.waterGlasses, "vaso", "vasos")}`);
  if (h.noAddedSalt != null) parts.push(h.noAddedSalt ? "Sin sal añadida" : "Con sal añadida");
  parts.push(...h.custom);
  return parts.length ? <p className="muted">{parts.join(" · ")}</p> : null;
}

export { default as MealPlanner } from "./Meals.tsx";
