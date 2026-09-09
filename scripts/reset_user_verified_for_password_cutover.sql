-- DEPRECATED: use scripts/migrate_policy_acceptance.sql instead.
-- That migration fixes signup (user_verified = false) and grandfathers active users
-- (access_enabled + email_verified) so they are not locked out.

-- Only run this if you intentionally want everyone to re-accept on next password set:
-- UPDATE public.automatisor_user SET user_verified = false;
