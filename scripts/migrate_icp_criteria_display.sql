-- UI card JSON for IFP criteria (display-only; scoring uses criteria text).
-- Backfill from metadata.criteria_display, then remove the legacy metadata key.

ALTER TABLE public."ABM_poc_icp"
  ADD COLUMN IF NOT EXISTS criteria_display jsonb;

COMMENT ON COLUMN public."ABM_poc_icp".criteria_display IS
  'Display-only criteria cards for the product UI. Authoritative rubric remains in criteria.';

UPDATE public."ABM_poc_icp"
SET criteria_display = metadata->'criteria_display'
WHERE criteria_display IS NULL
  AND metadata IS NOT NULL
  AND jsonb_typeof(metadata->'criteria_display') = 'object';

UPDATE public."ABM_poc_icp"
SET metadata = metadata - 'criteria_display'
WHERE metadata IS NOT NULL
  AND metadata ? 'criteria_display';