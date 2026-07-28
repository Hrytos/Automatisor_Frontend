-- ============================================================
-- One-time cleanup: clear stale fitment + preAssessmentStatus
-- on every facility that is NOT one of the two POC sites.
--
-- Only Indianapolis (7551 W Morris St) and Oconomowoc
-- (1100 Valley Rd) have real context columns, so only those
-- two should ever carry a fitment verdict. The rest were set
-- manually during earlier work and must be cleared so they
-- stop rendering in the Facilities panel.
--
-- Handles both JSONB shapes: a flat array, or the wrapped
-- { company, facilities: [...] } object.
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================

update "ABM_poc" as a
set facilities = case
      when jsonb_typeof(a.facilities) = 'array' then r.arr
      else jsonb_set(a.facilities, '{facilities}', r.arr)
    end
from (
  select
    t.id,
    jsonb_agg(
      case
        when e.f->>'address' ilike '%Indianapolis%'
          or e.f->>'address' ilike '%Oconomowoc%'
        then e.f
        else e.f || '{"preAssessmentStatus":"","fitment":""}'::jsonb
      end
      order by e.ord
    ) as arr
  from "ABM_poc" as t
  cross join lateral jsonb_array_elements(
    case
      when jsonb_typeof(t.facilities) = 'array' then t.facilities
      else coalesce(t.facilities -> 'facilities', '[]'::jsonb)
    end
  ) with ordinality as e(f, ord)
  group by t.id
) as r
where a.id = r.id;

-- ------------------------------------------------------------
-- Verify: only the two POC sites should show a verdict
-- ------------------------------------------------------------
select
  e.f->>'address'              as address,
  e.f->>'fitment'              as fitment,
  e.f->>'preAssessmentStatus'  as pre_assessment_status
from "ABM_poc" as t
cross join lateral jsonb_array_elements(
  case
    when jsonb_typeof(t.facilities) = 'array' then t.facilities
    else coalesce(t.facilities -> 'facilities', '[]'::jsonb)
  end
) with ordinality as e(f, ord)
order by t.id, e.ord;
