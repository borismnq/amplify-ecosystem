#!/usr/bin/env python3
"""Pruebas de la lógica del navegador de A13 y A14. No necesitan servicios."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PORTAL = ROOT / "apps" / "portal"

BUNDLE = r"""
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const [portal, temp] = process.argv.slice(2);
const require = createRequire(path.join(portal, 'package.json'));
const vite = await import(pathToFileURL(require.resolve('vite')).href);
const source = path.join(portal, 'src', 'phase4');
const entry = path.join(temp, 'entry.ts');
fs.writeFileSync(entry, ['contract', 'calculator', 'examples']
  .map(name => `export * as ${name} from ${JSON.stringify(path.join(source, name + '.ts'))};`).join('\n'));
await vite.build({
  root: portal,
  configFile: false,
  logLevel: 'error',
  build: {
    ssr: entry,
    target: 'es2023',
    outDir: temp,
    emptyOutDir: false,
    minify: false,
    rollupOptions: { output: { entryFileNames: 'bundle.cjs', format: 'cjs' } },
  },
  ssr: { noExternal: true },
});
"""

TESTS = r"""
const assert = require('node:assert/strict');
const { contract, calculator: calc, examples } = require(process.argv[2]);
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { console.error(`FALLÓ: ${name}`); throw err; }
}
const json = JSON.stringify;
function diff(a, b, context = 'request') {
  return contract.compareDocuments(
    typeof a === 'string' ? a : json(a),
    typeof b === 'string' ? b : json(b),
    context,
  ).changes;
}
function expect(changes, severity, pattern, context) {
  const found = changes.find(c => c.severity === severity &&
    pattern.test(c.message + ' ' + c.location) &&
    (context === undefined || c.context === context));
  assert.ok(found, `No se encontró ${severity} ${pattern} ${context || ''}\n${json(changes, null, 2)}`);
}
function noBreaking(changes) {
  assert.deepEqual(changes.filter(c => c.severity === 'breaking'), []);
}
function api(options = {}) {
  const doc = {
    openapi: '3.0.3',
    info: { title: 'Prueba', version: '1' },
    paths: {
      '/usuarios/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        post: {
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Usuario' } } } },
          responses: {
            '200': { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Usuario' } } } },
          },
        },
      },
    },
    components: {
      schemas: {
        Usuario: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'integer' },
            nombre: { type: 'string' },
            amigo: { $ref: '#/components/schemas/Usuario' },
          },
        },
      },
    },
  };
  return Object.assign(doc, options);
}
const clone = x => JSON.parse(json(x));

for (const kind of ['api', 'schema']) {
  test(`ejemplo compatible ${kind}`, () => {
    const e = examples.example(kind, false);
    const changes = diff(e.before, e.after);
    assert.ok(changes.length > 0);
    noBreaking(changes);
  });
  test(`ejemplo incompatible ${kind}`, () => {
    const e = examples.example(kind, true);
    assert.ok(diff(e.before, e.after).some(c => c.severity === 'breaking'));
  });
}

test('documentos idénticos y referencias recursivas', () => {
  assert.deepEqual(diff(api(), api()), []);
});

test('referencias renombradas equivalentes', () => {
  const a = api(), b = api();
  b.components.schemas.Persona = b.components.schemas.Usuario;
  delete b.components.schemas.Usuario;
  const text = json(b).replaceAll('#/components/schemas/Usuario', '#/components/schemas/Persona');
  const changes = diff(a, text);
  assert.ok(changes.every(c => c.severity === 'info'), json(changes));
});

test('propiedades según solicitud y respuesta', () => {
  const a = api(), b = api();
  delete b.components.schemas.Usuario.properties.nombre;
  let c = diff(a, b);
  expect(c, 'breaking', /Se eliminó una propiedad de la respuesta/, 'response');

  const d = api();
  d.components.schemas.Usuario.properties.correo = { type: 'string' };
  d.components.schemas.Usuario.required.push('correo');
  c = diff(a, d);
  expect(c, 'breaking', /propiedad obligatoria a la solicitud/, 'request');
  expect(c, 'info', /propiedad obligatoria a la respuesta/, 'response');

  const e = api();
  e.components.schemas.Usuario.required = [];
  c = diff(a, e);
  expect(c, 'info', /obligatoria a opcional/, 'request');
  expect(c, 'breaking', /obligatoria a opcional/, 'response');
});

test('cambio dentro de una referencia recursiva', () => {
  const a = api(), b = api();
  b.components.schemas.Usuario.properties.id = { type: 'string' };
  const c = diff(a, b);
  expect(c, 'breaking', /Cambió el tipo/, 'request');
  expect(c, 'breaking', /Cambió el tipo/, 'response');
});

test('endpoints y parámetros', () => {
  const a = api(), b = api();
  b.paths['/salud'] = { get: { responses: { '204': { description: 'OK' } } } };
  expect(diff(a, b), 'info', /Se agregó una operación/);
  expect(diff(b, a), 'breaking', /Se eliminó la operación/);

  const op = b.paths['/usuarios/{id}'].post;
  op.parameters = [
    { name: 'filtro', in: 'query', required: true, schema: { type: 'string' } },
    { name: 'pagina', in: 'query', schema: { type: 'integer' } },
  ];
  const c = diff(a, b);
  expect(c, 'breaking', /parámetro obligatorio.*query.filtro|query.filtro/);
  expect(c, 'info', /parámetro opcional/);

  const d = clone(b);
  d.paths['/usuarios/{id}'].post.parameters[1].required = true;
  expect(diff(b, d), 'breaking', /parámetro pasó de opcional a obligatorio/);
  expect(diff(b, a), 'warning', /Se eliminó un parámetro/);
});

test('parámetros de ruta renombrados', () => {
  const a = api();
  const b = JSON.parse(json(a).replaceAll('{id}', '{usuario}'));
  b.paths['/usuarios/{usuario}'].parameters[0].name = 'usuario';
  const c = diff(a, b);
  assert.equal(c.length, 1, json(c));
  expect(c, 'info', /renombraron/);
});

test('códigos de respuesta y tipos de contenido', () => {
  const a = api(), b = api();
  const r = b.paths['/usuarios/{id}'].post.responses;
  r['201'] = r['200'];
  delete r['200'];
  r['404'] = { description: 'No encontrado' };
  const c = diff(a, b);
  expect(c, 'breaking', /respuesta 200/);
  expect(c, 'info', /respuesta 201/);
  expect(c, 'warning', /respuesta 404/);

  const d = api();
  const content = d.paths['/usuarios/{id}'].post.responses['200'].content;
  content['application/xml'] = content['application/json'];
  delete content['application/json'];
  expect(diff(a, d), 'breaking', /Se eliminó el tipo de contenido/);
});

test('tipos, enums y null según el contexto', () => {
  const integer = { type: 'integer' }, number = { type: 'number' };
  expect(diff(integer, number, 'request'), 'info', /amplió el tipo/);
  expect(diff(integer, number, 'response'), 'breaking', /amplió el tipo/);
  expect(diff(number, integer, 'request'), 'breaking', /restringió el tipo/);
  expect(diff(number, integer, 'response'), 'info', /restringió el tipo/);

  const a = { type: 'string', enum: ['a', 'b'] };
  const b = { type: 'string', enum: ['a', 'c'] };
  expect(diff(a, b, 'request'), 'breaking', /eliminó 1 valor/);
  expect(diff(a, b, 'request'), 'info', /agregó 1 valor/);
  expect(diff(a, b, 'response'), 'info', /eliminó 1 valor/);
  expect(diff(a, b, 'response'), 'breaking', /agregó 1 valor/);

  const n = { type: ['string', 'null'] };
  expect(diff({ type: 'string' }, n, 'response'), 'breaking', /Ahora admite.*null/);
  expect(diff({ type: 'string' }, n, 'request'), 'info', /Ahora admite.*null/);
  expect(diff(n, { type: 'string' }, 'request'), 'breaking', /Ya no admite.*null/);
  assert.deepEqual(diff({ type: 'string', nullable: true }, n), []);
  assert.deepEqual(diff({ anyOf: [{ type: 'string' }, { type: 'null' }] }, n), []);
});

test('arreglos, restricciones y propiedades adicionales', () => {
  const a = { type: 'array', items: { type: 'string', minLength: 1 } };
  const b = { type: 'array', items: { type: 'string', minLength: 3 }, maxItems: 5 };
  const c = diff(a, b);
  expect(c, 'breaking', /longitud mínima.*\$\[\]|\$\[\]/);
  expect(c, 'breaking', /cantidad máxima/);
  expect(diff(
    { type: 'object', properties: {}, additionalProperties: true },
    { type: 'object', properties: {}, additionalProperties: false },
  ), 'breaking', /propiedades adicionales/);
  expect(diff(
    { type: 'array', prefixItems: [{ type: 'string' }] },
    { type: 'array', prefixItems: [{ type: 'number' }] },
  ), 'breaking', /\$\[0\]/);
});

test('allOf, alternativas y anclas', () => {
  const a = {
    $defs: { Base: { $anchor: 'base', type: 'object', properties: { id: { type: 'string' } } } },
    allOf: [{ $ref: '#base' }, { properties: { nombre: { type: 'string' } } }],
  };
  const b = { type: 'object', properties: { id: { type: 'string' }, nombre: { type: 'string' } } };
  assert.deepEqual(diff(a, b), []);

  const x = { anyOf: [{ type: 'string' }, { type: 'number' }] };
  const y = { anyOf: [{ type: 'number' }, { type: 'string' }] };
  assert.deepEqual(diff(x, y), []);
  expect(diff(x, { anyOf: [{ type: 'string' }] }), 'breaking', /eliminó una alternativa/);
});

test('referencias con caracteres escapados', () => {
  const a = { $defs: { 'a/b~c': { type: 'string' } }, $ref: '#/$defs/a~1b~0c' };
  const b = clone(a);
  b.$defs['a/b~c'].type = 'number';
  expect(diff(a, b), 'breaking', /tipo/);
});

test('composición recursiva con allOf', () => {
  const a = api();
  const s = a.components.schemas.Usuario;
  a.components.schemas.Usuario = {
    allOf: [
      { type: 'object', properties: { id: { type: 'integer' } } },
      { properties: { hijo: { $ref: '#/components/schemas/Usuario' }, nombre: s.properties.nombre } },
    ],
  };
  assert.deepEqual(diff(a, a), []);
  const b = clone(a);
  b.components.schemas.Usuario.allOf[1].properties.nombre.type = 'boolean';
  const c = diff(a, b);
  expect(c, 'breaking', /Cambió el tipo/);
  assert.ok(!c.some(x => x.message.includes('no usa ninguna operación')), json(c));
});

test('Swagger 2 y migración a OpenAPI 3', () => {
  const swagger = {
    swagger: '2.0',
    info: { title: 'Prueba', version: '1' },
    consumes: ['application/json'],
    produces: ['application/json'],
    paths: {
      '/usuarios/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, type: 'integer' }],
        post: {
          parameters: [{ name: 'body', in: 'body', required: true, schema: { $ref: '#/definitions/Usuario' } }],
          responses: { '200': { description: 'OK', schema: { $ref: '#/definitions/Usuario' } } },
        },
      },
    },
    definitions: { Usuario: api().components.schemas.Usuario },
  };
  swagger.definitions.Usuario = JSON.parse(json(swagger.definitions.Usuario).replaceAll('#/components/schemas/', '#/definitions/'));
  const migrated = diff(swagger, api());
  noBreaking(migrated);
  assert.ok(migrated.every(c => c.severity === 'info'), json(migrated));

  const changed = clone(swagger);
  changed.definitions.Usuario.properties.nombre.type = 'number';
  expect(diff(swagger, changed), 'breaking', /Cambió el tipo/);
});

test('seguridad y cuerpo de solicitud', () => {
  const a = api(), b = api();
  b.components.securitySchemes = { clave: { type: 'apiKey', in: 'header', name: 'X-API-Key' } };
  b.security = [{ clave: [] }];
  expect(diff(a, b), 'breaking', /autenticación/);
  delete b.paths['/usuarios/{id}'].post.requestBody;
  expect(diff(b, a), 'breaking', /cuerpo de solicitud obligatorio/);
});

test('errores de lectura y referencias', () => {
  for (const bad of ['', '{"type":', 'type: [', '- uno\n- dos', 'hola', 'type: string\ntype: number',
    'openapi: 4.0.0\npaths: {}', '---\ntype: string\n---\ntype: number',
    '{"$ref":"#/$defs/Falta"}', '{"$ref":"https://example.com/schema.json"}',
    '{"$defs":{"A":{"$ref":"#/$defs/A"}},"$ref":"#/$defs/A"}', '{"type":"desconocido"}']) {
    assert.throws(() => contract.compareDocuments(bad, '{"type":"string"}'), Error, bad);
  }
  assert.throws(() => diff(api(), { type: 'string' }), /tipos distintos/);
  assert.throws(() => diff('{"type":', '{}'), /Documento anterior/);
});

test('informe Markdown y filtros', () => {
  const e = examples.example('api', true);
  const r = contract.compareDocuments(e.before, e.after);
  const report = contract.contractReport(r, 'breaking');
  assert.match(report, /# Comparación de contratos/);
  assert.match(report, /hora de Lima/);
  assert.ok(!report.includes('| Compatible |'));
  const special = contract.compareDocuments('{"type":"object","properties":{"a|b":{"type":"string"}}}', '{"type":"object","properties":{}}', 'response');
  assert.ok(contract.contractReport(special).includes('a\\|b'));
});

function metric(c, key) {
  const m = c.metrics.find(x => x.key === key);
  assert.ok(m, key);
  return m;
}
function near(a, b) { assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`); }

test('cálculo inicial y cuotas del plan', () => {
  const s = calc.defaultScenario();
  const c = calc.calculate(s);
  near(metric(c, 'cpu').used, 3);
  near(metric(c, 'cpu').limit, 5);
  near(metric(c, 'memory').used, 10);
  near(metric(c, 'memory').limit, 400);
  near(metric(c, 'apps').limit, 25);
  near(metric(c, 'backends').limit, 2);
  near(c.backends[0].awakeHours, 65);
  near(c.backends[0].bcuHours, 32.5);
  near(metric(c, 'lambdaSeconds').used, 10000);
  near(c.infraCost, 0);
});

test('despliegue precompilado', () => {
  const s = calc.defaultScenario();
  s.prebuilt = true;
  const c = calc.calculate(s);
  near(c.buildCpu, 0);
  near(metric(c, 'cpu').used, 1);
  near(metric(c, 'memory').used, 2);
  near(c.savedBuildCpu, 2);
});

test('excesos, precios y advertencias', () => {
  const s = calc.defaultScenario();
  Object.assign(s.usage, {
    apps: '26', buildHours: '10', buildCpu: '1', buildMemory: '50',
    ssrHours: '0', cdnGB: '110', cdnRequests: '2000000',
    lambdaRequests: '2000000', lambdaDuration: '1000', lambdaMemory: '1024',
  });
  s.backends = [1, 2, 3].map(i => ({ ...calc.newBackend(i), activeHours: '200', sessions: '12', bcu: '0.1', inactiveDays: '7' }));
  s.branches = [{ id: '1', name: 'main', storage: '2' }];
  s.prices.cpu = '2';
  const c = calc.calculate(s);
  near(metric(c, 'cpu').cost, 10);
  near(metric(c, 'memory').excess, 100);
  near(metric(c, 'apps').cost, 1);
  near(metric(c, 'backends').cost, 5);
  near(c.backends[0].effectiveBcu, 0.5);
  near(c.backends[0].bcuHours, 100.5);
  near(metric(c, 'storage').excess, 2 * calc.GIB_TO_GB - 2);
  near(metric(c, 'lambdaRequests').cost, 0.2);
  near(metric(c, 'lambdaSeconds').excess, 1600000);
  assert.equal(c.backends[0].paused, true);
  assert.ok(c.warnings.some(w => /se pausa/.test(w.message)));
  near(c.totalCost, c.infraCost + c.llmCost);
});

test('límites exactos y umbral de advertencia', () => {
  const s = calc.defaultScenario();
  s.usage.apps = '20';
  assert.equal(metric(calc.calculate(s), 'apps').status, 'warning');
  s.usage.apps = '25';
  let m = metric(calc.calculate(s), 'apps');
  assert.equal(m.status, 'warning');
  near(m.cost, 0);
  s.usage.apps = '26';
  assert.equal(metric(calc.calculate(s), 'apps').status, 'exceeded');
  s.backends[0].activeHours = '200';
  s.backends[0].sessions = '0';
  near(calc.calculate(s).backends[0].bcuHours, 100);
});

test('LLM, caché y presupuesto', () => {
  const s = calc.defaultScenario();
  s.llm = [{ ...calc.newLlm(1), calls: '1000', input: '1000', output: '500', cache: '50',
    inputPrice: '2', cachedPrice: '0.5', outputPrice: '4' }];
  let c = calc.calculate(s);
  near(c.tokens, 750000);
  near(c.llmCost, 2);
  near(c.llmSavings, 2);
  s.llm[0].cacheMode = 'input';
  c = calc.calculate(s);
  near(c.tokens, 1500000);
  near(c.llmCost, 3.25);
  s.usage.tokenBudget = '100';
  s.usage.moneyBudget = '1';
  c = calc.calculate(s);
  assert.equal(metric(c, 'tokens').status, 'exceeded');
  assert.equal(metric(c, 'llmMoney').status, 'exceeded');
  s.llm = [];
  s.usage.tokenBudget = '0';
  c = calc.calculate(s);
  near(c.tokens, 0);
  assert.equal(metric(c, 'tokens').status, 'ok');
});

test('validación de la calculadora', () => {
  for (const value of ['', '-1', 'abc', 'Infinity', '1.5']) {
    const s = calc.defaultScenario();
    s.usage.apps = value;
    assert.throws(() => calc.calculate(s), /Aplicaciones/);
  }
  const s = calc.defaultScenario();
  s.llm[0].cache = '101';
  assert.throws(() => calc.calculate(s), /caché/);
});

test('importación del resumen de trazas', () => {
  const s = calc.defaultScenario();
  const rows = calc.importTraceSummary({ apps: [{ app: 'A04', calls: 10, cached: 4, tokens: 2000 }] }, s.llm);
  assert.equal(rows.length, 1);
  near(Number(rows[0].input), 200);
  near(Number(rows[0].cache), 40);
  assert.equal(rows[0].inputPrice, s.llm[0].inputPrice);
  assert.deepEqual(calc.importTraceSummary({ apps: [] }, s.llm), []);
  assert.throws(() => calc.importTraceSummary({}, []));
  assert.throws(() => calc.importTraceSummary({ apps: [{ app: 'A04', calls: -1 }] }, []));
});

test('guardar y cargar escenarios', () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  assert.deepEqual(calc.readScenarios(storage), []);
  const saved = [{ name: 'Producción', savedAt: new Date().toISOString(), scenario: calc.defaultScenario() }];
  calc.writeScenarios(storage, saved);
  assert.deepEqual(calc.readScenarios(storage), saved);
  data.set(calc.STORAGE_KEY, '{inválido');
  assert.throws(() => calc.readScenarios(storage), /No se pudieron leer/);
});

test('informe de la calculadora', () => {
  const s = calc.defaultScenario();
  const report = calc.calculatorReport(s, calc.calculate(s));
  assert.match(report, /hipotéticos/);
  assert.match(report, /Total mensual estimado/);
  assert.match(report, /Asistente de consultas/);
  assert.match(report, /hora de Lima/);
});

console.log(`${passed} pruebas correctas.`);
"""


def main():
    node = os.getenv("NODE", "node")
    with tempfile.TemporaryDirectory(prefix="phase4-tools-") as temp:
        temp_path = Path(temp)
        bundle_script = temp_path / "bundle.mjs"
        test_script = temp_path / "tests.cjs"
        bundle_script.write_text(BUNDLE, encoding="utf-8")
        test_script.write_text(TESTS, encoding="utf-8")
        subprocess.run([node, str(bundle_script), str(PORTAL), temp], check=True, cwd=ROOT)
        subprocess.run([node, str(test_script), str(temp_path / "bundle.cjs")], check=True, cwd=ROOT)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode or 1)
    except FileNotFoundError as exc:
        print(f"No se pudo ejecutar la prueba: {exc}. Instala las dependencias con npm install.", file=sys.stderr)
        sys.exit(1)
