-- Record policy acceptance at signup (password step) before Auth session exists.
-- After email confirm, client auto-calls accept_user_policies when signup_policies_ack is true.
-- Run in Supabase SQL Editor.

ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS signup_policies_ack boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS signup_policies_ack_at timestamptz,
  ADD COLUMN IF NOT EXISTS signup_terms_version text,
  ADD COLUMN IF NOT EXISTS signup_privacy_version text,
  ADD COLUMN IF NOT EXISTS signup_cookies_version text;

COMMENT ON COLUMN public.automatisor_user.signup_policies_ack IS
  'User agreed to policies on signup password step; finalize via accept_user_policies after email confirm.';

CREATE OR REPLACE FUNCTION public.record_signup_policies_ack(
  p_email text,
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
  v_user public.automatisor_user;
BEGIN
  IF NULLIF(btrim(p_email), '') IS NULL THEN
    RAISE EXCEPTION 'Email is required';
  END IF;
  IF NULLIF(btrim(p_terms_version), '') IS NULL
     OR NULLIF(btrim(p_privacy_version), '') IS NULL
     OR NULLIF(btrim(p_cookies_version), '') IS NULL THEN
    RAISE EXCEPTION 'Policy versions are required';
  END IF;

  SELECT * INTO v_user
  FROM public.automatisor_user
  WHERE lower(email) = lower(btrim(p_email))
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No signup user for this email.';
  END IF;

  IF v_user.user_verified THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'already_user_verified');
  END IF;

  UPDATE public.automatisor_user
  SET
    signup_policies_ack = true,
    signup_policies_ack_at = now(),
    signup_terms_version = btrim(p_terms_version),
    signup_privacy_version = btrim(p_privacy_version),
    signup_cookies_version = btrim(p_cookies_version),
    updated_at = now()
  WHERE user_id = v_user.user_id;

  RETURN jsonb_build_object('ok', true, 'user_id', v_user.user_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_signup_policies_ack(text, text, text, text, text) TO anon, authenticated;

-- Refresh PostgREST schema cache so the RPC is visible immediately.
NOTIFY pgrst, 'reload schema';
