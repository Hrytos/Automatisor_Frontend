-- Extend pre-auth lookup so the client can tell confirm-email vs finish login creation.
-- Run in Supabase SQL Editor.

CREATE OR REPLACE FUNCTION public.lookup_user_access(p_email text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'exists', true,
        'user_verified', COALESCE(u.user_verified, false),
        'access_enabled', COALESCE(u.access_enabled, false),
        'email_verified', COALESCE(u.email_verified, false),
        'auth_login_exists', EXISTS (
          SELECT 1
          FROM auth.users AS au
          WHERE lower(au.email) = lower(btrim(p_email))
        )
      )
      FROM public.automatisor_user AS u
      WHERE lower(u.email) = lower(btrim(p_email))
      ORDER BY u.created_at ASC
      LIMIT 1
    ),
    jsonb_build_object(
      'exists', false,
      'user_verified', false,
      'access_enabled', false,
      'email_verified', false,
      'auth_login_exists', EXISTS (
        SELECT 1
        FROM auth.users AS au
        WHERE lower(au.email) = lower(btrim(p_email))
      )
    )
  );
$$;

GRANT EXECUTE ON FUNCTION public.lookup_user_access(text) TO anon, authenticated;
