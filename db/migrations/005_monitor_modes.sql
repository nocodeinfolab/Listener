-- 005_monitor_modes.sql
-- Adds per-monitor modes and per-signal mode-specific output.
-- No behavior change on its own: existing monitors become 'demand',
-- which matches what the current prompt already does.

ALTER TABLE monitors
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'demand';

-- Idempotent constraint. Postgres has no ADD CONSTRAINT IF NOT EXISTS,
-- and migration 004 taught us to guard these.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'monitors_mode_check'
      AND conrelid = 'monitors'::regclass
  ) THEN
    ALTER TABLE monitors
      ADD CONSTRAINT monitors_mode_check
        CHECK (mode IN ('demand', 'research', 'policy'));
  END IF;
END $$;

-- Universal signal columns (intent, priority, reason, location, language)
-- stay as-is. metadata holds only mode-specific extras. Empty for demand.
ALTER TABLE signals
  ADD COLUMN IF NOT EXISTS metadata jsonb;
