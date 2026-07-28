-- ============================================================
-- Migration: Ask Automatisor scoped context columns
--
-- Three separate context packs (not mixed into one prompt):
--   1. account_level_context          — company / network
--   2. site_level_context_oconomowoc  — 1100 Valley Rd, Oconomowoc, WI 53066
--   3. site_level_context_indianapolis — 7551 W Morris St, Indianapolis, IN 46231
--
-- Ask opens one pack based on which signal / site launched chat.
-- Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================

alter table "ABM_poc"
  add column if not exists account_level_context jsonb not null default '{}'::jsonb;

alter table "ABM_poc"
  add column if not exists site_level_context_oconomowoc jsonb not null default '{}'::jsonb;

alter table "ABM_poc"
  add column if not exists site_level_context_indianapolis jsonb not null default '{}'::jsonb;

comment on column "ABM_poc".account_level_context is
  'Ask Automatisor: account-scoped context pack (signals derived from this).';

comment on column "ABM_poc".site_level_context_oconomowoc is
  'Ask Automatisor: site context for 1100 Valley Rd, Oconomowoc, WI 53066';

comment on column "ABM_poc".site_level_context_indianapolis is
  'Ask Automatisor: site context for 7551 W Morris St, Indianapolis, IN 46231';
