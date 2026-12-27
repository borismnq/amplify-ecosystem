CREATE SCHEMA IF NOT EXISTS webhooks;

CREATE TABLE IF NOT EXISTS webhooks.inboxes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhooks.events (
  id BIGSERIAL PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES webhooks.inboxes(id) ON DELETE CASCADE,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  method TEXT NOT NULL,
  query TEXT NOT NULL DEFAULT '',
  headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  body BYTEA NOT NULL,
  signature_status TEXT NOT NULL CHECK (signature_status IN ('signed', 'invalid', 'unsigned')),
  signature TEXT NOT NULL DEFAULT '',
  replay_count INTEGER NOT NULL DEFAULT 0,
  last_replay_at TIMESTAMPTZ,
  last_replay_status INTEGER
);

CREATE INDEX IF NOT EXISTS webhooks_events_inbox_idx ON webhooks.events (inbox_id, id DESC);
CREATE INDEX IF NOT EXISTS webhooks_events_received_idx ON webhooks.events (received_at);

CREATE OR REPLACE FUNCTION webhooks.capture(p JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_id BIGINT;
BEGIN
  PERFORM 1 FROM webhooks.inboxes WHERE id = p->>'inbox' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'missing');
  END IF;

  DELETE FROM webhooks.events
  WHERE inbox_id = p->>'inbox' AND received_at < now() - interval '7 days';

  DELETE FROM webhooks.events
  WHERE inbox_id = p->>'inbox'
    AND id NOT IN (
      SELECT id FROM webhooks.events
      WHERE inbox_id = p->>'inbox'
      ORDER BY id DESC
      LIMIT 49
    );

  INSERT INTO webhooks.events (inbox_id, method, query, headers, body, signature_status, signature)
  VALUES (
    p->>'inbox', p->>'method', p->>'query', p->'headers',
    decode(p->>'body', 'base64'), p->>'status', p->>'signature'
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'status', p->>'status');
END;
$$;
