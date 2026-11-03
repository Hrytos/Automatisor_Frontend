  -- One shared chat. People invited in write in the same thread as the person who shared it.
  -- Run once in the Supabase SQL editor AFTER migrate_automatisor_chat_share_copy_on_share.sql.
  -- Safe to re-run.
  --
  -- Roles are only 'sharer' (created the chat; the only one who can remove people)
  -- and 'shared_with' (everyone invited in; they can read, write, and invite others).
  -- Copies made by the earlier share flow are left as separate chats.

  -- 1. Participants ------------------------------------------------------------------------------
  CREATE TABLE IF NOT EXISTS public.automatisor_chat_participant (
    session_id uuid NOT NULL REFERENCES public.automatisor_chatbot (session_id) ON DELETE CASCADE,
    user_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('sharer', 'shared_with')),
    added_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, user_id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS automatisor_chat_participant_one_sharer
    ON public.automatisor_chat_participant (session_id)
    WHERE role = 'sharer';

  ALTER TABLE public.automatisor_chat_participant ENABLE ROW LEVEL SECURITY;

  -- The chat's creator is the sharer. Existing rows included.
  INSERT INTO public.automatisor_chat_participant (session_id, user_id, role, added_by)
  SELECT c.session_id, c.user_id, 'sharer', c.user_id
  FROM public.automatisor_chatbot AS c
  WHERE c.user_id IS NOT NULL
  ON CONFLICT (session_id, user_id) DO NOTHING;

  -- Chats created after that backfill still need a sharer row.
  CREATE OR REPLACE FUNCTION public.chat_record_sharer()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  BEGIN
    IF NEW.user_id IS NULL THEN
      RETURN NEW;
    END IF;
    INSERT INTO public.automatisor_chat_participant (session_id, user_id, role, added_by)
    VALUES (NEW.session_id, NEW.user_id, 'sharer', NEW.user_id)
    ON CONFLICT (session_id, user_id) DO NOTHING;
    RETURN NEW;
  END;
  $$;

  DROP TRIGGER IF EXISTS automatisor_chatbot_record_sharer ON public.automatisor_chatbot;
  CREATE TRIGGER automatisor_chatbot_record_sharer
    AFTER INSERT ON public.automatisor_chatbot
    FOR EACH ROW
    EXECUTE FUNCTION public.chat_record_sharer();

  -- 2. Stop making a separate copy when a chat is shared ----------------------------------------
  DROP TRIGGER IF EXISTS automatisor_chat_grant_make_copy ON public.automatisor_chat_grant;

  CREATE OR REPLACE FUNCTION public.chat_grant_add_participant()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  BEGIN
    -- A grant that already has its own copy stays a separate chat.
    IF NEW.user_id IS NULL OR NEW.forked_session_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.automatisor_chatbot AS c
      WHERE c.session_id = NEW.session_id AND c.user_id = NEW.user_id
    ) THEN
      RETURN NEW;
    END IF;

    INSERT INTO public.automatisor_chat_participant (session_id, user_id, role, added_by)
    VALUES (NEW.session_id, NEW.user_id, 'shared_with', NEW.granted_by)
    ON CONFLICT (session_id, user_id) DO NOTHING;
    RETURN NEW;
  END;
  $$;

  DROP TRIGGER IF EXISTS automatisor_chat_grant_add_participant ON public.automatisor_chat_grant;
  CREATE TRIGGER automatisor_chat_grant_add_participant
    AFTER INSERT OR UPDATE OF user_id ON public.automatisor_chat_grant
    FOR EACH ROW
    EXECUTE FUNCTION public.chat_grant_add_participant();

  -- Grants that never got a copy join the original chat.
  INSERT INTO public.automatisor_chat_participant (session_id, user_id, role, added_by)
  SELECT g.session_id, g.user_id, 'shared_with', g.granted_by
  FROM public.automatisor_chat_grant AS g
  JOIN public.automatisor_chatbot AS c ON c.session_id = g.session_id
  WHERE g.user_id IS NOT NULL
    AND g.forked_session_id IS NULL
    AND g.user_id IS DISTINCT FROM c.user_id
  ON CONFLICT (session_id, user_id) DO NOTHING;

  -- 3. Append messages without losing a concurrent write ----------------------------------------
  DROP FUNCTION IF EXISTS public.append_chat_messages(uuid, jsonb);

  CREATE OR REPLACE FUNCTION public.append_chat_messages(
    p_session_id uuid,
    p_messages jsonb,
    p_ask_context jsonb DEFAULT NULL
  )
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  DECLARE
    v_user uuid := public.current_automatisor_user_id();
    v_row public.automatisor_chatbot;
    v_name text;
    v_incoming jsonb := '[]'::jsonb;
    v_msg jsonb;
    v_existing jsonb;
    v_title text;
    v_i integer;
    v_ctx jsonb;
  BEGIN
    IF auth.uid() IS NULL OR v_user IS NULL THEN
      RAISE EXCEPTION 'Not signed in';
    END IF;
    IF p_session_id IS NULL OR jsonb_typeof(p_messages) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Chat and messages are required';
    END IF;

    SELECT * INTO v_row
    FROM public.automatisor_chatbot
    WHERE session_id = p_session_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;
    IF v_row.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This conversation is archived and read-only.';
    END IF;
    IF v_row.user_id IS DISTINCT FROM v_user AND NOT EXISTS (
      SELECT 1 FROM public.automatisor_chat_participant AS p
      WHERE p.session_id = p_session_id AND p.user_id = v_user
    ) THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;
    -- The sharer may be a super admin working in a team they do not belong to.
    -- Everyone else must be on the chat's team.
    IF v_row.user_id IS DISTINCT FROM v_user AND NOT EXISTS (
      SELECT 1 FROM public.automatisor_team_member AS m
      WHERE m.user_id = v_user AND m.team_id = v_row.team_id
    ) THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;

    SELECT coalesce(nullif(btrim(full_name), ''), email)
    INTO v_name
    FROM public.automatisor_user
    WHERE user_id = v_user;

    FOR v_msg IN SELECT value FROM jsonb_array_elements(p_messages) LOOP
      IF coalesce(v_msg->>'role', '') = 'user' THEN
        v_msg := v_msg || jsonb_build_object(
          'id', coalesce(nullif(v_msg->>'id', ''), gen_random_uuid()::text),
          'author_user_id', v_user,
          'author_name', coalesce(v_name, 'Teammate'),
          'pending', CASE WHEN v_msg->>'pending' = 'false' THEN false ELSE true END
        );
      ELSIF coalesce(v_msg->>'role', '') = 'assistant' THEN
        v_msg := v_msg || jsonb_build_object(
          'id', coalesce(nullif(v_msg->>'id', ''), gen_random_uuid()::text)
        );
      END IF;
      v_incoming := v_incoming || jsonb_build_array(v_msg);
    END LOOP;

    v_existing := CASE
      WHEN jsonb_typeof(v_row.messages) = 'array' THEN v_row.messages
      ELSE '[]'::jsonb
    END;

    IF jsonb_array_length(v_existing) > 0 THEN
      FOR v_i IN 0..jsonb_array_length(v_existing) - 1 LOOP
        v_msg := v_existing -> v_i;
        IF v_msg->>'role' = 'user' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_incoming) AS e(value)
          WHERE e.value->>'role' = 'assistant'
            AND e.value->>'reply_to' = v_msg->>'id'
        ) THEN
          v_existing := jsonb_set(
            v_existing,
            ARRAY[v_i::text],
            (v_msg || jsonb_build_object('pending', false)) - 'claimed_by' - 'claimed_until'
          );
        END IF;
      END LOOP;
    END IF;

    v_existing := v_existing || v_incoming;
    v_title := nullif(btrim(coalesce(v_row.title, '')), '');
    IF v_title IS NULL THEN
      SELECT left(btrim(e.value->>'content'), 60)
      INTO v_title
      FROM jsonb_array_elements(v_incoming) AS e(value)
      WHERE e.value->>'role' = 'user' AND nullif(btrim(e.value->>'content'), '') IS NOT NULL
      LIMIT 1;
    END IF;

    v_ctx := public.sanitize_chat_ask_context(p_ask_context);

    UPDATE public.automatisor_chatbot
    SET messages = v_existing,
        title = coalesce(v_title, title),
        ask_context = coalesce(v_ctx, ask_context),
        updated_at = now()
    WHERE session_id = p_session_id;

    RETURN jsonb_build_object('messages', v_existing, 'title', v_title);
  END;
  $$;

  REVOKE ALL ON FUNCTION public.append_chat_messages(uuid, jsonb, jsonb) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.append_chat_messages(uuid, jsonb, jsonb) TO authenticated;

  -- 4. One question is answered at a time. A closed browser's question can be picked up. -------
  CREATE OR REPLACE FUNCTION public.claim_chat_turn(p_session_id uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  DECLARE
    v_user uuid := public.current_automatisor_user_id();
    v_row public.automatisor_chatbot;
    v_msgs jsonb;
    v_msg jsonb;
    v_i integer;
    v_until timestamptz;
    v_history jsonb;
  BEGIN
    IF auth.uid() IS NULL OR v_user IS NULL OR p_session_id IS NULL THEN
      RAISE EXCEPTION 'Not signed in';
    END IF;

    SELECT * INTO v_row
    FROM public.automatisor_chatbot
    WHERE session_id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_row.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;
    IF v_row.user_id IS DISTINCT FROM v_user AND NOT EXISTS (
      SELECT 1 FROM public.automatisor_chat_participant AS p
      WHERE p.session_id = p_session_id AND p.user_id = v_user
    ) THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;

    v_msgs := CASE WHEN jsonb_typeof(v_row.messages) = 'array' THEN v_row.messages ELSE '[]'::jsonb END;
    IF jsonb_array_length(v_msgs) = 0 THEN
      RETURN jsonb_build_object('status', 'idle');
    END IF;

    FOR v_i IN 0..jsonb_array_length(v_msgs) - 1 LOOP
      v_msg := v_msgs -> v_i;
      IF v_msg->>'role' IS DISTINCT FROM 'user' OR v_msg->>'pending' IS DISTINCT FROM 'true' THEN
        CONTINUE;
      END IF;

      BEGIN
        v_until := nullif(v_msg->>'claimed_until', '')::timestamptz;
      EXCEPTION WHEN OTHERS THEN
        v_until := NULL;
      END;

      IF v_until IS NOT NULL AND v_until > now() AND v_msg->>'claimed_by' IS DISTINCT FROM v_user::text THEN
        RETURN jsonb_build_object(
          'status', 'waiting',
          'author_name', coalesce(nullif(v_msg->>'author_name', ''), 'Someone'),
          'question_id', v_msg->>'id'
        );
      END IF;

      v_msg := v_msg || jsonb_build_object(
        'claimed_by', v_user::text,
        'claimed_until', to_jsonb(now() + interval '90 seconds')
      );
      v_msgs := jsonb_set(v_msgs, ARRAY[v_i::text], v_msg);

      SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb)
      INTO v_history
      FROM jsonb_array_elements(v_msgs) WITH ORDINALITY AS e(value, ord)
      WHERE e.ord - 1 < v_i
        AND e.value->>'role' IN ('user', 'assistant');

      UPDATE public.automatisor_chatbot
      SET messages = v_msgs, updated_at = now()
      WHERE session_id = p_session_id;

      RETURN jsonb_build_object(
        'status', 'claimed',
        'question_id', v_msg->>'id',
        'content', coalesce(v_msg->>'content', ''),
        'history', coalesce(v_history, '[]'::jsonb)
      );
    END LOOP;

    RETURN jsonb_build_object('status', 'idle');
  END;
  $$;

  REVOKE ALL ON FUNCTION public.claim_chat_turn(uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.claim_chat_turn(uuid) TO authenticated;

  -- 5. Feedback on a message, for anyone in the chat. Last click wins. -------------------------
  CREATE OR REPLACE FUNCTION public.set_chat_message_feedback(
    p_session_id uuid,
    p_message_index integer,
    p_feedback text
  )
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  DECLARE
    v_user uuid := public.current_automatisor_user_id();
    v_row public.automatisor_chatbot;
    v_msg jsonb;
    v_feedback text;
  BEGIN
    IF auth.uid() IS NULL OR v_user IS NULL THEN
      RAISE EXCEPTION 'Not signed in';
    END IF;

    SELECT * INTO v_row
    FROM public.automatisor_chatbot
    WHERE session_id = p_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_row.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;
    IF v_row.user_id IS DISTINCT FROM v_user AND NOT EXISTS (
      SELECT 1 FROM public.automatisor_chat_participant AS p
      WHERE p.session_id = p_session_id AND p.user_id = v_user
    ) THEN
      RAISE EXCEPTION 'Chat not found or access denied';
    END IF;
    IF jsonb_typeof(v_row.messages) IS DISTINCT FROM 'array'
      OR p_message_index < 0
      OR p_message_index >= jsonb_array_length(v_row.messages) THEN
      RAISE EXCEPTION 'Message not found';
    END IF;

    v_msg := v_row.messages -> p_message_index;
    IF v_msg->>'role' IS DISTINCT FROM 'assistant' THEN
      RAISE EXCEPTION 'Feedback applies to assistant messages only';
    END IF;

    v_feedback := CASE WHEN p_feedback IN ('up', 'down') THEN p_feedback ELSE NULL END;
    IF v_msg->>'feedback' IS NOT DISTINCT FROM v_feedback THEN
      v_feedback := NULL;
    END IF;
    v_msg := CASE
      WHEN v_feedback IS NULL THEN v_msg - 'feedback'
      ELSE v_msg || jsonb_build_object('feedback', v_feedback)
    END;

    UPDATE public.automatisor_chatbot
    SET messages = jsonb_set(v_row.messages, ARRAY[p_message_index::text], v_msg),
        updated_at = now()
    WHERE session_id = p_session_id
    RETURNING messages INTO v_msg;

    RETURN v_msg;
  END;
  $$;

  REVOKE ALL ON FUNCTION public.set_chat_message_feedback(uuid, integer, text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.set_chat_message_feedback(uuid, integer, text) TO authenticated;

  -- 6. Only the sharer can remove someone. -------------------------------------------------------
  CREATE OR REPLACE FUNCTION public.remove_chat_participant(
    p_session_id uuid,
    p_user_id uuid
  )
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  DECLARE
    v_user uuid := public.current_automatisor_user_id();
    v_row public.automatisor_chatbot;
  BEGIN
    IF auth.uid() IS NULL OR v_user IS NULL OR p_session_id IS NULL OR p_user_id IS NULL THEN
      RAISE EXCEPTION 'Not signed in';
    END IF;

    SELECT * INTO v_row FROM public.automatisor_chatbot WHERE session_id = p_session_id;
    IF NOT FOUND OR v_row.user_id IS DISTINCT FROM v_user THEN
      RAISE EXCEPTION 'Only the sharer can remove someone';
    END IF;
    IF p_user_id = v_row.user_id THEN
      RAISE EXCEPTION 'The sharer stays in the chat';
    END IF;

    DELETE FROM public.automatisor_chat_participant
    WHERE session_id = p_session_id AND user_id = p_user_id AND role = 'shared_with';
  END;
  $$;

  REVOKE ALL ON FUNCTION public.remove_chat_participant(uuid, uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.remove_chat_participant(uuid, uuid) TO authenticated;

  -- 7. Opening a chat: participants see the live thread. Old copies still open as copies. ------
  CREATE OR REPLACE FUNCTION public.chat_participant_list(p_session_id uuid)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'user_id', p.user_id,
      'role', p.role,
      'name', coalesce(nullif(btrim(u.full_name), ''), u.email, 'Teammate')
    ) ORDER BY (p.role = 'sharer') DESC, p.created_at), '[]'::jsonb)
    FROM public.automatisor_chat_participant AS p
    LEFT JOIN public.automatisor_user AS u ON u.user_id = p.user_id
    WHERE p.session_id = p_session_id;
  $$;

  REVOKE ALL ON FUNCTION public.chat_participant_list(uuid) FROM PUBLIC;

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
    v_role text;
    v_access text;
    v_ctx jsonb;
  BEGIN
    IF v_user IS NULL OR p_session_id IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT * INTO v_row FROM public.automatisor_chatbot WHERE session_id = p_session_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    SELECT role INTO v_role
    FROM public.automatisor_chat_participant
    WHERE session_id = p_session_id AND user_id = v_user;

    IF v_role IS NOT NULL OR v_row.user_id = v_user THEN
      IF v_row.user_id IS DISTINCT FROM v_user
        AND v_role = 'shared_with'
        AND NOT EXISTS (
          SELECT 1 FROM public.automatisor_team_member AS m
          WHERE m.user_id = v_user AND m.team_id = v_row.team_id
        ) THEN
        RETURN NULL;
      END IF;

      v_access := CASE
        WHEN v_row.user_id = v_user OR v_role = 'sharer' THEN 'owner'
        ELSE 'shared_with'
      END;

      IF v_access = 'shared_with' THEN
        SELECT coalesce(nullif(btrim(full_name), ''), email)
        INTO v_sharer
        FROM public.automatisor_user
        WHERE user_id = v_row.user_id;
      END IF;

      -- The page context is stored on the chat when someone writes. Shares made before that
      -- still have it on the grant, so use that rather than opening an empty chat.
      SELECT coalesce(
        v_row.ask_context,
        (
          SELECT g.ask_context
          FROM public.automatisor_chat_grant AS g
          WHERE g.session_id = p_session_id
            AND g.ask_context IS NOT NULL
          ORDER BY g.created_at DESC
          LIMIT 1
        )
      ) INTO v_ctx;

      RETURN public.chat_session_json(
        v_row, v_access, v_row.messages, v_row.title, v_ctx, v_sharer
      ) || jsonb_build_object('participants', public.chat_participant_list(p_session_id));
    END IF;

    -- Older shares that were copied into a separate chat.
    SELECT g.* INTO v_grant
    FROM public.automatisor_chat_grant AS g
    JOIN public.automatisor_team_member AS m
      ON m.team_id = g.team_id AND m.user_id = v_user
    WHERE g.session_id = p_session_id
      AND g.user_id = v_user
      AND g.team_id = v_row.team_id;

    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF v_grant.forked_session_id IS NOT NULL THEN
      SELECT * INTO v_fork
      FROM public.automatisor_chatbot
      WHERE session_id = v_grant.forked_session_id AND user_id = v_user;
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

  -- 8. Recent chats include chats you were invited into. ----------------------------------------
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
    v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 200);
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
            WHEN c.forked_from_session_id IS NOT NULL THEN (
              SELECT coalesce(nullif(btrim(u.full_name), ''), u.email)
              FROM public.automatisor_chatbot AS s
              JOIN public.automatisor_user AS u ON u.user_id = s.user_id
              WHERE s.session_id = c.forked_from_session_id
            )
            WHEN c.user_id IS DISTINCT FROM v_user THEN (
              SELECT coalesce(nullif(btrim(u.full_name), ''), u.email)
              FROM public.automatisor_user AS u
              WHERE u.user_id = c.user_id
            )
            ELSE NULL
          END AS shared_by
        FROM public.automatisor_chatbot AS c
        WHERE c.archived_at IS NULL
          AND c.topic IS DISTINCT FROM 'discovery'
          AND (
            c.user_id = v_user
            OR EXISTS (
              SELECT 1 FROM public.automatisor_chat_participant AS p
              WHERE p.session_id = c.session_id
                AND p.user_id = v_user
                AND p.role = 'shared_with'
            )
          )
          AND (
            CASE
              WHEN p_team_id IS NOT NULL THEN c.team_id = p_team_id
              ELSE c.team_id IN (
                SELECT m.team_id FROM public.automatisor_team_member AS m WHERE m.user_id = v_user
              )
            END
          )
          AND (
            c.forked_from_session_id IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM public.automatisor_chat_participant AS p
              WHERE p.session_id = c.session_id AND p.user_id = v_user AND p.role = 'shared_with'
            )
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

  -- 9. Live updates. Realtime only delivers rows the caller can already read when RLS is on. ----
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'automatisor_chatbot' AND c.relrowsecurity
    ) THEN
      EXECUTE 'DROP POLICY IF EXISTS automatisor_chatbot_participant_select ON public.automatisor_chatbot';
      EXECUTE $policy$
        CREATE POLICY automatisor_chatbot_participant_select
        ON public.automatisor_chatbot
        FOR SELECT TO authenticated
        USING (
          user_id = public.current_automatisor_user_id()
          OR EXISTS (
            SELECT 1 FROM public.automatisor_chat_participant AS p
            WHERE p.session_id = automatisor_chatbot.session_id
              AND p.user_id = public.current_automatisor_user_id()
          )
        )
      $policy$;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'chat participant read policy skipped: %', SQLERRM;
  END
  $$;

  ALTER TABLE public.automatisor_chatbot REPLICA IDENTITY FULL;

  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
      AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'automatisor_chatbot'
      ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.automatisor_chatbot;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'chat realtime skipped: %', SQLERRM;
  END
  $$;
