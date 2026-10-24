-- One Default team per signup user, even when approval and the app provision at the same time.
-- Run in the Supabase SQL editor before deploying provision-signup-team.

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

  -- Serializes overlapping claims for this user. Released when the function commits.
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

REVOKE ALL ON FUNCTION public.claim_signup_team(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_signup_team(uuid, uuid) TO service_role;
