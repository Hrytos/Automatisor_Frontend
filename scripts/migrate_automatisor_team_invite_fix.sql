-- Patch for team invite RPCs (digest on Supabase + invited_by fallback).
-- Safe to re-run after migrate_automatisor_team_invite.sql.

CREATE OR REPLACE FUNCTION public.team_invite_token_hash(p_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT encode(
    extensions.digest(convert_to(btrim(coalesce(p_token, '')), 'UTF8'), 'sha256'),
    'hex'
  );
$$;

CREATE OR REPLACE FUNCTION public.super_admin_upsert_team_invite(
  p_team_id uuid,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_team public.automatisor_team;
  v_inviter uuid;
  v_token text;
  v_hash text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin_caller() THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  IF v_email IS NULL OR v_email = '' OR position('@' in v_email) = 0 THEN
    RAISE EXCEPTION 'Valid email is required';
  END IF;
  IF p_team_id IS NULL THEN
    RAISE EXCEPTION 'Team is required';
  END IF;

  SELECT * INTO v_team
  FROM public.automatisor_team
  WHERE team_id = p_team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team not found';
  END IF;

  SELECT u.user_id INTO v_inviter
  FROM public.automatisor_user AS u
  WHERE lower(u.email) = lower(btrim(auth.jwt() ->> 'email'))
  ORDER BY u.created_at ASC
  LIMIT 1;

  IF v_inviter IS NULL THEN
    v_inviter := auth.uid();
  END IF;
  IF v_inviter IS NULL THEN
    RAISE EXCEPTION 'Super admin caller could not be identified';
  END IF;

  v_token := replace(
    gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text,
    '-',
    ''
  );
  v_hash := public.team_invite_token_hash(v_token);

  INSERT INTO public.automatisor_team_invite (email, team_id, token_hash, expires_at, invited_by)
  VALUES (v_email, p_team_id, v_hash, now() + interval '14 days', v_inviter)
  ON CONFLICT (email) DO UPDATE SET
    team_id = EXCLUDED.team_id,
    token_hash = EXCLUDED.token_hash,
    expires_at = EXCLUDED.expires_at,
    invited_by = EXCLUDED.invited_by;

  RETURN jsonb_build_object('token', v_token, 'email', v_email, 'team_id', p_team_id);
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_upsert_team_invite(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.super_admin_upsert_team_invite(uuid, text) TO authenticated;

-- Service role: join invited team when client lost token but signup email matches pending invite.
CREATE OR REPLACE FUNCTION public.fulfill_pending_team_invite_for_email(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_invite public.automatisor_team_invite;
  v_team public.automatisor_team;
  v_user public.automatisor_user;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_invite
  FROM public.automatisor_team_invite
  WHERE lower(email) = v_email
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_invite.expires_at <= now() THEN
    DELETE FROM public.automatisor_team_invite WHERE email = v_invite.email;
    RETURN NULL;
  END IF;

  SELECT * INTO v_team FROM public.automatisor_team WHERE team_id = v_invite.team_id;
  IF NOT FOUND OR v_team.org_id IS NULL THEN
    RAISE EXCEPTION 'Invited team is not available';
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complete signup before joining the team';
  END IF;

  UPDATE public.automatisor_user
  SET org_id = v_team.org_id, updated_at = now()
  WHERE user_id = v_user.user_id;

  DELETE FROM public.automatisor_team_member WHERE user_id = v_user.user_id;

  INSERT INTO public.automatisor_team_member (team_id, user_id, org_id, role)
  VALUES (v_invite.team_id, v_user.user_id, v_team.org_id, 'admin');

  DELETE FROM public.automatisor_team_invite WHERE email = v_invite.email;

  RETURN jsonb_build_object(
    'team_id', v_invite.team_id,
    'org_id', v_team.org_id,
    'user_id', v_user.user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_pending_team_invite_for_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fulfill_pending_team_invite_for_email(text) TO service_role;
