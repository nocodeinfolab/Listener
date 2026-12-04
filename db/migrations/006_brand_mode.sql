-- 006_brand_mode.sql
-- Adds 'brand' to the allowed modes on monitors.

ALTER TABLE monitors DROP CONSTRAINT IF EXISTS monitors_mode_check;

ALTER TABLE monitors
  ADD CONSTRAINT monitors_mode_check
    CHECK (mode IN ('demand', 'research', 'policy', 'brand'));
