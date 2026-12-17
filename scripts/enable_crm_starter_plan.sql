-- Turn on CRM (HubSpot) for the Starter plan. Run once in the Supabase SQL editor. Safe to re-run.
-- Plans are read from the plans table, so src/plans/catalog.json alone does not change anything live.
UPDATE public.plans
SET entitlements = jsonb_set(entitlements, '{features,integrations,crm}', 'true'::jsonb, true)
WHERE plan_id = 'starter';

-- To give CRM to one team that is not on Starter (testing), set a plan override instead:
-- UPDATE public.automatisor_team
-- SET plan_overrides = coalesce(plan_overrides, '{}'::jsonb)
--   || '{"features":{"integrations":{"crm":true}}}'::jsonb
-- WHERE team_id = '<team id>';
