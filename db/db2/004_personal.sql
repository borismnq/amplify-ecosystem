CREATE SCHEMA IF NOT EXISTS finance;
CREATE SCHEMA IF NOT EXISTS sandbox;

CREATE TABLE IF NOT EXISTS finance.settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  exchange_rate NUMERIC(12, 6) NOT NULL DEFAULT 3.750000 CHECK (exchange_rate > 0),
  display_currency TEXT NOT NULL DEFAULT 'PEN' CHECK (display_currency IN ('PEN', 'USD')),
  monthly_budget NUMERIC(14, 2) CHECK (monthly_budget IS NULL OR monthly_budget > 0),
  budget_currency TEXT NOT NULL DEFAULT 'PEN' CHECK (budget_currency IN ('PEN', 'USD')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS finance.subscriptions (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('PEN', 'USD')),
  cycle TEXT NOT NULL CHECK (cycle IN ('weekly', 'monthly', 'yearly')),
  renewal_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled')),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS finance.expenses (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('PEN', 'USD')),
  spent_on DATE NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS finance_expenses_spent_on_idx ON finance.expenses (spent_on DESC);

CREATE TABLE IF NOT EXISTS sandbox.agents (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  name TEXT NOT NULL,
  definition JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready')),
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sandbox.runs (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  agent_id BIGINT NOT NULL REFERENCES sandbox.agents(id) ON DELETE CASCADE,
  agent_version INTEGER NOT NULL,
  input TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'partial')),
  definition JSONB NOT NULL,
  steps JSONB NOT NULL,
  output TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  feedback TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sandbox_runs_agent_idx ON sandbox.runs (agent_id, id DESC);
