import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ErrorBox, Mode, errorText, useAction } from "../phase2/common";
import "./community.css";

const WEBHOOKS = "/api/webhooks";
const EVENTS = "/api/events";

class RequestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function api<T>(path: string, options: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    let message = `El servicio respondió con error ${res.status}.`;
    if (data && typeof data.error === "string") message = data.error;
    else if (data && typeof data.detail === "string") message = data.detail;
    else if (data && Array.isArray(data.detail)) message = "Revisa los campos del formulario.";
    throw new RequestError(message, res.status);
  }
  if (data === null) throw new Error("El servicio devolvió una respuesta inválida.");
  return data as T;
}

function limaDate(value: string, allDay = false) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("es-PE", {
    timeZone: "America/Lima",
    dateStyle: "medium",
    ...(allDay ? {} : { timeStyle: "short" as const }),
  });
}

type SavedInbox = { id: string; name: string; token: string };
type Inbox = {
  id: string;
  name: string;
  signingSecret: string;
  createdAt: string;
  capturePath: string;
  limits: { maxBodyBytes: number; maxEvents: number; retentionDays: number };
};
type SignatureStatus = "signed" | "invalid" | "unsigned";
type HookEvent = {
  id: number;
  receivedAt: string;
  method: string;
  query: string;
  headers: Record<string, string[]>;
  body: string;
  encoding: "utf8" | "base64";
  size: number;
  signatureStatus: SignatureStatus;
  signature: string;
  replayCount: number;
  lastReplayAt: string | null;
  lastReplayStatus: number | null;
};
type Delivery = { status: number; response: Record<string, unknown> };

const STORAGE = "amplify.a11.inboxes";
const SIGNATURES: Record<SignatureStatus, string> = {
  signed: "Firma válida",
  invalid: "Firma inválida",
  unsigned: "Sin firma",
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function loadSaved(): SavedInbox[] {
  const value = readStorage<unknown>(STORAGE, []);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is SavedInbox =>
      !!v && typeof v.id === "string" && typeof v.name === "string" && typeof v.token === "string",
  );
}

function shellQuote(value: string) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function pretty(event: HookEvent) {
  if (event.encoding === "base64") return event.body;
  try {
    return JSON.stringify(JSON.parse(event.body), null, 2);
  } catch {
    return event.body;
  }
}

export function WebhookLab() {
  const [tab, setTab] = useState<"webhooks" | "limits">("webhooks");
  return (
    <main className="stack community">
      <section className="panel">
        <div className="section-head">
          <div>
            <p className="eyebrow">A11 · Laboratorio</p>
            <h2>Webhooks y límites de solicitudes</h2>
          </div>
          <Mode mode="local" />
        </div>
        <p>Captura webhooks, comprueba sus firmas y compara cómo responden distintos algoritmos ante una ráfaga de solicitudes.</p>
        <div className="actions">
          <button className={tab === "webhooks" ? "active" : ""} aria-pressed={tab === "webhooks"} onClick={() => setTab("webhooks")}>Bandejas de webhooks</button>
          <button className={tab === "limits" ? "active" : ""} aria-pressed={tab === "limits"} onClick={() => setTab("limits")}>Simulador de límites</button>
        </div>
      </section>
      <div hidden={tab !== "webhooks"}><WebhookInboxes /></div>
      <div hidden={tab !== "limits"}><RateLimits /></div>
    </main>
  );
}

function WebhookInboxes() {
  const [saved, setSaved] = useState<SavedInbox[]>(loadSaved);
  const [selected, setSelected] = useState(() => saved[0]?.id ?? "");
  const [detail, setDetail] = useState<{ inbox: Inbox; events: HookEvent[] } | null>(null);
  const [eventId, setEventId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [method, setMethod] = useState("POST");
  const [body, setBody] = useState('{\n  "event": "pedido.creado",\n  "pedido": 1024\n}');
  const [delivery, setDelivery] = useState<{ title: string; data: Delivery } | null>(null);
  const [restoreId, setRestoreId] = useState("");
  const [restoreToken, setRestoreToken] = useState("");
  const action = useAction();
  const requestVersion = useRef(0);

  const current = saved.find((s) => s.id === selected);

  function persist(next: SavedInbox[]) {
    setSaved(next);
    try {
      localStorage.setItem(STORAGE, JSON.stringify(next));
    } catch {
      setNotice("El navegador no permitió guardar la bandeja en el almacenamiento local. Copia su identificador y token para conservarla.");
    }
  }

  async function load(item: SavedInbox) {
    const version = ++requestVersion.current;
    setLoading(true);
    setLoadError("");
    setMissing(false);
    try {
      const data = await api<{ inbox: Inbox; events: HookEvent[] }>(
        `${WEBHOOKS}/v1/inboxes/${encodeURIComponent(item.id)}`,
        { token: item.token },
      );
      if (version === requestVersion.current) {
        setDetail(data);
        setEventId((prev) => (data.events.some((e) => e.id === prev) ? prev : data.events[0]?.id ?? null));
      }
      return data;
    } catch (err) {
      if (version === requestVersion.current) {
        setLoadError(errorText(err));
        setMissing(err instanceof RequestError && err.status === 404);
      }
      return null;
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const item = current;
    const version = requestVersion;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setDetail(null);
      setEventId(null);
      setDelivery(null);
      setConfirmDelete(false);
      setShowSecret(false);
      setLoadError("");
      setMissing(false);
      if (item) void load(item);
    });
    return () => {
      cancelled = true;
      version.current++;
    };
    // La carga depende de la bandeja seleccionada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.token]);

  function create(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      setNotice("");
      const data = await api<Inbox & { managementToken: string }>(`${WEBHOOKS}/v1/inboxes`, {
        body: { name: name.trim() },
      });
      persist([{ id: data.id, name: data.name, token: data.managementToken }, ...saved]);
      setSelected(data.id);
      setName("");
    });
  }

  function restore(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      const item = { id: restoreId.trim(), name: "", token: restoreToken.trim() };
      const data = await api<{ inbox: Inbox }>(`${WEBHOOKS}/v1/inboxes/${encodeURIComponent(item.id)}`, {
        token: item.token,
      });
      item.name = data.inbox.name;
      persist([item, ...saved.filter((s) => s.id !== item.id)]);
      setSelected(item.id);
      setRestoreId("");
      setRestoreToken("");
      setNotice("Bandeja recuperada.");
    });
  }

  function forget(id: string) {
    const next = saved.filter((s) => s.id !== id);
    persist(next);
    setSelected(next[0]?.id ?? "");
  }

  function remove() {
    if (!current) return;
    void action.run(async () => {
      await api(`${WEBHOOKS}/v1/inboxes/${current.id}`, { method: "DELETE", token: current.token });
      forget(current.id);
      setNotice("Se eliminaron la bandeja y sus eventos.");
    });
  }

  function test(signature: "valid" | "invalid" | "unsigned") {
    if (!current) return;
    void action.run(async () => {
      const data = await api<Delivery>(`${WEBHOOKS}/v1/inboxes/${current.id}/test`, {
        token: current.token,
        body: { signature, method, body },
      });
      setDelivery({ title: "Respuesta al webhook de prueba", data });
      const updated = await load(current);
      if (updated && typeof data.response?.id === "number") setEventId(data.response.id);
    });
  }

  function replay(event: HookEvent) {
    if (!current) return;
    void action.run(async () => {
      const data = await api<Delivery>(`${WEBHOOKS}/v1/inboxes/${current.id}/events/${event.id}/replay`, {
        token: current.token,
        body: {},
      });
      setDelivery({ title: `Reenvío del evento #${event.id}`, data });
      await load(current);
    });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copiado al portapapeles.");
    } catch {
      setNotice("No se pudo copiar. Selecciona el texto y cópialo manualmente.");
    }
  }

  const inbox = detail && current && detail.inbox.id === current.id ? detail.inbox : undefined;
  const event = detail?.events.find((e) => e.id === eventId);
  const captureURL = inbox ? `${window.location.origin}${WEBHOOKS}${inbox.capturePath}` : "";
  const curl = inbox
    ? [
        `URL=${shellQuote(captureURL)}`,
        `BODY=${shellQuote(body)}`,
        `SECRET=${shellQuote(showSecret ? inbox.signingSecret : "")}`,
        ...(showSecret ? [] : ['# Reemplaza SECRET por el secreto de firma de esta bandeja.']),
        `SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')`,
        `curl -i -X ${method} "$URL" \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H "X-Webhook-Signature: sha256=$SIG" \\`,
        `  --data-binary "$BODY"`,
      ].join("\n")
    : "";

  return (
    <div className="stack">
      <ErrorBox error={action.error} />
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="two">
        <section className="panel">
          <h3>Crear una bandeja</h3>
          <p className="muted">Cada bandeja tiene una URL de captura, un secreto de firma y un token de administración independiente.</p>
          <form onSubmit={create}>
            <label>
              Nombre de la bandeja
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required placeholder="Pagos de prueba" />
            </label>
            <button className="primary" disabled={action.busy || !name.trim()}>Crear bandeja</button>
          </form>
          <details>
            <summary>Abrir una bandeja existente</summary>
            <form onSubmit={restore}>
              <label>Identificador de la bandeja
                <input value={restoreId} onChange={(e) => setRestoreId(e.target.value)} required />
              </label>
              <label>Token de administración
                <input type="password" value={restoreToken} onChange={(e) => setRestoreToken(e.target.value)} required autoComplete="off" />
              </label>
              <button disabled={action.busy}>Abrir bandeja</button>
            </form>
          </details>
        </section>
        <section className="panel">
          <h3>Tus bandejas</h3>
          <p className="muted">Se recuerdan en este navegador.</p>
          {saved.length === 0 ? (
            <p className="community-empty">Aún no tienes bandejas. Crea una para obtener tu primera URL de captura.</p>
          ) : (
            <ul className="choices community-list">
              {saved.map((s) => (
                <li key={s.id}>
                  <button className={`choice ${s.id === selected ? "selected" : ""}`} disabled={action.busy}
                    onClick={() => setSelected(s.id)} aria-pressed={s.id === selected}>
                    <strong>{s.name}</strong>
                    <span className="mono">{s.id.slice(0, 12)}…</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {current && (
        <>
          <ErrorBox error={loadError} />
          {loadError && (
            <div className="actions">
              <button onClick={() => void load(current)} disabled={loading}>Reintentar</button>
              {missing && <button onClick={() => forget(current.id)}>Quitar de este navegador</button>}
            </div>
          )}
          {loading && !detail && <p role="status">Cargando bandeja…</p>}
        </>
      )}

      {inbox && current && detail && (
        <>
          <section className="panel">
            <div className="section-head">
              <h3>{inbox.name}</h3>
              <div className="actions">
                <button disabled={loading || action.busy} onClick={() => void load(current)}>Actualizar eventos</button>
                <button disabled={action.busy} onClick={() => setConfirmDelete(true)}>Eliminar bandeja</button>
              </div>
            </div>
            {confirmDelete && (
              <div className="decision" role="alert">
                <p>¿Eliminar «{inbox.name}» y todos sus eventos capturados? Esta acción no se puede deshacer.</p>
                <div className="actions">
                  <button className="primary" disabled={action.busy} onClick={remove}>Sí, eliminar</button>
                  <button onClick={() => setConfirmDelete(false)}>Cancelar</button>
                </div>
              </div>
            )}
            <p className="spaced"><strong>URL de captura</strong></p>
            <div className="community-secret">
              <code className="code">{captureURL}</code>
              <button onClick={() => void copy(captureURL)}>Copiar URL</button>
            </div>
            <p className="muted">Acepta POST, PUT, PATCH y DELETE. Máximo {Math.round(inbox.limits.maxBodyBytes / 1024)} KiB por solicitud; conserva los últimos {inbox.limits.maxEvents} eventos durante {inbox.limits.retentionDays} días.</p>
            <details>
              <summary>Secreto de firma y acceso de administración</summary>
              <p className="spaced">Firma el cuerpo original con HMAC-SHA256 y envía el resultado en <code>X-Webhook-Signature: sha256=&lt;hex&gt;</code>.</p>
              <div className="community-secret">
                <code className="code">{showSecret ? inbox.signingSecret : "••••••••••••••••••••"}</code>
                <button onClick={() => setShowSecret(!showSecret)}>{showSecret ? "Ocultar secreto" : "Mostrar secreto"}</button>
              </div>
              <p className="muted">Para abrir esta bandeja en otro navegador, usa su identificador y su token de administración.</p>
              <div className="actions">
                <button onClick={() => void copy(inbox.id)}>Copiar identificador</button>
                <button onClick={() => void copy(current.token)}>Copiar token de administración</button>
              </div>
            </details>
          </section>

          <div className="two">
            <section className="panel">
              <h3>Enviar un webhook de prueba</h3>
              <label>Método
                <select value={method} onChange={(e) => setMethod(e.target.value)}>
                  {["POST", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}
                </select>
              </label>
              <label>Contenido
                <textarea className="mono" rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
              </label>
              <div className="actions">
                <button className="primary" disabled={action.busy} onClick={() => test("valid")}>Enviar con firma válida</button>
                <button disabled={action.busy} onClick={() => test("invalid")}>Enviar con firma inválida</button>
                <button disabled={action.busy} onClick={() => test("unsigned")}>Enviar sin firma</button>
              </div>
              {action.busy && <p className="muted spaced" role="status">Procesando solicitud…</p>}
            </section>
            <section className="panel">
              <h3>Enviar desde la terminal</h3>
              <pre className="code">{curl}</pre>
              <button onClick={() => void copy(curl)}>Copiar comando curl</button>
            </section>
          </div>

          {delivery && (
            <section className="panel" aria-live="polite">
              <div className="section-head">
                <h3>{delivery.title}</h3>
                <button onClick={() => setDelivery(null)}>Cerrar</button>
              </div>
              <p className={delivery.data.status < 300 ? "pass" : "error"}>
                HTTP {delivery.data.status}
                {typeof delivery.data.response?.message === "string" ? ` · ${delivery.data.response.message}` : ""}
                {typeof delivery.data.response?.error === "string" ? ` · ${delivery.data.response.error}` : ""}
              </p>
              <pre className="code">{JSON.stringify(delivery.data.response, null, 2)}</pre>
            </section>
          )}

          <section className="panel">
            <h3>Eventos capturados ({detail.events.length})</h3>
            {detail.events.length === 0 ? (
              <p className="community-empty">Esta bandeja todavía no recibió eventos. Envía una prueba o usa la URL de captura y luego pulsa «Actualizar eventos».</p>
            ) : (
              <div className="two">
                <ul className="choices community-list">
                  {detail.events.map((e) => (
                    <li key={e.id}>
                      <button className={`choice ${e.id === eventId ? "selected" : ""}`} onClick={() => setEventId(e.id)} aria-pressed={e.id === eventId}>
                        <strong>#{e.id} · {e.method}</strong>
                        <span className={e.signatureStatus === "invalid" ? "error" : e.signatureStatus === "signed" ? "pass" : ""}>{SIGNATURES[e.signatureStatus]}</span>
                        <span>{limaDate(e.receivedAt)} · {e.size} bytes</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {event && (
                  <div>
                    <h3>Evento #{event.id}</h3>
                    <p className="muted">{event.method} · {SIGNATURES[event.signatureStatus]} · {limaDate(event.receivedAt)} (hora de Perú)</p>
                    {event.query && <><strong>Parámetros de consulta</strong><pre className="code">{event.query}</pre></>}
                    <strong>Contenido{event.encoding === "base64" ? " (binario en base64)" : ""}</strong>
                    <pre className="code result">{pretty(event) || "(sin contenido)"}</pre>
                    <strong>Encabezados</strong>
                    <pre className="code result">{Object.entries(event.headers).map(([k, v]) => `${k}: ${v.join(", ")}`).sort().join("\n") || "(sin encabezados)"}</pre>
                    <div className="actions spaced">
                      <button className="primary" disabled={action.busy} onClick={() => replay(event)}>Reenviar al receptor interno</button>
                    </div>
                    <p className="muted">El receptor interno verifica la firma original del evento. Los eventos sin firma o con firma inválida serán rechazados.</p>
                    {event.replayCount > 0 && (
                      <p className="muted">Reenvíos: {event.replayCount}. Última respuesta: HTTP {event.lastReplayStatus}{event.lastReplayAt ? ` · ${limaDate(event.lastReplayAt)}` : ""}.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

type Algorithm = "token-bucket" | "sliding-window" | "exponential-backoff";
type RateResult = {
  sequence: number;
  algorithm: Algorithm;
  atMs: number;
  allowed: boolean;
  status: number;
  retryAfter: number;
  retryAfterMs: number;
};
type Simulation = Partial<Record<Algorithm, RateResult[]>>;

const ALGORITHMS: { id: Algorithm; name: string; description: string }[] = [
  { id: "token-bucket", name: "Cubeta de fichas", description: "Acumula fichas de forma continua y consume una por solicitud. Permite ráfagas hasta agotar la capacidad." },
  { id: "sliding-window", name: "Ventana deslizante", description: "Cuenta las solicitudes aceptadas durante la ventana anterior y libera capacidad cuando cada una sale de ella." },
  { id: "exponential-backoff", name: "Espera exponencial", description: "Al superar el límite, bloquea las solicitudes y duplica la espera en cada nuevo rechazo, hasta un máximo." },
];

function RateLimits() {
  const [algorithm, setAlgorithm] = useState<Algorithm | "all">("all");
  const [count, setCount] = useState(12);
  const [capacity, setCapacity] = useState(3);
  const [windowMs, setWindowMs] = useState(3000);
  const [interval, setIntervalMs] = useState(250);
  const [baseMs, setBaseMs] = useState(1000);
  const [respect, setRespect] = useState(false);
  const [results, setResults] = useState<Simulation>({});
  const [progress, setProgress] = useState("");
  const action = useAction();

  function run(e: FormEvent) {
    e.preventDefault();
    setResults({});
    void action.run(async () => {
      if (!Number.isInteger(count) || count < 1 || count > 30) {
        throw new Error("Indica entre 1 y 30 solicitudes por algoritmo.");
      }
      const ranges: [string, number, number, number][] = [
        ["La capacidad", capacity, 1, 20],
        ["La ventana de tiempo", windowMs, 100, 60000],
        ["El intervalo entre solicitudes", interval, 0, 10000],
        ["La espera exponencial inicial", baseMs, 100, 10000],
      ];
      for (const [label, value, min, max] of ranges) {
        if (!Number.isInteger(value) || value < min || value > max) {
          throw new Error(`${label} debe ser un número entero entre ${min} y ${max}.`);
        }
      }
      const algorithms: Algorithm[] = algorithm === "all" ? ALGORITHMS.map((a) => a.id) : [algorithm];
      setResults({});
      const session = await api<{ id: string }>(`${WEBHOOKS}/v1/ratelimit/sessions`, {
        body: { capacity, windowMs, baseMs, maxMs: Math.max(baseMs, 8000), requests: count, algorithms },
      });
      try {
        const total = algorithms.length * count;
        let done = 0;
        for (const a of algorithms) {
          let at = 0;
          for (let i = 0; i < count; i++) {
            const res = await fetch(`${WEBHOOKS}/v1/ratelimit/sessions/${session.id}/${a}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ atMs: at }),
            });
            const data = await res.json().catch(() => null);
            if ((res.status !== 200 && res.status !== 429) || !data || typeof data.allowed !== "boolean") {
              throw new Error(data?.error || `El simulador respondió con error ${res.status}.`);
            }
            const header = res.headers.get("Retry-After");
            const result: RateResult = { ...data, retryAfter: header !== null ? Number(header) : 0 };
            setResults((prev) => ({ ...prev, [a]: [...(prev[a] ?? []), result] }));
            done++;
            setProgress(`${done} de ${total} solicitudes`);
            at += interval;
            if (respect && !result.allowed) {
              at = Math.max(at, result.atMs + result.retryAfterMs);
            }
          }
        }
      } finally {
        setProgress("");
        await fetch(`${WEBHOOKS}/v1/ratelimit/sessions/${session.id}`, { method: "DELETE" }).catch(() => undefined);
      }
    });
  }

  const shown = ALGORITHMS.filter((a) => results[a.id]);
  const rows = Math.max(0, ...shown.map((a) => results[a.id]?.length ?? 0));

  return (
    <div className="stack">
      <section className="panel">
        <h3>Configurar la simulación</h3>
        <p className="muted">Cada solicitud se envía al servicio de Go. El tiempo es simulado: puedes observar varios segundos de tráfico sin esperar.</p>
        <form onSubmit={run} noValidate>
          <div className="two">
            <label>Algoritmo
              <select value={algorithm} onChange={(e) => setAlgorithm(e.target.value as Algorithm | "all")}>
                <option value="all">Comparar los tres algoritmos</option>
                {ALGORITHMS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label>Solicitudes por algoritmo (1–30)
              <input type="number" min={1} max={30} step={1} required value={count} onChange={(e) => setCount(Number(e.target.value))} />
            </label>
            <label>Capacidad
              <input type="number" min={1} max={20} step={1} required value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
            </label>
            <label>Ventana de tiempo (ms)
              <input type="number" min={100} max={60000} step={1} required value={windowMs} onChange={(e) => setWindowMs(Number(e.target.value))} />
            </label>
            <label>Intervalo entre solicitudes (ms)
              <input type="number" min={0} max={10000} step={1} required value={interval} onChange={(e) => setIntervalMs(Number(e.target.value))} />
            </label>
            <label>Espera exponencial inicial (ms)
              <input type="number" min={100} max={10000} step={1} required value={baseMs} onChange={(e) => setBaseMs(Number(e.target.value))} />
            </label>
          </div>
          <label className="community-check">
            <input type="checkbox" checked={respect} onChange={(e) => setRespect(e.target.checked)} />
            Esperar el tiempo indicado por el servidor después de cada respuesta 429
          </label>
          <button className="primary" disabled={action.busy}>{action.busy ? "Simulando…" : "Ejecutar simulación"}</button>
          {progress && <span className="muted" role="status"> {progress}</span>}
        </form>
        <ErrorBox error={action.error} />
      </section>

      <section className="panel">
        <h3>Resultados</h3>
        {shown.length === 0 ? (
          <p className="community-empty">{action.busy ? "Enviando las primeras solicitudes…" : "Ejecuta una simulación para ver qué solicitudes se permiten y cuánto tiempo pide esperar el servidor."}</p>
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Algoritmo</th><th>Permitidas</th><th>Limitadas (429)</th><th>Porcentaje permitido</th><th>Mayor espera</th><th>Duración simulada</th></tr></thead>
                <tbody>
                  {shown.map((a) => {
                    const list = results[a.id] ?? [];
                    const allowed = list.filter((r) => r.allowed).length;
                    const maxWait = Math.max(0, ...list.map((r) => r.retryAfterMs));
                    return (
                      <tr key={a.id}>
                        <td><strong>{a.name}</strong></td>
                        <td className="pass">{allowed}</td>
                        <td className={list.length - allowed ? "error" : ""}>{list.length - allowed}</td>
                        <td>{list.length ? Math.round((allowed / list.length) * 100) : 0}%</td>
                        <td>{maxWait ? `${maxWait} ms` : "—"}</td>
                        <td>{list.length ? `${list[list.length - 1].atMs} ms` : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="plain">
              {shown.map((a) => <li key={a.id}><strong>{a.name}:</strong> {a.description}</li>)}
            </ul>
            <h3 className="spaced">Detalle por solicitud</h3>
            <p className="muted">Retry-After se expresa en segundos enteros, redondeados hacia arriba. Entre paréntesis aparece la espera exacta.</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>#</th>{shown.map((a) => <th key={a.id}>{a.name}</th>)}</tr>
                </thead>
                <tbody>
                  {Array.from({ length: rows }, (_, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      {shown.map((a) => {
                        const r = results[a.id]?.[i];
                        return (
                          <td key={a.id}>
                            {r ? (
                              <>
                                <strong className={r.allowed ? "pass" : "error"}>{r.allowed ? "200 · Permitida" : "429 · Limitada"}</strong>
                                <div className="muted">t = {r.atMs} ms</div>
                                {!r.allowed && <div className="muted">Retry-After: {r.retryAfter} s ({r.retryAfterMs} ms)</div>}
                              </>
                            ) : "—"}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

type EventMode = "presencial" | "online" | "hibrido";
type TechEvent = {
  id: string;
  title: string;
  description: string;
  start: string;
  end: string | null;
  allDay: boolean;
  city: string;
  location: string;
  mode: EventMode;
  topic: string;
  url: string;
  source: string;
  origin: "source" | "manual";
};
type SourceStatus = {
  name: string;
  url: string;
  status: "ok" | "error";
  count: number;
  skipped: number;
  checkedAt: string;
  error: string | null;
};
type Snapshot = {
  generatedAt: string;
  collectedAt: string | null;
  status: "ok" | "partial" | "error" | "pending";
  mode: string;
  events: TechEvent[];
  sources: SourceStatus[];
  warning?: string;
};

const EVENT_MODES: Record<EventMode, string> = {
  presencial: "Presencial",
  online: "Online",
  hibrido: "Híbrido",
};
const EVENT_TOKENS = "amplify.a15.deleteTokens";
const EVENT_CACHE = "amplify.a15.snapshot";

function normalizeText(s: string) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function peruDay(value: string | Date) {
  const d = typeof value === "string" ? new Date(value) : value;
  return new Date(d.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function finishTime(e: TechEvent) {
  const start = new Date(e.start).getTime();
  if (e.end) {
    const end = new Date(e.end).getTime();
    if (end > start) return end;
  }
  return e.allDay ? start + 86400000 : start;
}

function safeURL(value: string) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}

function calendarFile(e: TechEvent) {
  const escape = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
  const utc = (s: string | Date) => new Date(s).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = (s: string) => s.replace(/-/g, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Amplify//Peru Tech Events Radar//ES",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${e.id}@amplify-events`,
    `DTSTAMP:${utc(new Date())}`,
  ];
  if (e.allDay) {
    const first = peruDay(e.start);
    let last = peruDay(new Date(new Date(first + "T00:00:00-05:00").getTime() + 86400000));
    if (e.end && peruDay(e.end) > first) last = peruDay(e.end);
    lines.push(`DTSTART;VALUE=DATE:${day(first)}`, `DTEND;VALUE=DATE:${day(last)}`);
  } else {
    lines.push(`DTSTART:${utc(e.start)}`);
    if (e.end) lines.push(`DTEND:${utc(e.end)}`);
  }
  lines.push(
    `SUMMARY:${escape(e.title)}`,
    `DESCRIPTION:${escape(e.description || "")}`,
    `LOCATION:${escape(e.location || (e.mode === "online" ? "Online" : e.city))}`,
    `CATEGORIES:${escape(e.topic || "")}`,
    `X-AMPLIFY-MODE:${e.mode}`,
    `X-AMPLIFY-CITY:${escape(e.city)}`,
  );
  if (safeURL(e.url)) lines.push(`URL:${safeURL(e.url)}`);
  lines.push("END:VEVENT", "END:VCALENDAR");

  const encoder = new TextEncoder();
  return lines.map((line) => {
    let out = "";
    let size = 0;
    for (const ch of line) {
      const n = encoder.encode(ch).length;
      if (size + n > 75) {
        out += "\r\n ";
        size = 1;
      }
      out += ch;
      size += n;
    }
    return out;
  }).join("\r\n") + "\r\n";
}

function downloadCalendar(e: TechEvent) {
  const url = URL.createObjectURL(new Blob([calendarFile(e)], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  const slug = normalizeText(e.title).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  a.download = `${slug || "evento"}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function validSnapshot(data: unknown): data is Snapshot {
  return !!data && typeof data === "object" && Array.isArray((data as Snapshot).events)
    && Array.isArray((data as Snapshot).sources);
}

const EMPTY_FORM = {
  title: "",
  start: "",
  end: "",
  city: "Lima",
  location: "",
  mode: "presencial" as EventMode,
  topic: "",
  url: "",
  description: "",
};

type ImportResult = {
  created: string[];
  duplicates: number;
  deleteToken: string | null;
  snapshot: Snapshot;
};

export function EventsRadar() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [live, setLive] = useState(false);
  const [city, setCity] = useState("");
  const [topic, setTopic] = useState("");
  const [mode, setMode] = useState("");
  const [period, setPeriod] = useState("upcoming");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [addTab, setAddTab] = useState<"manual" | "import" | "url">("manual");
  const [form, setForm] = useState(EMPTY_FORM);
  const [format, setFormat] = useState<"auto" | "json" | "ics">("auto");
  const [content, setContent] = useState("");
  const [importURL, setImportURL] = useState("");
  const [notice, setNotice] = useState("");
  const [tokens, setTokens] = useState<Record<string, string>>(() => {
    const stored = readStorage<unknown>(EVENT_TOKENS, {});
    return stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, string>) : {};
  });
  const [confirmDelete, setConfirmDelete] = useState("");
  const [visible, setVisible] = useState(20);
  const action = useAction();

  useEffect(() => {
    const controller = new AbortController();
    async function initial() {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}events.json`, { signal: controller.signal });
        if (!res.ok) throw new Error(`No se pudo cargar la agenda publicada (HTTP ${res.status}).`);
        const data: unknown = await res.json();
        if (!validSnapshot(data)) throw new Error("La agenda publicada no tiene un formato válido.");
        const cached = readStorage<unknown>(EVENT_CACHE, null);
        if (validSnapshot(cached) && new Date(cached.generatedAt).getTime() > new Date(data.generatedAt).getTime()) {
          setSnapshot(cached);
          setLive(true);
        } else {
          setSnapshot(data);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadError(`${errorText(err)} Puedes pulsar «Actualizar desde las fuentes» para consultar los eventos actuales.`);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void initial();
    return () => controller.abort();
  }, []);

  function updateSnapshot(data: Snapshot) {
    setSnapshot(data);
    try {
      localStorage.setItem(EVENT_CACHE, JSON.stringify(data));
    } catch {
      // Si no hay espacio, la vista actual conserva los datos.
    }
  }

  function refresh() {
    void action.run(async () => {
      setNotice("");
      const data = await api<Snapshot>(`${EVENTS}/v1/refresh`, { method: "POST" });
      updateSnapshot(data);
      setLive(true);
      setLoadError("");
      if (data.status === "ok") setNotice(`Actualización completada: ${data.events.length} eventos disponibles.`);
    });
  }

  function saved(result: ImportResult) {
    updateSnapshot(result.snapshot);
    setLive(true);
    setLoadError("");
    if (result.deleteToken) {
      const next = { ...tokens };
      for (const id of result.created) next[id] = result.deleteToken;
      setTokens(next);
      try {
        localStorage.setItem(EVENT_TOKENS, JSON.stringify(next));
      } catch {
        // El evento queda guardado en el servidor aunque el navegador bloquee el almacenamiento.
      }
    }
    const parts = [`${result.created.length} ${result.created.length === 1 ? "evento agregado" : "eventos agregados"}.`];
    if (result.duplicates) parts.push(`${result.duplicates} ${result.duplicates === 1 ? "duplicado omitido" : "duplicados omitidos"}.`);
    setNotice(parts.join(" "));
  }

  function add(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      setNotice("");
      if (form.end && form.end < form.start) throw new Error("La fecha de fin debe ser posterior a la de inicio.");
      const result = await api<ImportResult>(`${EVENTS}/v1/events`, {
        body: {
          ...form,
          start: `${form.start}:00-05:00`,
          end: form.end ? `${form.end}:00-05:00` : null,
        },
      });
      saved(result);
      setForm(EMPTY_FORM);
    });
  }

  function importContent(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      setNotice("");
      const result = await api<ImportResult>(`${EVENTS}/v1/import`, { body: { format, content } });
      saved(result);
      setContent("");
    });
  }

  function importFromURL(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      setNotice("");
      const result = await api<ImportResult>(`${EVENTS}/v1/import-url`, { body: { url: importURL.trim() } });
      saved(result);
      setImportURL("");
    });
  }

  function remove(e: TechEvent) {
    void action.run(async () => {
      const result = await api<{ snapshot: Snapshot }>(`${EVENTS}/v1/events/${e.id}`, {
        method: "DELETE",
        token: tokens[e.id],
      });
      updateSnapshot(result.snapshot);
      setLive(true);
      setConfirmDelete("");
      const next = { ...tokens };
      delete next[e.id];
      setTokens(next);
      try {
        localStorage.setItem(EVENT_TOKENS, JSON.stringify(next));
      } catch {
        // Sin almacenamiento local, el estado de esta página sigue actualizado.
      }
      setNotice("Evento eliminado.");
    });
  }

  const events = useMemo(() => snapshot?.events ?? [], [snapshot]);
  const cities = useMemo(() => {
    const set = new Set<string>();
    for (const e of events) {
      if (e.mode === "online") continue;
      const n = normalizeText(e.city);
      if (n === "chiclayo" || n === "lambayeque") continue;
      if (e.city !== "Lima") set.add(e.city);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "es"));
  }, [events]);
  const topics = useMemo(() => [...new Set(events.map((e) => e.topic))].sort((a, b) => a.localeCompare(b, "es")), [events]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const filtered = useMemo(() => {
    const terms = normalizeText(search).split(/\s+/).filter(Boolean);
    return events.filter((e) => {
      if (city === "__lambayeque") {
        if (!["chiclayo", "lambayeque"].includes(normalizeText(e.city))) return false;
      } else if (city && e.city !== city) return false;
      if (topic && e.topic !== topic) return false;
      if (mode && e.mode !== mode) return false;
      const start = new Date(e.start).getTime();
      const end = finishTime(e);
      if (period === "upcoming" && end < now) return false;
      if (period === "past" && end >= now) return false;
      if ((period === "7" || period === "30") && (end < now || start > now + Number(period) * 86400000)) return false;
      if (from && peruDay(new Date(end)) < from) return false;
      if (to && peruDay(e.start) > to) return false;
      if (terms.length) {
        const text = normalizeText([e.title, e.description, e.city, e.location, e.topic, e.source].join(" "));
        if (!terms.every((t) => text.includes(t))) return false;
      }
      return true;
    });
  }, [events, city, topic, mode, period, from, to, search, now]);

  function clearFilters() {
    setCity("");
    setTopic("");
    setMode("");
    setPeriod("upcoming");
    setFrom("");
    setTo("");
    setSearch("");
  }

  function field<K extends keyof typeof EMPTY_FORM>(key: K, value: (typeof EMPTY_FORM)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const failed = snapshot?.sources.filter((s) => s.status === "error") ?? [];

  return (
    <main className="stack community">
      <section className="panel">
        <div className="section-head">
          <div>
            <p className="eyebrow">A15 · Comunidad</p>
            <h2>Radar de eventos tecnológicos del Perú</h2>
          </div>
          <Mode mode={snapshot?.mode ?? "local"} />
        </div>
        <p>Encuentros, talleres y conferencias en Lima, Lambayeque y el resto del país, además de eventos online para la comunidad peruana. Todas las horas corresponden a Perú.</p>
        <div className="actions">
          <button className="primary" disabled={action.busy || loading} onClick={refresh}>
            {action.busy ? "Procesando…" : "Actualizar desde las fuentes"}
          </button>
          {snapshot && (
            <small>
              {live ? "Datos actualizados en este navegador" : "Agenda publicada"}
              {snapshot.collectedAt ? ` · Última recopilación: ${limaDate(snapshot.collectedAt)}` : " · Aún no se recopilaron fuentes"}
            </small>
          )}
        </div>
      </section>

      <ErrorBox error={loadError} />
      <ErrorBox error={action.error} />
      {notice && <p className="notice" role="status">{notice}</p>}
      {snapshot?.warning && <p className="notice" role="status">{snapshot.warning}</p>}

      {snapshot && (snapshot.status === "error" || snapshot.status === "partial") && (
        <section className="panel" role="alert">
          <h3>{snapshot.status === "error" ? "No se pudo consultar ninguna fuente" : "Algunas fuentes no respondieron"}</h3>
          <p>
            {snapshot.status === "error"
              ? "La recopilación falló. "
              : `${failed.length} de ${snapshot.sources.length} fuentes presentaron errores. `}
            {snapshot.events.length > 0
              ? "Se muestran los eventos disponibles, incluidos los recopilados anteriormente que siguen vigentes."
              : "Vuelve a intentarlo más tarde o agrega eventos manualmente."}
          </p>
        </section>
      )}

      <section className="panel">
        <h3>Filtrar eventos</h3>
        <label>Buscar
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Python, inteligencia artificial, hackathon…" />
        </label>
        <div className="community-filters">
          <label>Ciudad
            <select value={city} onChange={(e) => setCity(e.target.value)}>
              <option value="">Todas las ciudades</option>
              <option value="Lima">Lima</option>
              <option value="__lambayeque">Lambayeque / Chiclayo</option>
              {cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>Tema
            <select value={topic} onChange={(e) => setTopic(e.target.value)}>
              <option value="">Todos los temas</option>
              {topics.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label>Modalidad
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="">Todas las modalidades</option>
              {Object.entries(EVENT_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>Fecha
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="upcoming">Próximos eventos</option>
              <option value="7">Próximos 7 días</option>
              <option value="30">Próximos 30 días</option>
              <option value="all">Todas las fechas</option>
              <option value="past">Eventos pasados</option>
            </select>
          </label>
          <label>Desde
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>Hasta
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <button onClick={clearFilters}>Limpiar filtros</button>
      </section>

      <section className="panel" aria-busy={loading || action.busy}>
        <div className="section-head">
          <h3>Eventos</h3>
          {!loading && <small role="status">{filtered.length} de {events.length} eventos</small>}
        </div>
        {loading ? (
          <p role="status">Cargando la agenda…</p>
        ) : filtered.length === 0 ? (
          <p className="community-empty">
            {events.length > 0
              ? "Ningún evento coincide con los filtros seleccionados. Prueba con otra ciudad, fecha o búsqueda."
              : "No hay eventos disponibles. Actualiza desde las fuentes o agrega un evento en la sección inferior."}
          </p>
        ) : (
          <>
            <div className="community-events">
              {filtered.slice(0, visible).map((e) => (
                <article className="community-event" key={e.id}>
                  <div className="community-date">{limaDate(e.start, e.allDay)}{e.allDay ? " · Todo el día" : ""}</div>
                  <h3>{e.title}</h3>
                  <div className="tags">
                    <span className="pill">{e.city}</span>
                    <span className="pill">{EVENT_MODES[e.mode] ?? e.mode}</span>
                    <span className="pill">{e.topic}</span>
                  </div>
                  {e.location && <small>{e.location}</small>}
                  {e.description && <p className="community-description">{e.description}</p>}
                  {e.description.length > 180 && (
                    <details>
                      <summary>Ver descripción completa</summary>
                      <p className="prewrap">{e.description}</p>
                    </details>
                  )}
                  <small>Fuente: {e.source}</small>
                  <div className="actions community-event-actions">
                    <button onClick={() => downloadCalendar(e)}>Descargar .ics</button>
                    {safeURL(e.url) && <a href={safeURL(e.url)} target="_blank" rel="noopener noreferrer">Ver evento original</a>}
                    {e.origin === "manual" && tokens[e.id] && (
                      confirmDelete === e.id ? (
                        <>
                          <button disabled={action.busy} onClick={() => remove(e)}>Confirmar eliminación</button>
                          <button onClick={() => setConfirmDelete("")}>Cancelar</button>
                        </>
                      ) : (
                        <button disabled={action.busy} onClick={() => setConfirmDelete(e.id)}>Eliminar</button>
                      )
                    )}
                  </div>
                </article>
              ))}
            </div>
            {filtered.length > visible && (
              <div className="actions spaced">
                <button onClick={() => setVisible((v) => v + 20)}>Mostrar más eventos</button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <h3>Agregar eventos</h3>
        <p className="muted">Los eventos que agregues serán públicos en esta agenda. Incluye únicamente información que quieras compartir.</p>
        <div className="actions">
          <button className={addTab === "manual" ? "active" : ""} onClick={() => setAddTab("manual")}>Agregar manualmente</button>
          <button className={addTab === "import" ? "active" : ""} onClick={() => setAddTab("import")}>Importar JSON o ICS</button>
          <button className={addTab === "url" ? "active" : ""} onClick={() => setAddTab("url")}>Importar desde una URL</button>
        </div>

        {addTab === "manual" && (
          <form onSubmit={add}>
            <label>Título
              <input required maxLength={300} value={form.title} onChange={(e) => field("title", e.target.value)} />
            </label>
            <div className="two">
              <label>Inicio (hora de Perú)
                <input type="datetime-local" required value={form.start} onChange={(e) => field("start", e.target.value)} />
              </label>
              <label>Fin (opcional)
                <input type="datetime-local" min={form.start || undefined} value={form.end} onChange={(e) => field("end", e.target.value)} />
              </label>
              <label>Modalidad
                <select value={form.mode} onChange={(e) => {
                  const value = e.target.value as EventMode;
                  setForm((prev) => ({ ...prev, mode: value, city: value === "online" ? "Online" : prev.city === "Online" ? "Lima" : prev.city }));
                }}>
                  {Object.entries(EVENT_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Ciudad
                <input list="community-cities" maxLength={120} value={form.city} onChange={(e) => field("city", e.target.value)} />
                <datalist id="community-cities">
                  {["Lima", "Chiclayo", "Lambayeque", "Arequipa", "Trujillo", "Cusco", "Piura", "Online"].map((c) => <option key={c} value={c} />)}
                </datalist>
              </label>
              <label>Lugar (opcional)
                <input maxLength={500} value={form.location} onChange={(e) => field("location", e.target.value)} />
              </label>
              <label>Tema (opcional)
                <input list="community-topics" maxLength={100} value={form.topic} onChange={(e) => field("topic", e.target.value)} placeholder="Clasificación automática" />
                <datalist id="community-topics">
                  {["Inteligencia artificial", "Ciberseguridad", "Cloud y DevOps", "Datos", "Desarrollo de software", "Robótica y hardware", "Producto y startups", "Tecnología general"].map((t) => <option key={t} value={t} />)}
                </datalist>
              </label>
            </div>
            <label>Enlace del evento (opcional)
              <input type="url" maxLength={2000} value={form.url} onChange={(e) => field("url", e.target.value)} placeholder="https://" />
            </label>
            <label>Descripción (opcional)
              <textarea rows={3} maxLength={4000} value={form.description} onChange={(e) => field("description", e.target.value)} />
            </label>
            <button className="primary" disabled={action.busy}>Agregar evento</button>
          </form>
        )}

        {addTab === "import" && (
          <form onSubmit={importContent}>
            <div className="two">
              <label>Formato
                <select value={format} onChange={(e) => setFormat(e.target.value as "auto" | "json" | "ics")}>
                  <option value="auto">Detectar automáticamente</option>
                  <option value="json">JSON</option>
                  <option value="ics">ICS (calendario)</option>
                </select>
              </label>
              <label>Archivo
                <input type="file" accept=".json,.ics,application/json,text/calendar" onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void action.run(async () => {
                    if (file.size > 240000) throw new Error("El archivo supera el límite de 240 KB.");
                    setContent(await file.text());
                    const lower = file.name.toLowerCase();
                    setFormat(lower.endsWith(".ics") ? "ics" : lower.endsWith(".json") ? "json" : "auto");
                  });
                }} />
              </label>
            </div>
            <label>Contenido
              <textarea className="mono" rows={9} required value={content} onChange={(e) => setContent(e.target.value)}
                placeholder={'[\n  {\n    "title": "Taller de Python",\n    "start": "2027-02-10T19:00:00-05:00",\n    "city": "Chiclayo",\n    "mode": "presencial"\n  }\n]'} />
            </label>
            <p className="muted">Hasta 100 eventos por importación. Las fechas sin zona horaria se interpretan en hora de Perú.</p>
            <button className="primary" disabled={action.busy || !content.trim()}>Importar eventos</button>
          </form>
        )}

        {addTab === "url" && (
          <form onSubmit={importFromURL}>
            <label>URL pública
              <input type="url" required maxLength={2000} value={importURL} onChange={(e) => setImportURL(e.target.value)} placeholder="https://ejemplo.com/calendario.ics" />
            </label>
            <p className="muted">Admite calendarios ICS, feeds RSS o Atom, archivos JSON y páginas con datos estructurados de eventos. Se importan hasta 100 eventos próximos.</p>
            <button className="primary" disabled={action.busy || !importURL.trim()}>Importar URL</button>
          </form>
        )}
      </section>

      {snapshot && (
        <section className="panel">
          <details>
            <summary>Estado de las fuentes ({snapshot.sources.length})</summary>
            {snapshot.sources.length === 0 ? (
              <p className="muted spaced">Todavía no hay información sobre las fuentes.</p>
            ) : (
              <div className="table-wrap spaced">
                <p className="muted">Número de eventos encontrados en cada fuente durante la última recopilación. La lista principal combina los duplicados y oculta los eventos pasados cuando el filtro muestra solo los próximos.</p>
                <table>
                  <thead><tr><th>Fuente</th><th>Estado</th><th>Eventos encontrados</th><th>Consulta</th></tr></thead>
                  <tbody>
                    {snapshot.sources.map((s) => (
                      <tr key={s.url}>
                        <td>{safeURL(s.url) ? <a href={safeURL(s.url)} target="_blank" rel="noopener noreferrer">{s.name}</a> : s.name}</td>
                        <td className={s.status === "ok" ? "pass" : "error"}>{s.status === "ok" ? "Disponible" : s.error || "Error"}</td>
                        <td>{s.count}</td>
                        <td>{limaDate(s.checkedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
        </section>
      )}
    </main>
  );
}
