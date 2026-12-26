# Ecosistema Amplify Gen 3

Monorepo de las 25 apps del plan de Amplify Basic. Esta primera entrega cubre la fase 1 en local: hub, trazas, RAG Studio, panel del gateway y Second Brain.

## Qué hay

- `apps/portal`: interfaz de la fase 1.
- `services/go/llm-gateway`: caché, cuota por IP y trazas en `db1`.
- `services/py/rag-indexer`: indexación y búsqueda con pgvector.
- `db/db1` y `db/db2`: esquemas del backend público y del personal.

Sin una API key de Gemini o Groq, el gateway responde en modo local y no llama a un proveedor externo. Los embeddings actuales son locales, de 384 dimensiones.

## Correr en local

Hace falta Node 22, Go 1.22, Python 3.12 y PostgreSQL con la extensión `vector`.

```bash
# Bases: db1 y db2, usuario postgres, clave postgres, en 127.0.0.1
npm install
npm run dev
```

El portal queda en `http://127.0.0.1:4310`.

## Despliegue

Amplify y AWS todavía no están conectados. Cuando haya credenciales, las apps se compilarán en GitHub Actions y se subirán con `aws amplifygen3 deploy --prebuilt`.
