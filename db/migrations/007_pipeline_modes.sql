-- 007_pipeline_modes.sql
-- Repurpose opportunities as a mode-aware pipeline.
-- Drops the fixed stage CHECK, renames stage to status, adds mode + metadata.

-- 1. Drop the old check.
ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_stage_check;

-- 2. Rename stage to status (idempotent: only if 'stage' still exists).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'opportunities' AND column_name = 'stage'
  ) THEN
    ALTER TABLE opportunities RENAME COLUMN stage TO status;
  END IF;
END $$;

-- 3. Add mode (which pipeline) and metadata (mode-specific extras).
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS mode text;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS metadata jsonb;

-- 4. Backfill existing rows as demand, then enforce NOT NULL + default.
UPDATE opportunities SET mode = 'demand' WHERE mode IS NULL;
ALTER TABLE opportunities ALTER COLUMN mode SET NOT NULL;
ALTER TABLE opportunities ALTER COLUMN mode SET DEFAULT 'demand';

-- 5. Index for the mode filter.
CREATE INDEX IF NOT EXISTS opportunities_account_mode_status_idx
  ON opportunities (account_id, mode, status);

-- 6. Rewrite the follow-up partial index to reference status instead of stage.
DROP INDEX IF EXISTS opportunities_followup_idx;
CREATE INDEX IF NOT EXISTS opportunities_followup_idx
  ON opportunities (account_id, follow_up_at)
  WHERE status NOT IN ('converted', 'lost', 'closed', 'ignored', 'archived');
