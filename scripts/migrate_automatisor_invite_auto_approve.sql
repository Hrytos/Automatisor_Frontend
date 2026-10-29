-- Invites auto-approve, and chat sharing refuses people who already belong to another team.
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- 1. submit_signup_request: a valid invite token creates the user already approved.
-- 2. redeem_team_invite / fulfill_pending_team_invite_for_email: joining by invite approves too.
--    They still move people between teams, so super-admin invites keep working.
-- 3. prepare_chat_shares: an email whose user is on a different team gets status 'other_team'
--    (no grant, no invite, no email).
-- 4. One-time fix for people stuck unapproved with a live invite.

-- 1. Signup ---------------------------------------------------------------------------------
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
        access_enabled = true,
        updated_at = now()
      WHERE user_id = v_user.user_id
      RETURNING * INTO v_user;

      RETURN jsonb_build_object(
        'user_id', v_user.user_id,
        'joined_existing_org', true,
        'team_invite', true
      );
    END IF;

    -- An invite is sent by a team member to this exact address, so no separate approval.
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
      true,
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

-- 2. Joining by invite approves ---------------------------------------------------------------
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
  SET org_id = v_team.org_id, access_enabled = true, updated_at = now()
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
  SET org_id = v_team.org_id, access_enabled = true, updated_at = now()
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

-- 3. Share: refuse people who already belong to another team ----------------------------------
CREATE OR REPLACE FUNCTION public.prepare_chat_shares(
  p_session_id uuid,
  p_emails text[],
  p_ask_context jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner uuid := public.current_automatisor_user_id();
  v_session public.automatisor_chatbot;
  v_actor text;
  v_team_name text;
  v_emails text[];
  v_email text;
  v_user public.automatisor_user;
  v_invite public.automatisor_team_invite;
  v_token text;
  v_results jsonb := '[]'::jsonb;
  v_count integer;
  v_ctx jsonb;
  v_personal text[] := ARRAY[
    'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'ymail.com',
    'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com', 'outlook.com', 'outlook.in',
    'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me',
    'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'qq.com',
    '163.com', '126.com'
  ];
BEGIN
  IF auth.uid() IS NULL OR v_owner IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Chat is required';
  END IF;

  SELECT * INTO v_session
  FROM public.automatisor_chatbot
  WHERE session_id = p_session_id
    AND user_id = v_owner;

  IF NOT FOUND OR v_session.team_id IS NULL THEN
    RAISE EXCEPTION 'Chat not found or access denied';
  END IF;

  v_ctx := public.sanitize_chat_ask_context(p_ask_context);
  IF v_ctx IS NULL THEN
    v_ctx := v_session.ask_context;
  END IF;
  v_count := CASE
    WHEN jsonb_typeof(coalesce(v_session.messages, '[]'::jsonb)) = 'array'
      THEN jsonb_array_length(coalesce(v_session.messages, '[]'::jsonb))
    ELSE 0
  END;

  SELECT ARRAY(
    SELECT DISTINCT lower(btrim(email))
    FROM unnest(coalesce(p_emails, ARRAY[]::text[])) AS email
    WHERE btrim(coalesce(email, '')) <> ''
  ) INTO v_emails;

  IF coalesce(array_length(v_emails, 1), 0) = 0 THEN
    RAISE EXCEPTION 'Add at least one email';
  END IF;
  IF array_length(v_emails, 1) > 10 THEN
    RAISE EXCEPTION 'Share with up to 10 people at a time';
  END IF;

  SELECT coalesce(nullif(btrim(full_name), ''), email)
  INTO v_actor
  FROM public.automatisor_user
  WHERE user_id = v_owner;

  SELECT coalesce(name, 'your team')
  INTO v_team_name
  FROM public.automatisor_team
  WHERE team_id = v_session.team_id;

  FOREACH v_email IN ARRAY v_emails LOOP
    IF position('@' in v_email) = 0 OR split_part(v_email, '@', 2) = '' THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object('email', v_email, 'status', 'invalid'));
      CONTINUE;
    END IF;
    IF split_part(v_email, '@', 2) = ANY (v_personal) THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object('email', v_email, 'status', 'invalid'));
      CONTINUE;
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.automatisor_user
         WHERE user_id = v_owner AND lower(email) = v_email
       ) THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object('email', v_email, 'status', 'self'));
      CONTINUE;
    END IF;

    -- Team-scoped lookup: only members of this chat's team count as existing users.
    SELECT u.* INTO v_user
    FROM public.automatisor_user AS u
    JOIN public.automatisor_team_member AS m
      ON m.user_id = u.user_id
     AND m.team_id = v_session.team_id
    WHERE lower(u.email) = v_email
    ORDER BY u.created_at ASC
    LIMIT 1;

    IF FOUND THEN
      IF EXISTS (
        SELECT 1 FROM public.automatisor_chat_grant
        WHERE session_id = p_session_id AND email = v_email AND user_id IS NOT NULL
      ) THEN
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'email', v_email,
          'status', 'already_granted',
          'user_id', v_user.user_id
        ));
        CONTINUE;
      END IF;

      INSERT INTO public.automatisor_chat_grant (
        session_id, team_id, email, user_id, granted_by, message_count, ask_context
      )
      VALUES (p_session_id, v_session.team_id, v_email, v_user.user_id, v_owner, v_count, v_ctx)
      ON CONFLICT (session_id, email) DO UPDATE
        SET user_id = EXCLUDED.user_id,
            granted_by = EXCLUDED.granted_by,
            message_count = EXCLUDED.message_count,
            ask_context = EXCLUDED.ask_context;

      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'email', v_email,
        'status', 'granted',
        'user_id', v_user.user_id
      ));
      CONTINUE;
    END IF;

    -- One team per user: someone already on a different team cannot be pulled in by a share.
    IF EXISTS (
      SELECT 1
      FROM public.automatisor_user AS u
      JOIN public.automatisor_team_member AS m ON m.user_id = u.user_id
      WHERE lower(u.email) = v_email
        AND m.team_id IS DISTINCT FROM v_session.team_id
    ) THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'email', v_email,
        'status', 'other_team'
      ));
      CONTINUE;
    END IF;

    SELECT * INTO v_invite
    FROM public.automatisor_team_invite
    WHERE email = v_email;

    IF FOUND AND v_invite.team_id IS DISTINCT FROM v_session.team_id AND v_invite.expires_at > now() THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'email', v_email,
        'status', 'invite_conflict'
      ));
      CONTINUE;
    END IF;

    v_token := replace(
      gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text,
      '-',
      ''
    );

    INSERT INTO public.automatisor_team_invite (email, team_id, token_hash, expires_at, invited_by)
    VALUES (v_email, v_session.team_id, public.team_invite_token_hash(v_token), now() + interval '14 days', v_owner)
    ON CONFLICT (email) DO UPDATE SET
      team_id = EXCLUDED.team_id,
      token_hash = EXCLUDED.token_hash,
      expires_at = EXCLUDED.expires_at,
      invited_by = EXCLUDED.invited_by;

    -- Waiting grant: user_id stays NULL until they join through the invite.
    INSERT INTO public.automatisor_chat_grant (
      session_id, team_id, email, user_id, granted_by, message_count, ask_context
    )
    VALUES (p_session_id, v_session.team_id, v_email, NULL, v_owner, v_count, v_ctx)
    ON CONFLICT (session_id, email) DO UPDATE
      SET granted_by = EXCLUDED.granted_by,
          message_count = EXCLUDED.message_count,
          ask_context = EXCLUDED.ask_context
      WHERE public.automatisor_chat_grant.user_id IS NULL;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'email', v_email,
      'status', 'invited',
      'token', v_token
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'session_id', p_session_id,
    'team_id', v_session.team_id,
    'chat_title', coalesce(nullif(btrim(v_session.title), ''), 'Ask chat'),
    'actor_user_id', v_owner,
    'actor_name', coalesce(v_actor, 'A teammate'),
    'team_name', coalesce(v_team_name, 'your team'),
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_chat_shares(uuid, text[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_chat_shares(uuid, text[], jsonb) TO authenticated;

-- 4. One-time fix -----------------------------------------------------------------------------
-- To preview who this touches, run just this SELECT first:
--   SELECT u.email, u.created_at FROM public.automatisor_user u
--   WHERE u.access_enabled = false
--     AND EXISTS (SELECT 1 FROM public.automatisor_team_invite i
--                 WHERE lower(i.email) = lower(u.email) AND i.expires_at > now());
-- The statement below approves exactly those people and lists them.
UPDATE public.automatisor_user AS u
SET access_enabled = true, updated_at = now()
WHERE u.access_enabled = false
  AND EXISTS (
    SELECT 1 FROM public.automatisor_team_invite AS i
    WHERE lower(i.email) = lower(u.email) AND i.expires_at > now()
  )
RETURNING u.email, u.access_enabled;
