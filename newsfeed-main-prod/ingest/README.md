# Ingest: load articles into automatisor_global_articles

These scripts fill the article table that the pipeline (`../run.py`) reads. They came from the old
`hyperlocal-custom-feed/global-table/`. Run them from `newsfeed-main-prod/` with Node 20 or later. They need no npm packages.

They read `EXA_API_KEY`, `VITE_OPENAI_API_KEY`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
from the repo `.env`. Exa pages are saved in `../cache/global-table-exa-pages.jsonl`. The pipeline
reads the same cache, so each page is fetched only once.

| Script | What it does |
|---|---|
| `node ingest/from-sources.mjs` | Takes the Press Releases and Supply Chain Publications links from `automatisor_source_sites`. It fetches each page with Exa and sets the account and site. `--limit 30` tests the first 30 links. `--insert` writes the rows. |
| `node ingest/from-zip.mjs --zip 01801 [--from 2026-11-01] [--to 2026-12-31] [--limit 10] [--insert]` | Searches the news by place (the zip's town, county and nearby towns) with Exa. The model keeps local business news and names the company and place. `account_id` and `site_id` are set only on a sure match (domain or exact name; a site in the same zip or town); otherwise they stay empty and the row is a *local story*, found by `article_id`, city and zip. Needs `optional-account-site.sql` (run on the database on 2026-12-03). Keeps at most 30 stories (`--limit`), 2 per company or street (`--per-company`), one per headline. No public projects, nonprofits, housing, stores, job ads, awards or trend pieces, and no story without a company or a street (a property deal with a street but no operating company is kept, and shows no buttons). Report: `output/from-zip-<zip>.md`. Then `python3 -I run.py --article-ids … --write --migrate`: local stories get no `account_event_*` row; their tags go straight to `automatisor_article_categories`. |
| `node ingest/from-company.mjs --site <site_id> [--site …] [--from …] [--to …] [--insert]` | Searches the news for each site's company and facility (the company with the town, the street address, jobs, expansion, automation), the company's supply chain news, and the company's own website (press releases, blog). Each news search keeps only pages that name the company. The model keeps business news a sales team can act on: no stores, job ads, crimes, earnings-only or property pages. `site_id` is set only when the story is about the watched facility; for another facility the page names, its address goes on the row. One link per headline. Default: the last 60 days. Report: `output/from-company-<time>.md`. Then `run.py --article-ids … --write --migrate`, `review_articles.py --write` and `link_sites.py --write`. |

`schema.sql` creates the table.
Sites with made-up stories are dropped from every search: `BLOCKED_DOMAINS` in `lib/sources.mjs` (now `waukeshacitynews.com`).

Only English articles are kept: `isEnglish` in `lib/sources.mjs` drops a page in a non-Latin script (Chinese, Japanese, Cyrillic, Arabic) or with more common words of another language than of English, before the model reads it. The 15 foreign articles already stored were deleted on 2026-12-03 (backup `output/non-english-articles-backup-20261203-162730.json`).

`lib/` holds the shared helpers. In `lib/util.mjs`, `ROOT` is `newsfeed-main-prod/`.

After new articles are in the table, run `../run.py` on them to find the 19 events.
