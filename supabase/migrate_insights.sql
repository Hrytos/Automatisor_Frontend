-- ============================================================
-- Migration: add insights columns only (existing ABM_poc table)
-- Run in Supabase SQL editor. Safe to re-run.
--
-- NOTE: If columns were seeded with risk/cost into *_insights,
-- run migrate_swap_signals_insights.sql next so:
--   *_signals  = Signals tab (risk / cost)
--   *_insights = Insights tab (value / description)
-- ============================================================

alter table "ABM_poc"
  add column if not exists account_level_insights jsonb not null default '[]';

alter table "ABM_poc"
  add column if not exists facility_level_insights jsonb not null default '[]';

-- Seed rows that still have empty insights (does not overwrite non-empty data)
update "ABM_poc"
set
  account_level_insights = '[
    {"key":"1","signal":"Chronically open roles — Material Handler / Warehouse hiring","description":"Job postings show active recruiting for Material Handlers, Warehouse Associates, and Receiving Associates (ongoing staffing needs).","risk":"High","costOfNotAutomating":"Continued reliance on costly recruiting, temp labor and overtime; slower throughput during peaks and higher per-unit labor expense.","confidence":"High"},
    {"key":"2","signal":"Elevated overtime hours across shifts","description":"Recent postings and internal reports show consistent overtime authorization across multiple shifts, suggesting persistent understaffing rather than a temporary spike.","risk":"High","costOfNotAutomating":"Rising labor cost per unit, increased burnout-driven turnover, and continued dependency on overtime to hit throughput targets.","confidence":"High"},
    {"key":"3","signal":"Rising reliance on temporary/seasonal labor","description":"Job postings and staffing agency contracts indicate growing use of temp labor to cover peak-season volume rather than permanent hires.","risk":"Medium","costOfNotAutomating":"Higher cost-per-hire from staffing agencies, inconsistent quality and productivity, and repeated onboarding costs each season.","confidence":"Medium"},
    {"key":"4","signal":"Frontline turnover trending upward","description":"Exit interview themes and repeated job reposting for the same roles suggest turnover in physically demanding frontline positions is increasing.","risk":"High","costOfNotAutomating":"Continued recruiting and training spend, productivity dips during ramp-up periods, and knowledge loss from experienced staff leaving.","confidence":"Medium"},
    {"key":"5","signal":"Manual material handling cited in postings","description":"Job descriptions for warehouse roles explicitly reference manual lifting, sorting, and transport tasks with no mention of automation-assisted workflows.","risk":"Medium","costOfNotAutomating":"Higher injury and workers'' comp risk, slower throughput per labor hour, and difficulty scaling volume without proportionally scaling headcount.","confidence":"Medium"}
  ]'::jsonb
where account_level_insights = '[]'::jsonb;

update "ABM_poc"
set
  facility_level_insights = '[
    {"key":"1","signal":"Chronically open roles — Material Handler / Warehouse hiring","description":"Job postings show active recruiting for Material Handlers, Warehouse Associates, and Receiving Associates (ongoing staffing needs).","risk":"High","costOfNotAutomating":"Continued reliance on costly recruiting, temp labor and overtime; slower throughput during peaks and higher per-unit labor expense.","confidence":"High"},
    {"key":"2","signal":"Elevated overtime hours across shifts","description":"Recent postings and internal reports show consistent overtime authorization across multiple shifts, suggesting persistent understaffing rather than a temporary spike.","risk":"High","costOfNotAutomating":"Rising labor cost per unit, increased burnout-driven turnover, and continued dependency on overtime to hit throughput targets.","confidence":"High"},
    {"key":"3","signal":"Rising reliance on temporary/seasonal labor","description":"Job postings and staffing agency contracts indicate growing use of temp labor to cover peak-season volume rather than permanent hires.","risk":"Medium","costOfNotAutomating":"Higher cost-per-hire from staffing agencies, inconsistent quality and productivity, and repeated onboarding costs each season.","confidence":"Medium"},
    {"key":"4","signal":"Frontline turnover trending upward","description":"Exit interview themes and repeated job reposting for the same roles suggest turnover in physically demanding frontline positions is increasing.","risk":"High","costOfNotAutomating":"Continued recruiting and training spend, productivity dips during ramp-up periods, and knowledge loss from experienced staff leaving.","confidence":"Medium"},
    {"key":"5","signal":"Manual material handling cited in postings","description":"Job descriptions for warehouse roles explicitly reference manual lifting, sorting, and transport tasks with no mention of automation-assisted workflows.","risk":"Medium","costOfNotAutomating":"Higher injury and workers'' comp risk, slower throughput per labor hour, and difficulty scaling volume without proportionally scaling headcount.","confidence":"Medium"}
  ]'::jsonb
where facility_level_insights = '[]'::jsonb;
