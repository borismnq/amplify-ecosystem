CREATE SCHEMA IF NOT EXISTS learning;

CREATE TABLE IF NOT EXISTS learning.coach_sessions (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  job_id BIGINT REFERENCES career.jobs(id) ON DELETE SET NULL,
  job JSONB,
  category TEXT NOT NULL CHECK (category IN ('system', 'coding', 'ai', 'mixed')),
  gaps JSONB NOT NULL DEFAULT '[]',
  questions JSONB NOT NULL,
  current_index INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished')),
  report JSONB,
  note_id BIGINT REFERENCES brain.notes(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS learning_coach_sessions_updated_idx
  ON learning.coach_sessions (updated_at DESC);

CREATE TABLE IF NOT EXISTS learning.articles (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  url TEXT NOT NULL DEFAULT '',
  normalized_url TEXT,
  final_url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  topics JSONB NOT NULL DEFAULT '[]',
  mode TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('web', 'manual')),
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'archived')),
  index_status TEXT NOT NULL DEFAULT 'pending' CHECK (index_status IN ('pending', 'indexed', 'failed')),
  index_error TEXT NOT NULL DEFAULT '',
  index_payload JSONB,
  index_baseline BIGINT,
  note_id BIGINT REFERENCES brain.notes(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS learning_articles_url_idx
  ON learning.articles (normalized_url) WHERE normalized_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS learning_articles_created_idx
  ON learning.articles (created_at DESC);
CREATE INDEX IF NOT EXISTS learning_articles_hash_idx
  ON learning.articles (content_hash);

CREATE TABLE IF NOT EXISTS learning.daily_briefs (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day DATE NOT NULL,
  mode TEXT NOT NULL,
  content JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_daily_briefs_created_idx
  ON learning.daily_briefs (created_at DESC);
