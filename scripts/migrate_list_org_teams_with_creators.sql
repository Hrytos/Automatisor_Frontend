-- Super-admin org picker: team names, creators, and member labels (RLS-safe via SECURITY DEFINER).



DROP FUNCTION IF EXISTS public.list_org_teams_with_creators(uuid);



CREATE OR REPLACE FUNCTION public.list_org_teams_with_creators(p_org_id uuid)

RETURNS jsonb

LANGUAGE plpgsql

STABLE

SECURITY DEFINER

SET search_path = public

AS $function$

BEGIN

  RETURN (

    SELECT COALESCE(

      jsonb_agg(

        jsonb_build_object(

          'team_id', t.team_id,

          'name', t.name,

          'created_by', (

            SELECT COALESCE(

              NULLIF(btrim(u.full_name), ''),

              NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''),

              NULLIF(btrim(u.email), '')

            )

            FROM public.automatisor_team_member AS m

            INNER JOIN public.automatisor_user AS u ON u.user_id = m.user_id

            WHERE m.team_id = t.team_id

            ORDER BY m.created_at ASC

            LIMIT 1

          ),

          'members', COALESCE(

            (

              SELECT jsonb_agg(member_label ORDER BY m.created_at ASC)

              FROM (

                SELECT

                  m.created_at,

                  COALESCE(

                    NULLIF(btrim(u.full_name), ''),

                    NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''),

                    NULLIF(btrim(u.email), '')

                  ) AS member_label

                FROM public.automatisor_team_member AS m

                INNER JOIN public.automatisor_user AS u ON u.user_id = m.user_id

                WHERE m.team_id = t.team_id

              ) AS m

            ),

            '[]'::jsonb

          )

        )

        ORDER BY t.created_at ASC

      ),

      '[]'::jsonb

    )

    FROM public.automatisor_team AS t

    WHERE t.org_id = p_org_id

  );

END;

$function$;



GRANT EXECUTE ON FUNCTION public.list_org_teams_with_creators(uuid) TO authenticated;


