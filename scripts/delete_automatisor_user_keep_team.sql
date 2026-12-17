-- Remove one login (auth + automatisor_user) and their team membership.
-- Does NOT delete automatisor_team, org, portfolio, ICP, projects, or other members' data.
--
-- Run in Supabase SQL editor as postgres / service role (needs auth.users delete).
-- Destructive for the target user_id — double-check before running.

DO $$
DECLARE
  -- automatisor_user.user_id (same uuid as auth.users.id when signup is normal)
  p_user_id uuid := '5fabbc2a-8202-4a65-9785-53d8c5ed1eb3'::uuid;

  v_user_id uuid;
  v_email text;
  v_member_count integer;
  v_mailbox_ids uuid[];
  v_auth_deleted integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Set p_user_id to the automatisor_user.user_id to remove';
  END IF;

  v_user_id := p_user_id;

  SELECT lower(btrim(email)) INTO v_email
  FROM public.automatisor_user
  WHERE user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No automatisor_user row for user_id %', v_user_id;
  END IF;

  SELECT count(*)::integer INTO v_member_count
  FROM public.automatisor_team_member
  WHERE user_id = v_user_id;

  RAISE NOTICE 'Removing user_id % (%) — % team membership row(s); teams are kept.',
    v_user_id, v_email, v_member_count;

  IF v_email IS NOT NULL AND to_regclass('public.automatisor_team_invite') IS NOT NULL THEN
    DELETE FROM public.automatisor_team_invite WHERE lower(email) = v_email;
  END IF;

  IF to_regclass('public.automatisor_chat_participant') IS NOT NULL THEN
    DELETE FROM public.automatisor_chat_participant WHERE user_id = v_user_id;
  END IF;

  IF to_regclass('public.automatisor_chat_grant') IS NOT NULL THEN
    DELETE FROM public.automatisor_chat_grant
    WHERE user_id = v_user_id OR granted_by = v_user_id;
  END IF;

  IF to_regclass('public.automatisor_chat_share_pending') IS NOT NULL THEN
    DELETE FROM public.automatisor_chat_share_pending WHERE granted_by = v_user_id;
  END IF;

  IF to_regclass('public.automatisor_chatbot') IS NOT NULL THEN
    DELETE FROM public.automatisor_chatbot WHERE user_id = v_user_id;
  END IF;

  IF to_regclass('public.nylas_mailbox') IS NOT NULL THEN
    SELECT coalesce(array_agg(id), ARRAY[]::uuid[])
    INTO v_mailbox_ids
    FROM public.nylas_mailbox
    WHERE user_id = v_user_id;

    IF cardinality(v_mailbox_ids) > 0 AND to_regclass('public.campaign_enrollment') IS NOT NULL THEN
      UPDATE public.campaign_enrollment
      SET status = 'stopped',
          pause_reason = 'sender_removed',
          updated_at = now()
      WHERE mailbox_id = ANY (v_mailbox_ids)
        AND status IN ('active', 'paused');

      DELETE FROM public.campaign_enrollment WHERE mailbox_id = ANY (v_mailbox_ids);
    END IF;

    DELETE FROM public.nylas_mailbox WHERE user_id = v_user_id;
  END IF;

  IF to_regclass('public.nylas_oauth_state') IS NOT NULL THEN
    DELETE FROM public.nylas_oauth_state WHERE user_id = v_user_id;
  END IF;

  DELETE FROM public.automatisor_team_member WHERE user_id = v_user_id;

  -- automatisor_notification, automatisor_user_policy_acceptance, signup_team_provision_lock, etc.: ON DELETE CASCADE
  DELETE FROM public.automatisor_user WHERE user_id = v_user_id;

  DELETE FROM auth.identities WHERE user_id = v_user_id;
  DELETE FROM auth.users WHERE id = v_user_id;
  GET DIAGNOSTICS v_auth_deleted = ROW_COUNT;

  IF v_auth_deleted = 0 THEN
    RAISE WARNING 'automatisor_user removed but no auth.users row for %', v_user_id;
  ELSE
    RAISE NOTICE 'Done — removed user % and auth login.', v_user_id;
  END IF;
END;
$$;