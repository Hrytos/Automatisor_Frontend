-- Per-user onboarding wizard completion (first-login setup after password + policies).
-- Existing users default true so they are not forced through the wizard on deploy.

ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS onboarding_complete boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.automatisor_user.onboarding_complete IS
  'False until the user finishes the first-login setup wizard (vendor research → ICP → Discover).';

-- New signups should set onboarding_complete = false on insert (see src/api/signup.js).
-- After deploy, also run scripts/migrate_onboarding_signup_fix.sql (RPC + default false).
