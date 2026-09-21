-- Prevent duplicate set-password emails when approve is clicked more than once.
ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS approval_email_sent_at timestamptz;

COMMENT ON COLUMN public.automatisor_user.approval_email_sent_at IS
  'When the post-approval set-password email was sent (at most once per user).';
