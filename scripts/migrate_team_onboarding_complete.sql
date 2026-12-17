-- Team-level setup wizard completion (was automatisor_user.onboarding_complete).
-- Run in Supabase SQL editor after:
--   migrate_super_admin_provision_org_team.sql (is_super_admin_caller)
--   migrate_automatisor_notification.sql (current_automatisor_user_id)

ALTER TABLE public.automatisor_team
  ADD COLUMN IF NOT EXISTS onboarding_complete boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.automatisor_team.onboarding_complete IS
  'False until this team finishes the setup wizard (solution, ICP, discover).';

-- Existing workspaces: treat as already configured (no forced re-run).
UPDATE public.automatisor_team
SET onboarding_complete = true
WHERE onboarding_complete = false;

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

CREATE OR REPLACE FUNCTION public.complete_team_onboarding(p_team_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  IF p_team_id IS NULL THEN
    RAISE EXCEPTION 'team_id is required';
  END IF;

  IF NOT public.is_super_admin_caller()
    AND NOT EXISTS (
      SELECT 1
      FROM public.automatisor_team_member AS m
      WHERE m.team_id = p_team_id
        AND m.user_id IN (
          auth.uid(),
          COALESCE(public.current_automatisor_user_id(), auth.uid())
        )
    )
  THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  UPDATE public.automatisor_team
  SET onboarding_complete = true
  WHERE team_id = p_team_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_team_onboarding(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_team_onboarding(uuid) TO authenticated;

-- Signup Default team: onboarding required on the team row.
CREATE OR REPLACE FUNCTION public.claim_signup_team(p_user_id uuid, p_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing uuid;
  v_name text;
  v_team_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_org_id IS NULL THEN
    RAISE EXCEPTION 'user and org are required';
  END IF;

  PERFORM 1
  FROM public.automatisor_user
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT team_id
  INTO v_existing
  FROM public.automatisor_team_member
  WHERE user_id = p_user_id
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    SELECT name INTO v_name
    FROM public.automatisor_team
    WHERE team_id = v_existing;
    RETURN jsonb_build_object(
      'team_id', v_existing,
      'name', v_name,
      'created', false
    );
  END IF;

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
    p_org_id,
    'Default',
    '{"solutions":[{"key":1,"description":"","goodFit":"","badFit":""}]}'::jsonb,
    '[]'::jsonb,
    '[]'::jsonb,
    'trial',
    '{}'::jsonb,
    now() + interval '14 days',
    false
  )
  RETURNING team_id, name INTO v_team_id, v_name;

  INSERT INTO public.automatisor_team_member (team_id, user_id, org_id, role)
  VALUES (v_team_id, p_user_id, p_org_id, 'admin');

  RETURN jsonb_build_object(
    'team_id', v_team_id,
    'name', v_name,
    'created', true
  );
END;
$$;
