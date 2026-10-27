-- Super-admin team invites (pending until redeem on provision-signup-team).
-- Requires is_super_admin_caller() from migrate_super_admin_provision_org_team.sql.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.automatisor_team_invite (
  email text NOT NULL PRIMARY KEY,
  team_id uuid NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  invited_by uuid NOT NULL
);

CREATE INDEX IF NOT EXISTS automatisor_team_invite_token_hash_idx
  ON public.automatisor_team_invite (token_hash);

ALTER TABLE public.automatisor_team_invite ENABLE ROW LEVEL SECURITY;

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

CREATE OR REPLACE FUNCTION public.preview_team_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite public.automatisor_team_invite;
  v_team public.automatisor_team;
  v_org public.automatisor_org;
BEGIN
  IF btrim(coalesce(p_token, '')) = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_invite
  FROM public.automatisor_team_invite
  WHERE token_hash = public.team_invite_token_hash(p_token);

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_team FROM public.automatisor_team WHERE team_id = v_invite.team_id;
  SELECT * INTO v_org FROM public.automatisor_org WHERE org_id = v_team.org_id;

  RETURN jsonb_build_object(
    'email', v_invite.email,
    'team_name', coalesce(v_team.name, ''),
    'org_name', coalesce(v_org.company_name, ''),
    'expired', v_invite.expires_at <= now()
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.preview_team_invite(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.redeem_team_invite(p_token text, p_email text)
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
  IF btrim(coalesce(p_token, '')) = '' THEN
    RAISE EXCEPTION 'Invite token is required';
  END IF;
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Email is required';
  END IF;

  SELECT * INTO v_invite
  FROM public.automatisor_team_invite
  WHERE token_hash = public.team_invite_token_hash(p_token)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or expired invite';
  END IF;
  IF v_invite.expires_at <= now() THEN
    DELETE FROM public.automatisor_team_invite WHERE email = v_invite.email;
    RAISE EXCEPTION 'Invite expired';
  END IF;
  IF lower(v_invite.email) <> v_email THEN
    RAISE EXCEPTION 'Invite email does not match this account';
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
  SET
    org_id = v_team.org_id,
    updated_at = now()
  WHERE user_id = v_user.user_id;

  DELETE FROM public.automatisor_team_member
  WHERE user_id = v_user.user_id;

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

REVOKE ALL ON FUNCTION public.redeem_team_invite(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_team_invite(text, text) TO service_role;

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

DROP FUNCTION IF EXISTS public.submit_signup_request(text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.submit_signup_request(
  p_email text,
  p_first_name text,
  p_last_name text,
  p_company_name text,
  p_company_domain text,
  p_invite_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_domain text := lower(btrim(p_company_domain));
  v_first text := btrim(p_first_name);
  v_last text := btrim(p_last_name);
  v_org public.automatisor_org;
  v_user public.automatisor_user;
  v_joined boolean := false;
  v_invite public.automatisor_team_invite;
  v_team public.automatisor_team;
  v_token text := nullif(btrim(coalesce(p_invite_token, '')), '');
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Email is required';
  END IF;
  IF v_domain IS NULL OR v_domain = '' THEN
    RAISE EXCEPTION 'Company domain is required';
  END IF;

  IF v_token IS NOT NULL THEN
    SELECT * INTO v_invite
    FROM public.automatisor_team_invite
    WHERE token_hash = public.team_invite_token_hash(v_token);

    IF NOT FOUND OR v_invite.expires_at <= now() THEN
      RAISE EXCEPTION 'Invalid or expired invite';
    END IF;
    IF lower(v_invite.email) <> v_email THEN
      RAISE EXCEPTION 'Signup email must match the invite';
    END IF;

    SELECT * INTO v_team FROM public.automatisor_team WHERE team_id = v_invite.team_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invited team not found';
    END IF;

    SELECT * INTO v_org FROM public.automatisor_org WHERE org_id = v_team.org_id;

    SELECT * INTO v_user
    FROM public.automatisor_user
    WHERE lower(email) = v_email
    ORDER BY created_at ASC
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.automatisor_user
      SET
        org_id = v_org.org_id,
        first_name = coalesce(nullif(v_first, ''), first_name),
        last_name = coalesce(nullif(v_last, ''), last_name),
        full_name = coalesce(
          nullif(btrim(concat_ws(' ', v_first, v_last)), ''),
          full_name
        ),
        updated_at = now()
      WHERE user_id = v_user.user_id
      RETURNING * INTO v_user;

      RETURN jsonb_build_object(
        'user_id', v_user.user_id,
        'joined_existing_org', true,
        'team_invite', true
      );
    END IF;

    INSERT INTO public.automatisor_user (
      org_id,
      email,
      first_name,
      last_name,
      full_name,
      user_verified,
      access_enabled,
      email_verified
    )
    VALUES (
      v_org.org_id,
      v_email,
      v_first,
      v_last,
      NULLIF(btrim(concat_ws(' ', v_first, v_last)), ''),
      false,
      false,
      false
    )
    RETURNING * INTO v_user;

    RETURN jsonb_build_object(
      'user_id', v_user.user_id,
      'joined_existing_org', true,
      'team_invite', true
    );
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'user_id', v_user.user_id,
      'joined_existing_org', true
    );
  END IF;

  SELECT * INTO v_org
  FROM public.automatisor_org
  WHERE lower(company_domain) = v_domain
  LIMIT 1;

  IF FOUND THEN
    v_joined := true;
  ELSE
    INSERT INTO public.automatisor_org (company_name, company_domain)
    VALUES (NULLIF(btrim(p_company_name), ''), v_domain)
    RETURNING * INTO v_org;
  END IF;

  INSERT INTO public.automatisor_user (
    org_id,
    email,
    first_name,
    last_name,
    full_name,
    user_verified,
    access_enabled,
    email_verified
  )
  VALUES (
    v_org.org_id,
    v_email,
    v_first,
    v_last,
    NULLIF(btrim(concat_ws(' ', v_first, v_last)), ''),
    false,
    false,
    false
  )
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'user_id', v_user.user_id,
    'joined_existing_org', v_joined
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_signup_request(text, text, text, text, text, text)
  TO anon, authenticated;
