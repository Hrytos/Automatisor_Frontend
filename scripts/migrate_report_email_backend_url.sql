-- FastAPI go-live: point the report-ready email trigger at the Python backend.
-- Run in the Supabase SQL editor after migrate_report_email_instant.sql.
--
-- The URL now comes from the vault secret notify_api_url. Until that secret exists
-- the old edge function is called, so running this early changes nothing.
-- To switch, once the backend is live (PUBLIC_API_URL ends in /api/v1):
--   select vault.create_secret('https://<api host>/api/v1/notifications/send-emails',
--                              'notify_api_url', 'Backend route for report-ready emails');
-- To switch back: delete that secret (vault.secrets where name = 'notify_api_url').
-- The x-cron-secret header and check_notify_cron_secret stay the same.

CREATE OR REPLACE FUNCTION public.kick_notification_emails()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_secret text;
  v_url text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'notify_cron_secret'
  LIMIT 1;

  IF coalesce(v_secret, '') = '' THEN
    RAISE WARNING 'kick_notification_emails: vault secret notify_cron_secret is missing';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_url
  FROM vault.decrypted_secrets
  WHERE name = 'notify_api_url'
  LIMIT 1;

  PERFORM net.http_post(
    url := coalesce(nullif(v_url, ''), 'https://jzcgtkvelmcrgoyuurko.supabase.co/functions/v1/send-notification-emails'),
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 10000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'kick_notification_emails: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.kick_notification_emails() FROM PUBLIC, anon, authenticated;
