-- Super-admin org picker: find/create org by domain + find/create Default team (trial).
-- Run in Supabase SQL editor. Caller must be auth.uid() on the super-admin allowlist.

CREATE OR REPLACE FUNCTION public.normalize_company_domain(raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $normalize$
DECLARE
  v text;
BEGIN
  v := lower(btrim(coalesce(raw, '')));
  IF v = '' THEN
    RETURN '';
  END IF;
  v := regexp_replace(v, '^https?://', '');
  v := regexp_replace(v, '^www\.', '');
  v := split_part(v, '/', 1);
  v := split_part(v, '?', 1);
  v := split_part(v, '#', 1);
  v := regexp_replace(v, ':\d+$', '');
  v := regexp_replace(v, '\.$', '');
  RETURN btrim(v);
END;
$normalize$;

CREATE OR REPLACE FUNCTION public.is_super_admin_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_user_id IN (
    'dcc21c7d-904c-4785-8cee-df67e9c289d8'::uuid,
    '28228e5a-d897-4621-9dc7-68cba1dc685b'::uuid,
    'e42c0ffd-44a1-4404-a37e-2ecd340af7ae'::uuid
  );
$$;

-- App super-admin gate uses automatisor_user.user_id; edge/RPC JWT uses auth.uid() — allow either.
CREATE OR REPLACE FUNCTION public.is_super_admin_caller()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin_user(auth.uid())
    OR public.is_super_admin_user((
      SELECT u.user_id
      FROM public.automatisor_user AS u
      WHERE lower(u.email) = lower(btrim(auth.jwt() ->> 'email'))
      ORDER BY u.created_at ASC
      LIMIT 1
    ));
$$;

CREATE OR REPLACE FUNCTION public.super_admin_provision_org_team(
  p_company_domain text,
  p_company_name text DEFAULT NULL,
  p_team_name text DEFAULT 'Default'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_domain text;
  v_org public.automatisor_org;
  v_team public.automatisor_team;
  v_team_name text;
  v_org_created boolean := false;
  v_team_created boolean := false;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin_caller() THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  v_domain := public.normalize_company_domain(p_company_domain);
  IF v_domain IS NULL OR v_domain = '' THEN
    RAISE EXCEPTION 'Company domain is required';
  END IF;
  IF v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
    RAISE EXCEPTION 'Enter a valid website, for example acme.com.';
  END IF;

  v_team_name := NULLIF(btrim(coalesce(p_team_name, 'Default')), '');
  IF v_team_name IS NULL THEN
    v_team_name := 'Default';
  END IF;

  SELECT *
  INTO v_org
  FROM public.automatisor_org AS o
  WHERE lower(o.company_domain) = lower(v_domain)
  LIMIT 1;

  IF NOT FOUND THEN
    IF NULLIF(btrim(coalesce(p_company_name, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Organization name is required for a new company domain';
    END IF;

    INSERT INTO public.automatisor_org (company_name, company_domain)
    VALUES (btrim(p_company_name), v_domain)
    RETURNING * INTO v_org;

    v_org_created := true;
  END IF;

  SELECT *
  INTO v_team
  FROM public.automatisor_team AS t
  WHERE t.org_id = v_org.org_id
    AND t.name = v_team_name
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.automatisor_team (
      org_id,
      name,
      solution,
      note,
      note_comments,
      plan_id,
      plan_overrides,
      trial_ends_at,
      onboarding_complete
    ) VALUES (
      v_org.org_id,
      v_team_name,
      '{"solutions":[{"key":1,"description":"","goodFit":"","badFit":""}]}'::jsonb,
      '[]'::jsonb,
      '[]'::jsonb,
      'trial',
      '{}'::jsonb,
      now() + interval '14 days',
      false
    )
    RETURNING * INTO v_team;

    v_team_created := true;
  END IF;

  RETURN jsonb_build_object(
    'org_id', v_org.org_id,
    'company_name', v_org.company_name,
    'company_domain', v_org.company_domain,
    'team_id', v_team.team_id,
    'team_name', v_team.name,
    'org_created', v_org_created,
    'team_created', v_team_created
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.super_admin_provision_org_team(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.super_admin_provision_org_team(text, text, text) TO authenticated;
