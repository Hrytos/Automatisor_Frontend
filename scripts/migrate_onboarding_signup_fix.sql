-- Fix onboarding_complete for new signups created via submit_signup_request RPC.
-- Run after migrate_onboarding_complete.sql.

-- 1) New rows default to false (existing grandfathered users keep true until explicitly updated).
ALTER TABLE public.automatisor_user
  ALTER COLUMN onboarding_complete SET DEFAULT false;

-- 2) Pending signups should never be marked complete.
UPDATE public.automatisor_user
SET
  onboarding_complete = false,
  updated_at = now()
WHERE access_enabled = false
  AND onboarding_complete = true;

-- 3) submit_signup_request must set onboarding_complete = false explicitly (RPC bypasses client insert).
CREATE OR REPLACE FUNCTION public.submit_signup_request(
  p_email text,
  p_first_name text,
  p_last_name text,
  p_company_name text,
  p_company_domain text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_domain text := lower(btrim(p_company_domain));
  v_first text := btrim(p_first_name);
  v_last text := btrim(p_last_name);
  v_org public.automatisor_org;
  v_user public.automatisor_user;
  v_joined boolean := false;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Email is required';
  END IF;
  IF v_domain IS NULL OR v_domain = '' THEN
    RAISE EXCEPTION 'Company domain is required';
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'user_id', v_user.user_id,
      'joined_existing_org', true
    );
  END IF;

  SELECT * INTO v_org
  FROM public.automatisor_org
  WHERE lower(company_domain) = v_domain
  LIMIT 1;

  IF FOUND THEN
    v_joined := true;
  ELSE
    INSERT INTO public.automatisor_org (company_name, company_domain)
    VALUES (NULLIF(btrim(p_company_name), ''), v_domain)
    RETURNING * INTO v_org;
  END IF;

  INSERT INTO public.automatisor_user (
    org_id,
    email,
    first_name,
    last_name,
    full_name,
    user_verified,
    access_enabled,
    email_verified,
    onboarding_complete
  )
  VALUES (
    v_org.org_id,
    v_email,
    v_first,
    v_last,
    NULLIF(btrim(concat_ws(' ', v_first, v_last)), ''),
    false,
    false,
    false,
    false
  )
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'user_id', v_user.user_id,
    'joined_existing_org', v_joined
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_signup_request(text, text, text, text, text)
  TO anon, authenticated;

-- 4) Belt-and-suspenders: client calls this right after signup (works even before RPC is redeployed).
CREATE OR REPLACE FUNCTION public.ensure_signup_onboarding_pending(p_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.automatisor_user
  SET
    onboarding_complete = false,
    updated_at = now()
  WHERE lower(email) = lower(btrim(p_email))
    AND access_enabled = false
    AND onboarding_complete = true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.ensure_signup_onboarding_pending(text)
  TO anon, authenticated;
