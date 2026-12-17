-- Discover: 18 sites wrongly marked "Not a warehouse" (16 Maersk, Legend Brands, Sunstar), checked again 2026-12-14.
-- Saves warehouse evidence with sources (Maersk's own warehouse list, plus job posts naming the street,
-- logistics directories and property listings where found) and clears the wrong verdict.
-- 3 Maersk sites also get Maersk's address (Google had matched the business next door).
-- The 12 sites that are not warehouses were deleted on 2026-12-14
-- (backup: scripts/backups/not_warehouse_sites_deleted_2026-12-14.json).
-- Each update only touches a site that still has no evidence, so re-running is harmless.

begin;

-- Maersk, 1015 E. 236th Street, Carson
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 1015 E. 236th Street, Carson, CA as its "Carson 1" warehouse: 178,618 sq ft, including 20,000 sq ft of office. Property records describe the building as a 177,320 sq ft warehouse and distribution building in the Watson Industrial Center, built in 1986. Note: the building was also listed for lease in August 2025, so Maersk may be leaving it.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.commercialcafe.com/commercial-property/us/ca/carson/watson-industrial-center-building-172", "https://www.loopnet.com/property/1015-e-236th-st-carson-ca-90745/06037-7315036070"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'fab98ace-8ccb-445c-8402-aef808d411e6' and warehouse_evidence is null
returning site_id;

-- Maersk, 11600 W Grand Avenue, Northlake
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 11600 W Grand Avenue, Northlake, IL as its "Northlake" warehouse, with 182,965 sq ft of warehouse space. Maersk hires warehouse associates in Northlake to stage freight and load and unload trucks, and operations support staff for the site.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://flexa.careers/jobs/maersk-warehouse-associate-northlake-il-6848a1ade51d6287e24935e8", "https://flexa.careers/jobs/maersk-logistics-operations-support-northlake-il-69129f8e976551e4231b535e"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'a0be9ce5-6c73-4e72-aa73-f512af1dbf6e' and warehouse_evidence is null
returning site_id;

-- Maersk, 13 Centennial Drive, Peabody
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 13 Centennial Drive, Peabody, MA as its "Peabody" warehouse, with 48,839 sq ft of warehouse space. A logistics directory also lists Maersk Logistics at 13 Centennial Drive, and Maersk hires warehouse associates in Peabody to receive freight and record overages, shortages and damage.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.carriersource.io/warehousing/maersk-logistics", "https://flexa.careers/jobs/maersk-warehouse-associate-6a6d5b821d3036457211814a"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '5801dbf6-dba0-49a5-8ae7-63c68c96be03' and warehouse_evidence is null
returning site_id;

-- Legend Brands (Burlington, WA)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Legend Brands has its headquarters at 15180 Josh Wilson Road, Burlington, WA, and says it runs manufacturing and warehousing in Burlington. It hires distribution associates, shipping associates and material handlers in Burlington to receive shipments, pick and pack orders and work with carriers.', 'sources', '["https://sosnc.gov/online_services/search/Business_Registration_profile/15337927", "https://jobs.skagit.org/companies/legend-brands/jobs/91457592-distribution-associate-ii-iii", "https://legendbrands.com/resources/our-commitment"]'::jsonb, 'tags', '["warehouse", "manufacturing"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '1d17fac1-b54c-457b-bad1-9335ed81a7ea' and warehouse_evidence is null
returning site_id;

-- Maersk, 26300 Corporate Avenue, Hayward
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 26300 Corporate Avenue, Hayward, CA as its "Hayward" warehouse, with 72,600 sq ft of warehouse space. Maersk job posts name the site "USHWF01 - Hayward - 26300 Corporate Avenue", and Maersk Warehousing and Distribution USA hires forklift operators there to move products through the warehouse and load and unload trucks. Google lists the address as Pilot Freight Services, part of Maersk since May 2022.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://flexa.careers/jobs/maersk-operations-support-6a8f884ee58eb1bcdae9e169", "https://flexa.careers/jobs/maersk-forklift-operator-hayward-ca-6ac571b730260da4accbf7c0", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '17d95857-4b43-4f94-9ce1-15ecfcb6d1bb' and warehouse_evidence is null
returning site_id;

-- Maersk, 26635 Pioneer Avenue, Redlands
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 26635 Pioneer Avenue, Redlands, CA as its "Building 29" warehouse: 616,542 sq ft of warehouse space on 28 acres, with a full range of value-added services. Maersk job posts name the site "USRDA05 - Redlands - 26635 Pioneer Ave", for warehouse associates who unload, pick and pack.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://hirenata.com/jobs/0a9623a7-60b8-48ec-91b0-a5a30fa4bb8e", "https://flexa.careers/jobs/maersk-logistics-coordinator-redlands-ca-6a56942bae85ed99930232db"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '2730ef7a-afcc-41af-99d8-08c5fe94ba38' and warehouse_evidence is null
returning site_id;

-- Maersk, 2940 S Victory View Way, Boise
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 2940 S Victory View Way, Boise, ID as its "Boise" warehouse, with 6,083 sq ft of warehouse space. A warehouse directory lists Pilot Freight Services, part of Maersk since May 2022, at the same address. The building, Victory Building I, has about 33,000 sq ft of warehouse and distribution space.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://racklify.com/warehouses/pilot-freight-services-6/", "https://www.commercialcafe.com/commercial-property/us/id/boise/victory-building-i-2", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '0816d9e4-64e2-460e-b741-b145fc096d8f' and warehouse_evidence is null
returning site_id;

-- Legend Brands (Burlington, WA)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Legend Brands has its headquarters at 15180 Josh Wilson Road, Burlington, WA, and says it runs manufacturing and warehousing in Burlington. It hires distribution associates, shipping associates and material handlers in Burlington to receive shipments, pick and pack orders and work with carriers.', 'sources', '["https://sosnc.gov/online_services/search/Business_Registration_profile/15337927", "https://jobs.skagit.org/companies/legend-brands/jobs/91457592-distribution-associate-ii-iii", "https://legendbrands.com/resources/our-commitment"]'::jsonb, 'tags', '["warehouse", "manufacturing"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '1d17fac1-b54c-457b-bad1-9335ed81a7ea' and warehouse_evidence is null;
-- Maersk Hayward (Hayward, CA)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 26300 Corporate Avenue, Hayward, CA as its "Hayward" warehouse, with 72,600 sq ft of warehouse space. Google may list the address under Pilot Freight Services, which has been part of Maersk since May 2022.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '17d95857-4b43-4f94-9ce1-15ecfcb6d1bb' and warehouse_evidence is null;
-- Maersk Building 29 (Redlands, CA)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 26635 Pioneer Avenue, Redlands, CA as its "Building 29" warehouse, with 616,542 sq ft of warehouse space on 28 acres. Google may list the address under Pilot Freight Services, which has been part of Maersk since May 2022.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '2730ef7a-afcc-41af-99d8-08c5fe94ba38' and warehouse_evidence is null;
-- Maersk Boise (Boise, ID)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 2940 S Victory View Way, Boise, ID as its "Boise" warehouse, with 6,083 sq ft of warehouse space. Google may list the address under Pilot Freight Services, which has been part of Maersk since May 2022.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '0816d9e4-64e2-460e-b741-b145fc096d8f' and warehouse_evidence is null;
-- Sunstar (Schaumburg, IL)
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Sunstar Americas'' 302,000 sq ft North American campus at 301 E. Central Road, Schaumburg, IL, opened in 2016 with office, manufacturing, R&D and an automated packaging and distribution operation. Sunstar hires warehouse workers there for its Warehouse and Shipping department.', 'sources', '["https://www.happi.com/contents/view_breaking-news/2016-06-08/sunstar-opens-new-global-oral-care-site", "https://sunstar.com/newsroom/20160716", "https://www.tealhq.com/job/warehouse-worker_7ea1aa2b163b774c097355a14e3e621b669ea"]'::jsonb, 'tags', '["warehouse", "manufacturing"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '5033237b-78ae-443f-97ea-ff89b8ac6511' and warehouse_evidence is null
returning site_id;

-- Maersk, 3700 N Salida Street, Aurora
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 3700 N Salida Street, Aurora, CO as its "Aurora" warehouse, with 33,358 sq ft of warehouse space. A logistics directory lists it as "Maersk Logistics Bldg 10", an ambient storage warehouse, in a 128,559 sq ft building built in 2021. Maersk hires warehouse associates in Aurora (80011) for order picking and loading and unloading trucks.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.carriersource.io/warehousing/maersk-logistics", "https://www.cityfeet.com/cont/listing/3700-n-salida-st-aurora-co-80011/cs39960433", "https://flexa.careers/jobs/maersk-warehouse-associate-flo-flc-6a6974605fdc285afb7ea890"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    full_address = '3700 N Salida St, Aurora, CO 80011',
    updated_at = now()
where site_id = 'a1ea13c5-bb10-4641-bd6f-5eb2325528c6' and warehouse_evidence is null
returning site_id;

-- Maersk, 40 International Drive, Windsor
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 40 International Drive, Windsor, CT as its "Windsor" warehouse, with 42,240 sq ft of warehouse space. Logistics directories list both Maersk Logistics and Pilot Freight Services (part of Maersk since May 2022) at 40 International Drive, and Pilot, a Maersk Company, hires operations staff in Windsor.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.carriersource.io/warehousing/maersk-logistics", "https://racklify.com/warehouses/pilot-freight-services-20-in-windsor-ct/", "https://career.com/job/pilot-a-maersk-company/operations-support-admin/j202504020048039418003"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'eb7ffebd-713e-4779-b277-1376806cc40c' and warehouse_evidence is null
returning site_id;

-- Maersk, 4720 Kollman Road, Indianapolis
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 4720 Kollman Road, Indianapolis, IN as its "Indianapolis" warehouse, with 36,471 sq ft of warehouse space. Maersk job posts name the site "USIND01 - Indianapolis - 4720 Kollman Road", and a logistics directory lists Maersk Logistics there as an ambient storage warehouse.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://flexa.careers/jobs/maersk-operations-support-6a592d1e1efee2285cc57566", "https://www.carriersource.io/warehousing/maersk-logistics", "https://racklify.com/warehouses/pilot-freight-services-23-in-indianapolis-in/"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'a82e2f8b-6db3-40cb-8a65-c0667edbf991' and warehouse_evidence is null
returning site_id;

-- Maersk, 5011 Firestone Blvd, South Gate
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 5011 Firestone Blvd, South Gate, CA as its "Southgate" warehouse: 233,000 sq ft on 26 acres, with a full range of value-added services. Maersk''s US warehousing page also lists South Gate warehouses run by Maersk and its Performance Team unit.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/local-information/north-america/united-states-of-america/local-solutions/warehousing-and-distribution"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    full_address = '5011 Firestone Blvd, South Gate, CA 90280',
    updated_at = now()
where site_id = 'e5f39d15-4d09-445c-93d2-77bffa4381ea' and warehouse_evidence is null
returning site_id;

-- Maersk, 538 Crenshaw Blvd, Torrance
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 538 Crenshaw Blvd, Torrance, CA as its "Los Angeles" warehouse, with 174,361 sq ft of warehouse space. Maersk''s Performance Team unit lists it as its Torrance facility, and the Los Angeles Business Journal describes the building as a roughly 174,000 sq ft warehouse on 8.6 acres. Pilot Freight Services (part of Maersk since May 2022) is also listed there.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.performanceteam.net/hub-cities/?loc=Nevada", "https://labusinessjournal.com/?p=90623", "https://racklify.com/warehouses/pilot-freight-services-28-in-torrance-ca/"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '06c21a19-a96d-4384-9784-56d8229d3666' and warehouse_evidence is null
returning site_id;

-- Maersk, 6845 South Decatur Blvd, STE 100, Las Vegas
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 6845 South Decatur Blvd, Suite 100, Las Vegas, NV as its "Las Vegas 2" warehouse, with 98,710 sq ft of warehouse space. A commercial property listing describes the building as an industrial warehouse and distribution building. Suite 190 in the same building is a Ferguson HVAC store, not part of the Maersk warehouse.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.crexi.com/lease/properties/899581/nevada-6845-s-decatur-blvd", "https://www.ferguson.com/store/nv/las+vegas/hvac-2597"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    full_address = '6845 S Decatur Blvd Ste 100, Las Vegas, NV 89118',
    updated_at = now()
where site_id = '22bf23fd-e6e5-4ac0-8f4d-b218467bd51c' and warehouse_evidence is null
returning site_id;

-- Maersk, 7315 South Conway Road, STE 100, Orlando
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 7315 South Conway Road, Suite 100, Orlando, FL as its "Orlando 2" warehouse: 40,470 sq ft of warehouse space with a full range of value-added services. Maersk job posts name the site "USORL02 - Orlando - 7315 South Conway Road", Maersk''s Performance Team unit lists it as "Orlando LG16", and a logistics directory lists Maersk Logistics there as an ambient storage warehouse.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://hirenata.com/jobs/a707f5c3-d56b-4019-9aba-d2467ec0039c", "https://www.performanceteam.net/hub-cities/?loc=Nevada", "https://www.carriersource.io/warehousing/united-states/florida/orlando"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = '73dfef85-0f1a-4d94-ad10-0bb399654ef1' and warehouse_evidence is null
returning site_id;

-- Maersk, 7447 New Ridge Road, Hanover
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 7447 New Ridge Road, Hanover, MD as its "Hanover" warehouse, with 37,597 sq ft of warehouse space. Logistics directories list Maersk Logistics at 7447 New Ridge Road, Suite K, and Pilot Freight Services (part of Maersk since May 2022) at the same address. Note: about 20,000 sq ft in the building is listed for lease.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.carriersource.io/warehousing/maersk-logistics", "https://racklify.com/warehouses/pilot-freight-services-5-in-hanover-md/", "https://www.cbre.com/properties/properties-for-lease/industrial/details/US-SMPL-173138/7447-new-ridge-road-7447-new-ridge-road-hanover-md-21076"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'b1ebddde-5320-4b37-8ded-3b4690aa470b' and warehouse_evidence is null
returning site_id;

-- Maersk, 8610 S Atlantic Avenue, South Gate
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 8610 S Atlantic Avenue, South Gate, CA as its "Building 17" warehouse: 54,530 sq ft with a full range of value-added services. The building is a one-story cross-dock truck terminal with 113 dock-high positions and 180 trailer stalls. Note: it has been offered for sublease, so Maersk may be leaving it.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/local-information/north-america/united-states-of-america/local-solutions/warehousing-and-distribution"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'c649adea-0d5d-4dfc-aa43-91993f825321' and warehouse_evidence is null
returning site_id;

-- Maersk, 99-1093 Iwaena Street, Aiea
update public.account_sites
set warehouse_evidence = jsonb_build_object('evidence_text', 'Maersk lists 99-1093 Iwaena Street, Aiea, HI as its "Aiea" warehouse, with 9,940 sq ft of warehouse space. Pilot Freight Services, part of Maersk since May 2022, is listed at 99-1093 Iwaena Street, Bay A.', 'sources', '["https://www.maersk.com/local-information/north-america/warehousing-and-distribution/local-warehouses", "https://www.maersk.com/news/articles/2022/05/02/maersk-completes-acquisition-of-pilot-freight-services"]'::jsonb, 'tags', '["warehouse", "third_party_logistics"]'::jsonb),
    metadata = metadata - 'last_check',
    updated_at = now()
where site_id = 'bdc407e8-8df7-4975-b8fd-0613a3778da5' and warehouse_evidence is null
returning site_id;

commit;
