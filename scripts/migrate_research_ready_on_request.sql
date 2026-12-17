-- Bell notification when someone requests a site whose report is already ready.
-- Run in the Supabase SQL editor, or: npm run migrate:research-ready-on-request
-- Needs: migrate_research_ready_notification.sql (report_ready, research_requested_by)
--
-- How it works:
--   When a team's request is saved on automatisor_team_site (the request time
--   and research_requested_by become set), and that site's
--   automatisor_site_research row already has report_ready = true, the
--   requester gets one bell item at once.
--   In-app only: email_status stays NULL, so send-notification-emails skips it.
--
-- Clicking Request again on the same team does not send again: the app keeps
-- the first request time, so this trigger does not fire.

CREATE OR REPLACE FUNCTION public.notify_site_report_already_ready()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company text;
  v_place text;
  v_id uuid;
  v_email boolean := false;
  r record;
BEGIN
  IF NEW.research_requested_at IS NULL OR NEW.research_requested_by IS NULL THEN
    RETURN NEW;
  END IF;
  -- Only a new request: the time or the requester was empty before.
  -- A later save of the same request does not send again.
  IF TG_OP = 'UPDATE'
     AND OLD.research_requested_at IS NOT NULL
     AND OLD.research_requested_by IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.automatisor_site_research AS sr
    WHERE sr.site_id = NEW.site_id
      AND sr.report_ready
  ) THEN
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
    SELECT DISTINCT m.user_id, (m.user_id = NEW.research_requested_by) AS is_requester
    FROM public.automatisor_team_member AS m
    WHERE m.team_id = NEW.team_id
      AND m.user_id IS NOT NULL
  LOOP
    BEGIN
      v_id := public.create_notification(
        r.user_id,
        NEW.team_id,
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
        jsonb_build_object(
          'site_id', NEW.site_id, 'account_id', NEW.account_id,
          'requester', r.is_requester, 'already_ready', true
        )
      );
      IF r.is_requester THEN
        UPDATE public.automatisor_notification SET email_status = 'pending' WHERE notification_id = v_id;
        v_email := true;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- A failed notification must never block saving the request.
      RAISE WARNING 'notify_site_report_already_ready: % (team %, user %)', SQLERRM, NEW.team_id, r.user_id;
    END;
  END LOOP;

  -- Send the requester's email now (sent after this save commits).
  IF v_email THEN
    PERFORM public.kick_notification_emails();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS automatisor_team_site_notify_already_ready ON public.automatisor_team_site;
CREATE TRIGGER automatisor_team_site_notify_already_ready
  AFTER INSERT OR UPDATE OF research_requested_at, research_requested_by ON public.automatisor_team_site
  FOR EACH ROW EXECUTE FUNCTION public.notify_site_report_already_ready();

REVOKE ALL ON FUNCTION public.notify_site_report_already_ready() FROM PUBLIC, anon, authenticated;
