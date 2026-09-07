-- Gate product access separately from policy acceptance (user_verified).
-- Existing users stay in the app. New signup requests start as false.

ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS access_enabled boolean;

UPDATE public.automatisor_user
SET access_enabled = true
WHERE access_enabled IS NULL;

ALTER TABLE public.automatisor_user
  ALTER COLUMN access_enabled SET DEFAULT false,
  ALTER COLUMN access_enabled SET NOT NULL;

-- Pre-auth lookup: does this email already have a row, and can they enter the app?
CREATE OR REPLACE FUNCTION public.lookup_user_access(p_email text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'exists', true,
        'user_verified', COALESCE(u.user_verified, false),
        'access_enabled', COALESCE(u.access_enabled, false)
      )
      FROM public.automatisor_user AS u
      WHERE lower(u.email) = lower(btrim(p_email))
      ORDER BY u.created_at ASC
      LIMIT 1
    ),
    jsonb_build_object('exists', false, 'user_verified', false, 'access_enabled', false)
  );
$$;

GRANT EXECUTE ON FUNCTION public.lookup_user_access(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_user_exists(p_email text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.automatisor_user AS u
    WHERE lower(u.email) = lower(btrim(p_email))
  );
$$;

GRANT EXECUTE ON FUNCTION public.check_user_exists(text) TO anon, authenticated;

-- Pre-auth org match on the domain the requester typed.
CREATE OR REPLACE FUNCTION public.find_org_by_domain(p_domain text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'org_id', o.org_id,
        'company_name', o.company_name,
        'company_domain', o.company_domain
      )
      FROM public.automatisor_org AS o
      WHERE lower(o.company_domain) = lower(btrim(p_domain))
      LIMIT 1
    ),
    'null'::jsonb
  );
$$;

GRANT EXECUTE ON FUNCTION public.find_org_by_domain(text) TO anon, authenticated;
