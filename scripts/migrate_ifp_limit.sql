-- Free Trial: 10 ideal facility profiles besides the ones saved in setup.
-- Merges one limit key. Does not replace the rest of entitlements
-- (user_accounts, user_facilities, solutions, and features stay as they are).
-- Starter is unchanged, so it stays unlimited.

UPDATE public.plans
SET
  entitlements = jsonb_set(
    entitlements,
    '{limits,user_ideal_facility_profiles}',
    '10'::jsonb,
    true
  ),
  updated_at = now()
WHERE plan_id = 'trial';

-- Starter stays unlimited. null is the explicit label so the key is not
-- mistaken for a missing cap or copied from the trial's 10.
UPDATE public.plans
SET
  entitlements = jsonb_set(
    entitlements,
    '{limits,user_ideal_facility_profiles}',
    'null'::jsonb,
    true
  ),
  updated_at = now()
WHERE plan_id = 'starter';

-- Mark the oldest 3 profiles on each team as setup defaults.
-- Rows that already have metadata.source are left alone.
-- Nothing is deleted.

WITH oldest AS (
  SELECT icp_id
  FROM (
    SELECT
      icp_id,
      row_number() OVER (
        PARTITION BY team_id
        ORDER BY created_at ASC, icp_id ASC
      ) AS rn
    FROM public."ABM_poc_icp"
  ) ranked
  WHERE rn <= 3
)
UPDATE public."ABM_poc_icp" AS icp
SET metadata = COALESCE(icp.metadata, '{}'::jsonb) || jsonb_build_object('source', 'onboarding')
FROM oldest
WHERE icp.icp_id = oldest.icp_id
  AND COALESCE(icp.metadata->>'source', '') = '';
