-- Email confirmation (Auth link) is separate from policy acceptance (user_verified)
-- and Super Admin approve (access_enabled).
-- Columns email_verified / email_verified_at already exist on automatisor_user.
-- Run in the Supabase SQL editor.

-- Existing people who already use the product should not be locked out
-- when Confirm email is turned on.
UPDATE auth.users
SET
  email_confirmed_at = COALESCE(email_confirmed_at, now()),
  updated_at = now()
WHERE email_confirmed_at IS NULL;

UPDATE public.automatisor_user
SET
  email_verified = true,
  email_verified_at = COALESCE(email_verified_at, now()),
  updated_at = now()
WHERE access_enabled = true
  AND email_verified = false;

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
        'access_enabled', COALESCE(u.access_enabled, false),
        'email_verified', COALESCE(u.email_verified, false)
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
      'email_verified', false
    )
  );
$$;

GRANT EXECUTE ON FUNCTION public.lookup_user_access(text) TO anon, authenticated;

-- Create the product row before they click the confirm link (no Auth session yet).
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
    email_verified
  )
  VALUES (
    v_org.org_id,
    v_email,
    v_first,
    v_last,
    NULLIF(btrim(concat_ws(' ', v_first, v_last)), ''),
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

-- After they click the Auth confirm link they have a session; mark inbox confirmed.
CREATE OR REPLACE FUNCTION public.mark_email_verified()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(auth.jwt() ->> 'email'));
  v_user public.automatisor_user;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users
    WHERE lower(email) = v_email
      AND email_confirmed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Email is not confirmed yet';
  END IF;

  UPDATE public.automatisor_user
  SET
    email_verified = true,
    email_verified_at = COALESCE(email_verified_at, now()),
    updated_at = now()
  WHERE lower(email) = v_email
    AND email_verified = false;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Automatisor user for this login.';
  END IF;

  RETURN jsonb_build_object('ok', true, 'user_id', v_user.user_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.mark_email_verified() TO authenticated;
