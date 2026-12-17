-- One row per click on the Discover map (our site pins, Google places and
-- area-search result pins), for later analysis of which areas users look at.
-- Nothing reads it in the app. Safe to re-run.
create table if not exists public.discovery_click (
  click_id    uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  user_id     uuid not null,
  street      text,
  city        text,
  state       text,
  zip         text,
  country     text,
  lat         double precision,
  lng         double precision,
  place_id    text,
  place_name  text
);

create index if not exists discovery_click_created_at_idx on public.discovery_click (created_at);
create index if not exists discovery_click_user_idx on public.discovery_click (user_id, created_at);
create index if not exists discovery_click_state_city_idx on public.discovery_click (state, city);
