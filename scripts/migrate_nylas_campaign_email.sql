-- Mailbox grants, per-person campaign sends, and stored threads for Nylas.
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- After this, set these secrets on the edge functions:
--   NYLAS_API_KEY, NYLAS_CLIENT_ID
--   NYLAS_API_URI          optional, default https://api.us.nylas.com
--   NYLAS_WEBHOOK_SECRET   returned once when the webhook is created
--   NYLAS_SEND_TRACKING    optional; set true on paid Nylas (trial rejects tracking_options on send)
--   NYLAS_GOOGLE_CLIENT_ID / NYLAS_GOOGLE_CLIENT_SECRET
--   NYLAS_MICROSOFT_CLIENT_ID / NYLAS_MICROSOFT_CLIENT_SECRET
--   NYLAS_CRON_SECRET      optional; the service role also authorizes nylas-send-due
--   APP_URL                where OAuth sends the user back, e.g. https://app.automatisor.com
--
-- gmail.readonly is a restricted Google scope. Submit that OAuth app for Google
-- verification, or use the Nylas Google Shared App, before production Gmail connects.
--
-- Schedule nylas-send-due every minute (Dashboard → Edge Functions → Schedules,
-- or pg_cron calling the function with Authorization: Bearer <service role>
-- or x-cron-secret: <NYLAS_CRON_SECRET>). Step 1 is also attempted at launch.

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS email text;

ALTER TABLE public.automatisor_team_contact
  ADD COLUMN IF NOT EXISTS outreach_email text;

CREATE TABLE IF NOT EXISTS public.nylas_mailbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  team_id uuid NOT NULL,
  grant_id text NOT NULL,
  email text NOT NULL,
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'valid',
  display_name text,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nylas_mailbox_status_check CHECK (status IN ('valid', 'expired', 'disconnected')),
  CONSTRAINT nylas_mailbox_user_unique UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS nylas_mailbox_grant_idx ON public.nylas_mailbox (grant_id);

CREATE TABLE IF NOT EXISTS public.nylas_oauth_state (
  state text PRIMARY KEY,
  user_id uuid NOT NULL,
  team_id uuid NOT NULL,
  code_verifier text NOT NULL,
  provider text NOT NULL,
  return_url text,
  expires_at timestamptz NOT NULL
);

ALTER TABLE public.nylas_oauth_state
  ADD COLUMN IF NOT EXISTS return_url text;

CREATE TABLE IF NOT EXISTS public.campaign_enrollment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  project_id uuid NOT NULL,
  account_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  mailbox_id uuid NOT NULL REFERENCES public.nylas_mailbox (id),
  sender_user_id uuid NOT NULL,
  recipient_email text NOT NULL,
  recipient_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  pause_reason text,
  thread_id text,
  root_message_id text,
  opened_at timestamptz,
  clicked_at timestamptz,
  replied_at timestamptz,
  bounced_at timestamptz,
  bounce_reason text,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_enrollment_status_check CHECK (
    status IN ('active', 'replied', 'bounced', 'stopped', 'completed', 'paused', 'failed')
  ),
  CONSTRAINT campaign_enrollment_campaign_contact_unique UNIQUE (campaign_id, contact_id)
);

CREATE INDEX IF NOT EXISTS campaign_enrollment_thread_idx ON public.campaign_enrollment (thread_id);
CREATE INDEX IF NOT EXISTS campaign_enrollment_project_idx
  ON public.campaign_enrollment (project_id, account_id);

CREATE TABLE IF NOT EXISTS public.campaign_send_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id uuid NOT NULL REFERENCES public.campaign_enrollment (id) ON DELETE CASCADE,
  step_key text NOT NULL,
  step_index integer NOT NULL,
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  nylas_message_id text,
  idempotency_key text NOT NULL,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_send_step_status_check CHECK (
    status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')
  ),
  CONSTRAINT campaign_send_step_idempotency_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS campaign_send_step_due_idx
  ON public.campaign_send_step (status, due_at);

-- Sent mail and replies live on the enrollment. A separate thread table is not used.
ALTER TABLE public.campaign_enrollment
  ADD COLUMN IF NOT EXISTS messages jsonb NOT NULL DEFAULT '[]'::jsonb;

DROP TABLE IF EXISTS public.campaign_thread_message;

ALTER TABLE public.nylas_mailbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nylas_oauth_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_enrollment ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_send_step ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS nylas_mailbox_select_own ON public.nylas_mailbox;
CREATE POLICY nylas_mailbox_select_own
  ON public.nylas_mailbox
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS campaign_enrollment_select_team ON public.campaign_enrollment;
CREATE POLICY campaign_enrollment_select_team
  ON public.campaign_enrollment
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.automatisor_team_member AS member
      WHERE member.team_id = campaign_enrollment.team_id
        AND member.user_id = public.current_automatisor_user_id()
    )
  );

DROP POLICY IF EXISTS campaign_send_step_select_team ON public.campaign_send_step;
CREATE POLICY campaign_send_step_select_team
  ON public.campaign_send_step
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campaign_enrollment AS enrollment
      JOIN public.automatisor_team_member AS member
        ON member.team_id = enrollment.team_id
      WHERE enrollment.id = campaign_send_step.enrollment_id
        AND member.user_id = public.current_automatisor_user_id()
    )
  );

CREATE OR REPLACE FUNCTION public.claim_due_campaign_steps(p_limit integer DEFAULT 25)
RETURNS SETOF public.campaign_send_step
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT step.id
    FROM public.campaign_send_step AS step
    JOIN public.campaign_enrollment AS enrollment ON enrollment.id = step.enrollment_id
    JOIN public.automatisor_campaign AS campaign ON campaign.campaign_id = enrollment.campaign_id
    WHERE step.status = 'pending'
      AND step.due_at <= now()
      AND enrollment.status = 'active'
      AND COALESCE(campaign.status, '') <> 'Archived'
      AND NOT EXISTS (
        SELECT 1
        FROM public.campaign_send_step AS earlier
        WHERE earlier.enrollment_id = step.enrollment_id
          AND earlier.step_index < step.step_index
          AND earlier.status NOT IN ('sent', 'cancelled')
      )
    ORDER BY step.due_at
    LIMIT GREATEST(COALESCE(p_limit, 25), 1)
    FOR UPDATE OF step SKIP LOCKED
  )
  UPDATE public.campaign_send_step AS claimed
  SET status = 'sending', updated_at = now()
  FROM due
  WHERE claimed.id = due.id
  RETURNING claimed.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_campaign_steps(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_due_campaign_steps(integer) TO service_role;
