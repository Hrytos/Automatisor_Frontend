-- Settings → Email settings: how Automatisor writes emails for each person
-- (tone, formality, length, words to avoid, greeting, sign-off, booking link, signature).
-- One jsonb on the team row, keyed by user id: { "<user_id>": { ...settings } }.
-- Each person saves only their own entry, through save_my_email_settings.
-- Read by the reply-draft chat (browser) and by the server when it drafts a reply.
-- Run once in the Supabase SQL editor. Safe to re-run.

ALTER TABLE public.automatisor_team
  ADD COLUMN IF NOT EXISTS email_settings jsonb;

CREATE OR REPLACE FUNCTION public.save_my_email_settings(
  p_team_id uuid,
  p_settings jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := public.current_automatisor_user_id();
BEGIN
  IF auth.uid() IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF p_team_id IS NULL OR jsonb_typeof(p_settings) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Team and settings are required';
  END IF;
  IF octet_length(p_settings::text) > 20000 THEN
    RAISE EXCEPTION 'Email settings are too long';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.automatisor_team_member
    WHERE team_id = p_team_id AND user_id = v_user
  ) THEN
    RAISE EXCEPTION 'Not a member of this team';
  END IF;

  -- Leave updated_at alone: it marks the solution version.
  UPDATE public.automatisor_team
  SET email_settings = jsonb_set(coalesce(email_settings, '{}'::jsonb), ARRAY[v_user::text], p_settings, true)
  WHERE team_id = p_team_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_my_email_settings(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_my_email_settings(uuid, jsonb) TO authenticated;
