-- Archived campaigns must not claim due send steps (run in Supabase SQL editor; safe to re-run).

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