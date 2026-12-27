import { useEffect, useState } from "react";
import { sendJSON } from "../api";
import { ErrorBox, errorText, useAction } from "./common";

interface Server {
  id: string;
  name: string;
  description: string;
  kind: string;
  private?: boolean;
  endpoint?: string;
}

interface Prop {
  type: string;
  description?: string;
  enum?: string[];
  maxLength?: number;
}

interface Tool {
  name: string;
  description?: string;
  inputSchema?: { properties?: Record<string, Prop>; required?: string[] };
  annotations?: { readOnlyHint?: boolean };
}

interface Directory {
  servers: Server[];
  privateAccess: boolean;
  privateTokenMode: boolean;
}

interface Output {
  text: string;
  isError: boolean;
  latencyMs: number;
  tool: string;
}

export default function Mcp({ ecosystem = false }: { ecosystem?: boolean }) {
  const [dir, setDir] = useState<Directory | null>(null);
  const [selected, setSelected] = useState("ecosystem");
  const [tools, setTools] = useState<Tool[]>([]);
  const [toolName, setToolName] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [raw, setRaw] = useState("{}");
  const [advanced, setAdvanced] = useState(false);
  const [output, setOutput] = useState<Output | null>(null);
  const [log, setLog] = useState<Array<{ time: string; server: string; tool: string; ok: boolean; ms: number }>>([]);
  const [token, setToken] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const { busy, error, setError, run } = useAction();

  function headers(t = token): Record<string, string> {
    return t ? { Authorization: `Bearer ${t}` } : {};
  }

  async function loadDirectory(t = token) {
    const res = await fetch("/api/mcp/v1/servers", { headers: headers(t) });
    if (!res.ok) throw new Error("mcp-gateway no responde.");
    const data: Directory = await res.json();
    setDir(data);
    return data;
  }

  async function loadTools(server: string, t = token) {
    setLoading(true);
    setLoadError("");
    setTools([]);
    setToolName("");
    setOutput(null);
    try {
      const data = await sendJSON("POST", "/api/mcp/v1/invoke", { server, method: "tools/list" }, headers(t));
      const list: Tool[] = data.result?.tools ?? [];
      setTools(list);
      if (list[0]) choose(list[0]);
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  function choose(t: Tool) {
    setToolName(t.name);
    setValues({});
    setRaw("{}");
    setError("");
    setOutput(null);
    const props = Object.values(t.inputSchema?.properties ?? {});
    setAdvanced(props.some((p) => p.type !== "string"));
  }

  useEffect(() => {
    loadDirectory("")
      .then(() => loadTools("ecosystem", ""))
      .catch((err) => {
        setLoadError(errorText(err));
        setLoading(false);
      });
    // Initial load only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tool = tools.find((t) => t.name === toolName);
  const server = dir?.servers.find((s) => s.id === selected);

  async function execute() {
    if (!tool) return;
    setOutput(null);
    await run(async () => {
      let args: Record<string, unknown> = {};
      if (advanced) {
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
          args = parsed;
        } catch {
          throw new Error("Los argumentos deben ser un objeto JSON válido.");
        }
      } else {
        for (const [k, v] of Object.entries(values)) if (v.trim()) args[k] = v;
      }
      const missing = (tool.inputSchema?.required ?? []).filter((k) => args[k] === undefined || args[k] === "");
      if (missing.length) throw new Error(`Completa los campos obligatorios: ${missing.join(", ")}.`);
      const data = await sendJSON("POST", "/api/mcp/v1/invoke", {
        server: selected, method: "tools/call", name: tool.name, arguments: args,
      }, headers());
      const content = data.result?.content ?? [];
      const text = content.map((c: { type: string; text?: string }) => c.type === "text" ? c.text ?? "" : JSON.stringify(c, null, 2)).join("\n")
        || JSON.stringify(data.result, null, 2);
      const isError = Boolean(data.result?.isError);
      setOutput({ text, isError, latencyMs: data.latencyMs, tool: tool.name });
      setLog((prev) => [{ time: new Date().toLocaleTimeString("es-PE", { timeZone: "America/Lima" }), server: server?.name ?? selected, tool: tool.name, ok: !isError, ms: data.latencyMs }, ...prev].slice(0, 20));
    });
  }

  const visibleServers = (dir?.servers ?? []).filter((s) =>
    `${s.name} ${s.description}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <main className="stack">
      <section className="panel">
        <h2>{ecosystem ? "Ecosystem MCP Console" : "MCP Directory & Playground"}</h2>
        <p className="muted">
          {ecosystem
            ? "Conecta tus agentes al ecosistema mediante el protocolo MCP. El endpoint público solo expone herramientas públicas; las notas y vacantes requieren el endpoint personal."
            : "Elige un servidor MCP, revisa sus herramientas y ejecútalas. Los servidores externos se agregan con la variable MCP_SERVERS de mcp-gateway."}
        </p>
        {ecosystem && (
          <div className="two">
            <div>
              <h3>Endpoint público</h3>
              <pre className="code">{`POST /api/mcp/mcp`}</pre>
              <pre className="code">{JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, null, 2)}</pre>
            </div>
            <div>
              <h3>Endpoint personal</h3>
              <pre className="code">{`POST /api/mcp/mcp/private`}</pre>
              <p className="muted">
                Usa MCP Streamable HTTP con respuestas JSON. En despliegue, configura <code>MCP_OWNER_TOKEN</code> y envía
                <code> Authorization: Bearer …</code>.
                {dir && !dir.privateTokenMode && dir.privateAccess && " En este entorno local, el acceso personal está habilitado para desarrollo."}
              </p>
            </div>
          </div>
        )}
        {dir?.privateTokenMode && (
          <div className="inline">
            <label>Token del propietario
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>
            <button onClick={() => void run(async () => { await loadDirectory(token); await loadTools(selected, token); })}>Usar token</button>
          </div>
        )}
      </section>

      <div className="split">
        <section>
          <h3>Servidores</h3>
          {!ecosystem && <label>Buscar servidor<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre o descripción" /></label>}
          <ul className="choices">
            {visibleServers.map((s) => (
              <li key={s.id}>
                <button className={selected === s.id ? "choice selected" : "choice"} disabled={busy} onClick={() => { setSelected(s.id); void loadTools(s.id); }}>
                  <strong>{s.name}</strong>
                  <span>{s.description}</span>
                  <small>{s.kind}{s.private ? " · personal" : ""}</small>
                </button>
              </li>
            ))}
          </ul>
          {dir && visibleServers.length === 0 && <p className="muted">Ningún servidor coincide con la búsqueda.</p>}
          <h3>Herramientas</h3>
          {loading && <p className="muted">Cargando herramientas…</p>}
          <ErrorBox error={loadError} />
          {!loading && !loadError && tools.length === 0 && <p className="muted">Este servidor no expone herramientas.</p>}
          <ul className="choices">
            {tools.map((t) => (
              <li key={t.name}>
                <button className={toolName === t.name ? "choice selected" : "choice"} disabled={busy} onClick={() => choose(t)}>
                  <strong><code>{t.name}</code></strong>
                  <span>{t.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3>Ejecutar herramienta</h3>
          {!tool && <p className="muted">Selecciona una herramienta.</p>}
          {tool && (
            <>
              <p><code>{tool.name}</code> — {tool.description}</p>
              {tool.annotations?.readOnlyHint === false && <p className="muted">Esta herramienta guarda datos.</p>}
              {!advanced && Object.entries(tool.inputSchema?.properties ?? {}).map(([name, p]) => (
                <label key={name}>
                  <span>{name}{tool.inputSchema?.required?.includes(name) ? " *" : ""}</span>
                  {p.enum ? (
                    <select value={values[name] ?? ""} onChange={(e) => setValues({ ...values, [name]: e.target.value })}>
                      <option value="">Sin seleccionar</option>
                      {p.enum.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (p.maxLength ?? 0) > 1000 ? (
                    <textarea rows={4} value={values[name] ?? ""} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
                  ) : (
                    <input value={values[name] ?? ""} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
                  )}
                  {p.description && <small>{p.description}</small>}
                </label>
              ))}
              {!advanced && Object.keys(tool.inputSchema?.properties ?? {}).length === 0 && <p className="muted">No requiere argumentos.</p>}
              {advanced && (
                <label>Argumentos en JSON
                  <textarea className="mono" rows={6} value={raw} onChange={(e) => setRaw(e.target.value)} />
                </label>
              )}
              <div className="actions">
                <button className="primary" disabled={busy} onClick={() => void execute()}>{busy ? "Ejecutando…" : "Ejecutar"}</button>
                <button onClick={() => {
                  if (!advanced) {
                    const args = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()));
                    setRaw(JSON.stringify(args, null, 2));
                    setAdvanced(true);
                  } else {
                    try {
                      const parsed = JSON.parse(raw);
                      const next: Record<string, string> = {};
                      for (const [k, v] of Object.entries(parsed)) next[k] = String(v);
                      setValues(next);
                    } catch { /* keep current form values */ }
                    setAdvanced(false);
                  }
                }} disabled={busy || Object.values(tool.inputSchema?.properties ?? {}).some((p) => p.type !== "string")}>
                  {advanced ? "Usar formulario" : "Editar como JSON"}
                </button>
              </div>
            </>
          )}
          <ErrorBox error={error} />
          {output && (
            <div aria-live="polite">
              <h3 className="spaced">Resultado de <code>{output.tool}</code></h3>
              <p className={output.isError ? "error" : "muted"}>{output.isError ? "La herramienta devolvió un error" : "Completado"} · {output.latencyMs} ms</p>
              <pre className="code result">{output.text}</pre>
            </div>
          )}
        </section>
      </div>

      {ecosystem && (
        <section className="panel">
          <h3>Actividad de esta sesión</h3>
          {log.length === 0 ? <p className="muted">Las herramientas que ejecutes aquí aparecerán en esta lista.</p> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Hora</th><th>Servidor</th><th>Herramienta</th><th>Estado</th><th>Latencia</th></tr></thead>
              <tbody>{log.map((l, i) => <tr key={i}><td>{l.time}</td><td>{l.server}</td><td><code>{l.tool}</code></td><td>{l.ok ? "ok" : "error"}</td><td>{l.ms} ms</td></tr>)}</tbody>
            </table></div>
          )}
        </section>
      )}
    </main>
  );
}
