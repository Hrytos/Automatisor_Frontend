-- Optional: wrap legacy flat campaign_sequence arrays into { default, campaigns }.
-- Safe to re-run; only updates rows still stored as a JSON array of email/wait nodes.

update "ABM_poc"
set campaign_sequence = jsonb_build_object(
  'default', campaign_sequence,
  'campaigns', '[]'::jsonb
)
where jsonb_typeof(campaign_sequence) = 'array'
  and (
    jsonb_array_length(campaign_sequence) = 0
    or campaign_sequence->0 ? 'type'
  );
