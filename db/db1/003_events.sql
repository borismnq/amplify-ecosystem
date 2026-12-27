CREATE SCHEMA IF NOT EXISTS events;

CREATE TABLE IF NOT EXISTS events.items (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL,
  data JSONB NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  delete_token_hash TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS events_items_source_idx ON events.items (source_key);
CREATE INDEX IF NOT EXISTS events_items_starts_idx ON events.items (starts_at);

CREATE TABLE IF NOT EXISTS events.collection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  collected_at TIMESTAMPTZ NOT NULL,
  sources JSONB NOT NULL
);
