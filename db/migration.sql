BEGIN;

CREATE TABLE accounts (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  plan         TEXT NOT NULL DEFAULT 'trial',
  max_monitors INT  NOT NULL DEFAULT 3,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email));

CREATE TABLE monitors (
  id                       BIGSERIAL PRIMARY KEY,
  account_id               BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name                     TEXT NOT NULL,
  goal                     TEXT,
  geography                TEXT NOT NULL DEFAULT 'Nigeria',
  include_unknown_location BOOLEAN NOT NULL DEFAULT TRUE,
  sources                  TEXT[] NOT NULL DEFAULT ARRAY['x','facebook','tiktok','nairaland'],
  active                   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, account_id),
  CHECK (cardinality(sources) > 0),
  CHECK (sources <@ ARRAY['x','facebook','tiktok','nairaland'])
);
CREATE INDEX monitors_account_idx ON monitors (account_id);

CREATE TABLE monitor_terms (
  id         BIGSERIAL PRIMARY KEY,
  monitor_id BIGINT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('topic','context','exclude')),
  value      TEXT NOT NULL,
  normalized TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (monitor_id, kind, normalized),
  CHECK (normalized ~ '^[a-z0-9]+( [a-z0-9]+){0,2}$'),
  CHECK (char_length(normalized) BETWEEN 2 AND 30)
);
CREATE INDEX monitor_terms_normalized_idx ON monitor_terms (normalized);

CREATE TABLE account_mentions (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL,
  monitor_id   BIGINT NOT NULL,
  mention_id   BIGINT NOT NULL REFERENCES mentions(id) ON DELETE CASCADE,
  matched_term TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','reviewed','dismissed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (monitor_id, account_id) REFERENCES monitors(id, account_id) ON DELETE CASCADE,
  UNIQUE (account_id, mention_id)
);
CREATE INDEX account_mentions_feed_idx ON account_mentions (account_id, created_at DESC);

CREATE TABLE opportunities (
  id                 BIGSERIAL PRIMARY KEY,
  account_id         BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_mention_id BIGINT REFERENCES account_mentions(id) ON DELETE SET NULL,
  title              TEXT NOT NULL,
  stage              TEXT NOT NULL DEFAULT 'new'
                     CHECK (stage IN ('new','reviewing','contacted','qualified','won','lost')),
  owner_user_id      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  location           TEXT,
  budget_text        TEXT,
  next_action        TEXT,
  follow_up_at       TIMESTAMPTZ,
  notes              TEXT,
  created_by         BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX opportunities_board_idx ON opportunities (account_id, stage);
CREATE INDEX opportunities_followup_idx ON opportunities (account_id, follow_up_at)
  WHERE stage NOT IN ('won','lost');

-- Backfill: your existing keywords and mentions become the first account.
DO $$
DECLARE acc BIGINT; mon BIGINT;
BEGIN
  INSERT INTO accounts (name, plan, max_monitors)
  VALUES ('Solvlyt (internal)', 'internal', 50) RETURNING id INTO acc;

  INSERT INTO monitors (account_id, name, goal)
  VALUES (acc, 'Nigeria cancer care', 'Find Nigerian conversations about cancer care.')
  RETURNING id INTO mon;

  INSERT INTO monitor_terms (monitor_id, kind, value, normalized)
  SELECT mon, 'topic', btrim(term), lower(regexp_replace(btrim(term), '\s+', ' ', 'g'))
  FROM keywords
  WHERE active
    AND lower(regexp_replace(btrim(term), '\s+', ' ', 'g')) ~ '^[a-z0-9]+( [a-z0-9]+){0,2}$'
    AND char_length(lower(regexp_replace(btrim(term), '\s+', ' ', 'g'))) BETWEEN 2 AND 30
  ON CONFLICT DO NOTHING;

  INSERT INTO account_mentions (account_id, monitor_id, mention_id, matched_term)
  SELECT acc, mon, m.id, t.normalized
  FROM mentions m
  JOIN monitor_terms t
    ON t.monitor_id = mon AND t.kind = 'topic'
   AND lower(regexp_replace(btrim(m.keyword), '\s+', ' ', 'g')) = t.normalized
  WHERE m.status <> 'filtered'
  ON CONFLICT (account_id, mention_id) DO NOTHING;
END $$;

COMMIT;