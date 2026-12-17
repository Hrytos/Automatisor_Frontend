-- Add account: the date of the account's last site search (start-company-discovery).
-- The app runs the site search again when this is empty or older than 90 days
-- (VITE_SITE_DISCOVERY_MAX_AGE_DAYS), or when the account has no sites.
-- Before this, the app used accounts.updated_at, which other updates also change.
-- Left empty for existing accounts: their next Add account runs the site search once.
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS sites_searched_at timestamptz;

COMMENT ON COLUMN public.accounts.sites_searched_at IS
  'When the site search (start-company-discovery) last ran for this account. Set by the app after each search.';

NOTIFY pgrst, 'reload schema';
