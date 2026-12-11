BEGIN;
CREATE TABLE updates_subscribers (
  email text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('pending', 'active', 'unsubscribed', 'bounced', 'complained')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  last_event_at timestamptz
);
CREATE TABLE updates_tokens (
  token_hash text PRIMARY KEY,
  email text NOT NULL REFERENCES updates_subscribers(email),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX updates_tokens_email ON updates_tokens(email);
CREATE TABLE updates_webhook_receipts (
  event_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE updates_rate_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 1
);
COMMIT;
