-- Run AFTER password signup is deployed, BEFORE deleting Auth users.
-- Keeps automatisor_user rows. Everyone re-accepts policies on sign up.

UPDATE public.automatisor_user
SET user_verified = false;

-- Expect a single row: false | <count>
SELECT user_verified, count(*)
FROM public.automatisor_user
GROUP BY 1;
