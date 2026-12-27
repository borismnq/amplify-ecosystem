import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { getJSON, postJSON, sendJSON } from "../api";
import { ErrorBox, errorText, Mode, useAction } from "../phase2/common";
import "./personal.css";

const F = "/api/agents/v1/finance";
const S = "/api/agents/v1/sandbox";

type Currency = "PEN" | "USD";
type Cycle = "weekly" | "monthly" | "yearly";
type SubStatus = "active" | "paused" | "cancelled";
type Kind = "expenses" | "subscriptions";

const CYCLES: Record<Cycle, string> = { weekly: "Semanal", monthly: "Mensual", yearly: "Anual" };
const SUB_STATUS: Record<SubStatus, string> = { active: "Activa", paused: "Pausada", cancelled: "Cancelada" };

function count(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function money(value: number, currency: Currency) {
  return `${value < 0 ? "-" : ""}${currency === "PEN" ? "S/" : "US$"} ${Math.abs(value).toLocaleString("es-PE", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;
}

function todayLima() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function day(value: string) {
  return new Date(`${value}T12:00:00-05:00`).toLocaleDateString("es-PE", {
    timeZone: "America/Lima", dateStyle: "medium",
  });
}

function monthName(value: string) {
  return new Date(`${value}-01T12:00:00-05:00`).toLocaleDateString("es-PE", {
    timeZone: "America/Lima", month: "long", year: "numeric",
  });
}

function timestamp(value: string) {
  return new Date(value).toLocaleString("es-PE", {
    timeZone: "America/Lima", dateStyle: "medium", timeStyle: "short",
  }) + " (hora de Lima)";
}

function saveFile(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchDownload(path: string, fallback: string) {
  const res = await fetch(path);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(typeof data.detail === "string" ? data.detail : typeof data.error === "string" ? data.error : "No se pudo descargar el archivo.");
  }
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallback;
  saveFile(name, await res.blob(), res.headers.get("Content-Type") ?? "application/octet-stream");
}

function ConfirmDelete({ message, busy, onConfirm, label = "Eliminar" }: {
  message: string; busy: boolean; onConfirm: () => void; label?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" disabled={busy} onClick={() => setOpen(true)}>{label}</button>;
  return (
    <div className="personal-confirm">
      <p>{message}</p>
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => { setOpen(false); onConfirm(); }}>Sí, eliminar</button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}>Conservar</button>
      </div>
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (children) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [children]);
  return children ? <p ref={ref} className="notice personal-status" role="status">{children}</p> : null;
}

function VisibleError({ error }: { error: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [error]);
  return error ? <div ref={ref}><ErrorBox error={error} /></div> : null;
}

interface Settings {
  exchangeRate: number;
  displayCurrency: Currency;
  monthlyBudget: number | null;
  budgetCurrency: Currency;
}
interface Subscription {
  id: number;
  name: string;
  category: string;
  amount: number;
  currency: Currency;
  cycle: Cycle;
  renewalDate: string;
  nextRenewal: string | null;
  daysUntilRenewal: number | null;
  status: SubStatus;
  notes: string;
  monthlyCost: number;
  annualCost: number;
}
interface Expense {
  id: number;
  description: string;
  category: string;
  amount: number;
  currency: Currency;
  date: string;
  notes: string;
  converted: number;
}
interface FinanceData {
  today: string;
  month: string;
  summaryMonth: string;
  settings: Settings;
  subscriptions: Subscription[];
  upcoming: Subscription[];
  expenses: Expense[];
  categories: string[];
  expenseCategories: string[];
  summary: {
    currency: Currency;
    monthlySubscriptions: number;
    annualSubscriptions: number;
    activeSubscriptions: number;
    monthlyExpenses: number;
    projected: number;
    filteredExpenses: number;
    budget: { limit: number; remaining: number; percent: number; exceeded: boolean } | null;
    breakdown: { category: string; expenses: number; subscriptions: number; total: number; percent: number }[];
  };
}

const DEFAULT_CATEGORIES = ["Software", "Nube", "Inteligencia artificial", "Dominios", "Equipos", "Alimentación", "Transporte", "Educación", "Otros"];

function CategoryOptions({ id, categories }: { id: string; categories: string[] }) {
  return <datalist id={id}>{Array.from(new Set([...DEFAULT_CATEGORIES, ...categories])).map((c) => <option key={c} value={c} />)}</datalist>;
}

function CurrencySelect({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Currency)}>
      <option value="PEN">PEN · Soles</option>
      <option value="USD">USD · Dólares</option>
    </select>
  );
}

function validMoney(value: string, allowZero = false) {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return false;
  const n = Number(value);
  return Number.isFinite(n) && (allowZero ? n >= 0 : n > 0) && n <= 9999999999.99;
}

function SettingsPanel({ settings, busy, save }: {
  settings: Settings; busy: boolean; save: (s: Settings | null, error?: string) => void;
}) {
  const [rate, setRate] = useState(String(settings.exchangeRate));
  const [currency, setCurrency] = useState<Currency>(settings.displayCurrency);
  const [budget, setBudget] = useState(settings.monthlyBudget === null ? "" : String(settings.monthlyBudget));
  const [budgetCurrency, setBudgetCurrency] = useState<Currency>(settings.budgetCurrency);

  function submit(e: FormEvent) {
    e.preventDefault();
    const r = Number(rate);
    if (!/^\d+(\.\d{1,6})?$/.test(rate.trim()) || r < 0.0001 || r > 100000) {
      save(null, "Escribe un tipo de cambio entre 0.0001 y 100000, con hasta 6 decimales.");
      return;
    }
    const b = budget.trim();
    if (b && (!/^\d+(\.\d{1,2})?$/.test(b) || Number(b) <= 0 || Number(b) > 999999999999.99)) {
      save(null, "Escribe un presupuesto mayor que cero, con hasta 2 decimales, o deja el campo vacío.");
      return;
    }
    save({ exchangeRate: r, displayCurrency: currency, monthlyBudget: b ? Number(b) : null, budgetCurrency });
  }

  return (
    <section className="panel">
      <h2>Moneda y presupuesto</h2>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={busy}>
          <legend>Configuración</legend>
          <div className="two">
            <label>Soles por 1 dólar (PEN/USD)
              <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
            </label>
            <label>Mostrar totales en
              <CurrencySelect value={currency} onChange={setCurrency} />
            </label>
            <label>Presupuesto mensual (opcional)
              <input inputMode="decimal" value={budget} placeholder="Por ejemplo, 1500" onChange={(e) => setBudget(e.target.value)} />
            </label>
            <label>Moneda del presupuesto
              <CurrencySelect value={budgetCurrency} onChange={setBudgetCurrency} />
            </label>
          </div>
          <p><small>El tipo de cambio es manual y se aplica a todos los meses. El valor inicial es referencial; ajústalo al cambio que uses.</small></p>
          <button className="primary" disabled={busy}>Guardar configuración</button>
        </fieldset>
      </form>
    </section>
  );
}

function SubscriptionForm({ initial, categories, busy, onSave, onCancel, onInvalid }: {
  initial: Subscription | null;
  categories: string[];
  busy: boolean;
  onSave: (body: unknown) => void;
  onCancel: () => void;
  onInvalid: (message: string) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState(initial?.category ?? "Software");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [currency, setCurrency] = useState<Currency>(initial?.currency ?? "USD");
  const [cycle, setCycle] = useState<Cycle>(initial?.cycle ?? "monthly");
  const [renewal, setRenewal] = useState(initial?.renewalDate ?? todayLima());
  const [status, setStatus] = useState<SubStatus>(initial?.status ?? "active");
  const [notes, setNotes] = useState(initial?.notes ?? "");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !category.trim()) return onInvalid("Completa el nombre y la categoría de la suscripción.");
    if (!validMoney(amount, true)) return onInvalid("Escribe un monto de cero o más, con hasta 2 decimales.");
    if (!renewal) return onInvalid("Indica la fecha de renovación.");
    onSave({ name: name.trim(), category: category.trim(), amount, currency, cycle, renewalDate: renewal, status, notes });
  }

  return (
    <section className="panel" id="personal-subscription-form">
      <h2>{initial ? "Editar suscripción" : "Nueva suscripción"}</h2>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={busy}>
          <legend>Datos de la suscripción</legend>
          <div className="personal-fields">
            <label>Nombre<input maxLength={160} value={name} onChange={(e) => setName(e.target.value)} placeholder="GitHub Copilot" /></label>
            <label>Categoría<input maxLength={80} list="finance-sub-categories" value={category} onChange={(e) => setCategory(e.target.value)} /></label>
            <CategoryOptions id="finance-sub-categories" categories={categories} />
            <label>Monto por cobro<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10.00" /></label>
            <label>Moneda<CurrencySelect value={currency} onChange={setCurrency} /></label>
            <label>Frecuencia
              <select value={cycle} onChange={(e) => setCycle(e.target.value as Cycle)}>
                {Object.entries(CYCLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>Fecha de renovación<input type="date" min="1900-01-01" max="2200-12-31" value={renewal} onChange={(e) => setRenewal(e.target.value)} /></label>
            <label>Estado
              <select value={status} onChange={(e) => setStatus(e.target.value as SubStatus)}>
                {Object.entries(SUB_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="personal-wide">Notas<textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          </div>
          <p><small>Si la fecha ya pasó, la próxima renovación se calcula según la frecuencia. Cancelar aquí solo cambia el registro; también debes cancelar el cobro con el proveedor.</small></p>
          <div className="actions">
            <button className="primary">{initial ? "Guardar cambios" : "Crear suscripción"}</button>
            <button type="button" onClick={onCancel}>Cerrar formulario</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

function ExpenseForm({ initial, categories, busy, onSave, onCancel, onInvalid }: {
  initial: Expense | null;
  categories: string[];
  busy: boolean;
  onSave: (body: unknown) => void;
  onCancel: () => void;
  onInvalid: (message: string) => void;
}) {
  const [description, setDescription] = useState(initial?.description ?? "");
  const [category, setCategory] = useState(initial?.category ?? "Otros");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [currency, setCurrency] = useState<Currency>(initial?.currency ?? "PEN");
  const [date, setDate] = useState(initial?.date ?? todayLima());
  const [notes, setNotes] = useState(initial?.notes ?? "");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!description.trim() || !category.trim()) return onInvalid("Completa la descripción y la categoría del gasto.");
    if (!validMoney(amount)) return onInvalid("Escribe un monto mayor que cero, con hasta 2 decimales.");
    if (!date) return onInvalid("Indica la fecha del gasto.");
    onSave({ description: description.trim(), category: category.trim(), amount, currency, date, notes });
  }

  return (
    <section className="panel" id="personal-expense-form">
      <h2>{initial ? "Editar gasto" : "Nuevo gasto"}</h2>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={busy}>
          <legend>Datos del gasto</legend>
          <div className="personal-fields">
            <label className="personal-wide">Descripción<input maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Compra de un cable USB-C" /></label>
            <label>Fecha<input type="date" min="1900-01-01" max="2200-12-31" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>Monto<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="25.00" /></label>
            <label>Moneda<CurrencySelect value={currency} onChange={setCurrency} /></label>
            <label>Categoría<input maxLength={80} list="finance-expense-categories" value={category} onChange={(e) => setCategory(e.target.value)} /></label>
            <CategoryOptions id="finance-expense-categories" categories={categories} />
            <label className="personal-wide">Notas<textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          </div>
          <div className="actions">
            <button className="primary">{initial ? "Guardar cambios" : "Registrar gasto"}</button>
            <button type="button" onClick={onCancel}>Cerrar formulario</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

interface PreviewRow {
  line: number;
  raw: string[];
  data: Record<string, string | number> | null;
  status: "valid" | "invalid" | "duplicate";
  errors: string[];
  duplicate: string;
}
interface Preview {
  kind: Kind;
  headers: string[];
  delimiter: string;
  mapping: Record<string, number | null>;
  fields: { key: string; label: string; required: boolean }[];
  missing: string[];
  rows: PreviewRow[];
  counts: { valid: number; invalid: number; duplicate: number };
}

function CsvPanel({ filters, onImported }: {
  filters: { month: string; category: string; currency: string };
  onImported: () => Promise<void>;
}) {
  const [kind, setKind] = useState<Kind>("expenses");
  const [content, setContent] = useState("");
  const [delimiter, setDelimiter] = useState("auto");
  const [defaultCurrency, setDefaultCurrency] = useState("");
  const [defaultDate, setDefaultDate] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, number | null> | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [fields, setFields] = useState<Preview["fields"]>([]);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [result, setResult] = useState("");
  const [rowFilter, setRowFilter] = useState("all");
  const fileRef = useRef<HTMLInputElement>(null);
  const action = useAction();

  function invalidate() {
    setPreview(null);
    setResult("");
    setSkipInvalid(false);
    setIncludeDuplicates(false);
  }

  function resetMapping() {
    invalidate();
    setMapping(null);
    setHeaders([]);
    setFields([]);
  }

  async function showPreview(nextMapping = mapping) {
    invalidate();
    if (!content.trim()) {
      action.setError("Sube un archivo CSV o pega su contenido.");
      return;
    }
    await action.run(async () => {
      const p: Preview = await postJSON(`${F}/import/preview`, payload(nextMapping));
      setPreview(p);
      setMapping(p.mapping);
      setHeaders(p.headers);
      setFields(p.fields);
    });
  }

  function payload(nextMapping = mapping) {
    return {
      kind, content, delimiter, mapping: nextMapping,
      defaultCurrency: defaultCurrency || null,
      defaultDate: defaultDate || null,
    };
  }

  async function readFile(file: File | undefined) {
    resetMapping();
    setContent("");
    action.setError("");
    if (!file) return;
    if (file.size > 200_000) {
      action.setError("El archivo supera el límite de 200 KB. Divídelo en archivos más pequeños.");
      return;
    }
    await action.run(async () => {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error("No se pudo leer el archivo. Guárdalo como CSV con codificación UTF-8.");
      }
      setContent(text);
      if (!text.trim()) throw new Error("El archivo CSV está vacío.");
      const p: Preview = await postJSON(`${F}/import/preview`, { ...payload(null), content: text });
      setPreview(p);
      setMapping(p.mapping);
      setHeaders(p.headers);
      setFields(p.fields);
    });
  }

  async function commit() {
    if (!preview) return;
    setResult("");
    const body = { ...payload(), skipInvalid, includeDuplicates };
    const r = await action.run(async () => {
      const imported = await postJSON(`${F}/import`, body);
      setPreview(null);
      setContent("");
      setMapping(null);
      setHeaders([]);
      setFields([]);
      setSkipInvalid(false);
      setIncludeDuplicates(false);
      if (fileRef.current) fileRef.current.value = "";
      setResult(
        `${imported.imported === 1 ? "Se importó 1 registro" : `Se importaron ${imported.imported} registros`}. ` +
        `Duplicados omitidos: ${imported.duplicatesSkipped}. Filas con errores omitidas: ${imported.invalidSkipped}.`
      );
      await onImported();
      return imported;
    });
    if (!r) setPreview(null);
  }

  function sample() {
    const month = todayLima();
    const text = kind === "expenses"
      ? `Fecha,Descripción,Categoría,Monto,Moneda,Notas\n${month},Almuerzo de trabajo,Alimentación,28.50,PEN,\n${month},Créditos de nube,Nube,12.00,USD,Pago mensual\n`
      : `Nombre,Categoría,Monto,Moneda,Frecuencia,Fecha de renovación,Estado,Notas\nGitHub Copilot,Software,10.00,USD,mensual,${month},activa,\nDominio web,Dominios,45.00,PEN,anual,${month},activa,\n`;
    saveFile(kind === "expenses" ? "modelo-gastos.csv" : "modelo-suscripciones.csv", "\ufeff" + text, "text/csv;charset=utf-8");
  }

  const importable = preview
    ? preview.counts.valid + (includeDuplicates ? preview.counts.duplicate : 0)
    : 0;
  const visibleRows = preview?.rows.filter((r) => rowFilter === "all" || r.status === rowFilter) ?? [];

  return (
    <>
      <section className="panel">
        <h2>Importar un archivo CSV</h2>
        <p>Usa un archivo UTF-8 con encabezados, de hasta 1000 filas y 200 KB. Las fechas pueden tener el formato AAAA-MM-DD o DD/MM/AAAA.</p>
        <fieldset disabled={action.busy}>
          <legend>Archivo</legend>
          <div className="two">
            <label>Tipo de datos
              <select value={kind} onChange={(e) => { setKind(e.target.value as Kind); resetMapping(); action.setError(""); }}>
                <option value="expenses">Gastos</option>
                <option value="subscriptions">Suscripciones</option>
              </select>
            </label>
            <label>Separador
              <select value={delimiter} onChange={(e) => { setDelimiter(e.target.value); resetMapping(); }}>
                <option value="auto">Detectar automáticamente</option>
                <option value=",">Coma (,)</option>
                <option value=";">Punto y coma (;)</option>
                <option value={"\t"}>Tabulación</option>
              </select>
            </label>
          </div>
          <label>Archivo CSV<input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} /></label>
          <label>Contenido CSV
            <textarea rows={5} maxLength={200000} value={content} placeholder={kind === "expenses" ? "Fecha,Descripción,Categoría,Monto,Moneda" : "Nombre,Categoría,Monto,Moneda,Frecuencia,Fecha de renovación"}
              onChange={(e) => { setContent(e.target.value); resetMapping(); }} />
          </label>
          <div className="two">
            <label>Moneda para filas sin moneda (opcional)
              <select value={defaultCurrency} onChange={(e) => { setDefaultCurrency(e.target.value); invalidate(); }}>
                <option value="">Sin valor predeterminado</option>
                <option value="PEN">PEN · Soles</option>
                <option value="USD">USD · Dólares</option>
              </select>
            </label>
            <label>Fecha para filas sin fecha (opcional)
              <input type="date" min="1900-01-01" max="2200-12-31" value={defaultDate} onChange={(e) => { setDefaultDate(e.target.value); invalidate(); }} />
            </label>
          </div>
          <div className="actions">
            <button className="primary" onClick={() => void showPreview()}>{action.busy ? "Procesando…" : "Ver vista previa"}</button>
            <button type="button" onClick={sample}>Descargar modelo CSV</button>
          </div>
        </fieldset>
        {headers.length === 0 && <VisibleError error={action.error} />}
        <Notice>{result}</Notice>
      </section>

      {headers.length > 0 && mapping && (
        <section className="panel">
          <h2>Asignación de columnas</h2>
          <VisibleError error={action.error} />
          <fieldset disabled={action.busy}>
            <legend>Indica qué columna corresponde a cada campo</legend>
            <div className="personal-fields">
              {fields.map((f) => (
                <label key={f.key}>{f.label}{f.required ? " *" : ""}
                  <select value={mapping[f.key] ?? ""} onChange={(e) => {
                    const next = { ...mapping, [f.key]: e.target.value === "" ? null : Number(e.target.value) };
                    setMapping(next);
                    invalidate();
                    void showPreview(next);
                  }}>
                    <option value="">Sin asignar</option>
                    {headers.map((h, i) => <option key={i} value={i}>{i + 1}. {h || "(sin nombre)"}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
          {!preview && !action.busy && <p className="muted">Actualiza la vista previa para revisar el archivo con esta configuración.</p>}
          {preview && (
            <>
              <div className="stats spaced">
                <div><strong>{preview.counts.valid}</strong><span>{preview.counts.valid === 1 ? "Fila válida" : "Filas válidas"}</span></div>
                <div><strong>{preview.counts.invalid}</strong><span>{preview.counts.invalid === 1 ? "Fila con errores" : "Filas con errores"}</span></div>
                <div><strong>{preview.counts.duplicate}</strong><span>{preview.counts.duplicate === 1 ? "Duplicado" : "Duplicados"}</span></div>
              </div>
              {preview.missing.length > 0 && <p className="error" role="alert">Asigna las columnas obligatorias: {preview.missing.join(", ")}.</p>}
              {preview.missing.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Línea</th>{preview.headers.map((h, i) => <th key={i}>{h || `Columna ${i + 1}`}</th>)}</tr></thead>
                    <tbody>
                      {preview.rows.slice(0, 10).map((r) => (
                        <tr key={r.line}><td>{r.line}</td>{preview.headers.map((_, i) => <td key={i}>{r.raw[i] ?? ""}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <>
              <label>Mostrar filas
                <select value={rowFilter} onChange={(e) => setRowFilter(e.target.value)}>
                  <option value="all">Todas</option>
                  <option value="valid">Válidas</option>
                  <option value="invalid">Con errores</option>
                  <option value="duplicate">Duplicadas</option>
                </select>
              </label>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Línea</th><th>Estado</th><th>Datos</th><th>Detalle</th></tr></thead>
                  <tbody>
                    {visibleRows.slice(0, 200).map((r) => (
                      <tr key={r.line}>
                        <td>{r.line}</td>
                        <td className={r.status === "invalid" ? "error" : r.status === "valid" ? "pass" : ""}>
                          {r.status === "valid" ? "Válida" : r.status === "invalid" ? "Con errores" : "Duplicada"}
                        </td>
                        <td>
                          {r.data ? (
                            <>
                              <strong>{String(r.data.description ?? r.data.name)}</strong><br />
                              {day(String(r.data.date ?? r.data.renewalDate))} · {money(Number(r.data.amount), r.data.currency as Currency)} · {String(r.data.category)}
                              {r.data.cycle && <> · {CYCLES[r.data.cycle as Cycle]}</>}
                            </>
                          ) : r.raw.join(" | ")}
                        </td>
                        <td>{r.errors.length ? <ul className="plain">{r.errors.map((e, i) => <li key={i}>{e}</li>)}</ul> : r.duplicate || "Lista para importar"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {visibleRows.length === 0 && <p className="muted">No hay filas con este estado.</p>}
              {visibleRows.length > 200 && <p className="muted">Se muestran las primeras 200 de {visibleRows.length} filas. La importación procesará todas.</p>}
              {preview.counts.invalid > 0 && (
                <label className="personal-check"><input type="checkbox" checked={skipInvalid} disabled={action.busy} onChange={(e) => setSkipInvalid(e.target.checked)} />
                  Omitir las filas con errores e importar el resto
                </label>
              )}
              {preview.counts.duplicate > 0 && (
                <label className="personal-check"><input type="checkbox" checked={includeDuplicates} disabled={action.busy} onChange={(e) => setIncludeDuplicates(e.target.checked)} />
                  Importar también los duplicados
                </label>
              )}
              <p><small>
                {kind === "expenses"
                  ? "Un gasto se considera duplicado si coincide en fecha, descripción, monto y moneda."
                  : "Una suscripción se considera duplicada si coincide en nombre, monto, moneda, frecuencia y fecha de renovación."}
                {" "}Por defecto, los duplicados se omiten.
              </small></p>
              <button className="primary" disabled={action.busy || preview.missing.length > 0 || importable === 0 || (preview.counts.invalid > 0 && !skipInvalid)} onClick={() => void commit()}>
                Importar {count(importable, "registro", "registros")}
              </button>
              </>}
            </>
          )}
        </section>
      )}

      <section className="panel">
        <h2>Exportar a CSV</h2>
        <p>Los gastos se exportan con los filtros seleccionados en la pestaña Gastos. Las suscripciones se exportan completas.</p>
        <p><small>El archivo protege las celdas de texto que una hoja de cálculo podría interpretar como fórmulas.</small></p>
        <div className="actions">
          <button disabled={action.busy} onClick={() => void action.run(() => fetchDownload(
            `${F}/export?${new URLSearchParams({ kind: "expenses", ...filters })}`, "gastos.csv",
          ))}>Exportar gastos filtrados</button>
          <button disabled={action.busy} onClick={() => void action.run(() => fetchDownload(`${F}/export?kind=expenses&month=all`, "gastos.csv"))}>Exportar todos los gastos</button>
          <button disabled={action.busy} onClick={() => void action.run(() => fetchDownload(`${F}/export?kind=subscriptions`, "suscripciones.csv"))}>Exportar suscripciones</button>
        </div>
      </section>
    </>
  );
}

type FinanceTab = "summary" | "subscriptions" | "expenses" | "csv";

export function Finances() {
  const [tab, setTab] = useState<FinanceTab>("summary");
  const [month, setMonth] = useState(() => todayLima().slice(0, 7));
  const [category, setCategory] = useState("");
  const [currency, setCurrency] = useState("");
  const [subFilter, setSubFilter] = useState("all");
  const [data, setData] = useState<FinanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [subForm, setSubForm] = useState<{ item: Subscription | null; key: number } | null>(null);
  const [expenseForm, setExpenseForm] = useState<{ item: Expense | null; key: number } | null>(null);
  const [visible, setVisible] = useState(100);
  const action = useAction();
  const sequence = useRef(0);
  const filtersRef = useRef({ month, category, currency });

  async function load() {
    const id = ++sequence.current;
    setLoading(true);
    setLoadError("");
    try {
      const result: FinanceData = await getJSON(`${F}/overview?${new URLSearchParams(filtersRef.current)}`);
      if (id === sequence.current) setData(result);
    } catch (err) {
      if (id === sequence.current) {
        setLoadError(errorText(err));
        setData(null);
      }
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    filtersRef.current = { month, category, currency };
    setVisible(100);
    void load();
  }, [month, category, currency]);

  function invalid(message: string) {
    setNotice("");
    action.setError(message);
  }

  async function mutate(fn: () => Promise<unknown>, message: string, after?: () => void) {
    setNotice("");
    await action.run(async () => {
      const result = await fn();
      after?.();
      setNotice(message);
      await load();
      return result;
    });
  }

  function changeTab(next: FinanceTab) {
    setTab(next);
    setNotice("");
    action.setError("");
  }

  function openSubscription(item: Subscription | null) {
    setNotice("");
    action.setError("");
    setSubForm({ item, key: Date.now() });
    window.setTimeout(() => document.getElementById("personal-subscription-form")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }

  function openExpense(item: Expense | null) {
    setNotice("");
    action.setError("");
    setExpenseForm({ item, key: Date.now() });
    window.setTimeout(() => document.getElementById("personal-expense-form")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }

  const c = data?.settings.displayCurrency ?? "PEN";
  const subscriptions = data?.subscriptions.filter((s) => subFilter === "all" || s.status === subFilter) ?? [];

  return (
    <main className="stack personal">
      <header>
        <p className="eyebrow">A24 · Personal</p>
        <h1>Finanzas y Suscripciones</h1>
        <p>Controla tus servicios tecnológicos, registra tus gastos y revisa cuánto te queda del presupuesto mensual.</p>
      </header>

      <div className="filters" role="group" aria-label="Secciones de finanzas">
        {([
          ["summary", "Resumen"],
          ["subscriptions", "Suscripciones"],
          ["expenses", "Gastos"],
          ["csv", "Importar y exportar"],
        ] as [FinanceTab, string][]).map(([key, label]) => (
          <button key={key} className={tab === key ? "active" : ""} aria-pressed={tab === key} onClick={() => changeTab(key)}>{label}</button>
        ))}
      </div>

      <VisibleError error={action.error} />
      <Notice>{notice}</Notice>
      {loadError && (
        <section className="panel">
          <ErrorBox error={loadError} />
          <button onClick={() => void load()}>Volver a cargar</button>
        </section>
      )}
      {loading && <p className="muted" role="status">Cargando tus finanzas…</p>}

      {tab === "csv" && <CsvPanel filters={{ month, category, currency }} onImported={load} />}

      {data && tab !== "csv" && (
        <>
          {(tab === "summary" || tab === "expenses") && (
            <section className="panel">
              <div className="inline">
                <label>Mes
                  <input type="month" min="1900-01" max="2200-12" value={month === "all" ? "" : month}
                    onChange={(e) => { setNotice(""); action.setError(""); setMonth(e.target.value || todayLima().slice(0, 7)); }} />
                </label>
                {tab === "expenses" && (
                  <>
                    <label>Categoría
                      <select value={category} onChange={(e) => setCategory(e.target.value)}>
                        <option value="">Todas las categorías</option>
                        {Array.from(new Set([...data.expenseCategories, ...(category ? [category] : [])])).map((v) => <option key={v} value={v}>{v}</option>)}
                      </select>
                    </label>
                    <label>Moneda
                      <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                        <option value="">Todas las monedas</option>
                        <option value="PEN">PEN · Soles</option>
                        <option value="USD">USD · Dólares</option>
                      </select>
                    </label>
                  </>
                )}
                <button onClick={() => setMonth(todayLima().slice(0, 7))}>Mes actual</button>
                {tab === "expenses" && <button onClick={() => setMonth("all")}>Todos los meses</button>}
                {(category || currency) && <button onClick={() => { setCategory(""); setCurrency(""); }}>Quitar filtros</button>}
              </div>
            </section>
          )}

          {tab === "summary" && (
            <>
              <div className="stats">
                <div><strong>{money(data.summary.monthlySubscriptions, c)}</strong><span>Suscripciones activas al mes</span></div>
                <div><strong>{money(data.summary.annualSubscriptions, c)}</strong><span>Suscripciones activas al año</span></div>
                <div><strong>{money(data.summary.monthlyExpenses, c)}</strong><span>Gastos registrados en {monthName(data.summaryMonth)}</span></div>
                <div><strong>{money(data.summary.projected, c)}</strong><span>Total mensual estimado</span></div>
              </div>
              <div className="two">
                <section className="panel">
                  <h2>Presupuesto de {monthName(data.summaryMonth)}</h2>
                  <p><small>Suma los gastos registrados del mes y el costo mensual equivalente de las suscripciones activas. Los filtros de categoría y moneda no modifican este cálculo.</small></p>
                  {data.summary.budget ? (
                    <>
                      <p><strong>{money(data.summary.projected, c)}</strong> de {money(data.summary.budget.limit, c)} ({data.summary.budget.percent.toLocaleString("es-PE")} %)</p>
                      <progress aria-label="Uso del presupuesto" className={data.summary.budget.exceeded ? "over" : ""} max={100} value={Math.min(100, data.summary.budget.percent)} />
                      <p className={data.summary.budget.exceeded ? "error" : "pass"}>
                        {data.summary.budget.exceeded
                          ? `Excediste el presupuesto por ${money(-data.summary.budget.remaining, c)}.`
                          : `Te quedan ${money(data.summary.budget.remaining, c)}.`}
                      </p>
                    </>
                  ) : <p className="muted">Define un presupuesto mensual para comparar tus gastos con tu límite.</p>}
                  <div className="actions">
                    <button className="primary" onClick={() => { changeTab("expenses"); openExpense(null); }}>Registrar gasto</button>
                    <button onClick={() => { changeTab("subscriptions"); openSubscription(null); }}>Agregar suscripción</button>
                  </div>
                </section>
                <section className="panel">
                  <h2>Próximas renovaciones</h2>
                  {data.upcoming.length ? (
                    <ul className="personal-list">
                      {data.upcoming.slice(0, 8).map((s) => (
                        <li key={s.id} className="personal-item">
                          <div>
                            <strong>{s.name}</strong>
                            <p>{s.nextRenewal && day(s.nextRenewal)} · {
                              s.daysUntilRenewal === 0 ? "Hoy" : s.daysUntilRenewal === 1 ? "Mañana" : `En ${s.daysUntilRenewal} días`
                            }</p>
                          </div>
                          <span>{money(s.amount, s.currency)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="muted">No tienes renovaciones próximas. Agrega o reactiva una suscripción para verla aquí.</p>}
                  {data.upcoming.length > 8 && <button onClick={() => changeTab("subscriptions")}>Ver todas las suscripciones</button>}
                </section>
              </div>

              <section className="panel">
                <h2>Distribución por categoría</h2>
                {data.summary.breakdown.length ? (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Categoría</th><th>Gastos</th><th>Suscripciones</th><th>Total</th><th>Porcentaje</th></tr></thead>
                      <tbody>
                        {data.summary.breakdown.map((b) => (
                          <tr key={b.category}>
                            <td>{b.category}</td>
                            <td>{money(b.expenses, c)}</td>
                            <td>{money(b.subscriptions, c)}</td>
                            <td><strong>{money(b.total, c)}</strong></td>
                            <td>{b.percent.toLocaleString("es-PE")} %<progress aria-label={`Porcentaje de ${b.category}`} max={100} value={b.percent} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="muted">No hay gastos en este mes ni suscripciones activas.</p>}
              </section>

              <SettingsPanel
                key={JSON.stringify(data.settings)}
                settings={data.settings}
                busy={action.busy}
                save={(settings, error) => {
                  if (!settings) { invalid(error ?? "Revisa la configuración."); return; }
                  void mutate(() => sendJSON("PUT", `${F}/settings`, settings), "Se guardó la configuración.");
                }}
              />
            </>
          )}

          {tab === "subscriptions" && (
            <>
              {subForm && (
                <SubscriptionForm
                  key={subForm.key}
                  initial={subForm.item}
                  categories={data.categories}
                  busy={action.busy}
                  onInvalid={invalid}
                  onCancel={() => { setSubForm(null); action.setError(""); }}
                  onSave={(body) => void mutate(
                    () => subForm.item
                      ? sendJSON("PUT", `${F}/subscriptions/${subForm.item.id}`, body)
                      : postJSON(`${F}/subscriptions`, body),
                    subForm.item ? "Se actualizó la suscripción." : "Se creó la suscripción.",
                    () => setSubForm(null),
                  )}
                />
              )}
              <section className="panel">
                <div className="section-head">
                  <h2>Suscripciones</h2>
                  <button className="primary" disabled={action.busy} onClick={() => openSubscription(null)}>Nueva suscripción</button>
                </div>
                <p>{count(data.summary.activeSubscriptions, "suscripción activa", "suscripciones activas")}: {money(data.summary.monthlySubscriptions, c)} al mes y {money(data.summary.annualSubscriptions, c)} al año.</p>
                <p><small>Los cobros semanales se calculan como 52 al año. Las suscripciones pausadas y canceladas no se suman.</small></p>
                <label>Estado
                  <select value={subFilter} onChange={(e) => setSubFilter(e.target.value)}>
                    <option value="all">Todos los estados</option>
                    {Object.entries(SUB_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                {subscriptions.length ? (
                  <ul className="personal-list">
                    {subscriptions.map((s) => (
                      <li key={s.id}>
                        <div className="personal-item">
                          <div>
                            <strong>{s.name}</strong> <span className="pill">{SUB_STATUS[s.status]}</span>
                            <p>{money(s.amount, s.currency)} · {CYCLES[s.cycle]} · {s.category}</p>
                            {s.nextRenewal && <p><small>Próxima renovación: {day(s.nextRenewal)} · Equivale a {money(s.monthlyCost, c)} al mes</small></p>}
                            {s.notes && <p className="prewrap"><small>{s.notes}</small></p>}
                          </div>
                        </div>
                        <div className="actions spaced">
                          <button disabled={action.busy} onClick={() => openSubscription(s)}>Editar</button>
                          {s.status === "active" ? (
                            <button disabled={action.busy} onClick={() => void mutate(
                              () => sendJSON("PATCH", `${F}/subscriptions/${s.id}/status`, { status: "paused" }),
                              `Se pausó «${s.name}».`, () => { if (subForm?.item?.id === s.id) setSubForm(null); },
                            )}>Pausar</button>
                          ) : (
                            <button disabled={action.busy} onClick={() => void mutate(
                              () => sendJSON("PATCH", `${F}/subscriptions/${s.id}/status`, { status: "active" }),
                              `Se reactivó «${s.name}».`, () => { if (subForm?.item?.id === s.id) setSubForm(null); },
                            )}>Reactivar</button>
                          )}
                          {s.status !== "cancelled" && (
                            <button disabled={action.busy} onClick={() => void mutate(
                              () => sendJSON("PATCH", `${F}/subscriptions/${s.id}/status`, { status: "cancelled" }),
                              `Se canceló «${s.name}».`, () => { if (subForm?.item?.id === s.id) setSubForm(null); },
                            )}>Cancelar suscripción</button>
                          )}
                          <ConfirmDelete message={`¿Eliminar la suscripción «${s.name}»?`} busy={action.busy}
                            onConfirm={() => void mutate(
                              () => sendJSON("DELETE", `${F}/subscriptions/${s.id}`),
                              "Se eliminó la suscripción.",
                              () => { if (subForm?.item?.id === s.id) setSubForm(null); },
                            )} />
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="muted">{data.subscriptions.length ? "No hay suscripciones con este estado." : "Aún no registraste suscripciones. Agrega tus servicios de nube, dominios o herramientas de desarrollo."}</p>}
              </section>
            </>
          )}

          {tab === "expenses" && (
            <>
              {expenseForm && (
                <ExpenseForm
                  key={expenseForm.key}
                  initial={expenseForm.item}
                  categories={data.categories}
                  busy={action.busy}
                  onInvalid={invalid}
                  onCancel={() => { setExpenseForm(null); action.setError(""); }}
                  onSave={(body) => void mutate(
                    () => expenseForm.item
                      ? sendJSON("PUT", `${F}/expenses/${expenseForm.item.id}`, body)
                      : postJSON(`${F}/expenses`, body),
                    expenseForm.item ? "Se actualizó el gasto." : "Se registró el gasto.",
                    () => setExpenseForm(null),
                  )}
                />
              )}
              <section className="panel">
                <div className="section-head">
                  <h2>Gastos</h2>
                  <button className="primary" disabled={action.busy} onClick={() => openExpense(null)}>Nuevo gasto</button>
                </div>
                <p>{count(data.expenses.length, "gasto", "gastos")} · Total filtrado: <strong>{money(data.summary.filteredExpenses, c)}</strong></p>
                {data.expenses.length ? (
                  <>
                    <div className="table-wrap">
                      <table>
                        <thead><tr><th>Fecha</th><th>Descripción</th><th>Categoría</th><th>Monto</th><th>Acciones</th></tr></thead>
                        <tbody>
                          {data.expenses.slice(0, visible).map((e) => (
                            <tr key={e.id}>
                              <td>{day(e.date)}</td>
                              <td>{e.description}{e.notes && <><br /><small className="prewrap">{e.notes}</small></>}</td>
                              <td>{e.category}</td>
                              <td>{money(e.amount, e.currency)}{e.currency !== c && <><br /><small>{money(e.converted, c)}</small></>}</td>
                              <td>
                                <div className="actions">
                                  <button disabled={action.busy} onClick={() => openExpense(e)}>Editar</button>
                                  <ConfirmDelete message={`¿Eliminar el gasto «${e.description}»?`} busy={action.busy}
                                    onConfirm={() => void mutate(
                                      () => sendJSON("DELETE", `${F}/expenses/${e.id}`),
                                      "Se eliminó el gasto.",
                                      () => { if (expenseForm?.item?.id === e.id) setExpenseForm(null); },
                                    )} />
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {data.expenses.length > visible && <div className="actions spaced"><button onClick={() => setVisible((v) => v + 100)}>Mostrar más gastos</button></div>}
                  </>
                ) : <p className="muted">No hay gastos que coincidan con los filtros. Registra un gasto, cambia los filtros o importa un archivo CSV.</p>}
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}

interface Tool {
  id: string;
  name: string;
  description: string;
  readOnly: boolean;
}
interface WorkflowStep {
  name: string;
  kind: "tool" | "generate";
  tool: string | null;
  instruction: string;
  query: string;
}
interface Definition {
  name: string;
  instructions: string;
  tools: string[];
  workflow: WorkflowStep[];
}
interface Agent extends Definition {
  id: number;
  status: "draft" | "ready";
  version: number;
  createdAt: string;
  updatedAt: string;
}
interface Template {
  id: string;
  description: string;
  sample: string;
  definition: Definition;
}
interface RunStep {
  index: number;
  name: string;
  kind: "tool" | "generate";
  tool: string | null;
  status: "completed" | "error" | "warning";
  input: string;
  output: string;
  items: { title: string; content: string; detail: string }[];
  mode: string;
  durationMs: number;
  warning?: string;
}
interface RunSummary {
  id: number;
  agentId: number;
  agentName: string;
  agentVersion: number;
  createdAt: string;
  input: string;
  mode: string;
  status: "completed" | "partial";
  durationMs: number;
  rating: number | null;
}
interface SandboxRun extends RunSummary {
  definition: Definition;
  steps: RunStep[];
  output: string;
  feedback: string;
}
interface Comparison {
  first: SandboxRun;
  second: SandboxRun;
  sameInput: boolean;
  sameOutput: boolean;
  definitionChanges: string[];
  durationDifferenceMs: number;
  commonSources: string[];
  onlyFirst: string[];
  onlySecond: string[];
}

const EMPTY_AGENT: Definition = { name: "", instructions: "", tools: [], workflow: [] };

function definitionOf(a: Definition): Definition {
  return {
    name: a.name,
    instructions: a.instructions,
    tools: [...a.tools],
    workflow: a.workflow.map((s) => ({ ...s })),
  };
}

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toLocaleString("es-PE", { maximumFractionDigits: 2 })} s`;
}

function AgentEditor({ initial, tools, busy, onSave, onCancel, onInvalid }: {
  initial: Definition;
  tools: Tool[];
  busy: boolean;
  onSave: (d: Definition) => void;
  onCancel: () => void;
  onInvalid: (message: string) => void;
}) {
  const [draft, setDraft] = useState<Definition>(() => definitionOf(initial));

  function updateStep(index: number, patch: Partial<WorkflowStep>) {
    setDraft((d) => ({ ...d, workflow: d.workflow.map((s, i) => i === index ? { ...s, ...patch } : s) }));
  }

  function move(index: number, delta: number) {
    setDraft((d) => {
      const workflow = [...d.workflow];
      const target = index + delta;
      if (target < 0 || target >= workflow.length) return d;
      [workflow[index], workflow[target]] = [workflow[target], workflow[index]];
      return { ...d, workflow };
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) return onInvalid("Escribe un nombre para el prototipo.");
    if (!draft.instructions.trim()) return onInvalid("Escribe las instrucciones del agente.");
    for (const [i, step] of draft.workflow.entries()) {
      if (!step.name.trim()) return onInvalid(`Escribe un nombre para el paso ${i + 1}.`);
      if (step.kind === "tool" && (!step.tool || !draft.tools.includes(step.tool))) {
        return onInvalid(`Selecciona una herramienta habilitada para el paso ${i + 1}.`);
      }
      for (const text of [step.query, step.instruction]) {
        for (const m of text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
          if (m[1] !== "input" && m[1] !== "previous") {
            return onInvalid(`El paso ${i + 1} contiene una variable no permitida. Usa {{input}} o {{previous}}.`);
          }
        }
      }
    }
    onSave({ ...draft, name: draft.name.trim(), instructions: draft.instructions.trim() });
  }

  return (
    <section className="panel" id="personal-agent-editor">
      <h2>{initial.name ? "Editar prototipo" : "Nuevo prototipo"}</h2>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={busy}>
          <legend>Definición del agente</legend>
          <label>Nombre<input maxLength={120} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Investigador de documentación" /></label>
          <label>Instrucciones
            <textarea rows={4} maxLength={2000} value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
              placeholder="Busca información sobre el tema y resume los hallazgos en viñetas." />
          </label>
          <fieldset>
            <legend>Herramientas de solo lectura</legend>
            <div className="two">
              {tools.map((t) => (
                <label className="personal-check" key={t.id}>
                  <input type="checkbox" checked={draft.tools.includes(t.id)} onChange={(e) => {
                    setDraft({
                      ...draft,
                      tools: e.target.checked ? [...draft.tools, t.id] : draft.tools.filter((id) => id !== t.id),
                    });
                  }} />
                  <span>{t.name}<br /><small>{t.description}</small></span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>Flujo de trabajo (opcional)</legend>
            <p><small>Sin un flujo personalizado, el agente ejecuta todas las herramientas seleccionadas y luego redacta una respuesta. Puedes usar {"{{input}}"} para insertar la entrada y {"{{previous}}"} para insertar el resultado del paso anterior.</small></p>
            {draft.workflow.map((step, i) => (
              <fieldset key={i}>
                <legend>Paso {i + 1}</legend>
                <div className="two">
                  <label>Nombre del paso<input maxLength={120} value={step.name} onChange={(e) => updateStep(i, { name: e.target.value })} /></label>
                  <label>Tipo de paso
                    <select value={step.kind} onChange={(e) => {
                      const kind = e.target.value as WorkflowStep["kind"];
                      updateStep(i, { kind, tool: kind === "tool" ? draft.tools[0] ?? null : null, query: "" });
                    }}>
                      <option value="tool">Usar una herramienta</option>
                      <option value="generate">Redactar una respuesta</option>
                    </select>
                  </label>
                </div>
                {step.kind === "tool" && (
                  <div className="two">
                    <label>Herramienta
                      <select value={step.tool ?? ""} onChange={(e) => updateStep(i, { tool: e.target.value || null })}>
                        <option value="">Selecciona una herramienta</option>
                        {tools.filter((t) => draft.tools.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </label>
                    <label>Consulta (opcional)<input maxLength={500} value={step.query} onChange={(e) => updateStep(i, { query: e.target.value })} placeholder="{{input}}" /></label>
                  </div>
                )}
                {step.kind === "generate" && (
                  <label>Instrucciones del paso<textarea rows={2} maxLength={1500} value={step.instruction} onChange={(e) => updateStep(i, { instruction: e.target.value })} placeholder="Resume los resultados y propón siguientes pasos." /></label>
                )}
                <div className="actions">
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)}>Subir</button>
                  <button type="button" disabled={i === draft.workflow.length - 1} onClick={() => move(i, 1)}>Bajar</button>
                  <button type="button" onClick={() => setDraft({ ...draft, workflow: draft.workflow.filter((_, j) => j !== i) })}>Quitar paso</button>
                </div>
              </fieldset>
            ))}
            <div className="actions">
              <button type="button" disabled={draft.workflow.length >= 6 || draft.tools.length === 0}
                onClick={() => setDraft({ ...draft, workflow: [...draft.workflow, {
                  name: tools.find((t) => t.id === draft.tools[0])?.name ?? "Consultar",
                  kind: "tool", tool: draft.tools[0] ?? null, instruction: "", query: "",
                }] })}>Agregar paso con herramienta</button>
              <button type="button" disabled={draft.workflow.length >= 6}
                onClick={() => setDraft({ ...draft, workflow: [...draft.workflow, {
                  name: "Redactar respuesta", kind: "generate", tool: null, instruction: "", query: "",
                }] })}>Agregar paso de redacción</button>
            </div>
            <p><small>Máximo: 6 pasos. {draft.tools.length === 0 ? "Selecciona una herramienta para agregarla al flujo." : ""}</small></p>
          </fieldset>
          <div className="actions">
            <button className="primary">Guardar prototipo</button>
            <button type="button" onClick={onCancel}>Cancelar edición</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

function RunView({ run, tools, busy, onRate, onDelete }: {
  run: SandboxRun;
  tools: Tool[];
  busy: boolean;
  onRate: (rating: number | null, feedback: string) => void;
  onDelete: () => void;
}) {
  const [rating, setRating] = useState(run.rating === null ? "" : String(run.rating));
  const [feedback, setFeedback] = useState(run.feedback);
  return (
    <section className="panel" id="personal-run">
      <div className="section-head">
        <h2>Ejecución n.º {run.id}</h2>
        <Mode mode={run.mode} />
      </div>
      <p><small>{run.agentName} · Versión {run.agentVersion} · {timestamp(run.createdAt)} · {duration(run.durationMs)}</small></p>
      {run.status === "partial" && <p className="error">La ejecución terminó con incidencias. Revisa los pasos marcados.</p>}
      <h3>Entrada</h3>
      <div className="code personal-output">{run.input}</div>
      <h3 className="spaced">Pasos</h3>
      <ol className="turns">
        {run.steps.map((s) => (
          <li key={s.index}>
            <strong>{s.index}. {s.name}</strong>
            <small>
              {s.kind === "tool" ? tools.find((t) => t.id === s.tool)?.name ?? s.tool : "Redacción"}
              {" · "}{duration(s.durationMs)}
              {" · "}{s.status === "completed" ? "Completado" : s.status === "error" ? "Error" : "Con advertencia"}
            </small>
            {s.warning && <p className="error">{s.warning}</p>}
            <details>
              <summary>Ver detalle del paso</summary>
              <p><small>{s.kind === "tool" ? "Consulta" : "Instrucciones"}</small></p>
              <div className="code">{s.input}</div>
              <p><small>Resultado</small></p>
              <div className="code personal-output">{s.output}</div>
            </details>
            {s.kind === "tool" && <p><small>{count(s.items.length, "resultado", "resultados")}</small></p>}
          </li>
        ))}
      </ol>
      <h3>Respuesta final</h3>
      <div className="code personal-output">{run.output}</div>
      <form onSubmit={(e) => { e.preventDefault(); onRate(rating ? Number(rating) : null, feedback); }}>
        <fieldset disabled={busy}>
          <legend>Evaluación</legend>
          <div className="two">
            <label>Calificación
              <select value={rating} onChange={(e) => setRating(e.target.value)}>
                <option value="">Sin calificar</option>
                <option value="1">1 · Muy mala</option>
                <option value="2">2 · Mala</option>
                <option value="3">3 · Aceptable</option>
                <option value="4">4 · Buena</option>
                <option value="5">5 · Excelente</option>
              </select>
            </label>
            <label>Comentarios<textarea rows={2} maxLength={2000} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="¿Qué debería mejorar esta respuesta?" /></label>
          </div>
          <div className="actions">
            <button>Guardar evaluación</button>
            <ConfirmDelete message="¿Eliminar esta ejecución del historial?" busy={busy} onConfirm={onDelete} label="Eliminar ejecución" />
          </div>
        </fieldset>
      </form>
    </section>
  );
}

const CHANGE_LABELS: Record<string, string> = {
  name: "Nombre", instructions: "Instrucciones", tools: "Herramientas", workflow: "Flujo de trabajo",
};

function ComparisonView({ comparison, onClose }: { comparison: Comparison; onClose: () => void }) {
  const { first, second } = comparison;
  return (
    <section className="panel" id="personal-comparison">
      <div className="section-head">
        <h2>Comparación de ejecuciones</h2>
        <button onClick={onClose}>Cerrar comparación</button>
      </div>
      <p>
        {comparison.sameInput ? "Ambas ejecuciones usaron la misma entrada." : "Las ejecuciones usaron entradas diferentes."}
        {" "}
        {comparison.definitionChanges.length
          ? `Cambios en la definición: ${comparison.definitionChanges.map((k) => CHANGE_LABELS[k] ?? k).join(", ")}.`
          : "Ambas usaron la misma definición del agente."}
      </p>
      <div className="two">
        {[first, second].map((r) => (
          <article key={r.id}>
            <h3>Ejecución n.º {r.id} · {r.agentName}</h3>
            <div className="tags"><Mode mode={r.mode} /><span className="pill">Versión {r.agentVersion}</span></div>
            <p><small>{timestamp(r.createdAt)}<br />
              {duration(r.durationMs)} · {count(r.steps.length, "paso", "pasos")} · {r.rating ? `Calificación: ${r.rating}/5` : "Sin calificar"}
            </small></p>
            <h4>Entrada</h4><div className="code">{r.input}</div>
            <h4>Instrucciones</h4><div className="code">{r.definition.instructions}</div>
            <h4>Respuesta</h4><div className="code personal-output">{r.output}</div>
            {r.feedback && <><h4>Comentarios</h4><p className="prewrap">{r.feedback}</p></>}
          </article>
        ))}
      </div>
      <details>
        <summary>Comparar fuentes encontradas</summary>
        <div className="personal-fields">
          {([
            ["Fuentes en común", comparison.commonSources],
            [`Solo en la ejecución n.º ${first.id}`, comparison.onlyFirst],
            [`Solo en la ejecución n.º ${second.id}`, comparison.onlySecond],
          ] as [string, string[]][]).map(([title, items]) => (
            <div key={title}>
              <h4>{title}</h4>
              {items.length ? <ul className="plain">{items.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="muted">Ninguna.</p>}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}

export function Sandbox() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [allRuns, setAllRuns] = useState(false);
  const [current, setCurrent] = useState<SandboxRun | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [editor, setEditor] = useState<{ id: number | null; definition: Definition; key: number } | null>(null);
  const [input, setInput] = useState("");
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const action = useAction();

  const selected = agents.find((a) => a.id === selectedId) ?? null;

  async function loadRuns(id: number | null, all = allRuns) {
    if (id === null && !all) {
      setRuns([]);
      return [];
    }
    const data = await getJSON(`${S}/runs${all ? "" : `?agent_id=${id}`}`);
    setRuns(data.runs);
    return data.runs as RunSummary[];
  }

  async function load() {
    setLoading(true);
    setLoadError("");
    try {
      const [catalog, list] = await Promise.all([getJSON(`${S}/catalog`), getJSON(`${S}/agents`)]);
      setTools(catalog.tools);
      setTemplates(catalog.templates);
      setAgents(list.agents);
      const first: Agent | undefined = list.agents[0];
      setSelectedId(first?.id ?? null);
      await loadRuns(first?.id ?? null, false);
      setAllRuns(false);
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function clearMessages() {
    action.setError("");
    setNotice("");
  }

  function invalid(message: string) {
    setNotice("");
    setCurrent(null);
    setComparison(null);
    action.setError(message);
  }

  async function selectAgent(id: number | null) {
    setSelectedId(id);
    setCurrent(null);
    setComparison(null);
    setCompareIds([]);
    setEditor(null);
    setRuns([]);
    await loadRuns(id);
  }

  async function refreshAgents() {
    const list = await getJSON(`${S}/agents`);
    setAgents(list.agents);
  }

  async function created(agent: Agent, message: string, sample = "") {
    await refreshAgents();
    await selectAgent(agent.id);
    setInput(sample);
    setNotice(message);
  }

  function openEditor(agent: Agent | null) {
    clearMessages();
    setCurrent(null);
    setEditor({ id: agent?.id ?? null, definition: agent ? definitionOf(agent) : definitionOf(EMPTY_AGENT), key: Date.now() });
    window.setTimeout(() => document.getElementById("personal-agent-editor")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }

  async function saveAgent(d: Definition) {
    if (!editor) return;
    clearMessages();
    await action.run(async () => {
      if (editor.id === null) {
        const a: Agent = await postJSON(`${S}/agents`, d);
        await created(a, "Se creó el prototipo.");
      } else {
        await sendJSON("PUT", `${S}/agents/${editor.id}`, d);
        await refreshAgents();
        setEditor(null);
        setNotice("Se guardaron los cambios. El prototipo quedó como borrador para que pruebes esta versión.");
      }
    });
  }

  async function runAgent(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    clearMessages();
    setCurrent(null);
    setComparison(null);
    if (!input.trim()) {
      action.setError("Escribe una entrada para ejecutar el agente.");
      return;
    }
    await action.run(async () => {
      const run: SandboxRun = await postJSON(`${S}/agents/${selected.id}/run`, { input: input.trim() });
      setCurrent(run);
      await loadRuns(selected.id);
    });
  }

  async function importAgent() {
    clearMessages();
    setCurrent(null);
    setComparison(null);
    if (!importText.trim()) {
      action.setError("Sube un archivo JSON o pega la definición del agente.");
      return;
    }
    try {
      JSON.parse(importText);
    } catch {
      action.setError("El contenido no es un JSON válido.");
      return;
    }
    await action.run(async () => {
      const a: Agent = await postJSON(`${S}/import`, { content: importText });
      setImportText("");
      setImporting(false);
      await created(a, "Se importó el prototipo como borrador.");
    });
  }

  async function readImport(file: File | undefined) {
    clearMessages();
    setImportText("");
    if (!file) return;
    if (file.size > 60_000) {
      action.setError("El archivo JSON supera el límite de 60 KB.");
      return;
    }
    await action.run(async () => setImportText(await file.text()));
  }

  const busy = action.busy;
  const currentId = current?.id;
  useEffect(() => {
    if (currentId !== undefined) {
      document.getElementById("personal-run")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [currentId]);
  useEffect(() => {
    if (comparison) {
      document.getElementById("personal-comparison")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [comparison]);

  return (
    <main className="stack personal">
      <header>
        <p className="eyebrow">A25 · Personal</p>
        <h1>Sandbox de Experimentos</h1>
        <p>Crea prototipos de agentes, pruébalos con información del ecosistema y compara sus respuestas antes de publicarlos.</p>
      </header>

      <VisibleError error={action.error} />
      <Notice>{notice}</Notice>
      {loading && <p className="muted" role="status">Cargando el sandbox…</p>}
      {loadError && <section className="panel"><ErrorBox error={loadError} /><button onClick={() => void load()}>Volver a cargar</button></section>}

      {!loading && !loadError && (
        <>
          <section className="panel">
            <div className="section-head">
              <h2>Mis prototipos</h2>
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => openEditor(null)}>Nuevo prototipo</button>
                <button disabled={busy} onClick={() => { clearMessages(); setImporting(!importing); }}>Importar JSON</button>
              </div>
            </div>
            {importing && (
              <fieldset disabled={busy}>
                <legend>Importar definición</legend>
                <label>Archivo JSON<input type="file" accept=".json,application/json" onChange={(e) => void readImport(e.target.files?.[0])} /></label>
                <label>Definición JSON<textarea rows={5} maxLength={60000} value={importText} onChange={(e) => setImportText(e.target.value)} /></label>
                <div className="actions">
                  <button className="primary" onClick={() => void importAgent()}>Importar como borrador</button>
                  <button onClick={() => { setImporting(false); setImportText(""); }}>Cancelar importación</button>
                </div>
              </fieldset>
            )}
            {agents.length ? (
              <ul className="choices">
                {agents.map((a) => (
                  <li key={a.id}>
                    <button className={`choice ${a.id === selectedId ? "selected" : ""}`} disabled={busy} aria-pressed={a.id === selectedId}
                      onClick={() => { clearMessages(); void action.run(() => selectAgent(a.id)); }}>
                      <strong>{a.name}</strong>
                      <span>{a.status === "ready" ? "Listo" : "Borrador"} · Versión {a.version} · {count(a.tools.length, "herramienta", "herramientas")} · {timestamp(a.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">Aún no tienes prototipos. Empieza con una plantilla o crea un agente desde cero.</p>}
          </section>

          {editor && (
            <AgentEditor key={editor.key} initial={editor.definition} tools={tools} busy={busy}
              onSave={(d) => void saveAgent(d)}
              onCancel={() => { setEditor(null); action.setError(""); }}
              onInvalid={invalid} />
          )}

          {selected && !editor && (
            <section className="panel">
              <div className="section-head">
                <h2>{selected.name}</h2>
                <span className={`pill ${selected.status === "ready" ? "live" : ""}`}>{selected.status === "ready" ? "Listo" : "Borrador"}</span>
              </div>
              <p className="prewrap">{selected.instructions}</p>
              <div className="tags">
                {selected.tools.length
                  ? selected.tools.map((id) => <span className="pill" key={id}>{tools.find((t) => t.id === id)?.name ?? id}</span>)
                  : <span className="muted">Sin herramientas</span>}
              </div>
              {selected.workflow.length > 0 ? (
                <details>
                  <summary>Flujo de {count(selected.workflow.length, "paso", "pasos")}</summary>
                  <ol className="plain">
                    {selected.workflow.map((s, i) => (
                      <li key={i}>{s.name} · {s.kind === "tool" ? tools.find((t) => t.id === s.tool)?.name : "Redacción"}</li>
                    ))}
                  </ol>
                </details>
              ) : <p><small>Ejecuta las herramientas seleccionadas y redacta una respuesta final.</small></p>}
              <div className="actions">
                <button disabled={busy} onClick={() => openEditor(selected)}>Editar</button>
                <button disabled={busy} onClick={() => {
                  clearMessages();
                  void action.run(async () => {
                    const a: Agent = await postJSON(`${S}/agents/${selected.id}/duplicate`, {});
                    await created(a, "Se duplicó el prototipo.");
                  });
                }}>Duplicar</button>
                <button disabled={busy} onClick={() => {
                  clearMessages();
                  void action.run(async () => {
                    const status = selected.status === "ready" ? "draft" : "ready";
                    await sendJSON("PATCH", `${S}/agents/${selected.id}/status`, { status });
                    await refreshAgents();
                    setNotice(status === "ready" ? "El prototipo está marcado como listo." : "El prototipo volvió a borrador.");
                  });
                }}>{selected.status === "ready" ? "Volver a borrador" : "Marcar como listo"}</button>
                <button disabled={busy} onClick={() => {
                  clearMessages();
                  void action.run(() => fetchDownload(`${S}/agents/${selected.id}/export`, `agente-${selected.id}.json`));
                }}>Exportar JSON</button>
                <ConfirmDelete message={`¿Eliminar «${selected.name}» y todo su historial de ejecuciones?`} busy={busy}
                  onConfirm={() => {
                    clearMessages();
                    void action.run(async () => {
                      await sendJSON("DELETE", `${S}/agents/${selected.id}`);
                      const list = await getJSON(`${S}/agents`);
                      setAgents(list.agents);
                      await selectAgent(list.agents[0]?.id ?? null);
                      setNotice("Se eliminó el prototipo.");
                    });
                  }} />
              </div>
              <form onSubmit={(e) => void runAgent(e)} noValidate className="spaced">
                <label>Entrada para el agente
                  <textarea rows={4} maxLength={4000} disabled={busy} value={input} onChange={(e) => setInput(e.target.value)}
                    placeholder="Escribe una pregunta o describe la tarea que quieres probar." />
                </label>
                <div className="actions">
                  <button className="primary" disabled={busy}>{busy ? "Procesando…" : "Ejecutar agente"}</button>
                  <small>Todas las herramientas disponibles son de solo lectura.</small>
                </div>
              </form>
            </section>
          )}

          {current && (
            <RunView key={`${current.id}-${current.rating}-${current.feedback}`} run={current} tools={tools} busy={busy}
              onRate={(rating, feedback) => {
                clearMessages();
                void action.run(async () => {
                  const updated: SandboxRun = await sendJSON("PATCH", `${S}/runs/${current.id}/rating`, { rating, feedback });
                  setCurrent(updated);
                  setComparison(null);
                  await loadRuns(selectedId);
                  setNotice("Se guardó la evaluación.");
                });
              }}
              onDelete={() => {
                clearMessages();
                void action.run(async () => {
                  await sendJSON("DELETE", `${S}/runs/${current.id}`);
                  setCurrent(null);
                  setComparison(null);
                  setCompareIds((ids) => ids.filter((id) => id !== current.id));
                  await loadRuns(selectedId);
                  setNotice("Se eliminó la ejecución.");
                });
              }} />
          )}

          <section className="panel">
            <div className="section-head">
              <h2>Historial de ejecuciones</h2>
              <button disabled={busy || compareIds.length !== 2} onClick={() => {
                clearMessages();
                setComparison(null);
                void action.run(async () => {
                  const [a, b] = [...compareIds].sort((x, y) => x - y);
                  const result: Comparison = await getJSON(`${S}/compare?first=${a}&second=${b}`);
                  setComparison(result);
                  window.setTimeout(() => document.getElementById("personal-comparison")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
                });
              }}>Comparar seleccionadas</button>
            </div>
            <label className="personal-check">
              <input type="checkbox" checked={allRuns} disabled={busy} onChange={(e) => {
                const value = e.target.checked;
                clearMessages();
                setAllRuns(value);
                setCompareIds([]);
                setComparison(null);
                void action.run(() => loadRuns(selectedId, value));
              }} />
              Mostrar ejecuciones de todos los prototipos
            </label>
            {runs.length ? (
              <>
                <p><small>Selecciona dos ejecuciones para compararlas. Se muestran hasta las 100 más recientes.</small></p>
                <ul className="personal-list">
                  {runs.map((r) => (
                    <li key={r.id} className="personal-item">
                      <div>
                        <label className="personal-check">
                          <input type="checkbox" checked={compareIds.includes(r.id)}
                            disabled={busy || (!compareIds.includes(r.id) && compareIds.length >= 2)}
                            onChange={(e) => {
                              setComparison(null);
                              setCompareIds((ids) => e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id));
                            }} />
                          <span>Comparar ejecución n.º {r.id}</span>
                        </label>
                        <p>{r.input.length > 160 ? r.input.slice(0, 159) + "…" : r.input}</p>
                        <p><small>{r.agentName} · {timestamp(r.createdAt)} · {r.rating ? `${r.rating}/5` : "Sin calificar"}{r.status === "partial" ? " · Con incidencias" : ""}</small></p>
                      </div>
                      <button disabled={busy} onClick={() => {
                        clearMessages();
                        setCurrent(null);
                        void action.run(async () => {
                          const run: SandboxRun = await getJSON(`${S}/runs/${r.id}`);
                          setCurrent(run);
                          window.setTimeout(() => document.getElementById("personal-run")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
                        });
                      }}>Ver ejecución</button>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="muted">Todavía no hay ejecuciones guardadas. Ejecuta un prototipo para registrar su primera prueba.</p>}
          </section>

          {comparison && <ComparisonView comparison={comparison} onClose={() => setComparison(null)} />}

          <section className="panel">
            <h2>Plantillas</h2>
            <p>Crea un prototipo a partir de una plantilla y adáptalo a lo que necesitas.</p>
            <div className="two">
              {templates.map((t) => (
                <div className="decision" key={t.id}>
                  <h3>{t.definition.name}</h3>
                  <p>{t.description}</p>
                  <div className="actions spaced">
                    <button disabled={busy} onClick={() => {
                      clearMessages();
                      void action.run(async () => {
                        const a: Agent = await postJSON(`${S}/templates/${t.id}`, {});
                        await created(a, `Se creó el prototipo «${a.name}».`, t.sample);
                      });
                    }}>Usar plantilla</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
