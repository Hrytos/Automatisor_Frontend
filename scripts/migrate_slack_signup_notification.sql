-- Slack signup card pointers on automatisor_user (for chat.update after approval).
-- Run in Supabase SQL editor before deploying updated edge functions.

ALTER TABLE public.automatisor_user
  ADD COLUMN IF NOT EXISTS slack_signup_channel_id text,
  ADD COLUMN IF NOT EXISTS slack_signup_message_ts text;

COMMENT ON COLUMN public.automatisor_user.slack_signup_channel_id IS
  'Slack channel id for the pending signup notification card.';
COMMENT ON COLUMN public.automatisor_user.slack_signup_message_ts IS
  'Slack message ts for the pending signup notification card (chat.update on approve).';
