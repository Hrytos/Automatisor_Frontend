-- Share without a separate "pending" table.
-- Run in the Supabase SQL editor AFTER migrate_automatisor_chat_fork.sql. Safe to re-run.
--
-- A share to someone who has not joined yet is now just a grant row with user_id NULL,
-- keyed by email. When they join through the team invite, redeem_team_invite /
-- fulfill_pending_team_invite_for_email (already calling attach_pending_chat_shares)
-- fill in user_id and create the notification. Those two functions are not touched.

-- 1. Move anything still waiting in the old table into grants.
DO $$
BEGIN
  IF to_regclass('public.automatisor_chat_share_pending') IS NOT NULL THEN
    INSERT INTO public.automatisor_chat_grant (
      session_id, team_id, email, user_id, granted_by, message_count, ask_context, created_at
    )
    SELECT session_id, team_id, email, NULL, granted_by, message_count, ask_context, created_at
    FROM public.automatisor_chat_share_pending
    ON CONFLICT (session_id, email) DO NOTHING;
  END IF;
END
$$;

-- Lookup used when someone joins: waiting grants for an email.
CREATE INDEX IF NOT EXISTS automatisor_chat_grant_waiting_idx
  ON public.automatisor_chat_grant (email, team_id)
  WHERE user_id IS NULL;

-- 2. Attach: fill in user_id on waiting grants and notify.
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
  v_grant public.automatisor_chat_grant;
  v_title text;
  v_actor text;
BEGIN
  IF v_email = '' OR p_user_id IS NULL OR p_team_id IS NULL THEN
    RETURN;
  END IF;

  -- UPDATE ... RETURNING claims each waiting grant exactly once, so a repeat call
  -- cannot notify twice.
  FOR v_grant IN
    UPDATE public.automatisor_chat_grant
    SET user_id = p_user_id
    WHERE email = v_email
      AND team_id = p_team_id
      AND user_id IS NULL
    RETURNING *
  LOOP
    SELECT coalesce(nullif(btrim(title), ''), 'Ask chat')
    INTO v_title
    FROM public.automatisor_chatbot
    WHERE session_id = v_grant.session_id;

    SELECT coalesce(nullif(btrim(full_name), ''), nullif(btrim(email), ''), 'A teammate')
    INTO v_actor
    FROM public.automatisor_user
    WHERE user_id = v_grant.granted_by;

    BEGIN
      PERFORM public.create_notification(
        p_user_id,
        p_team_id,
        v_grant.granted_by,
        'chat.shared',
        'A chat was shared with you',
        coalesce(v_actor, 'A teammate') || ' shared “' || coalesce(v_title, 'Ask chat') || '”',
        '/qualify?chat=' || v_grant.session_id::text,
        jsonb_build_object('session_id', v_grant.session_id)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'chat share notification failed: %', SQLERRM;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_pending_chat_shares(text, uuid, uuid) TO service_role;

-- 3. Share: new emails get a grant with user_id NULL instead of a pending row.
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

-- 4. The separate table is no longer used.
DROP TABLE IF EXISTS public.automatisor_chat_share_pending;
