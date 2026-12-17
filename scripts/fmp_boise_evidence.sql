-- 2026-12-15: richer warehouse evidence for FMP Boise (346 N Steelhead Wy).
update account_sites
set warehouse_evidence = jsonb_build_object(
  'evidence_text', 'Factory Motor Parts (FMP) lists its FMP Boise branch at 346 North Steelhead Way, Boise, ID 83704 as a Warehouse location in its own branch finder (phone 208-345-6113); its Meridian and Nampa branches are nearby. The branch is also FMP''s local U.S. Battery dealer at this address, and FMP hires Operations Associates and a Lead Operations Associate there for a fast-paced warehouse environment.',
  'sources', jsonb_build_array(
    'https://www.factorymotorparts.com/locations',
    'https://fmpboise.usbatterydealers.com/',
    'https://www.indeed.com/viewjob?ad=-6NYlbfkN0DFN_M8Fs1YUVyXRkGKovfT2mSpuxStS7DdgXTOpsn21LtxhYfX27FRD2',
    'https://www.breakroom.cc/en-us/jobs/listing/20874350-factory-motor-parts-operations-associate-346-north-steelhead'
  ),
  'tags', jsonb_build_array('warehouse')
),
updated_at = now()
where site_id = '831f8e0e-57c0-4297-a75b-3a1019b3332c';
