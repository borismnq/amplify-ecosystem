CREATE SCHEMA IF NOT EXISTS specs;

CREATE TABLE IF NOT EXISTS specs.sql_history (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('migration', 'analysis')),
  result JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS specs.voice_specs (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  result JSONB NOT NULL
);
