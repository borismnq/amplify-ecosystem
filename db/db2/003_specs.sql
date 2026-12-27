CREATE SCHEMA IF NOT EXISTS product;

CREATE TABLE IF NOT EXISTS product.projects (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'borrador'
    CHECK (status IN ('borrador', 'en_revision', 'listo', 'en_desarrollo', 'completado', 'archivado')),
  source TEXT NOT NULL CHECK (source IN ('A10', 'markdown', 'manual')),
  source_id BIGINT,
  mode TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  content JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS product_projects_updated_idx ON product.projects (updated_at DESC);
