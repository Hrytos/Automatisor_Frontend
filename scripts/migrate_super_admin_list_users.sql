-- Super-admin Users page: list all automatisor_user rows (RLS only allows own email otherwise).
-- Requires is_super_admin_caller() from migrate_super_admin_provision_org_team.sql (redefined here if missing).

CREATE OR REPLACE FUNCTION public.is_super_admin_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_user_id IN (
    'dcc21c7d-904c-4785-8cee-df67e9c289d8'::uuid,
    '28228e5a-d897-4621-9dc7-68cba1dc685b'::uuid,
    'e42c0ffd-44a1-4404-a37e-2ecd340af7ae'::uuid
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin_caller()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin_user(auth.uid())
    OR public.is_super_admin_user((
      SELECT u.user_id
      FROM public.automatisor_user AS u
      WHERE lower(u.email) = lower(btrim(auth.jwt() ->> 'email'))
      ORDER BY u.created_at ASC
      LIMIT 1
    ));
$$;

CREATE OR REPLACE FUNCTION public.list_users_for_super_admin()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin_caller() THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  RETURN COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'user_id', u.user_id,
          'org_id', u.org_id,
          'email', u.email,
          'full_name', u.full_name,
          'first_name', u.first_name,
          'last_name', u.last_name,
          'access_enabled', u.access_enabled,
          'email_verified', u.email_verified,
          'created_at', u.created_at,
          'org', CASE
            WHEN o.org_id IS NULL THEN NULL
            ELSE jsonb_build_object(
              'org_id', o.org_id,
              'company_name', o.company_name,
              'company_domain', o.company_domain
            )
          END
        )
        ORDER BY u.access_enabled ASC, u.created_at DESC
      )
      FROM public.automatisor_user AS u
      LEFT JOIN public.automatisor_org AS o ON o.org_id = u.org_id
    ),
    '[]'::jsonb
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.list_users_for_super_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_users_for_super_admin() TO authenticated;
