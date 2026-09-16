-- Backfill trial_ends_at for trial teams created before signup started setting it.
-- Gives each team 14 days from when this script runs. Safe to re-run (skips rows that already have a date).

UPDATE public.automatisor_team
SET trial_ends_at = now() + interval '14 days'
WHERE plan_id = 'trial'
  AND trial_ends_at IS NULL;
