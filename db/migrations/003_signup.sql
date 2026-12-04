-- Signup flow. Adds a nullable email_verified_at column on users.
-- Email verification is NOT enforced yet; the column exists so we don't have
-- to migrate later if we turn it on. Do not backfill; leave existing rows NULL.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
