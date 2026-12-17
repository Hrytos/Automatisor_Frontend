-- Tell the person who requested a site when its report is ready.
-- Run in the Supabase SQL editor, or: npm run migrate:research-ready-notification
-- Needs: migrate_automatisor_notification.sql (create_notification, the inbox table)
--
-- How it works:
--   1. When someone clicks Request on a site, the app saves who it was in
--      automatisor_team_site.research_requested_by (the same person the
--      Slack request message names).
--   2. The research team sets report_ready = true on the site's row in
--      automatisor_site_research.
--   3. A trigger writes one inbox row (the bell) for the requester in each
--      team that requested that site, and marks it email_status = 'pending'.
--   4. The edge function send-notification-emails sends the pending emails
--      through AWS SES. Schedule it every minute:
--      Dashboard -> Edge Functions -> send-notification-emails -> Schedules,
--      calling it with Authorization: Bearer <service role key>.
--
-- Site reports only. Account reports send nothing.
-- Only the change false -> true sends. Saving a ready row again does not.
-- Setting it back to false and then true again sends again (a redo).
-- Requests made before this change have no saved requester, so they send
-- nothing. Notifications start with requests made from now on.

-- 1. Who clicked Request.
ALTER TABLE public.automatisor_team_site
  ADD COLUMN IF NOT EXISTS research_requested_by uuid
    REFERENCES public.automatisor_user (user_id) ON DELETE SET NULL;

COMMENT ON COLUMN public.automatisor_team_site.research_requested_by IS
  'The user who clicked Request on this site for this team. Gets the report-ready bell and email.';

-- 2. The done flag.
ALTER TABLE public.automatisor_site_research
  ADD COLUMN IF NOT EXISTS report_ready boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS report_ready_at timestamptz;

COMMENT ON COLUMN public.automatisor_site_research.report_ready IS
  'Set true when the site report is done. The change to true notifies the person who requested it.';

-- Email delivery state for inbox rows. NULL = no email for this row
-- (older kinds such as chat.shared send their own mail).
ALTER TABLE public.automatisor_notification
  ADD COLUMN IF NOT EXISTS email_status text,
  ADD COLUMN IF NOT EXISTS email_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_error text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'automatisor_notification_email_status_chk'
  ) THEN
    ALTER TABLE public.automatisor_notification
      ADD CONSTRAINT automatisor_notification_email_status_chk
      CHECK (email_status IS NULL OR email_status IN ('pending', 'sending', 'sent', 'failed', 'skipped'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS automatisor_notification_email_pending_idx
  ON public.automatisor_notification (created_at)
  WHERE email_status IN ('pending', 'sending');

-- Site reports that already exist count as ready. This runs before the
-- triggers exist, so it sends nothing.
UPDATE public.automatisor_site_research
SET report_ready = true, report_ready_at = coalesce(updated_at, now())
WHERE report_ready = false
  AND site_report IS NOT NULL
  AND site_report <> '{}'::jsonb
  AND site_report <> 'null'::jsonb;

-- Stamp the time when the flag turns on, and clear it when it turns off.
CREATE OR REPLACE FUNCTION public.stamp_report_ready_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.report_ready AND (TG_OP = 'INSERT' OR OLD.report_ready IS DISTINCT FROM true) THEN
    NEW.report_ready_at := now();
  ELSIF NOT NEW.report_ready THEN
    NEW.report_ready_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS automatisor_site_research_stamp_ready ON public.automatisor_site_research;
CREATE TRIGGER automatisor_site_research_stamp_ready
  BEFORE INSERT OR UPDATE OF report_ready ON public.automatisor_site_research
  FOR EACH ROW EXECUTE FUNCTION public.stamp_report_ready_at();

-- 3. Site report ready: tell the requester in each team that requested it.
CREATE OR REPLACE FUNCTION public.notify_site_report_ready()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company text;
  v_place text;
  v_id uuid;
  r record;
BEGIN
  IF NOT NEW.report_ready THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.report_ready IS NOT DISTINCT FROM true THEN
    RETURN NEW;
  END IF;

  SELECT
    coalesce(nullif(btrim(a.company_name), ''), nullif(btrim(s.company_name), ''), 'A facility'),
    coalesce(
      -- Message only: drop a trailing ", USA" and then the ZIP code.
      nullif(btrim(regexp_replace(
        regexp_replace(btrim(coalesce(s.full_address, '')), ',\s*(USA|US|United States( of America)?)\.?\s*$', '', 'i'),
        ',?\s+\d{5}(-\d{4})?\s*$', ''
      )), ''),
      nullif(btrim(concat_ws(', ', nullif(btrim(s.city), ''), nullif(btrim(s.state), ''))), '')
    )
  INTO v_company, v_place
  FROM public.account_sites AS s
  LEFT JOIN public.accounts AS a ON a.account_id = s.account_id
  WHERE s.site_id = NEW.site_id;

  v_company := coalesce(v_company, 'A facility');

  FOR r IN
    -- Every member of each team whose request has a saved requester.
    SELECT DISTINCT ts.team_id, m.user_id, (m.user_id = ts.research_requested_by) AS is_requester
    FROM public.automatisor_team_site AS ts
    JOIN public.automatisor_team_member AS m ON m.team_id = ts.team_id
    WHERE ts.site_id = NEW.site_id
      AND ts.research_requested_at IS NOT NULL
      AND ts.research_requested_by IS NOT NULL
      AND m.user_id IS NOT NULL
  LOOP
    BEGIN
      v_id := public.create_notification(
        r.user_id,
        r.team_id,
        NULL,
        'research.site_ready',
        left('Facility report ready to view: ' || v_company, 200),
        left(
          'The research report for ' || v_company
            || CASE WHEN v_place IS NULL THEN '' ELSE ', ' || v_place END
            || ' is ready to view!',
          1000
        ),
        '/facilities/' || NEW.site_id::text,
        jsonb_build_object('site_id', NEW.site_id, 'account_id', NEW.account_id, 'requester', r.is_requester)
      );
      IF r.is_requester THEN
        UPDATE public.automatisor_notification SET email_status = 'pending' WHERE notification_id = v_id;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- A failed notification must never block saving the report.
      RAISE WARNING 'notify_site_report_ready: % (team %, user %)', SQLERRM, r.team_id, r.user_id;
    END;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS automatisor_site_research_notify_ready ON public.automatisor_site_research;
CREATE TRIGGER automatisor_site_research_notify_ready
  AFTER INSERT OR UPDATE OF report_ready ON public.automatisor_site_research
  FOR EACH ROW EXECUTE FUNCTION public.notify_site_report_ready();

REVOKE ALL ON FUNCTION public.notify_site_report_ready() FROM PUBLIC, anon, authenticated;
