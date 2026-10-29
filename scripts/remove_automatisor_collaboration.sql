-- Removes the collaboration feature completely. Run once in the Supabase SQL editor.
-- Safe to re-run.
--
-- Order matters: redeem_team_invite and fulfill_pending_team_invite_for_email call
-- attach_pending_collaborations, so they are redefined without it before it is dropped.
-- Chat sharing (attach_pending_chat_shares) is untouched.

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
  SET org_id = v_team.org_id, updated_at = now()
  WHERE user_id = v_user.user_id;

  DELETE FROM public.automatisor_team_member WHERE user_id = v_user.user_id;

  INSERT INTO public.automatisor_team_member (team_id, user_id, org_id, role)
  VALUES (v_invite.team_id, v_user.user_id, v_team.org_id, 'admin');

  PERFORM public.attach_pending_chat_shares(v_email, v_user.user_id, v_invite.team_id);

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

  PERFORM public.attach_pending_chat_shares(v_email, v_user.user_id, v_invite.team_id);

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

-- Tables first: dropping them also removes their policies (which depend on
-- is_collaboration_member) and their realtime membership.
DROP TABLE IF EXISTS public.automatisor_collaboration_message CASCADE;
DROP TABLE IF EXISTS public.automatisor_collaboration_pending CASCADE;
DROP TABLE IF EXISTS public.automatisor_collaboration_member CASCADE;
DROP TABLE IF EXISTS public.automatisor_collaboration CASCADE;

-- Then the functions.
DROP FUNCTION IF EXISTS public.attach_pending_collaborations(text, uuid, uuid);
DROP FUNCTION IF EXISTS public.begin_collaboration(uuid, text[], text);
DROP FUNCTION IF EXISTS public.is_collaboration_member(uuid);

-- Inbox rows that pointed at a collaboration.
DELETE FROM public.automatisor_notification WHERE kind = 'collaboration.started';
