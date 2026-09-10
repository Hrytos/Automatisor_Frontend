-- Policy acceptance audit log + accept_user_policies RPC.
-- Fixes submit_signup_request to start user_verified = false (policy acceptance at password set).
-- Grandfathers existing active users so they are not locked out.
-- Run in the Supabase SQL editor.

-- ---------- 1) Audit table ----------
CREATE TABLE IF NOT EXISTS public.automatisor_user_policy_acceptance (
  acceptance_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES public.automatisor_user (user_id) ON DELETE CASCADE,
  accepted_at      timestamptz NOT NULL DEFAULT now(),
  ip_address       text,
  user_agent       text,
  terms_version    text NOT NULL,
  privacy_version  text NOT NULL,
  cookies_version  text NOT NULL
);

CREATE INDEX IF NOT EXISTS automatisor_user_policy_acceptance_user_idx
  ON public.automatisor_user_policy_acceptance (user_id, accepted_at DESC);

COMMENT ON TABLE public.automatisor_user_policy_acceptance IS
  'Append-only proof of Terms, Privacy, and Cookie policy acceptance.';

ALTER TABLE public.automatisor_user_policy_acceptance ENABLE ROW LEVEL SECURITY;

-- ---------- 2) Read client IP from Supabase request headers ----------
CREATE OR REPLACE FUNCTION public.get_request_client_ip()
RETURNS text
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_headers json;
  v_ip text;
BEGIN
  BEGIN
    v_headers := current_setting('request.headers', true)::json;
  EXCEPTION
    WHEN OTHERS THEN
      RETURN NULL;
  END;

  IF v_headers IS NULL THEN
    RETURN NULL;
  END IF;

  v_ip := NULLIF(btrim(v_headers ->> 'x-forwarded-for'), '');
  IF v_ip IS NOT NULL THEN
    RETURN NULLIF(btrim(split_part(v_ip, ',', 1)), '');
  END IF;

  RETURN NULLIF(btrim(v_headers ->> 'x-real-ip'), '');
END;
$$;

-- ---------- 3) Record acceptance + flip user_verified ----------
CREATE OR REPLACE FUNCTION public.accept_user_policies(
  p_user_agent text,
  p_terms_version text,
  p_privacy_version text,
  p_cookies_version text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(auth.jwt() ->> 'email'));
  v_user public.automatisor_user;
  v_acceptance_id uuid;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF NULLIF(btrim(p_terms_version), '') IS NULL
     OR NULLIF(btrim(p_privacy_version), '') IS NULL
     OR NULLIF(btrim(p_cookies_version), '') IS NULL THEN
    RAISE EXCEPTION 'Policy versions are required';
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Automatisor user for this login.';
  END IF;

  INSERT INTO public.automatisor_user_policy_acceptance (
    user_id,
    ip_address,
    user_agent,
    terms_version,
    privacy_version,
    cookies_version
  )
  VALUES (
    v_user.user_id,
    public.get_request_client_ip(),
    NULLIF(btrim(p_user_agent), ''),
    btrim(p_terms_version),
    btrim(p_privacy_version),
    btrim(p_cookies_version)
  )
  RETURNING acceptance_id INTO v_acceptance_id;

  UPDATE public.automatisor_user
  SET
    user_verified = true,
    updated_at = now()
  WHERE user_id = v_user.user_id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'ok', true,
    'acceptance_id', v_acceptance_id,
    'user_id', v_user.user_id,
    'user_verified', v_user.user_verified
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.accept_user_policies(text, text, text, text) TO authenticated;

-- ---------- 4) New signups: policy acceptance happens at password set ----------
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

-- ---------- 5) Grandfather users already in the product ----------
UPDATE public.automatisor_user
SET
  user_verified = true,
  updated_at = now()
WHERE access_enabled = true
  AND email_verified = true
  AND user_verified = false;
