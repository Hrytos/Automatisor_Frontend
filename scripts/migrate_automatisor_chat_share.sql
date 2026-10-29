-- Share one Ask chat with many people.
-- Run in the Supabase SQL editor after migrate_automatisor_notification.sql.
-- Then run migrate_automatisor_chat_fork.sql. It replaces prepare_chat_shares,
-- read_chat_session and attach_pending_chat_shares below with fork-aware versions.
--
-- A teammate gets a grant immediately.
-- A new email gets the existing team invite plus a pending grant, attached when they join.
-- Someone already on another team is refused. Joining this team would replace their membership.

CREATE TABLE IF NOT EXISTS public.automatisor_chat_grant (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  team_id uuid NOT NULL REFERENCES public.automatisor_team (team_id) ON DELETE CASCADE,
  email text NOT NULL,
  user_id uuid REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  granted_by uuid NOT NULL REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT automatisor_chat_grant_email_len CHECK (char_length(email) BETWEEN 3 AND 320),
  CONSTRAINT automatisor_chat_grant_session_email_uniq UNIQUE (session_id, email)
);

CREATE INDEX IF NOT EXISTS automatisor_chat_grant_user_idx
  ON public.automatisor_chat_grant (user_id, team_id);

CREATE TABLE IF NOT EXISTS public.automatisor_chat_share_pending (
  email text NOT NULL,
  session_id uuid NOT NULL,
  team_id uuid NOT NULL REFERENCES public.automatisor_team (team_id) ON DELETE CASCADE,
  granted_by uuid NOT NULL REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (email, session_id)
);

ALTER TABLE public.automatisor_chat_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automatisor_chat_share_pending ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automatisor_chat_grant_select_own ON public.automatisor_chat_grant;
CREATE POLICY automatisor_chat_grant_select_own
  ON public.automatisor_chat_grant
  FOR SELECT
  TO authenticated
  USING (
    user_id = public.current_automatisor_user_id()
    OR granted_by = public.current_automatisor_user_id()
  );

-- Pending rows and grant writes stay inside security-definer functions.

CREATE OR REPLACE FUNCTION public.attach_pending_chat_shares(
  p_email text,
  p_user_id uuid,
  p_team_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_pending public.automatisor_chat_share_pending;
  v_title text;
  v_actor text;
  v_existing_user uuid;
BEGIN
  IF v_email = '' OR p_user_id IS NULL OR p_team_id IS NULL THEN
    RETURN;
  END IF;

  FOR v_pending IN
    SELECT *
    FROM public.automatisor_chat_share_pending
    WHERE email = v_email
      AND team_id = p_team_id
    FOR UPDATE
  LOOP
    SELECT user_id INTO v_existing_user
    FROM public.automatisor_chat_grant
    WHERE session_id = v_pending.session_id
      AND email = v_email;

    IF v_existing_user IS NOT NULL THEN
      DELETE FROM public.automatisor_chat_share_pending
      WHERE email = v_email
        AND session_id = v_pending.session_id;
      CONTINUE;
    END IF;

    INSERT INTO public.automatisor_chat_grant (session_id, team_id, email, user_id, granted_by)
    VALUES (v_pending.session_id, v_pending.team_id, v_email, p_user_id, v_pending.granted_by)
    ON CONFLICT (session_id, email) DO UPDATE
      SET user_id = EXCLUDED.user_id
      WHERE public.automatisor_chat_grant.user_id IS NULL;

    SELECT coalesce(nullif(btrim(title), ''), 'Ask chat')
    INTO v_title
    FROM public.automatisor_chatbot
    WHERE session_id = v_pending.session_id;

    SELECT coalesce(nullif(btrim(full_name), ''), nullif(btrim(email), ''), 'A teammate')
    INTO v_actor
    FROM public.automatisor_user
    WHERE user_id = v_pending.granted_by;

    BEGIN
      PERFORM public.create_notification(
        p_user_id,
        p_team_id,
        v_pending.granted_by,
        'chat.shared',
        'A chat was shared with you',
        v_actor || ' shared “' || coalesce(v_title, 'Ask chat') || '”',
        '/qualify?chat=' || v_pending.session_id::text,
        jsonb_build_object('session_id', v_pending.session_id)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'chat share notification failed: %', SQLERRM;
    END;

    DELETE FROM public.automatisor_chat_share_pending
    WHERE email = v_email
      AND session_id = v_pending.session_id;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_chat_shares(
  p_session_id uuid,
  p_emails text[]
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

      INSERT INTO public.automatisor_chat_grant (session_id, team_id, email, user_id, granted_by)
      VALUES (p_session_id, v_session.team_id, v_email, v_user.user_id, v_owner)
      ON CONFLICT (session_id, email) DO UPDATE
        SET user_id = EXCLUDED.user_id, granted_by = EXCLUDED.granted_by;

      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'email', v_email,
        'status', 'granted',
        'user_id', v_user.user_id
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

    INSERT INTO public.automatisor_chat_share_pending (email, session_id, team_id, granted_by)
    VALUES (v_email, p_session_id, v_session.team_id, v_owner)
    ON CONFLICT (email, session_id) DO UPDATE
      SET granted_by = EXCLUDED.granted_by, created_at = now();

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

REVOKE ALL ON FUNCTION public.prepare_chat_shares(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_chat_shares(uuid, text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.read_chat_session(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_automatisor_user_id();
  v_row public.automatisor_chatbot;
  v_access text;
BEGIN
  IF v_user IS NULL OR p_session_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_row
  FROM public.automatisor_chatbot
  WHERE session_id = p_session_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_row.user_id = v_user THEN
    v_access := 'owner';
  ELSIF EXISTS (
    SELECT 1
    FROM public.automatisor_chat_grant AS g
    JOIN public.automatisor_team_member AS m
      ON m.team_id = g.team_id
     AND m.user_id = v_user
    WHERE g.session_id = p_session_id
      AND g.user_id = v_user
      AND g.team_id = v_row.team_id
  ) THEN
    v_access := 'grant';
  ELSE
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'access', v_access,
    'session_id', v_row.session_id,
    'title', v_row.title,
    'topic', v_row.topic,
    'account_id', v_row.account_id,
    'site_id', v_row.site_id,
    'icp_id', v_row.icp_id,
    'signal', v_row.signal,
    'messages', coalesce(v_row.messages, '[]'::jsonb),
    'archived_at', v_row.archived_at,
    'team_id', v_row.team_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.read_chat_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_chat_session(uuid) TO authenticated;

-- Attach pending chat grants when an invite is redeemed.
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
