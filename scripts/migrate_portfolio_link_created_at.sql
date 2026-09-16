-- FIFO processing slots use link created_at on team portfolio join tables.
-- Safe to re-run.

ALTER TABLE public.automatisor_team_account
  ADD COLUMN IF NOT EXISTS created_at timestamptz;

ALTER TABLE public.automatisor_team_site
  ADD COLUMN IF NOT EXISTS created_at timestamptz;

UPDATE public.automatisor_team_account
SET created_at = COALESCE(created_at, now())
WHERE created_at IS NULL;

UPDATE public.automatisor_team_site
SET created_at = COALESCE(created_at, now())
WHERE created_at IS NULL;

ALTER TABLE public.automatisor_team_account
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL;

ALTER TABLE public.automatisor_team_site
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_team_account_team_created
  ON public.automatisor_team_account (team_id, created_at);

CREATE INDEX IF NOT EXISTS idx_team_site_team_created
  ON public.automatisor_team_site (team_id, created_at);
