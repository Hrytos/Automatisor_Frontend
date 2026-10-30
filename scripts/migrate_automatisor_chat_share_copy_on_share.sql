-- A shared chat becomes the recipient's own chat the moment it is shared.
-- Run once in the Supabase SQL editor AFTER migrate_automatisor_chat_fork.sql and
-- migrate_automatisor_invite_auto_approve.sql. Safe to re-run.
--
-- 1. create_chat_copy_for_grant: builds the recipient's copy (same as fork_chat_session does).
-- 2. A trigger on automatisor_chat_grant calls it whenever a grant has a user and no copy yet.
--    That covers teammates (prepare_chat_shares inserts the grant with user_id) and invitees
--    (attach_pending_chat_shares fills in user_id when they join). Neither function is changed.
--    If the copy cannot be made, the share still goes through and the old "copy on first
--    message" path (fork_chat_session) still works.
-- 3. One-time backfill for grants that already exist.
-- 4. list_recent_chats: the latest chats for the sidebar.

-- 1. Copy builder ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_chat_copy_for_grant(p_grant public.automatisor_chat_grant)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_src public.automatisor_chatbot;
  v_copy public.automatisor_chatbot;
  v_sharer text;
BEGIN
  IF p_grant.user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_src
  FROM public.automatisor_chatbot
  WHERE session_id = p_grant.session_id;

  IF NOT FOUND OR v_src.team_id IS DISTINCT FROM p_grant.team_id THEN
    RETURN NULL;
  END IF;

  -- Already has one (for example made by fork_chat_session): reuse it.
  SELECT * INTO v_copy
  FROM public.automatisor_chatbot
  WHERE user_id = p_grant.user_id
    AND forked_from_session_id = p_grant.session_id;
  IF FOUND THEN
    RETURN v_copy.session_id;
  END IF;

  -- Archived chats are read-only, so they are not copied (the recipient can still read them).
  IF v_src.archived_at IS NOT NULL THEN
    RETURN NULL;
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
    p_grant.user_id,
    v_src.team_id,
    v_src.topic,
    v_src.account_id,
    v_src.site_id,
    v_src.icp_id,
    v_src.signal,
    public.chat_fork_title(v_src.title, v_src.forked_from_session_id IS NOT NULL, v_sharer),
    public.chat_snapshot_messages(v_src.messages, p_grant.message_count),
    v_src.session_id,
    coalesce(p_grant.ask_context, v_src.ask_context)
  )
  ON CONFLICT (user_id, forked_from_session_id) WHERE forked_from_session_id IS NOT NULL
  DO NOTHING
  RETURNING * INTO v_copy;

  IF v_copy.session_id IS NULL THEN
    SELECT * INTO v_copy
    FROM public.automatisor_chatbot
    WHERE user_id = p_grant.user_id
      AND forked_from_session_id = p_grant.session_id;
  END IF;

  RETURN v_copy.session_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_chat_copy_for_grant(public.automatisor_chat_grant) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_chat_copy_for_grant(public.automatisor_chat_grant) FROM anon, authenticated;

-- 2. Trigger ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chat_grant_make_copy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL AND NEW.forked_session_id IS NULL THEN
    BEGIN
      NEW.forked_session_id := public.create_chat_copy_for_grant(NEW);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'chat copy on share failed: %', SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS automatisor_chat_grant_make_copy ON public.automatisor_chat_grant;
CREATE TRIGGER automatisor_chat_grant_make_copy
  BEFORE INSERT OR UPDATE OF user_id ON public.automatisor_chat_grant
  FOR EACH ROW
  EXECUTE FUNCTION public.chat_grant_make_copy();

-- 3. Backfill: grants that already have a user but no copy ------------------------------------
DO $$
DECLARE
  v_grant public.automatisor_chat_grant;
  v_copy uuid;
BEGIN
  FOR v_grant IN
    SELECT * FROM public.automatisor_chat_grant
    WHERE user_id IS NOT NULL AND forked_session_id IS NULL
  LOOP
    BEGIN
      v_copy := public.create_chat_copy_for_grant(v_grant);
      IF v_copy IS NOT NULL THEN
        UPDATE public.automatisor_chat_grant
        SET forked_session_id = v_copy
        WHERE grant_id = v_grant.grant_id;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'backfill skipped grant %: %', v_grant.grant_id, SQLERRM;
    END;
  END LOOP;
END
$$;

-- 4. Recent chats for the sidebar -------------------------------------------------------------
-- Own chats that have at least one message, plus copies of shared chats (even if empty).
-- Archived chats and discovery sessions are left out.
-- p_team_id: the workspace the user is working in. Super admins act inside teams they are
-- not members of, so the team comes from the app instead of from membership. Only the
-- caller's own chats are ever returned, so passing another team's id reveals nothing.
DROP FUNCTION IF EXISTS public.list_recent_chats(integer);

CREATE OR REPLACE FUNCTION public.list_recent_chats(
  p_limit integer DEFAULT 5,
  p_team_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_automatisor_user_id();
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 20);
BEGIN
  IF auth.uid() IS NULL OR v_user IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(row_to_json(r)::jsonb ORDER BY r.updated_at DESC)
    FROM (
      SELECT
        c.session_id,
        coalesce(nullif(btrim(c.title), ''), 'Ask chat') AS title,
        c.topic,
        c.updated_at,
        CASE
          WHEN c.forked_from_session_id IS NULL THEN NULL
          ELSE (
            SELECT coalesce(nullif(btrim(u.full_name), ''), u.email)
            FROM public.automatisor_chatbot AS s
            JOIN public.automatisor_user AS u ON u.user_id = s.user_id
            WHERE s.session_id = c.forked_from_session_id
          )
        END AS shared_by
      FROM public.automatisor_chatbot AS c
      WHERE c.user_id = v_user
        AND c.archived_at IS NULL
        AND c.topic IS DISTINCT FROM 'discovery'
        AND (
          CASE
            WHEN p_team_id IS NOT NULL THEN c.team_id = p_team_id
            ELSE c.team_id IN (SELECT m.team_id FROM public.automatisor_team_member AS m WHERE m.user_id = v_user)
          END
        )
        AND (
          c.forked_from_session_id IS NOT NULL
          OR (
            jsonb_typeof(coalesce(c.messages, '[]'::jsonb)) = 'array'
            AND jsonb_array_length(coalesce(c.messages, '[]'::jsonb)) > 0
          )
        )
      ORDER BY c.updated_at DESC
      LIMIT v_limit
    ) AS r
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.list_recent_chats(integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_recent_chats(integer, uuid) TO authenticated;

-- 5. Fix: opening one of your own chats by link failed with
--    "unknown type of jsonb container" (HTTP 500 from read_chat_session).
-- chat_session_json was an IMMUTABLE SQL function, so Postgres could inline it and mishandle the
-- stored jsonb values passed in from a table row. Same name, arguments and result, but now a plain
-- STABLE plpgsql function, and the jsonb values are rebuilt from text so the reply is always clean.
CREATE OR REPLACE FUNCTION public.chat_session_json(
  p_row public.automatisor_chatbot,
  p_access text,
  p_messages jsonb,
  p_title text,
  p_ask_context jsonb,
  p_shared_by text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  RETURN jsonb_build_object(
    'access', p_access,
    'session_id', p_row.session_id,
    'title', p_title,
    'topic', p_row.topic,
    'account_id', p_row.account_id,
    'site_id', p_row.site_id,
    'icp_id', p_row.icp_id,
    'signal', p_row.signal,
    'messages', CASE WHEN p_messages IS NULL THEN '[]'::jsonb ELSE (p_messages::text)::jsonb END,
    'archived_at', p_row.archived_at,
    'team_id', p_row.team_id,
    'ask_context', CASE WHEN p_ask_context IS NULL THEN NULL ELSE (p_ask_context::text)::jsonb END,
    'shared_by_name', p_shared_by,
    'forked_from_session_id', p_row.forked_from_session_id
  );
END;
$$;
