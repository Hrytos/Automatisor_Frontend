-- In-app notification inbox. Shared by Ask share and later features.
-- Run in the Supabase SQL editor, or: npm run migrate:automatisor-notification
--
-- The browser can list and mark its own rows read.
-- Inserts go through create_notification, granted to service_role only.

CREATE OR REPLACE FUNCTION public.current_automatisor_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.user_id
  FROM public.automatisor_user AS u
  WHERE lower(u.email) = lower(btrim(auth.jwt() ->> 'email'))
  ORDER BY u.created_at ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_automatisor_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_automatisor_user_id() TO authenticated;

CREATE TABLE IF NOT EXISTS public.automatisor_notification (
  notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.automatisor_team (team_id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES public.automatisor_user (user_id) ON DELETE SET NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  href text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT automatisor_notification_kind_len CHECK (char_length(btrim(kind)) BETWEEN 1 AND 80),
  CONSTRAINT automatisor_notification_title_len CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  CONSTRAINT automatisor_notification_body_len CHECK (char_length(body) <= 1000),
  CONSTRAINT automatisor_notification_href_len CHECK (char_length(href) <= 500),
  CONSTRAINT automatisor_notification_href_path CHECK (
    href = '' OR (left(href, 1) = '/' AND left(href, 2) IS DISTINCT FROM '//')
  )
);

CREATE INDEX IF NOT EXISTS automatisor_notification_recipient_team_created_idx
  ON public.automatisor_notification (recipient_user_id, team_id, created_at DESC);

CREATE INDEX IF NOT EXISTS automatisor_notification_unread_idx
  ON public.automatisor_notification (recipient_user_id, team_id)
  WHERE read_at IS NULL;

ALTER TABLE public.automatisor_notification REPLICA IDENTITY FULL;

ALTER TABLE public.automatisor_notification ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automatisor_notification_select_own ON public.automatisor_notification;
CREATE POLICY automatisor_notification_select_own
  ON public.automatisor_notification
  FOR SELECT
  TO authenticated
  USING (recipient_user_id = public.current_automatisor_user_id());

-- No INSERT, UPDATE, or DELETE policy. Recipients mark rows through the functions below.
-- service_role bypasses RLS and is the only writer, via create_notification.

CREATE OR REPLACE FUNCTION public.create_notification(
  p_recipient_user_id uuid,
  p_team_id uuid,
  p_actor_user_id uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_href text,
  p_payload jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_kind text := btrim(coalesce(p_kind, ''));
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := coalesce(p_body, '');
  v_href text := btrim(coalesce(p_href, ''));
BEGIN
  IF p_recipient_user_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'recipient and team are required';
  END IF;
  IF v_kind = '' OR v_title = '' THEN
    RAISE EXCEPTION 'kind and title are required';
  END IF;
  IF v_href <> '' AND (left(v_href, 1) <> '/' OR left(v_href, 2) = '//') THEN
    RAISE EXCEPTION 'href must be an in-app path';
  END IF;

  INSERT INTO public.automatisor_notification (
    recipient_user_id,
    team_id,
    actor_user_id,
    kind,
    title,
    body,
    href,
    payload
  )
  VALUES (
    p_recipient_user_id,
    p_team_id,
    p_actor_user_id,
    v_kind,
    v_title,
    v_body,
    v_href,
    coalesce(p_payload, '{}'::jsonb)
  )
  RETURNING notification_id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_notification(uuid, uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_notification(uuid, uuid, uuid, text, text, text, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_notification(uuid, uuid, uuid, text, text, text, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := public.current_automatisor_user_id();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF p_notification_id IS NULL THEN
    RAISE EXCEPTION 'notification_id is required';
  END IF;

  UPDATE public.automatisor_notification
  SET read_at = now()
  WHERE notification_id = p_notification_id
    AND recipient_user_id = v_user_id
    AND read_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read(p_team_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := public.current_automatisor_user_id();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  UPDATE public.automatisor_notification
  SET read_at = now()
  WHERE recipient_user_id = v_user_id
    AND read_at IS NULL
    AND (p_team_id IS NULL OR team_id = p_team_id);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read(uuid) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1
       FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'automatisor_notification'
     )
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.automatisor_notification;
  END IF;
END $$;
