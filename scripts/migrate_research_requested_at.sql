-- When this team asked for research on a site (Research on Facilities or
-- Discover, Add facility, Add account). This is what uses a plan slot: slots go
-- to the oldest requests first, so this time never changes once set.
-- NULL means the site was only saved; it uses no slot.
alter table public.automatisor_team_site
  add column if not exists research_requested_at timestamptz;

-- When research really started for this team: at the request when a slot was
-- free, or later when a queued site got a slot (upgrade, or a site removed).
-- The 24-hour ETA countdown counts from here. NULL = not started yet.
-- It is set again each time research starts, so a queued site's countdown
-- starts when it leaves the queue, not when it was requested.
alter table public.automatisor_team_site
  add column if not exists research_started_at timestamptz;

-- Every site linked before this change was added through a flow that also
-- requested research, so it keeps its place in line and its countdown keeps
-- counting from when it was added.
update public.automatisor_team_site
set research_requested_at = created_at
where research_requested_at is null;

update public.automatisor_team_site
set research_started_at = created_at
where research_started_at is null;
