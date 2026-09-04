-- Solution Fit is team-specific. Store one JSON object on the team/site data row:
--   { "fitment": "Yes"|"Maybe"|"No", "score": 0.85 }
-- Never invent a score when only a legacy label exists.

-- 1. Drop old constraints first: a text CHECK on solution_fit is re-parsed against the
--    new type during the conversion below and fails with "jsonb = text".
ALTER TABLE public.automatisor_team_site_data
  DROP CONSTRAINT IF EXISTS automatisor_team_site_data_solution_fit_check,
  DROP CONSTRAINT IF EXISTS automatisor_team_site_data_solution_fit_score_check;

-- 2. Create or convert the column to jsonb.
DO $$
DECLARE
  col_type text;
BEGIN
  SELECT data_type INTO col_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'automatisor_team_site_data'
    AND column_name = 'solution_fit';

  IF col_type IS NULL THEN
    ALTER TABLE public.automatisor_team_site_data ADD COLUMN solution_fit jsonb;
  ELSIF col_type <> 'jsonb' THEN
    EXECUTE $q$
      ALTER TABLE public.automatisor_team_site_data
        ALTER COLUMN solution_fit TYPE jsonb
        USING CASE
          WHEN btrim(coalesce(solution_fit, '')) = '' THEN NULL
          WHEN btrim(solution_fit) IN ('Yes', 'No', 'Maybe')
            THEN jsonb_build_object('fitment', btrim(solution_fit))
          ELSE btrim(solution_fit)::jsonb
        END
    $q$;
  END IF;
END $$;

-- 3. A bare JSON string ("Yes") becomes an object.
UPDATE public.automatisor_team_site_data
SET solution_fit = jsonb_build_object('fitment', solution_fit #>> '{}')
WHERE jsonb_typeof(solution_fit) = 'string'
  AND solution_fit #>> '{}' IN ('Yes', 'No', 'Maybe');

-- 4. Fold any real scores from the previous column into the JSON, then drop it.
--    Midpoint placeholders (0.90 / 0.55 / 0.15) were never model output, so they are dropped.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'automatisor_team_site_data'
      AND column_name = 'solution_fit_score'
  ) THEN
    EXECUTE $q$
      UPDATE public.automatisor_team_site_data
      SET solution_fit = coalesce(solution_fit, '{}'::jsonb)
        || jsonb_build_object('score', solution_fit_score)
      WHERE solution_fit_score IS NOT NULL
        AND solution_fit_score NOT IN (0.90, 0.55, 0.15)
    $q$;

    ALTER TABLE public.automatisor_team_site_data DROP COLUMN solution_fit_score;
  END IF;
END $$;

-- 5. Copy leftover shared-site labels across (label only — those were never scored).
UPDATE public.automatisor_team_site_data AS d
SET solution_fit = jsonb_build_object('fitment', s.metadata->>'fitment')
FROM public.account_sites AS s
WHERE d.site_id = s.site_id
  AND d.solution_fit IS NULL
  AND s.metadata->>'fitment' IN ('Yes', 'No', 'Maybe');

UPDATE public.account_sites
SET metadata = metadata - 'fitment'
WHERE metadata ? 'fitment';

-- 6. Validate the JSON shape.
ALTER TABLE public.automatisor_team_site_data
  ADD CONSTRAINT automatisor_team_site_data_solution_fit_check
  CHECK (
    solution_fit IS NULL
    OR (
      jsonb_typeof(solution_fit) = 'object'
      AND (
        NOT (solution_fit ? 'fitment')
        OR solution_fit->>'fitment' IN ('Yes', 'No', 'Maybe')
      )
      AND (
        NOT (solution_fit ? 'score')
        OR (
          jsonb_typeof(solution_fit->'score') = 'number'
          AND (solution_fit->>'score')::numeric BETWEEN 0 AND 1
        )
      )
    )
  );
