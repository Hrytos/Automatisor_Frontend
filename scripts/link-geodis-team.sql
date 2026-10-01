-- Link existing GEODIS account and sites onto one team.
-- Inserts only missing rows. Does not delete or change other teams.
-- Run in the Supabase SQL editor.

DO $$
DECLARE
  v_team uuid := '4fe204a3-1da9-429d-8f5e-9e24dad7b8f4';
  v_account uuid := 'd9b26f7b-58b6-4c9a-a979-c01e5e20badc';
  v_sites uuid[] := ARRAY[
    'bda6f967-31c7-4b2f-8320-dbea3f5d7756',
    '943dd6ee-e94d-47da-bbd6-4900fc6bed2b',
    '44d0b510-68b1-43a2-94d7-7cf60ba4df0e',
    '4a902700-8eb6-4037-b801-2b3c28042f91',
    'b7901e6f-2fbd-4ee2-94b8-cf00546cea2a'
  ]::uuid[];
  v_missing text;
  v_account_research uuid;
  v_site uuid;
  v_site_research uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automatisor_team WHERE team_id = v_team) THEN
    RAISE EXCEPTION 'Team % not found', v_team;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.accounts
    WHERE account_id = v_account
      AND company_name ILIKE '%geodis%'
  ) THEN
    RAISE EXCEPTION 'Account % is not GEODIS', v_account;
  END IF;

  SELECT string_agg(s.site_id::text, ', ')
  INTO v_missing
  FROM unnest(v_sites) AS s(site_id)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.account_sites a
    WHERE a.account_id = v_account
      AND a.site_id = s.site_id
  );

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Sites not on GEODIS: %', v_missing;
  END IF;

  INSERT INTO public.automatisor_team_account (team_id, account_id)
  SELECT v_team, v_account
  WHERE NOT EXISTS (
    SELECT 1 FROM public.automatisor_team_account
    WHERE team_id = v_team AND account_id = v_account
  );

  INSERT INTO public.automatisor_team_contact (
    team_id, account_id, contact_id, department, seniority, metadata
  )
  SELECT
    v_team,
    v_account,
    c.id,
    COALESCE(NULLIF(btrim(c.department), ''), NULLIF(btrim(c.metadata->>'department'), ''), 'Others'),
    COALESCE(NULLIF(btrim(c.seniority), ''), NULLIF(btrim(c.metadata->>'seniority'), ''), 'Execution'),
    '{"isTarget":false,"cohorts":0}'::jsonb
  FROM public.contacts c
  WHERE c.account_id = v_account
    AND NOT EXISTS (
      SELECT 1 FROM public.automatisor_team_contact tc
      WHERE tc.team_id = v_team AND tc.contact_id = c.id
    );

  INSERT INTO public.automatisor_account_research (account_id)
  SELECT v_account
  WHERE NOT EXISTS (
    SELECT 1 FROM public.automatisor_account_research WHERE account_id = v_account
  );

  SELECT id INTO v_account_research
  FROM public.automatisor_account_research
  WHERE account_id = v_account
  LIMIT 1;

  INSERT INTO public.automatisor_team_account_data (
    team_id, account_id, account_research_id, account_level_signals, account_level_insights
  )
  SELECT v_team, v_account, v_account_research, '{}'::jsonb, '{}'::jsonb
  WHERE NOT EXISTS (
    SELECT 1 FROM public.automatisor_team_account_data
    WHERE team_id = v_team AND account_id = v_account
  );

  FOREACH v_site IN ARRAY v_sites LOOP
    INSERT INTO public.automatisor_team_site (team_id, account_id, site_id)
    SELECT v_team, v_account, v_site
    WHERE NOT EXISTS (
      SELECT 1 FROM public.automatisor_team_site
      WHERE team_id = v_team AND site_id = v_site
    );

    INSERT INTO public.automatisor_site_research (site_id, account_id)
    SELECT v_site, v_account
    WHERE NOT EXISTS (
      SELECT 1 FROM public.automatisor_site_research WHERE site_id = v_site
    );

    SELECT id INTO v_site_research
    FROM public.automatisor_site_research
    WHERE site_id = v_site
    LIMIT 1;

    INSERT INTO public.automatisor_team_site_data (
      team_id,
      site_id,
      account_id,
      site_research_id,
      facility_level_signals,
      facility_level_insights,
      solution_fit
    )
    SELECT v_team, v_site, v_account, v_site_research, '{}'::jsonb, '{}'::jsonb, NULL
    WHERE NOT EXISTS (
      SELECT 1 FROM public.automatisor_team_site_data
      WHERE team_id = v_team AND site_id = v_site
    );
  END LOOP;
END $$;
