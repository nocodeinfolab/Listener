BEGIN;

CREATE TABLE signals (
  account_mention_id BIGINT PRIMARY KEY REFERENCES account_mentions(id) ON DELETE CASCADE,
  account_id         BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  intent             TEXT NOT NULL,
  author_type        TEXT NOT NULL CHECK (author_type IN ('individual','organisation','media','unknown')),
  priority           TEXT NOT NULL CHECK (priority IN ('high','medium','low')),
  reason             TEXT,
  location           TEXT,
  language           TEXT,
  model              TEXT NOT NULL,
  prompt_version     INT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (intent ~ '^[a-z]+( [a-z]+){0,3}$' AND char_length(intent) BETWEEN 3 AND 30)
);
CREATE INDEX signals_account_idx ON signals (account_id, priority, intent);
CREATE INDEX signals_recent_idx ON signals (account_id, created_at DESC);

CREATE TABLE signal_attempts (
  account_mention_id BIGINT PRIMARY KEY REFERENCES account_mentions(id) ON DELETE CASCADE,
  attempts           INT NOT NULL DEFAULT 1,
  last_error         TEXT,
  last_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;