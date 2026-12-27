CREATE SCHEMA IF NOT EXISTS career;

CREATE TABLE IF NOT EXISTS career.master_cv (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS career.jobs (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'guardada'
    CHECK (status IN ('guardada', 'postulada', 'entrevista', 'oferta', 'descartada')),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS career.cv_versions (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  job_id BIGINT NOT NULL REFERENCES career.jobs(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  mode TEXT NOT NULL
);
