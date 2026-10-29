-- Share = fork. A recipient continues a shared chat in their own copy.
-- Run in the Supabase SQL editor AFTER migrate_automatisor_chat_share.sql, and BEFORE
-- deploying the app build that selects forked_from_session_id. Safe to re-run.
--
-- What this adds
--   1. automatisor_chatbot.forked_from_session_id  marks a copy (no FK, so a copy outlives its source)
--   2. automatisor_chatbot.ask_context              page scope + metadata the prompt needs when
--                                                   the copy is opened from a link (no page)
--   3. grant / pending snapshot: message_count and ask_context captured at share time
--   4. Unique "one live chat per context" indexes ignore copies
--   5. fork_chat_session, and read_chat_session / prepare_chat_shares /
--      attach_pending_chat_shares updated for snapshots
--
-- This file supersedes the same-named functions in migrate_automatisor_chat_share.sql.
-- Do not re-run the share migration afterwards without re-running this one.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.automatisor_chatbot
  ADD COLUMN IF NOT EXISTS forked_from_session_id uuid,
  ADD COLUMN IF NOT EXISTS ask_context jsonb;

COMMENT ON COLUMN public.automatisor_chatbot.forked_from_session_id IS
  'Set when this row is a recipient copy of a shared chat. Copies never count as the live chat for a context.';

CREATE UNIQUE INDEX IF NOT EXISTS automatisor_chatbot_user_fork_source_uidx
  ON public.automatisor_chatbot (user_id, forked_from_session_id)
  WHERE forked_from_session_id IS NOT NULL;

ALTER TABLE public.automatisor_chat_grant
  ADD COLUMN IF NOT EXISTS message_count integer,
  ADD COLUMN IF NOT EXISTS ask_context jsonb,
  ADD COLUMN IF NOT EXISTS forked_session_id uuid;

ALTER TABLE public.automatisor_chat_share_pending
  ADD COLUMN IF NOT EXISTS message_count integer,
  ADD COLUMN IF NOT EXISTS ask_context jsonb;

-- Shares made before this migration: snapshot what the chat holds right now.
UPDATE public.automatisor_chat_grant AS g
SET message_count = jsonb_array_length(coalesce(c.messages, '[]'::jsonb))
FROM public.automatisor_chatbot AS c
WHERE c.session_id = g.session_id
  AND g.message_count IS NULL
  AND jsonb_typeof(coalesce(c.messages, '[]'::jsonb)) = 'array';

UPDATE public.automatisor_chat_share_pending AS p
SET message_count = jsonb_array_length(coalesce(c.messages, '[]'::jsonb))
FROM public.automatisor_chatbot AS c
WHERE c.session_id = p.session_id
  AND p.message_count IS NULL
  AND jsonb_typeof(coalesce(c.messages, '[]'::jsonb)) = 'array';

-- ---------------------------------------------------------------------------
-- 2. One live chat per context: copies are exempt
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS public.automatisor_chatbot_facility_signals_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_account_signals_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_fitment_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_messaging_signals_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_messaging_strategy_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_icp_uidx;
DROP INDEX IF EXISTS public.automatisor_chatbot_facility_icp_uidx;

CREATE UNIQUE INDEX automatisor_chatbot_facility_signals_uidx
  ON public.automatisor_chatbot (user_id, team_id, site_id, signal)
  WHERE topic = 'Facility Signals'
    AND site_id IS NOT NULL
    AND signal IS NOT NULL
    AND archived_at IS NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_account_signals_uidx
  ON public.automatisor_chatbot (user_id, team_id, account_id, signal)
  WHERE topic = 'Account signals'
    AND account_id IS NOT NULL
    AND signal IS NOT NULL
    AND archived_at IS NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_fitment_uidx
  ON public.automatisor_chatbot (user_id, team_id, site_id)
  WHERE topic = 'Fitment'
    AND site_id IS NOT NULL
    AND archived_at IS NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_messaging_signals_uidx
  ON public.automatisor_chatbot (user_id, team_id, account_id)
  WHERE topic = 'messaging signals'
    AND account_id IS NOT NULL
    AND archived_at IS NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_messaging_strategy_uidx
  ON public.automatisor_chatbot (user_id, team_id, account_id)
  WHERE topic = 'messaging strategy'
    AND account_id IS NOT NULL
    AND archived_at IS NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_icp_uidx
  ON public.automatisor_chatbot (user_id, team_id, icp_id)
  WHERE topic = 'icp'
    AND icp_id IS NOT NULL
    AND forked_from_session_id IS NULL;

CREATE UNIQUE INDEX automatisor_chatbot_facility_icp_uidx
  ON public.automatisor_chatbot (user_id, team_id, icp_id, site_id)
  WHERE topic = 'facility ICP'
    AND icp_id IS NOT NULL
    AND site_id IS NOT NULL
    AND forked_from_session_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------

-- First p_limit messages (all when null), without the sharer's thumbs and session meta rows.
CREATE OR REPLACE FUNCTION public.chat_snapshot_messages(p_messages jsonb, p_limit integer)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT coalesce(
    jsonb_agg(
      CASE WHEN jsonb_typeof(e.value) = 'object' THEN e.value - 'feedback' ELSE e.value END
      ORDER BY e.ord
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(coalesce(p_messages, '[]'::jsonb)) = 'array'
      THEN coalesce(p_messages, '[]'::jsonb)
      ELSE '[]'::jsonb
    END
  ) WITH ORDINALITY AS e(value, ord)
  WHERE (p_limit IS NULL OR e.ord <= p_limit)
    AND e.value ->> 'role' IS DISTINCT FROM 'session_meta';
$$;

-- "abc - Priya": the chat title plus the person who shared it.
CREATE OR REPLACE FUNCTION public.chat_fork_title(
  p_title text,
  p_source_is_fork boolean,
  p_sharer_name text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT left(
           coalesce(
             nullif(
               btrim(
                 CASE WHEN p_source_is_fork
                   THEN regexp_replace(coalesce(p_title, ''), '\s+-\s+[^-]*$', '')
                   ELSE coalesce(p_title, '')
                 END
               ),
               ''
             ),
             'Ask chat'
           ),
           140
         )
         || ' - '
         || left(coalesce(nullif(btrim(p_sharer_name), ''), 'a teammate'), 50);
$$;

-- Only keep what the prompt builder reads, and cap the size.
CREATE OR REPLACE FUNCTION public.sanitize_chat_ask_context(p_ctx jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_scope jsonb;
  v_meta jsonb;
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF p_ctx IS NULL OR jsonb_typeof(p_ctx) <> 'object' THEN
    RETURN NULL;
  END IF;
  IF octet_length(p_ctx::text) > 262144 THEN
    RAISE EXCEPTION 'This chat has too much context to share';
  END IF;

  v_scope := p_ctx -> 'contextScope';
  v_meta := p_ctx -> 'signalMeta';

  IF v_scope IS NOT NULL AND jsonb_typeof(v_scope) = 'string' THEN
    v_out := v_out || jsonb_build_object('contextScope', v_scope);
  END IF;
  IF v_meta IS NOT NULL AND jsonb_typeof(v_meta) = 'object' THEN
    v_out := v_out || jsonb_build_object('signalMeta', v_meta);
  END IF;

  IF v_out = '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.chat_session_json(
  p_row public.automatisor_chatbot,
  p_access text,
  p_messages jsonb,
  p_title text,
  p_ask_context jsonb,
  p_shared_by text
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'access', p_access,
    'session_id', p_row.session_id,
    'title', p_title,
    'topic', p_row.topic,
    'account_id', p_row.account_id,
    'site_id', p_row.site_id,
    'icp_id', p_row.icp_id,
    'signal', p_row.signal,
    'messages', coalesce(p_messages, '[]'::jsonb),
    'archived_at', p_row.archived_at,
    'team_id', p_row.team_id,
    'ask_context', p_ask_context,
    'shared_by_name', p_shared_by,
    'forked_from_session_id', p_row.forked_from_session_id
  );
$$;

-- ---------------------------------------------------------------------------
-- 4. Attach pending shares (carries the snapshot)
-- ---------------------------------------------------------------------------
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

    INSERT INTO public.automatisor_chat_grant (
      session_id, team_id, email, user_id, granted_by, message_count, ask_context
    )
    VALUES (
      v_pending.session_id,
      v_pending.team_id,
      v_email,
      p_user_id,
      v_pending.granted_by,
      v_pending.message_count,
      v_pending.ask_context
    )
    ON CONFLICT (session_id, email) DO UPDATE
      SET user_id = EXCLUDED.user_id,
          message_count = EXCLUDED.message_count,
          ask_context = EXCLUDED.ask_context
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

-- ---------------------------------------------------------------------------
-- 5. Share: snapshot the chat at share time
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.prepare_chat_shares(uuid, text[]);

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

    INSERT INTO public.automatisor_chat_share_pending (
      email, session_id, team_id, granted_by, message_count, ask_context
    )
    VALUES (v_email, p_session_id, v_session.team_id, v_owner, v_count, v_ctx)
    ON CONFLICT (email, session_id) DO UPDATE
      SET granted_by = EXCLUDED.granted_by,
          message_count = EXCLUDED.message_count,
          ask_context = EXCLUDED.ask_context,
          created_at = now();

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

-- ---------------------------------------------------------------------------
-- 6. Read: owner sees the chat, a recipient sees the snapshot (or their own copy)
-- ---------------------------------------------------------------------------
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
  v_grant public.automatisor_chat_grant;
  v_fork public.automatisor_chatbot;
  v_sharer text;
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
    RETURN public.chat_session_json(
      v_row, 'owner', v_row.messages, v_row.title, v_row.ask_context, NULL
    );
  END IF;

  SELECT g.* INTO v_grant
  FROM public.automatisor_chat_grant AS g
  JOIN public.automatisor_team_member AS m
    ON m.team_id = g.team_id
   AND m.user_id = v_user
  WHERE g.session_id = p_session_id
    AND g.user_id = v_user
    AND g.team_id = v_row.team_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- They already continued this chat: open their own copy.
  IF v_grant.forked_session_id IS NOT NULL THEN
    SELECT * INTO v_fork
    FROM public.automatisor_chatbot
    WHERE session_id = v_grant.forked_session_id
      AND user_id = v_user;
    IF FOUND THEN
      RETURN public.chat_session_json(
        v_fork, 'owner', v_fork.messages, v_fork.title, v_fork.ask_context, NULL
      );
    END IF;
  END IF;

  SELECT coalesce(nullif(btrim(full_name), ''), email)
  INTO v_sharer
  FROM public.automatisor_user
  WHERE user_id = v_row.user_id;

  RETURN public.chat_session_json(
    v_row,
    'grant',
    public.chat_snapshot_messages(v_row.messages, v_grant.message_count),
    public.chat_fork_title(v_row.title, v_row.forked_from_session_id IS NOT NULL, v_sharer),
    coalesce(v_grant.ask_context, v_row.ask_context),
    v_sharer
  );
END;
$$;

REVOKE ALL ON FUNCTION public.read_chat_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_chat_session(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Fork: the recipient's first message creates their copy
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fork_chat_session(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_automatisor_user_id();
  v_src public.automatisor_chatbot;
  v_grant public.automatisor_chat_grant;
  v_fork public.automatisor_chatbot;
  v_sharer text;
BEGIN
  IF auth.uid() IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Chat is required';
  END IF;

  -- Lock the grant so two quick sends cannot create two copies.
  SELECT g.* INTO v_grant
  FROM public.automatisor_chat_grant AS g
  JOIN public.automatisor_team_member AS m
    ON m.team_id = g.team_id
   AND m.user_id = v_user
  WHERE g.session_id = p_session_id
    AND g.user_id = v_user
  FOR UPDATE OF g;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chat not found or access denied';
  END IF;

  SELECT * INTO v_src
  FROM public.automatisor_chatbot
  WHERE session_id = p_session_id;

  IF NOT FOUND OR v_src.team_id IS DISTINCT FROM v_grant.team_id THEN
    RAISE EXCEPTION 'Chat not found or access denied';
  END IF;

  SELECT * INTO v_fork
  FROM public.automatisor_chatbot
  WHERE user_id = v_user
    AND forked_from_session_id = p_session_id;

  IF FOUND THEN
    IF v_grant.forked_session_id IS DISTINCT FROM v_fork.session_id THEN
      UPDATE public.automatisor_chat_grant
      SET forked_session_id = v_fork.session_id
      WHERE grant_id = v_grant.grant_id;
    END IF;
    RETURN public.chat_session_json(
      v_fork, 'owner', v_fork.messages, v_fork.title, v_fork.ask_context, NULL
    );
  END IF;

  IF v_src.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This conversation is archived and cannot be continued';
  END IF;

  SELECT coalesce(nullif(btrim(full_name), ''), email)
  INTO v_sharer
  FROM public.automatisor_user
  WHERE user_id = v_src.user_id;

  INSERT INTO public.automatisor_chatbot (
    user_id,
    team_id,
    topic,
    account_id,
    site_id,
    icp_id,
    signal,
    title,
    messages,
    forked_from_session_id,
    ask_context
  )
  VALUES (
    v_user,
    v_src.team_id,
    v_src.topic,
    v_src.account_id,
    v_src.site_id,
    v_src.icp_id,
    v_src.signal,
    public.chat_fork_title(v_src.title, v_src.forked_from_session_id IS NOT NULL, v_sharer),
    public.chat_snapshot_messages(v_src.messages, v_grant.message_count),
    v_src.session_id,
    coalesce(v_grant.ask_context, v_src.ask_context)
  )
  RETURNING * INTO v_fork;

  UPDATE public.automatisor_chat_grant
  SET forked_session_id = v_fork.session_id
  WHERE grant_id = v_grant.grant_id;

  RETURN public.chat_session_json(
    v_fork, 'owner', v_fork.messages, v_fork.title, v_fork.ask_context, NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fork_chat_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fork_chat_session(uuid) TO authenticated;
