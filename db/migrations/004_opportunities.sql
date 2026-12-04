-- 004_opportunities.sql

-- Extend the existing opportunities table.
ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS account_mention_id bigint REFERENCES account_mentions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS priority_snapshot text,
  ADD COLUMN IF NOT EXISTS push_target_id   bigint,
  ADD COLUMN IF NOT EXISTS push_status      text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS external_system  text,
  ADD COLUMN IF NOT EXISTS external_deal_id text,
  ADD COLUMN IF NOT EXISTS external_contact_id text,
  ADD COLUMN IF NOT EXISTS pushed_at        timestamptz,
  ADD COLUMN IF NOT EXISTS last_push_error  text;

CREATE UNIQUE INDEX IF NOT EXISTS opportunities_mention_uniq
  ON opportunities (account_id, account_mention_id);

ALTER TABLE opportunities
  ADD CONSTRAINT opportunities_push_status_check
    CHECK (push_status IN ('pending','pushed','failed','skipped'));

-- One row per account: where to send events, and how.
CREATE TABLE IF NOT EXISTS crm_connections (
  id                    bigserial PRIMARY KEY,
  account_id            bigint NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  url                   text   NOT NULL,
  secret                text   NOT NULL,
  enabled               boolean NOT NULL DEFAULT true,
  auto_push_priorities  text[] NOT NULL DEFAULT '{}',
  weekly_cap            int    NOT NULL DEFAULT 100,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- Delivery log. One row per HTTP attempt.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              bigserial PRIMARY KEY,
  connection_id   bigint NOT NULL REFERENCES crm_connections(id) ON DELETE CASCADE,
  opportunity_id  bigint REFERENCES opportunities(id) ON DELETE SET NULL,
  event           text NOT NULL,
  event_id        text NOT NULL,
  url             text NOT NULL,
  status_code     int,
  response_body   text,
  succeeded       boolean NOT NULL DEFAULT false,
  attempted_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_conn_idx
  ON webhook_deliveries (connection_id, attempted_at DESC);