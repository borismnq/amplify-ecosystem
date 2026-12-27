CREATE SCHEMA IF NOT EXISTS health;

CREATE TABLE IF NOT EXISTS health.entries (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_at TIMESTAMPTZ NOT NULL,
  client_id UUID UNIQUE,
  systolic INTEGER CHECK (systolic BETWEEN 50 AND 300),
  diastolic INTEGER CHECK (diastolic BETWEEN 30 AND 200),
  pulse INTEGER CHECK (pulse BETWEEN 20 AND 250),
  weight NUMERIC(5,1) CHECK (weight BETWEEN 20 AND 400),
  ankle_minutes INTEGER CHECK (ankle_minutes BETWEEN 0 AND 600),
  ankle_exercise TEXT NOT NULL DEFAULT '',
  habits JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  CHECK (
    (systolic IS NULL AND diastolic IS NULL)
    OR (systolic IS NOT NULL AND diastolic IS NOT NULL AND systolic > diastolic)
  )
);
CREATE INDEX IF NOT EXISTS health_entries_recorded_idx
  ON health.entries (recorded_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS health.meal_plans (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  title TEXT NOT NULL,
  plan JSONB NOT NULL,
  shopping_checked JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS health_meal_plans_created_idx
  ON health.meal_plans (created_at DESC, id DESC);
