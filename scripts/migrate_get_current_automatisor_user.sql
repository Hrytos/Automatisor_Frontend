-- Browser load of automatisor_user often returns [] when RLS has no SELECT policy
-- (PostgREST 200 + empty array → login loop). Run once in Supabase SQL editor.

-- Allow authenticated users to read their own row by JWT email.
ALTER TABLE public.automatisor_user ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automatisor_user_select_own_email ON public.automatisor_user;
CREATE POLICY automatisor_user_select_own_email
  ON public.automatisor_user
  FOR SELECT
  TO authenticated
  USING (lower(email) = lower(auth.jwt() ->> 'email'));

-- Fallback: SECURITY DEFINER read by session email (same pattern as mark_email_verified).
CREATE OR REPLACE FUNCTION public.get_current_automatisor_user()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT to_jsonb(u)
  FROM public.automatisor_user AS u
  WHERE lower(u.email) = lower(btrim(auth.jwt() ->> 'email'))
  ORDER BY u.created_at ASC
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_current_automatisor_user() TO authenticated;
