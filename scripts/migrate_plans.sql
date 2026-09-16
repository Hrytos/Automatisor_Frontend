-- Plans catalog + team-level plan reference.
-- Entitlements shape: src/plans/catalog.json
-- Demo portfolio IDs (excluded from quotas): src/config/defaultApprovalPortfolio.json
-- Run in Supabase SQL editor after team/signup migrations.

CREATE TABLE IF NOT EXISTS public.plans (
  plan_id      text PRIMARY KEY,
  name         text NOT NULL,
  entitlements jsonb NOT NULL DEFAULT '{}'::jsonb,
  active       boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.plans IS
  'Product plan catalog. Teams reference plan_id; entitlements jsonb holds limits and feature flags.';

COMMENT ON COLUMN public.plans.entitlements IS
  'JSON: { limits, features (incl. people_departments, integrations), support }. See src/plans/catalog.json.';

INSERT INTO public.plans (plan_id, name, sort_order, entitlements)
VALUES
  (
    'trial',
    'Free Trial',
    1,
    '{
      "limits": {
        "user_accounts": 1,
        "user_facilities": 5,
        "solutions": 1
      },
      "features": {
        "account_sense": true,
        "facility_sense": true,
        "people_sense": true,
        "discover_geo": true,
        "qualify_icp": true,
        "prospect": true,
        "solution_portfolio": true,
        "people_departments": ["C-Suite"],
        "integrations": {
          "crm": false,
          "account_list_building": false,
          "email_automation": false,
          "linkedin_automation": false,
          "call_automation": false
        }
      },
      "support": "email_regular"
    }'::jsonb
  ),
  (
    'starter',
    'Starter',
    2,
    '{
      "limits": {
        "user_accounts": 10,
        "user_facilities": 100,
        "solutions": 3
      },
      "features": {
        "account_sense": true,
        "facility_sense": true,
        "people_sense": true,
        "discover_geo": true,
        "qualify_icp": true,
        "prospect": true,
        "solution_portfolio": true,
        "people_departments": "all",
        "integrations": {
          "crm": false,
          "account_list_building": true,
          "email_automation": true,
          "linkedin_automation": true,
          "call_automation": false
        }
      },
      "support": "priority"
    }'::jsonb
  )
ON CONFLICT (plan_id) DO UPDATE
SET
  name = EXCLUDED.name,
  sort_order = EXCLUDED.sort_order,
  entitlements = EXCLUDED.entitlements,
  active = true,
  updated_at = now();

-- Team-level plan assignment.
ALTER TABLE public.automatisor_team
  ADD COLUMN IF NOT EXISTS plan_id text,
  ADD COLUMN IF NOT EXISTS plan_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

COMMENT ON COLUMN public.automatisor_team.plan_id IS
  'FK to plans.plan_id. Default trial for new teams.';

COMMENT ON COLUMN public.automatisor_team.plan_overrides IS
  'Optional per-team entitlement overrides merged on top of plans.entitlements.';

COMMENT ON COLUMN public.automatisor_team.trial_ends_at IS
  'When set, trial expiry can block new usage after this timestamp.';

-- Prior draft stored seed IDs on the team row; demo IDs live in app config instead.
ALTER TABLE public.automatisor_team DROP COLUMN IF EXISTS seed_portfolio;

UPDATE public.automatisor_team
SET plan_id = 'trial'
WHERE plan_id IS NULL;

ALTER TABLE public.automatisor_team
  ALTER COLUMN plan_id SET DEFAULT 'trial';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'automatisor_team_plan_id_fkey'
  ) THEN
    ALTER TABLE public.automatisor_team
      ADD CONSTRAINT automatisor_team_plan_id_fkey
      FOREIGN KEY (plan_id) REFERENCES public.plans (plan_id);
  END IF;
END $$;

ALTER TABLE public.automatisor_team
  ALTER COLUMN plan_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS automatisor_team_plan_id_idx
  ON public.automatisor_team (plan_id);

ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS plans_select_authenticated ON public.plans;
CREATE POLICY plans_select_authenticated
  ON public.plans
  FOR SELECT
  TO authenticated
  USING (active = true);

GRANT SELECT ON public.plans TO authenticated;
