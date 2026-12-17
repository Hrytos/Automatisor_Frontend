-- HubSpot two-way company sync. Run once in the Supabase SQL editor. Safe to re-run.
--
-- Secrets to set on the edge functions:
--   HUBSPOT_CLIENT_ID, HUBSPOT_CLIENT_SECRET   from your HubSpot public app (Auth tab)
--   APP_URL                                    e.g. https://app.automatisor.com
--   HUBSPOT_CRON_SECRET                        optional; the service role also authorizes hubspot-sync-all
--
-- In the HubSpot developer app:
--   Redirect URL:  https://<project>.supabase.co/functions/v1/hubspot-oauth-callback
--   Scopes:        crm.objects.companies.read, crm.objects.companies.write
--   Webhooks:      target URL https://<project>.supabase.co/functions/v1/hubspot-webhook
--                  subscription: Company created
--
-- Schedule hubspot-sync-all every 10 minutes (Dashboard -> Edge Functions -> Schedules)
-- as the catch-up for missed webhooks and for accounts added in bulk.

CREATE TABLE IF NOT EXISTS public.hubspot_connection (
  team_id uuid PRIMARY KEY,
  hub_id text NOT NULL,
  hub_domain text,
  access_token text NOT NULL,
  refresh_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'valid',
  connected_by uuid NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz,
  last_sync_error text,
  CONSTRAINT hubspot_connection_status_check CHECK (status IN ('valid', 'expired', 'disconnected'))
);

CREATE INDEX IF NOT EXISTS hubspot_connection_hub_idx ON public.hubspot_connection (hub_id);

CREATE TABLE IF NOT EXISTS public.hubspot_oauth_state (
  state text PRIMARY KEY,
  user_id uuid NOT NULL,
  team_id uuid NOT NULL,
  return_url text,
  expires_at timestamptz NOT NULL
);

-- One row per team account that is linked to a HubSpot company.
-- research_pending is true for accounts that came in from HubSpot and have not
-- had account research started yet. The app starts it and then clears the flag.
CREATE TABLE IF NOT EXISTS public.hubspot_company_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  account_id uuid NOT NULL,
  hubspot_company_id text NOT NULL,
  origin text NOT NULL DEFAULT 'hubspot',
  research_pending boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hubspot_company_link_origin_check CHECK (origin IN ('hubspot', 'automatisor')),
  CONSTRAINT hubspot_company_link_account_unique UNIQUE (team_id, account_id),
  CONSTRAINT hubspot_company_link_company_unique UNIQUE (team_id, hubspot_company_id)
);

-- Tokens must never reach the browser. RLS on with no policies means only the
-- service role (edge functions) can read or write these tables.
ALTER TABLE public.hubspot_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hubspot_oauth_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hubspot_company_link ENABLE ROW LEVEL SECURITY;

-- Import mode: 'auto' imports every HubSpot company (and new ones as they appear);
-- 'manual' imports only the companies the user picks in the Sync dialog.
-- Default matches new OAuth connections: user chooses companies before anything is imported.
ALTER TABLE public.hubspot_connection
  ADD COLUMN IF NOT EXISTS import_mode text NOT NULL DEFAULT 'manual';

ALTER TABLE public.hubspot_connection
  ALTER COLUMN import_mode SET DEFAULT 'manual';

ALTER TABLE public.hubspot_connection
  DROP CONSTRAINT IF EXISTS hubspot_connection_import_mode_check;
ALTER TABLE public.hubspot_connection
  ADD CONSTRAINT hubspot_connection_import_mode_check CHECK (import_mode IN ('auto', 'manual'));
