import { parseAllDocuments } from "yaml";

type Obj = Record<string, unknown>;
export type Severity = "breaking" | "warning" | "info";
export type Context = "request" | "response" | "both" | "api";
export type SchemaContext = "request" | "response" | "both";

export interface Change {
  severity: Severity;
  context: Context;
  location: string;
  message: string;
  before?: string;
  after?: string;
}

export interface DiffResult {
  changes: Change[];
  beforeKind: string;
  afterKind: string;
  createdAt: string;
}

export const SEVERITY_LABELS: Record<Severity, string> = {
  breaking: "Incompatible",
  warning: "Advertencia",
  info: "Compatible",
};

export const CONTEXT_LABELS: Record<Context, string> = {
  request: "Solicitud",
  response: "Respuesta",
  both: "Solicitud y respuesta",
  api: "API",
};

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function obj(v: unknown): Obj {
  return isObj(v) ? v : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function has(o: Obj, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}
function union(...lists: string[][]): string[] {
  return [...new Set(lists.flat())];
}
function show(v: unknown): string {
  if (v === undefined) return "sin definir";
  const s = canonical(v);
  return s.length > 240 ? s.slice(0, 237) + "…" : s;
}
function canonical(v: unknown, stack: object[] = []): string {
  if (v === undefined) return "undefined";
  if (typeof v !== "object" || v === null) return JSON.stringify(v) ?? String(v);
  if (stack.includes(v)) return "[circular]";
  const next = [...stack, v];
  if (Array.isArray(v)) return "[" + v.map((x) => canonical(x, next)).join(",") + "]";
  const o = v as Obj;
  return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k], next)).join(",") + "}";
}
function same(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}
function dict(): Obj {
  return Object.create(null) as Obj;
}
function put(o: Obj, k: string, v: unknown) {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}
function merge(...values: unknown[]): Obj {
  const out = dict();
  for (const v of values) if (isObj(v)) for (const k of Object.keys(v)) put(out, k, v[k]);
  return out;
}

interface Doc {
  root: unknown;
  kind: "api" | "schema";
  version: string;
  label: string;
  name: string;
  refs: Map<object, unknown>;
  normalized: Map<object, Obj>;
  anchors?: Map<string, unknown>;
}

export type ParsedDocument = Doc;

export function parseDocument(text: string, name = "Documento"): Doc {
  const fail = (message: string): never => {
    throw new Error(`${name}: ${message}`);
  };
  if (!text.trim()) return fail("el documento está vacío.");
  if (new TextEncoder().encode(text).length > MAX_FILE_BYTES) return fail("el archivo supera el límite de 5 MB.");
  const source = text.replace(/^\uFEFF/, "");
  let root: unknown;
  const trimmed = source.trim();

  // JSON estricto: conserva el error de sintaxis de JSON cuando el contenido empieza como JSON.
  let jsonDone = false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      root = JSON.parse(trimmed);
      jsonDone = true;
    } catch {
      // YAML también admite objetos y listas en línea.
    }
  }
  try {
    const docs = parseAllDocuments(source, { uniqueKeys: true, prettyErrors: false });
    if (docs.length !== 1) return fail("debe contener un solo documento YAML o JSON.");
    const d = docs[0];
    if (d.errors.length) {
      const e = d.errors[0];
      const pos = e.linePos?.[0];
      const where = pos ? ` (línea ${pos.line}, columna ${pos.col})` : "";
      if (!jsonDone && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
        try {
          JSON.parse(trimmed);
        } catch {
          return fail(`JSON o YAML inválido${where}. Revisa las comillas, las comas y los corchetes.`);
        }
      }
      const detail = e.code === "DUPLICATE_KEY" ? "hay una clave duplicada." : "revisa la sangría y la sintaxis del documento.";
      return fail(`YAML inválido${where}: ${detail}`);
    }
    if (d.warnings.length) return fail("YAML no compatible. Usa etiquetas y sintaxis estándar de YAML.");
    const yamlRoot: unknown = d.toJS({ maxAliasCount: 100 });
    if (!jsonDone) root = yamlRoot;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`${name}:`)) throw err;
    return fail("no se pudo leer el documento. Revisa su estructura y sus referencias.");
  }

  if (typeof root === "boolean") {
    return { root, kind: "schema", version: "json-schema", label: "JSON Schema", name, refs: new Map(), normalized: new Map() };
  }
  if (!isObj(root)) return fail("se esperaba un objeto OpenAPI, Swagger o JSON Schema.");

  let kind: Doc["kind"] = "schema";
  let version = "json-schema";
  let label = "JSON Schema";
  if (has(root, "openapi")) {
    version = String(root.openapi);
    if (!/^3\.\d+(\.\d+)?/.test(version)) return fail(`la versión de OpenAPI ${version} no es compatible. Usa OpenAPI 3.x o Swagger 2.0.`);
    kind = "api";
    label = `OpenAPI ${version}`;
  } else if (has(root, "swagger")) {
    version = String(root.swagger);
    if (version !== "2.0" && version !== "2") return fail(`la versión de Swagger ${version} no es compatible. Usa Swagger 2.0.`);
    version = "2.0";
    kind = "api";
    label = "Swagger 2.0";
  } else {
    const schemaKeys = ["$schema", "$defs", "definitions", "$ref", "$id", "type", "properties", "items", "prefixItems", "required", "enum", "const", "allOf", "anyOf", "oneOf", "not", "additionalProperties", "patternProperties", "title", "description", "nullable", "minimum", "maximum", "format", "pattern"];
    if (Object.keys(root).length > 0 && !schemaKeys.some((k) => has(root as Obj, k))) {
      return fail("no se reconoce el formato. Incluye openapi, swagger o palabras clave de JSON Schema.");
    }
  }
  if (kind === "api") {
    for (const key of ["paths", "webhooks", "components", "definitions", "parameters", "responses"]) {
      if (has(root, key) && !isObj(root[key])) return fail(`«${key}» debe ser un objeto.`);
    }
  }
  return { root, kind, version, label, name, refs: new Map(), normalized: new Map() };
}

function lookup(doc: Doc, ref: string): unknown {
  const fail = (m: string): never => {
    throw new Error(`${doc.name}: ${m}`);
  };
  if (!ref.startsWith("#")) {
    return fail(`la referencia «${ref}» es externa. Solo se admiten referencias locales que empiezan con #.`);
  }
  let fragment: string;
  try {
    fragment = decodeURIComponent(ref.slice(1));
  } catch {
    return fail(`la referencia «${ref}» tiene una codificación inválida.`);
  }
  if (fragment === "") return doc.root;
  if (!fragment.startsWith("/")) {
    if (!doc.anchors) {
      const anchors = new Map<string, unknown>();
      const seen = new Set<object>();
      const walk = (v: unknown) => {
        if (typeof v !== "object" || v === null || seen.has(v)) return;
        seen.add(v);
        if (isObj(v)) {
          for (const key of ["$anchor", "$dynamicAnchor"]) {
            if (typeof v[key] === "string") anchors.set(v[key] as string, v);
          }
        }
        for (const child of Object.values(v)) walk(child);
      };
      walk(doc.root);
      doc.anchors = anchors;
    }
    if (doc.anchors.has(fragment)) return doc.anchors.get(fragment);
    return fail(`no existe la referencia «${ref}».`);
  }
  let current: unknown = doc.root;
  for (const raw of fragment.slice(1).split("/")) {
    if (/~(?![01])/.test(raw)) return fail(`la referencia «${ref}» contiene un escape inválido.`);
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current) && /^(0|[1-9]\d*)$/.test(key) && Number(key) < current.length) {
      current = current[Number(key)];
    } else if (isObj(current) && has(current, key)) {
      current = current[key];
    } else {
      return fail(`no existe la referencia «${ref}».`);
    }
  }
  return current;
}

function deref(doc: Doc, value: unknown, chain: object[] = []): unknown {
  if (!isObj(value) || !has(value, "$ref")) return value;
  if (doc.refs.has(value)) return doc.refs.get(value);
  if (chain.includes(value)) throw new Error(`${doc.name}: ciclo de referencias sin contenido en «${String(value.$ref)}».`);
  if (typeof value.$ref !== "string") throw new Error(`${doc.name}: $ref debe ser una cadena de texto.`);
  const target = lookup(doc, value.$ref);
  const resolved = deref(doc, target, [...chain, value]);
  const siblings = Object.keys(value).filter((k) => k !== "$ref");
  let result = resolved;
  const ignoreSiblings = doc.kind === "api" && (doc.version === "2.0" || doc.version.startsWith("3.0"));
  if (!ignoreSiblings && siblings.length > 0) {
    const rest = dict();
    for (const k of siblings) put(rest, k, value[k]);
    if (isObj(resolved)) result = combine(doc, resolved, rest);
    else if (resolved === true) result = rest;
    else if (resolved === false) result = false;
    else throw new Error(`${doc.name}: la referencia «${value.$ref}» no apunta a un objeto.`);
  }
  doc.refs.set(value, result);
  return result;
}

function objectRef(doc: Doc, value: unknown, location: string): Obj {
  const v = deref(doc, value);
  if (v === undefined) return dict();
  if (!isObj(v)) throw new Error(`${doc.name}: ${location} debe ser un objeto.`);
  return v;
}

function strings(doc: Doc, v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new Error(`${doc.name}: «${field}» debe ser una lista de textos.`);
  }
  return v as string[];
}

// Combina restricciones simultáneas de allOf o de un $ref con propiedades hermanas.
function combine(doc: Doc, a: Obj, b: Obj): Obj {
  const out = merge(a, b);
  if (has(a, "properties") || has(b, "properties")) put(out, "properties", merge(a.properties, b.properties));
  const ap = obj(a.properties);
  const bp = obj(b.properties);
  const props = merge(ap, bp);
  for (const k of Object.keys(bp)) {
    if (has(ap, k) && !same(ap[k], bp[k])) put(props, k, { allOf: [ap[k], bp[k]] });
  }
  if (has(a, "properties") || has(b, "properties")) put(out, "properties", props);
  if (has(a, "required") || has(b, "required")) {
    put(out, "required", union(strings(doc, a.required, "required"), strings(doc, b.required, "required")));
  }
  if (has(a, "type") && has(b, "type")) {
    const at = Array.isArray(a.type) ? a.type.map(String) : [String(a.type)];
    const bt = Array.isArray(b.type) ? b.type.map(String) : [String(b.type)];
    const intersection = union(
      at.filter((t) => bt.includes(t) || (t === "integer" && bt.includes("number"))),
      bt.filter((t) => t === "integer" && at.includes("number")),
    );
    put(out, "type", intersection);
  }
  const ae = valuesOf(a);
  const be = valuesOf(b);
  if (ae && be) {
    delete out.const;
    put(out, "enum", ae.filter((x) => be.some((y) => same(x, y))));
  }
  for (const k of ["minimum", "minLength", "minItems", "minProperties"]) {
    if (typeof a[k] === "number" && typeof b[k] === "number") put(out, k, Math.max(a[k] as number, b[k] as number));
  }
  for (const k of ["maximum", "maxLength", "maxItems", "maxProperties"]) {
    if (typeof a[k] === "number" && typeof b[k] === "number") put(out, k, Math.min(a[k] as number, b[k] as number));
  }
  if (has(a, "items") && has(b, "items") && !same(a.items, b.items)) put(out, "items", { allOf: [a.items, b.items] });
  if (a.additionalProperties === false || b.additionalProperties === false) put(out, "additionalProperties", false);
  return out;
}

function valuesOf(s: Obj): unknown[] | null {
  if (has(s, "enum")) {
    const e = arr(s.enum);
    return has(s, "const") ? e.filter((v) => same(v, s.const)) : e;
  }
  if (has(s, "const")) return [s.const];
  return null;
}

const TRUE_SCHEMA: Obj = Object.freeze({}) as Obj;
const FALSE_SCHEMA: Obj = Object.freeze({ __false: true }) as Obj;

function isNullSchema(doc: Doc, v: unknown): boolean {
  const d = deref(doc, v);
  if (!isObj(d)) return false;
  if (d.type === "null") return true;
  const vals = valuesOf(d);
  return !!vals && vals.length === 1 && vals[0] === null;
}

function schema(doc: Doc, value: unknown, location: string, stack: object[] = []): Obj {
  const d = deref(doc, value);
  if (d === true || d === undefined) return TRUE_SCHEMA;
  if (d === false) return FALSE_SCHEMA;
  if (!isObj(d)) throw new Error(`${doc.name}: el esquema de ${location} debe ser un objeto o un booleano.`);
  const cached = doc.normalized.get(d);
  if (cached) return cached;
  if (stack.includes(d)) return d;

  let out = d;
  const next = [...stack, d];

  if (has(d, "allOf")) {
    if (!Array.isArray(d.allOf)) throw new Error(`${doc.name}: «allOf» debe ser una lista en ${location}.`);
    const base = merge(d);
    delete base.allOf;
    out = dict();
    for (const part of d.allOf) {
      const p = schema(doc, part, location, next);
      if (p === FALSE_SCHEMA) {
        out = FALSE_SCHEMA;
        break;
      }
      out = combine(doc, out, p);
    }
    if (out !== FALSE_SCHEMA) out = combine(doc, out, base);
  }

  // anyOf / oneOf con una alternativa null equivalen a un esquema que admite null.
  for (const key of ["anyOf", "oneOf"]) {
    if (!has(out, key)) continue;
    if (!Array.isArray(out[key])) throw new Error(`${doc.name}: «${key}» debe ser una lista en ${location}.`);
    const options = out[key] as unknown[];
    const nonNull = options.filter((o) => !isNullSchema(doc, o));
    if (nonNull.length < options.length && nonNull.length > 0) {
      const base = merge(out);
      delete base[key];
      if (nonNull.length === 1) {
        const inner = schema(doc, nonNull[0], location, next);
        if (inner !== FALSE_SCHEMA) out = combine(doc, inner, base);
      } else {
        put(base, key, nonNull);
        out = base;
      }
      const marked = merge(out);
      put(marked, "__allowNull", true);
      out = marked;
    }
  }

  if (has(out, "type")) {
    const ts = Array.isArray(out.type) ? out.type : [out.type];
    if (ts.some((t) => typeof t !== "string" || !TYPES.includes(t))) {
      throw new Error(`${doc.name}: tipo inválido en ${location}: ${show(out.type)}.`);
    }
  }
  if (has(out, "enum") && !Array.isArray(out.enum)) throw new Error(`${doc.name}: «enum» debe ser una lista en ${location}.`);
  if (has(out, "properties") && !isObj(out.properties)) throw new Error(`${doc.name}: «properties» debe ser un objeto en ${location}.`);
  strings(doc, out.required, "required");

  doc.normalized.set(d, out);
  return out;
}

function typeList(s: Obj): string[] | null {
  if (!has(s, "type")) return null;
  return Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
}

function nullable(s: Obj): boolean {
  if (s === FALSE_SCHEMA) return false;
  const ts = typeList(s);
  const vals = valuesOf(s);
  if (vals && !vals.some((v) => v === null)) return false;
  if (s.__allowNull === true) return true;
  if (ts === null) return true;
  if (ts.includes("null")) return true;
  return s.nullable === true || s["x-nullable"] === true;
}

function nonNullTypes(s: Obj): string[] | null {
  const ts = typeList(s);
  if (ts === null) {
    if (s.__allowNull) return null;
    return null;
  }
  const result = ts.filter((t) => t !== "null");
  if (result.includes("number")) return result.filter((t) => t !== "integer");
  return result;
}

function acceptsType(types: string[] | null, t: string): boolean {
  return types === null || types.includes(t) || (t === "integer" && types.includes("number"));
}

interface Bound {
  value: number;
  exclusive: boolean;
}

function bound(s: Obj, side: "lower" | "upper"): Bound | null {
  const inclusiveKey = side === "lower" ? "minimum" : "maximum";
  const exclusiveKey = side === "lower" ? "exclusiveMinimum" : "exclusiveMaximum";
  const candidates: Bound[] = [];
  const inc = s[inclusiveKey];
  const exc = s[exclusiveKey];
  if (typeof inc === "number") candidates.push({ value: inc, exclusive: exc === true });
  if (typeof exc === "number") candidates.push({ value: exc, exclusive: true });
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => {
    if (a.value === b.value) return a.exclusive ? a : b;
    return (side === "lower" ? a.value > b.value : a.value < b.value) ? a : b;
  });
}

function stricter(a: Bound, b: Bound, side: "lower" | "upper"): number {
  // Devuelve > 0 si b es más estricto que a.
  if (a.value !== b.value) return side === "lower" ? b.value - a.value : a.value - b.value;
  return Number(b.exclusive) - Number(a.exclusive);
}

function boundText(b: Bound | null): string {
  if (!b) return "sin límite";
  return `${b.value}${b.exclusive ? " (exclusivo)" : ""}`;
}

type Direction = "request" | "response";

class Differ {
  changes: Change[] = [];
  private active: { a: object; b: object; dir: Direction }[] = [];
  private steps = 0;
  private usedA = new Set<object>();
  private usedB = new Set<object>();
  private keys = new Set<string>();

  private a: Doc;
  private b: Doc;

  constructor(a: Doc, b: Doc) {
    this.a = a;
    this.b = b;
  }

  add(severity: Severity, context: Context, location: string, message: string, before?: unknown, after?: unknown) {
    const c: Change = { severity, context, location, message };
    if (before !== undefined) c.before = typeof before === "string" ? before : show(before);
    if (after !== undefined) c.after = typeof after === "string" ? after : show(after);
    const key = JSON.stringify(c);
    if (!this.keys.has(key)) {
      this.keys.add(key);
      this.changes.push(c);
    }
  }

  // effect: narrow = la nueva versión admite menos valores; wide = admite más valores.
  effect(effect: "narrow" | "wide", dir: Direction): Severity {
    if (dir === "request") return effect === "narrow" ? "breaking" : "info";
    return effect === "wide" ? "breaking" : "info";
  }

  track(doc: Doc, value: unknown, seen = new Set<object>()) {
    const used = doc === this.a ? this.usedA : this.usedB;
    let v = value;
    while (isObj(v) && !seen.has(v)) {
      seen.add(v);
      used.add(v);
      for (const key of ["allOf", "anyOf", "oneOf"]) {
        for (const part of arr(v[key])) this.track(doc, part, seen);
      }
      if (typeof v.$ref !== "string") break;
      v = lookup(doc, v.$ref);
    }
  }

  compareSchema(av: unknown, bv: unknown, location: string, dir: Direction) {
    if (++this.steps > 30000) throw new Error("La comparación es demasiado compleja. Divide los documentos en partes más pequeñas.");
    this.track(this.a, av);
    this.track(this.b, bv);
    const a = schema(this.a, av, location);
    const b = schema(this.b, bv, location);
    if (this.active.some((p) => p.a === a && p.b === b && p.dir === dir)) return;
    if (this.active.length > 150) throw new Error("Los documentos tienen demasiados niveles de anidamiento.");
    this.active.push({ a, b, dir });
    try {
      this.compareNormalized(a, b, location, dir);
    } finally {
      this.active.pop();
    }
  }

  private compareNormalized(a: Obj, b: Obj, location: string, dir: Direction) {
    const add = (sev: Severity, message: string, before?: unknown, after?: unknown, loc = location) =>
      this.add(sev, dir, loc, message, before, after);

    if (a === FALSE_SCHEMA || b === FALSE_SCHEMA) {
      if (a !== b) {
        if (b === FALSE_SCHEMA) add(this.effect("narrow", dir), "El esquema ya no admite ningún valor.", "admite valores", "no admite valores");
        else add(this.effect("wide", dir), "El esquema ahora admite valores.", "no admite valores", "admite valores");
      }
      return;
    }

    const at = nonNullTypes(a);
    const bt = nonNullTypes(b);
    if (!same(at && [...at].sort(), bt && [...bt].sort())) {
      const all = TYPES.filter((t) => t !== "null");
      const lost = (at ?? all).some((t) => !acceptsType(bt, t));
      const gained = (bt ?? all).some((t) => !acceptsType(at, t));
      const before = at === null ? "cualquier tipo" : at.join(" | ") || "null";
      const after = bt === null ? "cualquier tipo" : bt.join(" | ") || "null";
      if (lost && gained) add("breaking", "Cambió el tipo de dato.", before, after);
      else if (lost) add(this.effect("narrow", dir), "Se restringió el tipo de dato.", before, after);
      else if (gained) add(this.effect("wide", dir), "Se amplió el tipo de dato.", before, after);
    }

    const an = nullable(a);
    const bn = nullable(b);
    if (an !== bn) {
      add(
        this.effect(bn ? "wide" : "narrow", dir),
        bn ? "Ahora admite el valor null." : "Ya no admite el valor null.",
        an ? "admite null" : "no admite null",
        bn ? "admite null" : "no admite null",
      );
    }

    const ae = valuesOf(a);
    const be = valuesOf(b);
    if (ae || be) {
      const aVals = ae?.filter((v) => v !== null) ?? null;
      const bVals = be?.filter((v) => v !== null) ?? null;
      if (aVals && !bVals) {
        add(this.effect("wide", dir), "Se eliminó la restricción de valores enumerados.", show(ae), "sin restricción");
      } else if (!aVals && bVals) {
        add(this.effect("narrow", dir), "Se agregó una restricción de valores enumerados.", "sin restricción", show(be));
      } else if (aVals && bVals) {
        const removed = aVals.filter((v) => !bVals.some((w) => same(v, w)));
        const added = bVals.filter((v) => !aVals.some((w) => same(v, w)));
        if (removed.length) {
          add(this.effect("narrow", dir), removed.length === 1 ? "Se eliminó 1 valor del enum." : `Se eliminaron ${removed.length} valores del enum.`, show(removed), show(be));
        }
        if (added.length) {
          add(this.effect("wide", dir), added.length === 1 ? "Se agregó 1 valor al enum." : `Se agregaron ${added.length} valores al enum.`, show(ae), show(added));
        }
      }
    }

    for (const side of ["lower", "upper"] as const) {
      const x = bound(a, side);
      const y = bound(b, side);
      if (same(x, y)) continue;
      const diff = !x ? 1 : !y ? -1 : stricter(x, y, side);
      if (diff !== 0) {
        add(this.effect(diff > 0 ? "narrow" : "wide", dir), side === "lower" ? "Cambió el valor mínimo." : "Cambió el valor máximo.", boundText(x), boundText(y));
      }
    }
    const limits: [string, "lower" | "upper", string][] = [
      ["minLength", "lower", "la longitud mínima"],
      ["maxLength", "upper", "la longitud máxima"],
      ["minItems", "lower", "la cantidad mínima de elementos"],
      ["maxItems", "upper", "la cantidad máxima de elementos"],
      ["minProperties", "lower", "la cantidad mínima de propiedades"],
      ["maxProperties", "upper", "la cantidad máxima de propiedades"],
    ];
    for (const [key, side, label] of limits) {
      const x = typeof a[key] === "number" ? (a[key] as number) : undefined;
      const y = typeof b[key] === "number" ? (b[key] as number) : undefined;
      if (x === y) continue;
      const diff = x === undefined ? 1 : y === undefined ? -1 : side === "lower" ? y - x : x - y;
      add(this.effect(diff > 0 ? "narrow" : "wide", dir), `Cambió ${label}.`, x === undefined ? "sin límite" : String(x), y === undefined ? "sin límite" : String(y));
    }

    for (const [key, label] of [["format", "el formato"], ["pattern", "el patrón"], ["multipleOf", "el múltiplo requerido"]] as const) {
      if (same(a[key], b[key])) continue;
      const x = a[key];
      const y = b[key];
      let sev: Severity = "warning";
      if (x === undefined) sev = this.effect("narrow", dir);
      else if (y === undefined) sev = this.effect("wide", dir);
      add(sev, `Cambió ${label}.`, show(x), show(y));
    }

    if ((a.uniqueItems === true) !== (b.uniqueItems === true)) {
      const unique = b.uniqueItems === true;
      add(this.effect(unique ? "narrow" : "wide", dir), unique ? "Los elementos del arreglo ahora deben ser únicos." : "Los elementos del arreglo ya no tienen que ser únicos.");
    }

    this.compareProperties(a, b, location, dir);
    this.compareArrays(a, b, location, dir);

    for (const key of ["anyOf", "oneOf"]) {
      if (!has(a, key) && !has(b, key)) continue;
      this.compareAlternatives(a[key], b[key], key, location, dir);
    }
    for (const key of ["not", "if", "then", "else", "contains", "propertyNames", "unevaluatedProperties", "dependentSchemas", "dependentRequired", "discriminator"]) {
      if (!same(a[key], b[key])) {
        // Las referencias pueden cambiar de nombre sin cambiar el contrato.
        if (key === "not" || key === "contains" || key === "propertyNames" || key === "unevaluatedProperties") {
          if (has(a, key) && has(b, key)) {
            const sub = new Differ(this.a, this.b);
            sub.compareSchema(a[key], b[key], `${location}.${key}`, dir);
            if (sub.changes.every((c) => c.severity === "info") && sub.changes.length === 0) continue;
          }
        }
        add("warning", `Cambió la restricción «${key}». Revisa su efecto en los clientes.`, a[key] === undefined ? "sin definir" : show(a[key]), b[key] === undefined ? "sin definir" : show(b[key]));
      }
    }

    if (a.deprecated !== true && b.deprecated === true) add("info", "El esquema quedó marcado como obsoleto.");
    else if (a.deprecated === true && b.deprecated !== true) add("info", "El esquema ya no está marcado como obsoleto.");
    for (const key of ["title", "description"]) {
      if (!same(a[key], b[key])) add("info", key === "title" ? "Cambió el título." : "Cambió la descripción.");
    }
    if (!same(a.default, b.default)) add("warning", "Cambió el valor predeterminado.", show(a.default), show(b.default));
  }

  private required(doc: Doc, s: Obj, key: string, dir: Direction): boolean {
    if (!strings(doc, s.required, "required").includes(key)) return false;
    const p = obj(s.properties)[key];
    if (p !== undefined) {
      const d = schema(doc, p, key);
      if (dir === "request" && d.readOnly === true) return false;
      if (dir === "response" && d.writeOnly === true) return false;
    }
    return true;
  }

  private compareProperties(a: Obj, b: Obj, location: string, dir: Direction) {
    const ap = obj(a.properties);
    const bp = obj(b.properties);
    const ar = strings(this.a, a.required, "required");
    const br = strings(this.b, b.required, "required");
    const keys = union(Object.keys(ap), Object.keys(bp), ar, br);

    for (const key of keys) {
      const loc = /^[A-Za-z_$][\w$]*$/.test(key) ? `${location}.${key}` : `${location}[${JSON.stringify(key)}]`;
      const inA = has(ap, key) || ar.includes(key);
      const inB = has(bp, key) || br.includes(key);
      const reqA = this.required(this.a, a, key, dir);
      const reqB = this.required(this.b, b, key, dir);

      if (!inA && inB) {
        if (dir === "request") {
          if (reqB) this.add("breaking", dir, loc, "Se agregó una propiedad obligatoria a la solicitud.");
          else this.add("info", dir, loc, "Se agregó una propiedad opcional a la solicitud.");
        } else {
          this.add("info", dir, loc, reqB ? "Se agregó una propiedad obligatoria a la respuesta." : "Se agregó una propiedad opcional a la respuesta.");
        }
        continue;
      }
      if (inA && !inB) {
        if (dir === "response") this.add("breaking", dir, loc, "Se eliminó una propiedad de la respuesta.");
        else if (b.additionalProperties === false) this.add("breaking", dir, loc, "Se eliminó una propiedad de la solicitud y no se admiten propiedades adicionales.");
        else this.add("warning", dir, loc, "Se eliminó una propiedad de la solicitud; el servidor podría ignorar su valor.");
        continue;
      }

      if (reqA !== reqB) {
        const sev: Severity = dir === "request" ? (reqB ? "breaking" : "info") : (reqB ? "info" : "breaking");
        this.add(sev, dir, loc, reqB ? "La propiedad pasó de opcional a obligatoria." : "La propiedad pasó de obligatoria a opcional.", reqA ? "obligatoria" : "opcional", reqB ? "obligatoria" : "opcional");
      }

      const x = has(ap, key) ? ap[key] : a.additionalProperties !== undefined && isObj(a.additionalProperties) ? a.additionalProperties : true;
      const y = has(bp, key) ? bp[key] : b.additionalProperties !== undefined && isObj(b.additionalProperties) ? b.additionalProperties : true;
      const xs = schema(this.a, x, loc);
      const ys = schema(this.b, y, loc);
      const flag = dir === "request" ? "readOnly" : "writeOnly";
      if ((xs[flag] === true) !== (ys[flag] === true)) {
        const now = ys[flag] === true;
        this.add(now ? "breaking" : "info", dir, loc,
          dir === "request"
            ? (now ? "La propiedad ahora es de solo lectura y no se puede enviar." : "La propiedad ya no es de solo lectura.")
            : (now ? "La propiedad ahora es de solo escritura y no se devuelve." : "La propiedad ya no es de solo escritura."));
      }
      this.compareSchema(x, y, loc, dir);
    }

    const aa = a.additionalProperties ?? true;
    const ba = b.additionalProperties ?? true;
    const loc = `${location}.*`;
    if (isObj(aa) && isObj(ba)) {
      this.compareSchema(aa, ba, loc, dir);
    } else if (!same(aa, ba)) {
      const aClosed = aa === false;
      const bClosed = ba === false;
      if (aClosed !== bClosed) {
        this.add(this.effect(bClosed ? "narrow" : "wide", dir), dir, loc,
          bClosed ? "Ya no se admiten propiedades adicionales." : "Ahora se admiten propiedades adicionales.");
      } else if (aa === true || ba === true) {
        this.add(this.effect(aa === true ? "narrow" : "wide", dir), dir, loc, "Cambió la restricción de las propiedades adicionales.");
      } else {
        this.compareSchema(aa, ba, loc, dir);
      }
    }

    const app = obj(a.patternProperties);
    const bpp = obj(b.patternProperties);
    for (const key of union(Object.keys(app), Object.keys(bpp))) {
      const p = `${location}[patrón ${key}]`;
      if (has(app, key) && has(bpp, key)) this.compareSchema(app[key], bpp[key], p, dir);
      else if (has(app, key)) this.add(this.effect("wide", dir), dir, p, "Se eliminó una restricción de propiedades por patrón.");
      else this.add("warning", dir, p, "Se agregó una restricción de propiedades por patrón.");
    }
  }

  private compareArrays(a: Obj, b: Obj, location: string, dir: Direction) {
    const tupleA = Array.isArray(a.prefixItems) ? a.prefixItems : Array.isArray(a.items) ? a.items : [];
    const tupleB = Array.isArray(b.prefixItems) ? b.prefixItems : Array.isArray(b.items) ? b.items : [];
    const restA = Array.isArray(a.items) ? a.additionalItems : a.items;
    const restB = Array.isArray(b.items) ? b.additionalItems : b.items;

    const count = Math.max(tupleA.length, tupleB.length);
    for (let i = 0; i < count; i++) {
      const x = i < tupleA.length ? tupleA[i] : restA ?? true;
      const y = i < tupleB.length ? tupleB[i] : restB ?? true;
      this.compareSchema(x, y, `${location}[${i}]`, dir);
    }
    if (restA !== undefined || restB !== undefined) {
      this.compareSchema(restA ?? true, restB ?? true, `${location}[]`, dir);
    }
  }

  private compareAlternatives(av: unknown, bv: unknown, key: string, location: string, dir: Direction) {
    if (av === undefined || bv === undefined) {
      this.add(this.effect(bv === undefined ? "wide" : "narrow", dir), dir, location,
        bv === undefined ? `Se eliminó la restricción «${key}».` : `Se agregó la restricción «${key}».`);
      return;
    }
    const a = arr(av);
    const b = arr(bv);
    const remaining = new Set(b.map((_, i) => i));
    const pairs: [number, number][] = [];
    const unmatchedA: number[] = [];

    // Primero empareja alternativas equivalentes, incluso si cambiaron de orden o de nombre.
    a.forEach((x, i) => {
      for (const j of remaining) {
        if (this.equivalent(x, b[j], dir)) {
          pairs.push([i, j]);
          remaining.delete(j);
          return;
        }
      }
      unmatchedA.push(i);
    });

    for (const i of unmatchedA) {
      if (!remaining.size) {
        this.add(this.effect("narrow", dir), dir, `${location}.${key}[${i}]`, `Se eliminó una alternativa de «${key}».`);
        continue;
      }
      const xs = schema(this.a, a[i], location);
      let chosen = -1;
      for (const j of remaining) {
        const ys = schema(this.b, b[j], location);
        if ((xs.title && xs.title === ys.title) || (typeList(xs) && same(typeList(xs), typeList(ys)))) {
          chosen = j;
          break;
        }
      }
      if (chosen < 0) chosen = remaining.values().next().value as number;
      remaining.delete(chosen);
      pairs.push([i, chosen]);
    }
    for (const [i, j] of pairs) this.compareSchema(a[i], b[j], `${location}.${key}[${i}]`, dir);
    for (const j of remaining) {
      this.add(this.effect("wide", dir), dir, `${location}.${key}[${j}]`, `Se agregó una alternativa a «${key}».`);
    }
  }

  private equivalent(x: unknown, y: unknown, dir: Direction): boolean {
    if (same(x, y) && !canonical(x).includes('"$ref"')) return true;
    const sub = new Differ(this.a, this.b);
    sub.compareSchema(x, y, "$", dir);
    this.steps += sub.steps;
    return sub.changes.length === 0;
  }

  run(context: SchemaContext) {
    if (this.a.kind !== this.b.kind) {
      throw new Error("Los documentos son de tipos distintos. Compara dos documentos OpenAPI/Swagger o dos JSON Schema.");
    }
    if (this.a.kind === "schema") {
      if (context === "both") {
        this.compareSchema(this.a.root, this.b.root, "$", "request");
        this.compareSchema(this.a.root, this.b.root, "$", "response");
        this.collapseBoth();
      } else {
        this.compareSchema(this.a.root, this.b.root, "$", context);
      }
      return;
    }
    this.compareApi();
  }

  private collapseBoth() {
    const result: Change[] = [];
    const used = new Set<number>();
    this.changes.forEach((c, i) => {
      if (used.has(i)) return;
      if (c.context === "request") {
        const j = this.changes.findIndex((d, k) => k !== i && !used.has(k) && d.context === "response" &&
          d.location === c.location && d.message === c.message && d.severity === c.severity && d.before === c.before && d.after === c.after);
        if (j >= 0) {
          used.add(j);
          result.push({ ...c, context: "both" });
          return;
        }
      }
      result.push(c);
    });
    this.changes = result;
  }

  private operations(doc: Doc): Map<string, Operation> {
    const root = obj(doc.root);
    const result = new Map<string, Operation>();
    for (const group of ["paths", "webhooks"] as const) {
      const paths = obj(root[group]);
      for (const path of Object.keys(paths)) {
        if (group === "paths" && path.startsWith("x-")) continue;
        const item = objectRef(doc, paths[path], path);
        for (const method of METHODS) {
          if (!has(item, method)) continue;
          const label = `${method.toUpperCase()} ${group === "webhooks" ? "webhook " : ""}${path}`;
          const op = objectRef(doc, item[method], label);
          const normalized = group === "paths" ? path.replace(/\{[^}]+\}/g, "{}") : path;
          const key = `${group}:${method}:${normalized}`;
          if (result.has(key)) throw new Error(`${doc.name}: hay rutas equivalentes duplicadas para ${label}.`);
          result.set(key, { path, method, label, item, op });
        }
      }
    }
    return result;
  }

  private compareApi() {
    const aOps = this.operations(this.a);
    const bOps = this.operations(this.b);
    for (const [key, a] of aOps) {
      const b = bOps.get(key);
      if (!b) {
        this.add("breaking", "api", a.label, "Se eliminó la operación.");
        continue;
      }
      if (a.path !== b.path) this.add("info", "api", b.label, "Se renombraron los parámetros de la ruta.", a.path, b.path);
      this.compareOperation(a, b);
    }
    for (const [key, b] of bOps) {
      if (!aOps.has(key)) this.add("info", "api", b.label, "Se agregó una operación.");
    }

    const ar = obj(this.a.root);
    const br = obj(this.b.root);
    if (this.a.label !== this.b.label) this.add("info", "api", "$", "Cambió la versión de la especificación.", this.a.label, this.b.label);
    for (const [key, label] of [["title", "título"], ["description", "descripción"], ["version", "versión"]] as const) {
      const x = obj(ar.info)[key];
      const y = obj(br.info)[key];
      if (!same(x, y)) this.add("info", "api", `info.${key}`, `Cambió ${key === "title" ? "el" : "la"} ${label} de la API.`, x === undefined ? undefined : String(x), y === undefined ? undefined : String(y));
    }

    // Compara también los componentes que no usa ninguna operación.
    const defsA = merge(ar.definitions, obj(ar.components).schemas);
    const defsB = merge(br.definitions, obj(br.components).schemas);
    for (const name of union(Object.keys(defsA), Object.keys(defsB))) {
      const loc = `componentes.${name}`;
      if (!has(defsB, name)) {
        if (!this.usedA.has(defsA[name] as object)) this.add("info", "api", loc, "Se eliminó un esquema que no usa ninguna operación.");
      } else if (!has(defsA, name)) {
        if (!this.usedB.has(defsB[name] as object)) this.add("info", "api", loc, "Se agregó un esquema que no usa ninguna operación.");
      } else if (!this.usedA.has(defsA[name] as object) && !this.usedB.has(defsB[name] as object)) {
        const sub = new Differ(this.a, this.b);
        sub.compareSchema(defsA[name], defsB[name], loc, "request");
        if (sub.changes.length) {
          this.add("warning", "api", loc, "Cambió un esquema que no usa ninguna operación. Revisa los clientes que dependan directamente de él.");
          for (const c of sub.changes) {
            this.changes.push({ ...c, severity: c.severity === "info" ? "info" : "warning", context: "both" });
          }
        }
      }
    }
  }

  private parameters(doc: Doc, o: Operation): Map<string, Obj> {
    const result = new Map<string, Obj>();
    const pathNames = [...o.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const list of [o.item.parameters, o.op.parameters]) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw new Error(`${doc.name}: «parameters» debe ser una lista en ${o.label}.`);
      for (const raw of list) {
        const p = objectRef(doc, raw, `parámetro de ${o.label}`);
        if (typeof p.name !== "string" || typeof p.in !== "string") {
          throw new Error(`${doc.name}: cada parámetro de ${o.label} necesita «name» e «in».`);
        }
        if (doc.version === "2.0" && (p.in === "body" || p.in === "formData")) continue;
        let name = p.name;
        if (p.in === "header") name = name.toLowerCase();
        if (p.in === "path") {
          const index = pathNames.indexOf(name);
          if (index >= 0) name = `#${index}`;
        }
        result.set(`${p.in}:${name}`, p);
      }
    }
    return result;
  }

  private body(doc: Doc, o: Operation): Body | null {
    const root = obj(doc.root);
    if (doc.version === "2.0") {
      const params: Obj[] = [];
      for (const list of [o.item.parameters, o.op.parameters]) {
        for (const raw of arr(list)) params.push(objectRef(doc, raw, `parámetro de ${o.label}`));
      }
      const body = params.filter((p) => p.in === "body").at(-1);
      const consumes = arr(o.op.consumes ?? root.consumes).map(String);
      if (body) {
        const content = dict();
        for (const media of consumes.length ? consumes : ["application/json"]) put(content, media, body.schema ?? true);
        return { required: body.required === true, content };
      }
      const forms = params.filter((p) => p.in === "formData");
      if (forms.length) {
        const properties = dict();
        const required: string[] = [];
        for (const p of forms) {
          const s = merge(p);
          for (const k of ["name", "in", "required", "description"]) delete s[k];
          if (s.type === "file") s.type = "string";
          put(properties, String(p.name), s);
          if (p.required === true) required.push(String(p.name));
        }
        const content = dict();
        const media = consumes.length ? consumes : [forms.some((p) => p.type === "file") ? "multipart/form-data" : "application/x-www-form-urlencoded"];
        for (const m of media) put(content, m, { type: "object", properties, required });
        return { required: required.length > 0, content };
      }
      return null;
    }
    if (o.op.requestBody === undefined) return null;
    const body = objectRef(doc, o.op.requestBody, `cuerpo de ${o.label}`);
    return { required: body.required === true, content: this.content(doc, body.content, o.label) };
  }

  private content(doc: Doc, value: unknown, location: string): Obj {
    const out = dict();
    if (value === undefined) return out;
    if (!isObj(value)) throw new Error(`${doc.name}: «content» debe ser un objeto en ${location}.`);
    for (const media of Object.keys(value)) {
      const m = objectRef(doc, value[media], `${location} ${media}`);
      put(out, media, m.schema ?? true);
    }
    return out;
  }

  private responseContent(doc: Doc, o: Operation, response: Obj): Obj {
    if (doc.version !== "2.0") return this.content(doc, response.content, o.label);
    const out = dict();
    if (response.schema !== undefined) {
      const produces = arr(o.op.produces ?? obj(doc.root).produces).map(String);
      for (const m of produces.length ? produces : ["application/json"]) put(out, m, response.schema);
    }
    return out;
  }

  private compareContent(a: Obj, b: Obj, location: string, dir: Direction) {
    for (const media of Object.keys(a)) {
      if (!has(b, media)) this.add("breaking", dir, `${location} (${media})`, "Se eliminó el tipo de contenido.");
      else this.compareSchema(a[media], b[media], `${location} (${media})`, dir);
    }
    for (const media of Object.keys(b)) {
      if (!has(a, media)) this.add("info", dir, `${location} (${media})`, "Se agregó un tipo de contenido.");
    }
  }

  private compareOperation(a: Operation, b: Operation) {
    const loc = b.label;
    const ap = this.parameters(this.a, a);
    const bp = this.parameters(this.b, b);
    const required = (p: Obj) => p.in === "path" || p.required === true;

    for (const [key, p] of ap) {
      const pl = `${loc} · parámetro ${String(p.in)}.${String(p.name)}`;
      const q = bp.get(key);
      if (!q) {
        this.add("warning", "request", pl, "Se eliminó un parámetro; el servidor podría ignorar su valor.");
        continue;
      }
      if (required(p) !== required(q)) {
        this.add(required(q) ? "breaking" : "info", "request", pl,
          required(q) ? "El parámetro pasó de opcional a obligatorio." : "El parámetro pasó de obligatorio a opcional.");
      }
      this.compareSchema(parameterSchema(this.a, p), parameterSchema(this.b, q), pl, "request");
      if (p.deprecated !== true && q.deprecated === true) this.add("info", "request", pl, "El parámetro quedó marcado como obsoleto.");
    }
    for (const [key, q] of bp) {
      if (!ap.has(key)) {
        this.add(required(q) ? "breaking" : "info", "request", `${loc} · parámetro ${String(q.in)}.${String(q.name)}`,
          required(q) ? "Se agregó un parámetro obligatorio." : "Se agregó un parámetro opcional.");
      }
    }

    const ab = this.body(this.a, a);
    const bb = this.body(this.b, b);
    const bl = `${loc} · solicitud`;
    if (!ab && bb) this.add(bb.required ? "breaking" : "info", "request", bl, bb.required ? "Se agregó un cuerpo de solicitud obligatorio." : "Se agregó un cuerpo de solicitud opcional.");
    else if (ab && !bb) this.add("warning", "request", bl, "Se eliminó el cuerpo de la solicitud.");
    else if (ab && bb) {
      if (ab.required !== bb.required) {
        this.add(bb.required ? "breaking" : "info", "request", bl,
          bb.required ? "El cuerpo de la solicitud ahora es obligatorio." : "El cuerpo de la solicitud ahora es opcional.");
      }
      this.compareContent(ab.content, bb.content, bl, "request");
    }

    const ar = obj(a.op.responses);
    const br = obj(b.op.responses);
    for (const code of Object.keys(ar)) {
      if (code.startsWith("x-")) continue;
      const rl = `${loc} · respuesta ${code}`;
      if (!has(br, code)) {
        this.add(/^2/.test(code) ? "breaking" : "warning", "response", rl, "Se eliminó el código de respuesta.");
        continue;
      }
      const x = objectRef(this.a, ar[code], rl);
      const y = objectRef(this.b, br[code], rl);
      this.compareContent(this.responseContent(this.a, a, x), this.responseContent(this.b, b, y), rl, "response");
      this.compareHeaders(x.headers, y.headers, rl);
    }
    for (const code of Object.keys(br)) {
      if (code.startsWith("x-") || has(ar, code)) continue;
      this.add(/^2/.test(code) ? "info" : "warning", "response", `${loc} · respuesta ${code}`, "Se agregó un código de respuesta.");
    }

    this.compareSecurity(a, b, loc);
    if (a.op.deprecated !== true && b.op.deprecated === true) this.add("info", "api", loc, "La operación quedó marcada como obsoleta.");
    else if (a.op.deprecated === true && b.op.deprecated !== true) this.add("info", "api", loc, "La operación ya no está marcada como obsoleta.");
    for (const key of ["summary", "description", "operationId"]) {
      if (!same(a.op[key], b.op[key])) {
        this.add(key === "operationId" ? "warning" : "info", "api", loc,
          key === "operationId" ? "Cambió operationId; los clientes generados podrían cambiar de nombre." : key === "summary" ? "Cambió el resumen de la operación." : "Cambió la descripción de la operación.");
      }
    }
  }

  private compareHeaders(av: unknown, bv: unknown, location: string) {
    const collect = (doc: Doc, v: unknown) => {
      const m = new Map<string, Obj>();
      for (const [k, h] of Object.entries(obj(v))) m.set(k.toLowerCase(), objectRef(doc, h, `${location} · encabezado ${k}`));
      return m;
    };
    const a = collect(this.a, av);
    const b = collect(this.b, bv);
    for (const [k, h] of a) {
      const loc = `${location} · encabezado ${k}`;
      const other = b.get(k);
      if (!other) {
        this.add("breaking", "response", loc, "Se eliminó un encabezado de la respuesta.");
        continue;
      }
      if ((h.required === true) !== (other.required === true)) {
        this.add(other.required === true ? "info" : "breaking", "response", loc,
          other.required === true ? "El encabezado ahora siempre está presente." : "El encabezado ahora es opcional.");
      }
      this.compareSchema(parameterSchema(this.a, h), parameterSchema(this.b, other), loc, "response");
    }
    for (const k of b.keys()) {
      if (!a.has(k)) this.add("info", "response", `${location} · encabezado ${k}`, "Se agregó un encabezado a la respuesta.");
    }
  }

  private compareSecurity(a: Operation, b: Operation, loc: string) {
    const normalize = (doc: Doc, o: Operation) => {
      const root = obj(doc.root);
      const security = arr(o.op.security ?? root.security);
      const definitions = doc.version === "2.0" ? obj(root.securityDefinitions) : obj(obj(root.components).securitySchemes);
      return security.map((requirement) => {
        const r = obj(requirement);
        return Object.keys(r).sort().map((name) => {
          const def = objectRef(doc, definitions[name], `seguridad ${name}`);
          const identity = {
            type: def.type,
            in: def.in,
            name: def.name,
            scheme: typeof def.scheme === "string" ? def.scheme.toLowerCase() : def.scheme,
            scopes: [...arr(r[name]).map(String)].sort(),
          };
          return { name, identity, key: canonical(identity) };
        });
      });
    };
    const x = normalize(this.a, a);
    const y = normalize(this.b, b);
    const key = (s: typeof x) => s.map((r) => r.map((p) => p.key).join("&")).sort();
    if (same(key(x), key(y))) return;
    const describe = (s: typeof x) => s.length ? s.map((r) => r.length ? r.map((p) => p.name).join(" + ") : "sin autenticación").join(" o ") : "sin autenticación";
    const anonymous = (s: typeof x) => s.length === 0 || s.some((r) => r.length === 0);
    const yKeys = new Set(y.map((r) => r.map((p) => p.key).join("&")));
    const retained = x.every((r) => yKeys.has(r.map((p) => p.key).join("&")));
    let severity: Severity = "warning";
    if (retained && (!anonymous(x) || anonymous(y))) severity = "info";
    if (anonymous(x) && !anonymous(y)) severity = "breaking";
    this.add(severity, "request", `${loc} · seguridad`, "Cambiaron los requisitos de autenticación.", describe(x), describe(y));
  }
}

interface Operation {
  path: string;
  method: string;
  label: string;
  item: Obj;
  op: Obj;
}
interface Body {
  required: boolean;
  content: Obj;
}

const parameterCache = new WeakMap<object, Obj>();
function parameterSchema(doc: Doc, p: Obj): unknown {
  if (doc.version !== "2.0") {
    if (p.schema !== undefined) return p.schema;
    if (isObj(p.content)) {
      const first = Object.values(p.content)[0];
      return obj(first).schema ?? true;
    }
    return true;
  }
  const cached = parameterCache.get(p);
  if (cached) return cached;
  const s = merge(p);
  for (const k of ["name", "in", "required", "description", "allowEmptyValue", "collectionFormat"]) delete s[k];
  parameterCache.set(p, s);
  return s;
}

// Revisa todas las referencias del contrato, incluidas las de componentes sin uso.
function validateReferences(doc: Doc) {
  const seen = new Set<object>();
  const walk = (v: unknown, mode: "normal" | "map" = "normal") => {
    if (typeof v !== "object" || v === null) return;
    if (mode === "normal" && seen.has(v)) return;
    if (mode === "normal") seen.add(v);
    if (Array.isArray(v)) {
      v.forEach((x) => walk(x));
      return;
    }
    const o = v as Obj;
    if (mode === "map") {
      Object.values(o).forEach((x) => walk(x));
      return;
    }
    if (has(o, "$ref")) deref(doc, o);
    for (const [k, child] of Object.entries(o)) {
      if (["example", "examples", "default", "enum", "const"].includes(k)) continue;
      if (["properties", "patternProperties", "$defs", "definitions", "schemas", "paths", "webhooks", "dependentSchemas"].includes(k) && isObj(child)) {
        walk(child, "map");
      } else {
        walk(child);
      }
    }
  };
  walk(doc.root);
}

export function compareDocuments(before: string, after: string, context: SchemaContext = "request"): DiffResult {
  const a = parseDocument(before, "Documento anterior");
  const b = parseDocument(after, "Documento nuevo");
  try {
    validateReferences(a);
    validateReferences(b);
    const differ = new Differ(a, b);
    differ.run(context);
    const order: Record<Severity, number> = { breaking: 0, warning: 1, info: 2 };
    const changes = [...differ.changes].sort((x, y) => order[x.severity] - order[y.severity]);
    return { changes, beforeKind: a.label, afterKind: b.label, createdAt: new Date().toISOString() };
  } catch (err) {
    if (err instanceof RangeError) throw new Error("Los documentos tienen demasiados niveles de anidamiento o referencias circulares.");
    throw err;
  }
}

export function limaDate(value: string): string {
  return new Date(value).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short", timeZone: "America/Lima" }) + " (hora de Lima)";
}

export function md(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/`/g, "\\`");
}

export function contractReport(result: DiffResult, filter: Severity | "all" = "all"): string {
  const changes = result.changes.filter((c) => filter === "all" || c.severity === filter);
  const count = (s: Severity) => result.changes.filter((c) => c.severity === s).length;
  const lines = [
    "# Comparación de contratos",
    "",
    `- Fecha: ${limaDate(result.createdAt)}`,
    `- Documento anterior: ${result.beforeKind}`,
    `- Documento nuevo: ${result.afterKind}`,
    `- Total: ${count("breaking")} ${count("breaking") === 1 ? "incompatible" : "incompatibles"}, ${count("warning")} ${count("warning") === 1 ? "advertencia" : "advertencias"}, ${count("info")} ${count("info") === 1 ? "compatible" : "compatibles"}`,
    `- Filtro del informe: ${filter === "all" ? "todas las severidades" : SEVERITY_LABELS[filter]}`,
    "",
  ];
  if (!changes.length) {
    lines.push(result.changes.length ? "No hay cambios con la severidad seleccionada." : "No se detectaron cambios entre los documentos.", "");
  } else {
    lines.push("| Severidad | Contexto | Ubicación | Cambio | Antes | Después |", "| --- | --- | --- | --- | --- | --- |");
    for (const c of changes) {
      lines.push(`| ${[SEVERITY_LABELS[c.severity], CONTEXT_LABELS[c.context], c.location, c.message, c.before ?? "—", c.after ?? "—"].map(md).join(" | ")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
