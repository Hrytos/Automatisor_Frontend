-- Super-admin org picker: "Created by" needs names for other users in the org.
-- RLS on automatisor_user (own-email policy) blocks direct SELECT by user_id.

CREATE OR REPLACE FUNCTION public.list_org_teams_with_creators(p_org_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH teams AS (
    SELECT t.team_id, t.name, t.created_at
    FROM public.automatisor_team AS t
    WHERE t.org_id = p_org_id
    ORDER BY t.created_at ASC
  ),
  earliest AS (
    SELECT DISTINCT ON (m.team_id)
      m.team_id,
      m.user_id
    FROM public.automatisor_team_member AS m
    WHERE m.team_id IN (SELECT team_id FROM teams)
    ORDER BY m.team_id, m.created_at ASC
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'team_id', t.team_id,
        'name', t.name,
        'created_by', COALESCE(
          NULLIF(btrim(u.full_name), ''),
          NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''),
          NULLIF(btrim(u.email), '')
        )
      )
      ORDER BY t.created_at ASC
    ),
    '[]'::jsonb
  )
  FROM teams AS t
  LEFT JOIN earliest AS e ON e.team_id = t.team_id
  LEFT JOIN public.automatisor_user AS u ON u.user_id = e.user_id;
$$;

GRANT EXECUTE ON FUNCTION public.list_org_teams_with_creators(uuid) TO authenticated;
