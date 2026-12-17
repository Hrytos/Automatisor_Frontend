-- Send the report-ready email at once, with no schedule.
-- Run in the Supabase SQL editor, or: npm run migrate:report-email-instant
-- Needs: migrate_research_ready_notification.sql, the pg_net extension, and a
-- vault secret named notify_cron_secret (any long random string):
--   select vault.create_secret('<random>', 'notify_cron_secret', 'x-cron-secret for send-notification-emails');
--
-- How it works:
--   1. report_ready turns true -> notify_site_report_ready writes the bell row
--      with email_status = 'pending' (unchanged).
--   2. A second trigger on the same change calls the edge function
--      send-notification-emails through pg_net, with header x-cron-secret
--      read from the vault. pg_net sends it after the save commits, so the
--      function sees the new rows.
--   3. The function checks that header with check_notify_cron_secret (below),
--      so it needs no function secret of its own, then sends through SES.
-- A failed call leaves the email 'pending'; a later call sends it.

-- The edge function asks the database whether a header value is the vault secret.
CREATE OR REPLACE FUNCTION public.check_notify_cron_secret(p_secret text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(p_secret, '') <> ''
     AND EXISTS (
       SELECT 1
       FROM vault.decrypted_secrets
       WHERE name = 'notify_cron_secret'
         AND decrypted_secret = p_secret
     );
$$;

REVOKE ALL ON FUNCTION public.check_notify_cron_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_notify_cron_secret(text) TO service_role;

-- Ask the edge function to send pending emails now. Never blocks the save.
CREATE OR REPLACE FUNCTION public.kick_notification_emails()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'notify_cron_secret'
  LIMIT 1;

  IF coalesce(v_secret, '') = '' THEN
    RAISE WARNING 'kick_notification_emails: vault secret notify_cron_secret is missing';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := 'https://jzcgtkvelmcrgoyuurko.supabase.co/functions/v1/send-notification-emails',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 10000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'kick_notification_emails: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.kick_notification_emails() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.kick_emails_on_site_report_ready()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.report_ready AND (TG_OP = 'INSERT' OR OLD.report_ready IS DISTINCT FROM true) THEN
    PERFORM public.kick_notification_emails();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.kick_emails_on_site_report_ready() FROM PUBLIC, anon, authenticated;

-- Named so it runs after automatisor_site_research_notify_ready (triggers run in name order).
DROP TRIGGER IF EXISTS automatisor_site_research_send_emails ON public.automatisor_site_research;
CREATE TRIGGER automatisor_site_research_send_emails
  AFTER INSERT OR UPDATE OF report_ready ON public.automatisor_site_research
  FOR EACH ROW EXECUTE FUNCTION public.kick_emails_on_site_report_ready();
