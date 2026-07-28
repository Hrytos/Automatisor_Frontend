-- ============================================================
-- Migration: align signals / insights column payloads with UI tabs
-- Run once in Supabase SQL editor.
--
-- Before (crossed):
--   *_signals  = value / description   → was shown on Insights tab
--   *_insights = risk / cost           → was shown on Signals tab
--
-- After:
--   *_signals  = risk / cost           → Signals tab
--   *_insights = value / description   → Insights tab
--
-- Re-running this will swap them back — run once only.
-- ============================================================

update "ABM_poc"
set
  account_level_signals   = account_level_insights,
  account_level_insights  = account_level_signals,
  facility_level_signals  = facility_level_insights,
  facility_level_insights = facility_level_signals;
