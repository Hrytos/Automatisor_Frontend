-- Rewrite ABM_poc_icp.matches JSON keys:
--   abm_account_id → account_id
--   facility_key   → site_id
-- Prefer: node scripts/migrate-icp-match-keys.mjs

UPDATE "ABM_poc_icp"
SET matches = COALESCE(
  (
    SELECT jsonb_agg(
      (elem - 'abm_account_id' - 'facility_key')
      || jsonb_strip_nulls(
        jsonb_build_object(
          'account_id', COALESCE(elem->>'account_id', elem->>'abm_account_id'),
          'site_id', COALESCE(elem->>'site_id', elem->>'facility_key')
        )
      )
    )
    FROM jsonb_array_elements(COALESCE(matches, '[]'::jsonb)) AS elem
  ),
  '[]'::jsonb
)
WHERE matches IS NOT NULL
  AND jsonb_typeof(matches) = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(matches) AS elem
    WHERE elem ? 'abm_account_id' OR elem ? 'facility_key'
  );
