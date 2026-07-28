-- ============================================================
-- Migration: Seller solution column for fitment classification
--
-- The fitment service reads this column during Discover Facilities
-- and passes it to the LLM classifier alongside site context.
-- Populate via the Supabase SQL editor / table UI — no app UI.
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================

alter table "ABM_poc"
  add column if not exists solution text not null default '';

comment on column "ABM_poc".solution is
  'Seller product/solution description used by fitment classification on Discover.';
