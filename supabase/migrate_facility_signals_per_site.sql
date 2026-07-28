-- ============================================================
-- Migration: facility_level_signals become site-scoped
--
-- SAFE: only rewrites rows that still look like the old shared
-- template (no `facility` field on items). If signals already
-- have per-site `facility` addresses, this is a no-op.
--
-- Do NOT use this to replace real researched signal data.
-- ============================================================

update "ABM_poc"
set facility_level_signals = '[
  {"key":"1","facility":"1100 Valley Rd, Oconomowoc, WI 53066","signal":"Severe labor overtime at site","description":"This DC logged elevated overtime across receiving and putaway in recent quarters, tied to volume above current headcount capacity.","risk":"High","costOfNotAutomating":"Sustained overtime burn, burnout-driven turnover, and missed peak SLAs if throughput stays headcount-bound.","confidence":"High"},
  {"key":"2","facility":"1100 Valley Rd, Oconomowoc, WI 53066","signal":"Racking expansion without automation assist","description":"Permit activity for additional racking suggests more storage density ahead, while material movement still relies on manual/forklift workflows.","risk":"Medium","costOfNotAutomating":"Higher travel time and congestion as density rises; labor cost per unit climbs even after the racking invest.","confidence":"Medium"},
  {"key":"3","facility":"2859 Rohr Rd, Groveport, OH 43125","signal":"OSHA scrutiny on material handling","description":"Recent OSHA activity at this site elevates attention on lifting, sorting, and transport safety practices.","risk":"High","costOfNotAutomating":"Continued injury and compliance exposure plus downtime risk while remediation stays process-only.","confidence":"High"},
  {"key":"4","facility":"2859 Rohr Rd, Groveport, OH 43125","signal":"Manual sortation still dominant","description":"Role descriptions and site ops notes still emphasize manual sorting and staging with limited automation assist.","risk":"Medium","costOfNotAutomating":"Throughput stays linear with headcount; hard to absorb volume spikes without temp labor.","confidence":"Medium"},
  {"key":"5","facility":"4750 Lakeview Dr, Plainfield, IN 46168","signal":"Frontline turnover spike after layout change","description":"Staff turnover rose following racking/layout changes, with physically demanding tasks cited in exit themes.","risk":"High","costOfNotAutomating":"Re-training cost, productivity dips, and unstable output while the new layout stabilizes.","confidence":"Medium"},
  {"key":"6","facility":"4750 Lakeview Dr, Plainfield, IN 46168","signal":"New ASRS adjacency — labor mismatch","description":"Automated racking is in place, but adjacent pick/replen flows still depend on scarce experienced associates.","risk":"Medium","costOfNotAutomating":"Underutilized automation ROI and bottlenecks at human-paced interfaces.","confidence":"Medium"},
  {"key":"7","facility":"900 Distribution Pkwy, Waco, TX 76712","signal":"Expansion hiring lag","description":"Expansion permit activity implies more cubic capacity soon, while open Material Handler / Warehouse roles remain hard to fill.","risk":"High","costOfNotAutomating":"New square footage goes live without matching labor; overtime and temp spend absorb the gap.","confidence":"High"},
  {"key":"8","facility":"900 Distribution Pkwy, Waco, TX 76712","signal":"Peak-season temp reliance at DC","description":"Site pattern shows growing seasonal temp use rather than stable permanent coverage for volume peaks.","risk":"Medium","costOfNotAutomating":"Higher cost-per-unit each peak and inconsistent quality during ramp.","confidence":"Medium"},
  {"key":"9","facility":"215 Commerce Blvd, Reno, NV 89502","signal":"MHE fleet lease expiry pressure","description":"Material-handling equipment lease timing creates a near-term decision window for fleet and workflow redesign.","risk":"Medium","costOfNotAutomating":"Like-for-like renewals lock in manual flows and miss a natural automation trigger.","confidence":"Medium"}
]'::jsonb
where
  jsonb_typeof(facility_level_signals) = 'array'
  and (
    jsonb_array_length(facility_level_signals) = 0
    or not (facility_level_signals->0 ? 'facility')
  );
