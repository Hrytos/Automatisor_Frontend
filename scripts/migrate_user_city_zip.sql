-- City and ZIP on the person (automatisor_user), collected at signup and editable from Profile.
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- Replaces submit_signup_request (invite-aware version) with two extra arguments.
-- Old 5-arg and 6-arg signatures are dropped so PostgREST does not see two overloads.

ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS zip_code text;

DROP FUNCTION IF EXISTS public.submit_signup_request(text, text, text, text, text);
DROP FUNCTION IF EXISTS public.submit_signup_request(text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.submit_signup_request(
  p_email text,
  p_first_name text,
  p_last_name text,
  p_company_name text,
  p_company_domain text,
  p_invite_token text DEFAULT NULL,
  p_city text DEFAULT NULL,
  p_zip_code text DEFAULT NULL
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
  v_city text := NULLIF(btrim(coalesce(p_city, '')), '');
  v_zip text := NULLIF(btrim(coalesce(p_zip_code, '')), '');
  v_org public.automatisor_org;
  v_user public.automatisor_user;
  v_joined boolean := false;
  v_invite public.automatisor_team_invite;
  v_team public.automatisor_team;
  v_token text := nullif(btrim(coalesce(p_invite_token, '')), '');
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Email is required';
  END IF;
  IF v_domain IS NULL OR v_domain = '' THEN
    RAISE EXCEPTION 'Company domain is required';
  END IF;
  IF v_city IS NULL THEN
    RAISE EXCEPTION 'City is required';
  END IF;
  IF v_zip IS NULL THEN
    RAISE EXCEPTION 'ZIP code is required';
  END IF;
  IF char_length(v_city) > 80 THEN
    RAISE EXCEPTION 'City is too long';
  END IF;
  IF char_length(v_zip) > 20 OR v_zip !~ '^[A-Za-z0-9][A-Za-z0-9 -]{1,19}$' THEN
    RAISE EXCEPTION 'Enter a valid ZIP code';
  END IF;

  IF v_token IS NOT NULL THEN
    SELECT * INTO v_invite
    FROM public.automatisor_team_invite
    WHERE token_hash = public.team_invite_token_hash(v_token);

    IF NOT FOUND OR v_invite.expires_at <= now() THEN
      RAISE EXCEPTION 'Invalid or expired invite';
    END IF;
    IF lower(v_invite.email) <> v_email THEN
      RAISE EXCEPTION 'Signup email must match the invite';
    END IF;

    SELECT * INTO v_team FROM public.automatisor_team WHERE team_id = v_invite.team_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invited team not found';
    END IF;

    SELECT * INTO v_org FROM public.automatisor_org WHERE org_id = v_team.org_id;

    SELECT * INTO v_user
    FROM public.automatisor_user
    WHERE lower(email) = v_email
    ORDER BY created_at ASC
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.automatisor_user
      SET
        org_id = v_org.org_id,
        first_name = coalesce(nullif(v_first, ''), first_name),
        last_name = coalesce(nullif(v_last, ''), last_name),
        full_name = coalesce(
          nullif(btrim(concat_ws(' ', v_first, v_last)), ''),
          full_name
        ),
        city = v_city,
        zip_code = v_zip,
        access_enabled = true,
        updated_at = now()
      WHERE user_id = v_user.user_id
      RETURNING * INTO v_user;

      RETURN jsonb_build_object(
        'user_id', v_user.user_id,
        'joined_existing_org', true,
        'team_invite', true
      );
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
      city,
      zip_code
    )
    VALUES (
      v_org.org_id,
      v_email,
      v_first,
      v_last,
      NULLIF(btrim(concat_ws(' ', v_first, v_last)), ''),
      false,
      true,
      false,
      v_city,
      v_zip
    )
    RETURNING * INTO v_user;

    RETURN jsonb_build_object(
      'user_id', v_user.user_id,
      'joined_existing_org', true,
      'team_invite', true
    );
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    UPDATE public.automatisor_user
    SET
      city = v_city,
      zip_code = v_zip,
      updated_at = now()
    WHERE user_id = v_user.user_id;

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
    city,
    zip_code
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
    v_city,
    v_zip
  )
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'user_id', v_user.user_id,
    'joined_existing_org', v_joined
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_signup_request(text, text, text, text, text, text, text, text)
  TO anon, authenticated;

-- Profile edits. There is no UPDATE policy on automatisor_user, so the browser cannot write the row directly.
CREATE OR REPLACE FUNCTION public.update_current_user_location(
  p_city text,
  p_zip_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(auth.jwt() ->> 'email'));
  v_city text := NULLIF(btrim(coalesce(p_city, '')), '');
  v_zip text := NULLIF(btrim(coalesce(p_zip_code, '')), '');
  v_user public.automatisor_user;
BEGIN
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;
  IF v_city IS NULL THEN
    RAISE EXCEPTION 'City is required';
  END IF;
  IF v_zip IS NULL THEN
    RAISE EXCEPTION 'ZIP code is required';
  END IF;
  IF char_length(v_city) > 80 THEN
    RAISE EXCEPTION 'City is too long';
  END IF;
  IF char_length(v_zip) > 20 OR v_zip !~ '^[A-Za-z0-9][A-Za-z0-9 -]{1,19}$' THEN
    RAISE EXCEPTION 'Enter a valid ZIP code';
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Automatisor user for this login.';
  END IF;

  UPDATE public.automatisor_user
  SET
    city = v_city,
    zip_code = v_zip,
    updated_at = now()
  WHERE user_id = v_user.user_id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'user_id', v_user.user_id,
    'city', v_user.city,
    'zip_code', v_user.zip_code
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_current_user_location(text, text) TO authenticated;
