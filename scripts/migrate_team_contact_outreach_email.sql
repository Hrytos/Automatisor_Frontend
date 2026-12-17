-- Per-account campaign / outreach email on team_contact (not globally unique on contacts).
-- Safe to re-run.

ALTER TABLE public.automatisor_team_contact
  ADD COLUMN IF NOT EXISTS outreach_email text;

COMMENT ON COLUMN public.automatisor_team_contact.outreach_email IS
  'Campaign send-to address for this person on this account; overrides contacts.email when set.';
