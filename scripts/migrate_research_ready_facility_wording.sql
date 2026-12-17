-- Facility research ready: new wording, without the word "report" (2026-12-16).
-- Bell title and email subject: "Facility research ready: <company>"
-- Bell text and email body:     "The facility research for <company>, <street, city, state> is ready to view!"
-- Same people as before (migrate_report_ready_team_bell.sql): a bell for every member of
-- the requesting team, an email for the requester. Replaces only the two notification
-- functions. No tables, triggers or rows change; bells already sent keep their old text.
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Needs: migrate_report_ready_team_bell.sql and migrate_report_email_instant.sql.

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
        left('Facility research ready: ' || v_company, 200),
        left(
          'The facility research for ' || v_company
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
        left('Facility research ready: ' || v_company, 200),
        left(
          'The facility research for ' || v_company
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
