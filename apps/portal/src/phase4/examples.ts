import { stringify } from "yaml";

export type ExampleKind = "api" | "schema";

function api(breaking: boolean, changed: boolean) {
  const category: Record<string, unknown> = {
    type: "object",
    required: ["id", "nombre"],
    properties: {
      id: { type: "integer" },
      nombre: { type: "string" },
      estado: { type: "string", enum: breaking ? ["activa", "archivada"] : ["activa", "archivada", "borrador"] },
      subcategorias: { type: "array", items: { $ref: "#/components/schemas/Categoria" } },
    },
  };
  const props = category.properties as Record<string, unknown>;
  if (changed && !breaking) props.descripcion = { type: "string" };
  if (breaking) {
    delete props.nombre;
    category.required = ["id"];
    props.id = { type: "string" };
  }

  const requestProps: Record<string, unknown> = {
    nombre: { type: "string", minLength: 2 },
    etiquetas: { type: "array", items: { type: "string" } },
  };
  if (changed && !breaking) requestProps.color = { type: "string" };
  if (breaking) {
    requestProps.responsable = { type: "string", format: "email" };
    requestProps.etiquetas = { type: "array", items: { type: "integer" } };
  }

  const paths: Record<string, unknown> = {
    "/categorias": {
      get: {
        summary: "Listar categorías",
        parameters: [
          { name: "limite", in: "query", schema: { type: "integer", minimum: 1 } },
          ...(changed ? [{ name: breaking ? "region" : "buscar", in: "query", required: breaking, schema: { type: "string" } }] : []),
        ],
        responses: {
          "200": {
            description: "Lista de categorías",
            content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Categoria" } } } },
          },
        },
      },
      post: {
        summary: "Crear una categoría",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: breaking ? ["nombre", "responsable"] : ["nombre"], properties: requestProps },
            },
          },
        },
        responses: {
          "201": {
            description: "Categoría creada",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Categoria" } } },
          },
        },
      },
    },
  };
  if (!breaking) {
    paths["/categorias/{id}"] = {
      get: {
        summary: "Obtener una categoría",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "Categoría encontrada",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Categoria" } } },
          },
        },
      },
    };
  }
  if (changed) {
    paths["/salud"] = {
      get: {
        summary: "Comprobar el estado del servicio",
        responses: { "204": { description: "Servicio disponible" } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "API de categorías", version: changed ? "1.1.0" : "1.0.0" },
    paths,
    components: { schemas: { Categoria: category } },
  };
}

function jsonSchema(breaking: boolean, changed: boolean) {
  const properties: Record<string, unknown> = {
    pedido: { type: "string" },
    cliente: { type: "string" },
    entrega: { type: "string", enum: breaking ? ["estandar"] : changed ? ["estandar", "expreso", "recojo"] : ["estandar", "expreso"] },
    nota: { type: ["string", "null"] },
    productos: {
      type: "array",
      items: {
        type: "object",
        required: ["sku", "cantidad"],
        properties: {
          sku: { type: "string" },
          cantidad: { type: breaking ? "string" : "integer", minimum: 1 },
        },
      },
    },
  };
  if (changed && !breaking) properties.cupon = { type: "string" };
  if (breaking) {
    properties.direccion = { type: "string" };
    properties.nota = { type: "string" };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Pedido",
    type: "object",
    required: breaking ? ["pedido", "cliente", "productos", "direccion"] : ["pedido", "cliente", "productos"],
    properties,
  };
}

export function example(kind: ExampleKind, breaking: boolean): { before: string; after: string } {
  const make = kind === "api" ? api : jsonSchema;
  const before = make(false, false);
  const after = make(breaking, true);
  if (kind === "api") return { before: stringify(before), after: stringify(after) };
  return { before: JSON.stringify(before, null, 2), after: JSON.stringify(after, null, 2) };
}
