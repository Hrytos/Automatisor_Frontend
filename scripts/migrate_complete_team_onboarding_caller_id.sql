-- complete_team_onboarding used auth.uid() for team_member.user_id, but membership rows
-- use automatisor_user.user_id (same as current_automatisor_user_id()), not always auth.uid().
-- Symptom: step 4 saves OK, then RPC returns "Forbidden".

CREATE OR REPLACE FUNCTION public.complete_team_onboarding(p_team_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_caller uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  IF p_team_id IS NULL THEN
    RAISE EXCEPTION 'team_id is required';
  END IF;

  v_caller := COALESCE(public.current_automatisor_user_id(), auth.uid());

  IF NOT public.is_super_admin_caller()
    AND NOT EXISTS (
      SELECT 1
      FROM public.automatisor_team_member AS m
      WHERE m.team_id = p_team_id
        AND m.user_id IN (auth.uid(), v_caller)
    )
  THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  UPDATE public.automatisor_team
  SET onboarding_complete = true
  WHERE team_id = p_team_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_team_onboarding(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_team_onboarding(uuid) TO authenticated;
