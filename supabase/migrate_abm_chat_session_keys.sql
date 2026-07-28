-- ============================================================
-- Migration: ABM per-signal session keys on automatisor_chatbot
--
-- Adds three nullable columns that uniquely identify one chat
-- session per (account, scope, signal) triple in ABM_POC:
--   abm_account_id      — UUID of the ABM account
--   abm_context_scope   — account | oconomowoc | indianapolis
--   abm_signal_key      — signal row key, or "fitment"
--
-- Also extends the chat_type CHECK constraint to allow 'ABM-poc'
-- so ABM sessions can be tracked separately from site/facility chats.
--
-- Existing Automatisor rows are untouched (all three columns stay NULL).
-- Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================

-- 1. New ABM identity columns
alter table automatisor_chatbot
  add column if not exists abm_account_id uuid,
  add column if not exists abm_context_scope text,
  add column if not exists abm_signal_key text;

comment on column automatisor_chatbot.abm_account_id is
  'ABM_POC: UUID of the ABM account this session belongs to.';

comment on column automatisor_chatbot.abm_context_scope is
  'ABM_POC: context scope — account | oconomowoc | indianapolis';

comment on column automatisor_chatbot.abm_signal_key is
  'ABM_POC: signal key (row.key from signals table) or "fitment"';

-- 2. Extend chat_type to allow 'ABM-poc'
--    Drop the existing check, re-add it with the new value.
alter table automatisor_chatbot
  drop constraint if exists automatisor_chatbot_chat_type_check;

alter table automatisor_chatbot
  add constraint automatisor_chatbot_chat_type_check
    check (chat_type = any (array['site'::text, 'facility'::text, 'ABM-poc'::text]));

-- 3. Relax the scope check so ABM-poc rows are not rejected
--    (ABM-poc sessions may have site_id null or set; neither old rule covers them)
alter table automatisor_chatbot
  drop constraint if exists automatisor_chatbot_chat_scope_check;

alter table automatisor_chatbot
  add constraint automatisor_chatbot_chat_scope_check
    check (
      (chat_type = 'site'     and site_id is not null) or
      (chat_type = 'facility' and site_id is null)     or
      (chat_type = 'ABM-poc')
    );

-- 4. Unique index: one session per (account, scope, signal)
create unique index if not exists idx_automatisor_chatbot_abm_session
  on automatisor_chatbot (abm_account_id, abm_context_scope, abm_signal_key)
  where abm_account_id is not null
    and abm_context_scope is not null
    and abm_signal_key is not null;

