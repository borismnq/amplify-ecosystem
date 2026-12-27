// Genera el catálogo que expone mcp-gateway a partir del catálogo del portal.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "apps/portal/src/catalog.ts"), "utf8");
const apps = source.split("\n").filter((l) => l.includes('{ id: "A')).map((line) => {
  const obj = {};
  for (const m of line.matchAll(/(\w+):\s*("(?:[^"\\]|\\.)*")/g)) obj[m[1]] = JSON.parse(m[2]);
  return obj;
});
if (apps.length !== 25) throw new Error(`Se esperaban 25 apps y se encontraron ${apps.length}`);
const target = path.join(root, "services/go/mcp-gateway/catalog.json");
const output = JSON.stringify(apps, null, 2) + "\n";
if (process.argv.includes("--check")) {
  if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== output) {
    console.error("El catálogo de mcp-gateway está desactualizado. Ejecuta node scripts/sync-catalog.mjs");
    process.exit(1);
  }
} else {
  fs.writeFileSync(target, output);
}
