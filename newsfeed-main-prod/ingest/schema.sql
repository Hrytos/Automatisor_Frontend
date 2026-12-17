-- ============================================================
-- Migration: automatisor_global_articles
--
-- One row per news article. The table is shared by all teams:
-- it has no team or user column. Each article is tagged with the
-- uuids of the categories that it states (category_ids), from
-- automatisor_category_spec.
--
-- account_id and site_id point to accounts and account_sites, as
-- in automatisor_source_sites. site_id is NULL when the article
-- is about the company and not about one site.
--
-- company_name, city, state and zip are copied onto the row for
-- convenience in queries, as account_sites does with company_name.
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================

create table if not exists public.automatisor_global_articles (
  article_id uuid not null default gen_random_uuid (),
  article_url text not null,
  title text null,
  summary text null,
  published_date date null,
  account_id uuid not null,
  site_id uuid null,
  company_name text not null,
  city text null,
  state text null,
  zip text null,
  category_ids uuid[] not null default '{}'::uuid[],
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint automatisor_global_articles_pkey primary key (article_id),
  constraint automatisor_global_articles_article_url_key unique (article_url),
  constraint automatisor_global_articles_account_id_fkey foreign key (account_id) references accounts (account_id) on delete cascade,
  constraint automatisor_global_articles_site_id_fkey foreign key (site_id) references account_sites (site_id) on delete cascade
) TABLESPACE pg_default;

comment on column public.automatisor_global_articles.published_date is 'NULL when the source did not give a full date';
comment on column public.automatisor_global_articles.site_id is 'Optional: NULL for account-level articles, populated for site-specific articles';
comment on column public.automatisor_global_articles.category_ids is 'Ids of the categories that the article states';

-- "Which articles have one of these categories?"  ->  where category_ids && array['<category uuid>']::uuid[]
create index IF not exists automatisor_global_articles_category_ids_idx on public.automatisor_global_articles using gin (category_ids) TABLESPACE pg_default;

create index IF not exists automatisor_global_articles_site_id_idx on public.automatisor_global_articles using btree (site_id) TABLESPACE pg_default;

create index IF not exists automatisor_global_articles_account_id_idx on public.automatisor_global_articles using btree (account_id) TABLESPACE pg_default;

create index IF not exists automatisor_global_articles_published_date_idx on public.automatisor_global_articles using btree (published_date desc) TABLESPACE pg_default;
