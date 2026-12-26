CREATE EXTENSION IF NOT EXISTS vector;

CREATE SCHEMA IF NOT EXISTS traces;
CREATE SCHEMA IF NOT EXISTS rag;

CREATE TABLE IF NOT EXISTS traces.calls (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  app_id TEXT NOT NULL,
  model TEXT NOT NULL,
  cached BOOLEAN NOT NULL DEFAULT false,
  latency_ms INTEGER NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  prompt_preview TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS traces_calls_created_idx ON traces.calls (created_at DESC);

CREATE TABLE IF NOT EXISTS rag.documents (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rag.chunks (
  id BIGSERIAL PRIMARY KEY,
  document_id BIGINT NOT NULL REFERENCES rag.documents(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  content TEXT NOT NULL,
  embedding vector(384) NOT NULL
);

CREATE INDEX IF NOT EXISTS rag_chunks_embedding_idx
  ON rag.chunks USING hnsw (embedding vector_cosine_ops);
