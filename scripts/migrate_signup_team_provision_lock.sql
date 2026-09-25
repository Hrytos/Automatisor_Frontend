-- Serialize signup team provisioning (parallel edge calls / tabs).
-- Run in Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS public.signup_team_provision_lock (
  user_id   uuid PRIMARY KEY REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  locked_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.signup_team_provision_lock IS
  'Short-lived lock while provision-signup-team creates Default team + seed.';

CREATE OR REPLACE FUNCTION public.try_signup_team_provision_lock(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.signup_team_provision_lock (user_id) VALUES (p_user_id);
  RETURN true;
EXCEPTION
  WHEN unique_violation THEN
    RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_signup_team_provision_lock(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.signup_team_provision_lock WHERE user_id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.try_signup_team_provision_lock(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_signup_team_provision_lock(uuid) TO service_role;
