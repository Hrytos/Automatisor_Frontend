-- Add ICP provenance to prospect cohorts.
-- Run in Supabase SQL editor before using Create Synced Cohort.
--
--   icp_id       — set only when the cohort is created from Discover
--   icp_fitments — High / Medium / Low buckets the user included
--   one cohort per ICP per team (null icp_id stays unlimited)

ALTER TABLE automatisor_project
  ADD COLUMN IF NOT EXISTS icp_id uuid
    REFERENCES "ABM_poc_icp" (icp_id)
    ON DELETE SET NULL;

ALTER TABLE automatisor_project
  ADD COLUMN IF NOT EXISTS icp_fitments text[];

ALTER TABLE automatisor_project
  DROP CONSTRAINT IF EXISTS automatisor_project_icp_fitments_check;

ALTER TABLE automatisor_project
  ADD CONSTRAINT automatisor_project_icp_fitments_check
  CHECK (
    icp_fitments IS NULL
    OR icp_fitments <@ ARRAY['High', 'Medium', 'Low']::text[]
  );

CREATE UNIQUE INDEX IF NOT EXISTS automatisor_project_team_icp_uidx
  ON automatisor_project (team_id, icp_id)
  WHERE icp_id IS NOT NULL;
