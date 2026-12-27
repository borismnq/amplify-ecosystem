import { limaDate, md } from "./contract";

export const LIMITS = {
  apps: 25,
  backends: 2,
  cpu: 5,
  memory: 400,
  bcu: 100,
  minBcu: 0.5,
  sleepMinutes: 5,
  pauseDays: 7,
  branchGiB: 1,
  storageGB: 2,
  cdnGB: 100,
  cdnRequests: 1_000_000,
  lambdaRequests: 1_000_000,
  lambdaSeconds: 400_000,
} as const;

export const GIB_TO_GB = 1.073741824;
export const HOURS_PER_MONTH = 730;

export const USAGE_FIELDS = {
  apps: { label: "Aplicaciones", initial: "3", integer: true },
  buildHours: { label: "Horas de compilación al mes", initial: "2" },
  buildCpu: { label: "vCPU por compilación", initial: "1" },
  buildMemory: { label: "Memoria por compilación (GB)", initial: "4" },
  ssrHours: { label: "Horas de SSR al mes", initial: "1" },
  ssrCpu: { label: "vCPU de SSR", initial: "1" },
  ssrMemory: { label: "Memoria de SSR (GB)", initial: "2" },
  cdnGB: { label: "Transferencia de CDN (GB/mes)", initial: "20" },
  cdnRequests: { label: "Solicitudes de CDN al mes", initial: "150000", integer: true },
  lambdaRequests: { label: "Invocaciones de Lambda al mes", initial: "100000", integer: true },
  lambdaDuration: { label: "Duración media de Lambda (ms)", initial: "200" },
  lambdaMemory: { label: "Memoria de Lambda (MB)", initial: "512" },
  tokenBudget: { label: "Presupuesto mensual de tokens", initial: "5000000", integer: true },
  moneyBudget: { label: "Presupuesto mensual de LLM (USD)", initial: "10" },
} as const;

export type UsageKey = keyof typeof USAGE_FIELDS;

export const PRICES = {
  apps: { label: "USD por aplicación adicional al mes", initial: "1" },
  backends: { label: "USD por backend adicional al mes", initial: "5" },
  cpu: { label: "USD por vCPU-hora adicional", initial: "0.05" },
  memory: { label: "USD por GB-hora adicional", initial: "0.005" },
  bcu: { label: "USD por BCU-hora adicional", initial: "0.10" },
  storage: { label: "USD por GB de base de datos adicional al mes", initial: "0.25" },
  cdnGB: { label: "USD por GB adicional de CDN", initial: "0.10" },
  cdnRequests: { label: "USD por millón de solicitudes adicionales de CDN", initial: "1" },
  lambdaRequests: { label: "USD por millón de invocaciones adicionales de Lambda", initial: "0.20" },
  lambdaSeconds: { label: "USD por GB-segundo adicional de Lambda", initial: "0.0000166667" },
} as const;

export type PriceKey = keyof typeof PRICES;

export interface Backend {
  id: string;
  name: string;
  activeHours: string;
  sessions: string;
  bcu: string;
  inactiveDays: string;
}
export interface Branch {
  id: string;
  name: string;
  storage: string;
}
export interface LlmRow {
  id: string;
  name: string;
  calls: string;
  input: string;
  output: string;
  cache: string;
  cacheMode: "response" | "input";
  inputPrice: string;
  cachedPrice: string;
  outputPrice: string;
}
export interface Scenario {
  usage: Record<UsageKey, string>;
  prices: Record<PriceKey, string>;
  prebuilt: boolean;
  backends: Backend[];
  branches: Branch[];
  llm: LlmRow[];
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function newBackend(index: number): Backend {
  return { id: newId(), name: `Backend ${index}`, activeHours: "60", sessions: "60", bcu: "0.5", inactiveDays: "0" };
}
export function newBranch(index: number): Branch {
  return { id: newId(), name: index === 1 ? "main" : `rama-${index}`, storage: "0.25" };
}
export function newLlm(index: number): LlmRow {
  return {
    id: newId(), name: `Uso de LLM ${index}`, calls: "1000", input: "1000", output: "300",
    cache: "20", cacheMode: "response", inputPrice: "0.50", cachedPrice: "0.10", outputPrice: "1.50",
  };
}

export function defaultScenario(): Scenario {
  const usage = Object.fromEntries(Object.entries(USAGE_FIELDS).map(([k, v]) => [k, v.initial])) as Record<UsageKey, string>;
  const prices = Object.fromEntries(Object.entries(PRICES).map(([k, v]) => [k, v.initial])) as Record<PriceKey, string>;
  return {
    usage, prices, prebuilt: false,
    backends: [{ ...newBackend(1), id: "backend-1" }],
    branches: [{ ...newBranch(1), id: "branch-1" }],
    llm: [
      { ...newLlm(1), id: "llm-1", name: "Asistente de consultas" },
      { ...newLlm(2), id: "llm-2", name: "Resúmenes diarios", calls: "300", input: "2000", output: "500", cache: "0" },
    ],
  };
}

export type Status = "ok" | "warning" | "exceeded";
export interface Metric {
  key: string;
  label: string;
  unit: string;
  used: number;
  limit: number;
  excess: number;
  percent: number;
  status: Status;
  cost: number | null;
  price: string;
}

export interface LlmResult {
  id: string;
  name: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  savedTokens: number;
  cost: number;
  savings: number;
}
export interface BackendResult {
  id: string;
  name: string;
  awakeHours: number;
  effectiveBcu: number;
  bcuHours: number;
  paused: boolean;
}

export interface Calculation {
  metrics: Metric[];
  backends: BackendResult[];
  llm: LlmResult[];
  warnings: { severity: "warning" | "exceeded"; message: string }[];
  buildCpu: number;
  buildMemory: number;
  ssrCpu: number;
  ssrMemory: number;
  savedBuildCpu: number;
  savedBuildMemory: number;
  tokens: number;
  savedTokens: number;
  infraCost: number;
  llmCost: number;
  llmSavings: number;
  totalCost: number;
}

export function formatNumber(n: number, digits = 2): string {
  return new Intl.NumberFormat("es-PE", { maximumFractionDigits: digits }).format(n);
}
export function money(n: number): string {
  if (n > 0 && n < 0.01) return `USD ${new Intl.NumberFormat("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(n)}`;
  return `USD ${new Intl.NumberFormat("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
}
export function plural(n: number, one: string, many: string): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

function clean(n: number): number {
  return Math.abs(n) < 1e-9 ? 0 : n;
}

function metric(key: string, label: string, unit: string, used: number, limit: number, price: number | null, priceLabel = "", divisor = 1): Metric {
  const excess = clean(Math.max(0, used - limit));
  const percent = limit > 0 ? (used / limit) * 100 : used > 0 ? Infinity : 0;
  const status: Status = excess > 0 ? "exceeded" : percent >= 80 ? "warning" : "ok";
  return { key, label, unit, used, limit, excess, percent, status, cost: price === null ? null : (excess / divisor) * price, price: priceLabel };
}

export function calculate(s: Scenario): Calculation {
  const errors: string[] = [];
  const read = (value: string, label: string, options: { integer?: boolean; max?: number } = {}): number => {
    const text = value.trim();
    const n = Number(text);
    if (text === "" || !Number.isFinite(n) || n < 0) {
      errors.push(`${label}: ingresa un número mayor o igual a 0.`);
      return 0;
    }
    if (options.integer && !Number.isInteger(n)) errors.push(`${label}: ingresa un número entero.`);
    if (options.max !== undefined && n > options.max) errors.push(`${label}: el máximo permitido es ${formatNumber(options.max)}.`);
    if (n > 1e12) errors.push(`${label}: el valor es demasiado grande.`);
    return n;
  };

  const u = {} as Record<UsageKey, number>;
  for (const key of Object.keys(USAGE_FIELDS) as UsageKey[]) {
    const f = USAGE_FIELDS[key];
    u[key] = read(s.usage[key], f.label, { integer: "integer" in f && f.integer });
  }
  const p = {} as Record<PriceKey, number>;
  for (const key of Object.keys(PRICES) as PriceKey[]) p[key] = read(s.prices[key], `Precio: ${PRICES[key].label}`);

  const warnings: Calculation["warnings"] = [];
  const backends: BackendResult[] = s.backends.map((b, i) => {
    const name = b.name.trim() || `Backend ${i + 1}`;
    const active = read(b.activeHours, `${name}, horas con actividad`, { max: HOURS_PER_MONTH });
    const sessions = read(b.sessions, `${name}, periodos de actividad`, { integer: true });
    const bcu = read(b.bcu, `${name}, BCU`);
    const inactive = read(b.inactiveDays, `${name}, días sin actividad`);
    const raw = active + sessions * (LIMITS.sleepMinutes / 60);
    const awakeHours = Math.min(HOURS_PER_MONTH, raw);
    if (raw > HOURS_PER_MONTH) warnings.push({ severity: "warning", message: `${name}: las horas activas y de espera superan las ${HOURS_PER_MONTH} horas estimadas de un mes. Se limitó el cálculo a ${HOURS_PER_MONTH} horas.` });
    if (bcu < LIMITS.minBcu) warnings.push({ severity: "warning", message: `${name}: un backend activo usa como mínimo 0,5 BCU. Se aplicó ese mínimo.` });
    const paused = inactive >= LIMITS.pauseDays;
    if (paused) warnings.push({ severity: "warning", message: `${name}: lleva ${plural(inactive, "día", "días")} sin actividad y se pausa después de 7 días. El cálculo conserva el consumo mensual ingresado.` });
    else if (inactive >= 5) warnings.push({ severity: "warning", message: `${name}: lleva ${plural(inactive, "día", "días")} sin actividad y se pausará al cumplir 7 días.` });
    const effectiveBcu = Math.max(LIMITS.minBcu, bcu);
    return { id: b.id, name, awakeHours, effectiveBcu, bcuHours: awakeHours * effectiveBcu, paused };
  });

  let storageGB = 0;
  const branchMetrics = s.branches.map((b, i) => {
    const name = b.name.trim() || `Rama ${i + 1}`;
    const storage = read(b.storage, `${name}, almacenamiento`);
    storageGB += storage * GIB_TO_GB;
    return metric(`branch-${b.id}`, `Base de datos · ${name}`, "GiB", storage, LIMITS.branchGiB, null, "Se cobra en el total de la cuenta");
  });

  const llm: LlmResult[] = s.llm.map((r, i) => {
    const name = r.name.trim() || `Uso de LLM ${i + 1}`;
    const calls = read(r.calls, `${name}, llamadas`, { integer: true });
    const input = read(r.input, `${name}, tokens de entrada`);
    const output = read(r.output, `${name}, tokens de salida`);
    const cache = read(r.cache, `${name}, aciertos de caché`, { max: 100 }) / 100;
    const inputPrice = read(r.inputPrice, `${name}, precio de entrada`);
    const cachedPrice = read(r.cachedPrice, `${name}, precio de entrada en caché`);
    const outputPrice = read(r.outputPrice, `${name}, precio de salida`);
    const fullInput = calls * input;
    const fullOutput = calls * output;
    let inputTokens: number;
    let cachedInputTokens = 0;
    let outputTokens: number;
    if (r.cacheMode === "input") {
      inputTokens = fullInput * (1 - cache);
      cachedInputTokens = fullInput * cache;
      outputTokens = fullOutput;
    } else {
      inputTokens = fullInput * (1 - cache);
      outputTokens = fullOutput * (1 - cache);
    }
    const cost = (inputTokens * inputPrice + cachedInputTokens * cachedPrice + outputTokens * outputPrice) / 1_000_000;
    const fullCost = (fullInput * inputPrice + fullOutput * outputPrice) / 1_000_000;
    const totalTokens = inputTokens + cachedInputTokens + outputTokens;
    return {
      id: r.id, name, calls, inputTokens, cachedInputTokens, outputTokens, totalTokens,
      savedTokens: fullInput + fullOutput - totalTokens, cost, savings: fullCost - cost,
    };
  });

  if (errors.length) throw new Error(errors.join("\n"));

  const savedBuildCpu = u.buildHours * u.buildCpu;
  const savedBuildMemory = u.buildHours * u.buildMemory;
  const buildCpu = s.prebuilt ? 0 : savedBuildCpu;
  const buildMemory = s.prebuilt ? 0 : savedBuildMemory;
  const ssrCpu = u.ssrHours * u.ssrCpu;
  const ssrMemory = u.ssrHours * u.ssrMemory;
  const lambdaSeconds = u.lambdaRequests * (u.lambdaDuration / 1000) * (u.lambdaMemory / 1024);

  const priced = (key: PriceKey, label: string, unit: string, used: number, limit: number, divisor = 1) =>
    metric(key, label, unit, used, limit, p[key], `${formatNumber(p[key], 10)} ${PRICES[key].label}`, divisor);

  const metrics: Metric[] = [
    priced("apps", "Aplicaciones", "apps", u.apps, LIMITS.apps),
    priced("backends", "Backends", "backends", s.backends.length, LIMITS.backends),
    priced("cpu", "Cómputo de compilación y SSR", "vCPU-horas", buildCpu + ssrCpu, LIMITS.cpu),
    priced("memory", "Memoria de compilación y SSR", "GB-horas", buildMemory + ssrMemory, LIMITS.memory),
    ...backends.map((b) => ({
      ...priced("bcu", `Cómputo · ${b.name}`, "BCU-horas", b.bcuHours, LIMITS.bcu),
      key: `backend-${b.id}`,
    })),
    ...branchMetrics,
    priced("storage", "Base de datos de toda la cuenta", "GB", storageGB, LIMITS.storageGB),
    priced("cdnGB", "Transferencia de CDN", "GB", u.cdnGB, LIMITS.cdnGB),
    priced("cdnRequests", "Solicitudes de CDN", "solicitudes", u.cdnRequests, LIMITS.cdnRequests, 1_000_000),
    priced("lambdaRequests", "Invocaciones de Lambda", "invocaciones", u.lambdaRequests, LIMITS.lambdaRequests, 1_000_000),
    priced("lambdaSeconds", "Duración de Lambda", "GB-segundos", lambdaSeconds, LIMITS.lambdaSeconds),
  ];

  const tokens = llm.reduce((sum, r) => sum + r.totalTokens, 0);
  const savedTokens = llm.reduce((sum, r) => sum + r.savedTokens, 0);
  const llmCost = llm.reduce((sum, r) => sum + r.cost, 0);
  const llmSavings = llm.reduce((sum, r) => sum + r.savings, 0);
  metrics.push(metric("tokens", "Tokens de LLM", "tokens", tokens, u.tokenBudget, null, "Incluido en el costo de LLM"));
  metrics.push(metric("llmMoney", "Presupuesto de LLM", "USD", llmCost, u.moneyBudget, null, "Presupuesto definido por ti"));

  for (const m of metrics) {
    if (m.status === "exceeded") {
      warnings.push({ severity: "exceeded", message: `${m.label}: se supera el límite por ${formatNumber(m.excess)} ${m.unit}.` });
    } else if (m.status === "warning") {
      warnings.push({
        severity: "warning",
        message: m.percent >= 100 ? `${m.label}: se alcanzó el 100 % del límite.` : `${m.label}: se usa el ${formatNumber(m.percent, 1)} % del límite.`,
      });
    }
  }

  const infraCost = metrics.reduce((sum, m) => sum + (m.cost ?? 0), 0);
  const totalCost = infraCost + llmCost;
  if ([totalCost, tokens, ...metrics.map((m) => m.used)].some((n) => !Number.isFinite(n))) {
    throw new Error("Los valores ingresados producen un resultado demasiado grande. Reduce las cantidades.");
  }
  warnings.sort((a, b) => Number(b.severity === "exceeded") - Number(a.severity === "exceeded"));
  return {
    metrics, backends, llm, warnings, buildCpu, buildMemory, ssrCpu, ssrMemory,
    savedBuildCpu: s.prebuilt ? savedBuildCpu : 0,
    savedBuildMemory: s.prebuilt ? savedBuildMemory : 0,
    tokens, savedTokens, infraCost, llmCost, llmSavings, totalCost,
  };
}

export function importTraceSummary(data: unknown, previous: LlmRow[]): LlmRow[] {
  if (typeof data !== "object" || data === null || !Array.isArray((data as { apps?: unknown }).apps)) {
    throw new Error("El servicio devolvió un resumen de uso con un formato inesperado.");
  }
  const apps = (data as { apps: unknown[] }).apps;
  const rows: LlmRow[] = [];
  for (const raw of apps) {
    if (typeof raw !== "object" || raw === null) throw new Error("El servicio devolvió una fila de uso inválida.");
    const a = raw as Record<string, unknown>;
    const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
    if (typeof a.app !== "string" || !valid(a.calls) || !valid(a.cached) || !valid(a.tokens) || a.cached > a.calls || !Number.isInteger(a.calls)) {
      throw new Error("El servicio devolvió una fila de uso inválida.");
    }
    if (a.calls === 0) continue;
    const name = `${a.app} · últimos 30 días`;
    const old = previous.find((r) => r.name === name) ?? previous[0] ?? newLlm(1);
    rows.push({
      id: newId(), name, calls: String(a.calls), input: String(Number((a.tokens / a.calls).toFixed(2))), output: "0",
      cache: String(Number(((a.cached / a.calls) * 100).toFixed(2))), cacheMode: "response",
      inputPrice: old.inputPrice, cachedPrice: old.cachedPrice, outputPrice: old.outputPrice,
    });
  }
  return rows;
}

export const STORAGE_KEY = "amplify-ecosystem.a14.scenarios.v1";
export interface SavedScenario {
  name: string;
  savedAt: string;
  scenario: Scenario;
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateScenario(v: unknown): Scenario {
  const fail = (): never => { throw new Error("El escenario guardado tiene un formato inválido."); };
  if (!record(v)) return fail();
  const usage = v.usage;
  const prices = v.prices;
  if (!record(usage) || !record(prices) || typeof v.prebuilt !== "boolean") return fail();
  for (const k of Object.keys(USAGE_FIELDS)) if (typeof usage[k] !== "string") return fail();
  for (const k of Object.keys(PRICES)) if (typeof prices[k] !== "string") return fail();
  const check = (list: unknown, fields: string[]) => {
    if (!Array.isArray(list)) return fail();
    const ids = new Set<string>();
    for (const item of list) {
      if (!record(item) || fields.some((f) => typeof item[f] !== "string")) return fail();
      if (ids.has(item.id as string)) return fail();
      ids.add(item.id as string);
    }
  };
  check(v.backends, ["id", "name", "activeHours", "sessions", "bcu", "inactiveDays"]);
  check(v.branches, ["id", "name", "storage"]);
  check(v.llm, ["id", "name", "calls", "input", "output", "cache", "inputPrice", "cachedPrice", "outputPrice"]);
  for (const r of v.llm as Record<string, unknown>[]) {
    if (r.cacheMode !== "response" && r.cacheMode !== "input") return fail();
  }
  return v as unknown as Scenario;
}

export function readScenarios(storage: Pick<Storage, "getItem">): SavedScenario[] {
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    throw new Error("No se pudo acceder al almacenamiento local del navegador.");
  }
  if (raw === null) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) throw new Error();
    return data.map((item) => {
      if (!record(item) || typeof item.name !== "string" || typeof item.savedAt !== "string" || !Number.isFinite(Date.parse(item.savedAt))) throw new Error();
      return { name: item.name, savedAt: item.savedAt, scenario: validateScenario(item.scenario) };
    });
  } catch {
    throw new Error("No se pudieron leer los escenarios guardados en este navegador.");
  }
}

export function writeScenarios(storage: Pick<Storage, "setItem">, scenarios: SavedScenario[]) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(scenarios));
  } catch {
    throw new Error("No se pudo guardar el escenario. Comprueba el espacio disponible en el navegador.");
  }
}

export const PRICE_NOTE = "Los precios iniciales son valores hipotéticos de ejemplo en USD. No son tarifas oficiales de AWS ni de ningún proveedor de LLM. Edítalos con las tarifas que correspondan; la estimación usa los valores que ingreses.";

export function calculatorReport(s: Scenario, c: Calculation): string {
  const lines = [
    "# Estimación mensual de Amplify Basic y LLM",
    "",
    `Fecha: ${limaDate(new Date().toISOString())}`,
    "",
    `> ${PRICE_NOTE}`,
    "",
    `- Despliegue: ${s.prebuilt ? "precompilado (0 horas de compilación en Amplify)" : "compilación en Amplify"}`,
    `- Infraestructura fuera de las cuotas gratuitas: ${money(c.infraCost)}`,
    `- LLM: ${money(c.llmCost)}`,
    `- **Total mensual estimado: ${money(c.totalCost)}**`,
    "",
    "## Uso y límites",
    "",
    "| Recurso | Uso | Límite | Exceso | Precio unitario hipotético o editado | Costo estimado |",
    "| --- | --- | --- | --- | --- | --- |",
    ...c.metrics.map((m) => `| ${[m.label, `${formatNumber(m.used)} ${m.unit}`, `${formatNumber(m.limit)} ${m.unit}`, `${formatNumber(m.excess)} ${m.unit}`, m.price, m.cost === null ? "—" : money(m.cost)].map(md).join(" | ")} |`),
    "",
    "## Backends",
    "",
  ];
  if (!c.backends.length) lines.push("No hay backends en este escenario.");
  for (const b of c.backends) {
    lines.push(`- ${md(b.name)}: ${formatNumber(b.awakeHours)} horas activo, ${formatNumber(b.effectiveBcu)} BCU, ${formatNumber(b.bcuHours)} BCU-horas${b.paused ? ", en pausa por inactividad" : ""}.`);
  }
  lines.push("", "## LLM", "");
  if (!c.llm.length) lines.push("No hay filas de uso de LLM.");
  else {
    lines.push(
      "| Uso | Llamadas | Caché | Tokens de entrada | Tokens de entrada en caché | Tokens de salida | USD/millón entrada | USD/millón entrada en caché | USD/millón salida | Costo |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    c.llm.forEach((r, i) => {
      const input = s.llm[i];
      lines.push(`| ${[r.name, formatNumber(r.calls), `${input.cache} % (${input.cacheMode === "response" ? "respuestas completas" : "solo entrada"})`, formatNumber(r.inputTokens), formatNumber(r.cachedInputTokens), formatNumber(r.outputTokens), input.inputPrice, input.cachedPrice, input.outputPrice, money(r.cost)].map(md).join(" | ")} |`);
    });
  }
  lines.push("", `Tokens considerados: ${formatNumber(c.tokens)} de ${formatNumber(Number(s.usage.tokenBudget))}. Tokens evitados por caché: ${formatNumber(c.savedTokens)}. Ahorro por caché: ${money(c.llmSavings)}.`, "", "## Advertencias", "");
  if (!c.warnings.length) lines.push("No hay advertencias.");
  else for (const w of c.warnings) lines.push(`- ${md(w.message)}`);
  lines.push(
    "",
    "## Supuestos",
    "",
    "- Cada periodo de actividad de un backend agrega 5 minutos de espera antes de dormir. Un mes se estima en 730 horas.",
    "- El almacenamiento de las ramas se convierte de GiB a GB (1 GiB = 1,073741824 GB). El costo de almacenamiento se calcula sobre el exceso de toda la cuenta.",
    "- La caché de respuestas completas evita cobrar los tokens de esas llamadas. La caché de entrada cobra los tokens de entrada reutilizados a la tarifa de caché.",
    "",
  );
  return lines.join("\n");
}
