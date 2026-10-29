-- Teammates to pick from in the Share chat dialog.
-- Run in the Supabase SQL editor after migrate_automatisor_chat_share.sql. Safe to re-run.
--
-- Returns the other members of the team that owns the chat. Only the chat's owner can call it
-- for that chat, and the lookup is limited to that chat's team.

CREATE OR REPLACE FUNCTION public.list_chat_share_candidates(p_session_id uuid)
RETURNS TABLE (user_id uuid, full_name text, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    u.user_id,
    coalesce(
      nullif(btrim(u.full_name), ''),
      nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), '')
    ) AS full_name,
    u.email
  FROM public.automatisor_chatbot AS c
  JOIN public.automatisor_team_member AS m
    ON m.team_id = c.team_id
  JOIN public.automatisor_user AS u
    ON u.user_id = m.user_id
  WHERE c.session_id = p_session_id
    AND c.user_id = public.current_automatisor_user_id()
    AND u.user_id <> c.user_id
    AND u.email IS NOT NULL
  ORDER BY 2 NULLS LAST, u.email;
$$;

REVOKE ALL ON FUNCTION public.list_chat_share_candidates(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_chat_share_candidates(uuid) TO authenticated;
