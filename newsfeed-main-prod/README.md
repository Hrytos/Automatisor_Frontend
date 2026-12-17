# News feed (prod)

This folder turns news articles into the 19 news feed events, for Market Watch in the app.

Every morning `daily.py` runs it all, as a container on AWS (`Dockerfile`, see [Deploy](#deploy-the-morning-job-aws)). It searches the news for every US zip code on a user profile, every site a team saved, and every team account, for the last 3 days (`ingest/from-zip.mjs`, `ingest/from-company.mjs`), then runs `run.py --write --migrate`, and prints a report (also saved as `output/daily-<time>.md`). `python3 -I daily.py` alone is a dry run that shows the watch list.

New articles are loaded into `automatisor_global_articles` with the scripts in `ingest/`. `run.py` picks the articles with `Visited` not true. Then, for each group of articles:

1. Find duplicates first: is the article a copy of a story we already have? A copy is stored in the `duplicates` column and gets `Visited = true`, but no title, tags or events. Only main articles go on.
2. Write the title and summary. Then the facility (with `--write`): `review_articles.py` deletes property pages and finds the facility's full address with Google, and `link_sites.py` makes sure that facility is in `account_sites` and its company in `accounts`. Classifying comes after this, so site events land on the right site.
3. Classify the articles against the 19 events, in batches.
4. Fact-check each hit against the article it cites.
5. Check each hit against the allowed lists.
6. Write the hits to the event manager's category tables.
7. Copy them into `automatisor_article_categories`, which is what the feed reads.
8. Set `Visited = true` on every article of the run, as the very last step. Market Watch shows only articles with `Visited = true`, so a new story appears once it is finished, and does not change while the run is on.

## Duplicates

Many stories are on several sites. `dedupe.py` finds them and fills `automatisor_global_articles.duplicates`:

- The main article (more information, better source) holds a list of its copies: `[{"article_id", "url", "host", "title", "published_date"}]`.
- Each copy holds `{"duplicate_of": "<main article_id>"}`.

The feed shows only the main article, and shows the copies as grey "Also in" links. Copies have no tags of their own: only main articles are tagged.

For new articles (`run.py`, or `--article-ids`), a story that already has a main article keeps it. A new article about an older story becomes a copy, so the tags already written stay on a main article.

```bash
python3 -I dedupe.py                            # all articles, dry run; review output/duplicates-<time>.md
python3 -I dedupe.py --write                    # write the column
python3 -I dedupe.py --article-ids <uuid> ... --write   # new articles only, against the rest
```

How it works: likely pairs first (same company, and the same title, or within 14 days with a similar title or a shared signal). Then the model judges if each pair reports the same event; answers are kept in `output/duplicate-pairs.jsonl`, so a pair is judged once. Matched pairs are joined into groups, and the model picks each group's main article. An article the model judged a different event from the main article leaves the group.

## Review (property pages, signal groups, facilities)

`review_articles.py` reads every main article once (copies are skipped) and answers three questions (`prompts/review_article.md`):

- Is it a property page (a listing, lease comps, a project profile, an import-record page)? With `--write` those are deleted, with their rows in `automatisor_article_categories` and their copies, after a backup to `output/property-pages-backup-<time>.json`. Sites are not touched.
- Which signal groups does it carry (timing, pain, readiness, fit), and in one sentence why? In the report only, for now: Market Watch shows every story.
- Is it about one facility, and where? Google completes the address (geocoding for a street, Places for a named facility). A match with the account's sites sets `site_id`; otherwise the full address goes on the article, so the story is placed on the map and Save makes it a facility. Only an address that Google confirms is written.

```bash
python3 -I review_articles.py                   # all main articles, dry run; review output/review-<time>.md
python3 -I review_articles.py --write           # write
```

Answers are kept in `cache/article-reviews.jsonl` and `cache/google-places.jsonl`, so a rerun only asks for new articles.

The classification works like the event manager's Method 1 (M1) for press releases (`Event_manager/event_manager/event_classifier/tub_classifier.py`, the link-source path):

- Articles are classified in batches of up to 15 for one company and site.
- Each batch runs once per event category.
- The model returns one item per article that supports an event.
- Each item is fact-checked against the article it cites before it is written.

The article text cache is in `cache/` (not in git). The backfill scripts and their judged and undo files are in `migration/legacy/` (local only, not in git).

## Folders

| Path | What it holds |
|---|---|
| `prompts/title_summary.md` | Title, summary, date and scope for one article. It also says if the article is about the company. |
| `prompts/classify_system.md` | The system prompt for classification, based on the event manager's. |
| `prompts/classify_batch.md` | The message for one batch: the target entity, the articles, the events of one category, and the output format. |
| `prompts/fact_check.md` | The event manager's fact-check prompt, with a JSON output section. |
| `queries/` | The 19 events, one file per event table, the same layout as the event manager's `queries/*_queries.py`. Each event has its rubrics, rules, the facts to mention, and how to fill the status, value and vendor. `spec.json` holds the lists the prompts use (the database's category table is `automatisor_category_spec`). |
| `pipeline/` | The steps: `articles.py` (select, text, title and summary), `classify.py`, `fact_check.py`, `validate.py`, `write_events.py`, `duplicates.py`, `city_zip.py` (the zip of a story that names only a city, so Market Watch can place it), and `clients.py` (OpenAI, Supabase, Exa). |
| `dedupe.py` | The command line for duplicates. |
| `ingest/` | Loads articles into `automatisor_global_articles` (Node). See `ingest/README.md`. |
| `cache/` | The Exa text of each article, one JSON line per page (not in git). |
| `daily.py` | The morning job: collect, then `run.py --write --migrate`, then a report. |
| `Dockerfile` | The morning job as a container (see Deploy). |
| `run.py` | The command line for the pipeline. |
| `review_articles.py` | Property pages, signal groups and facility addresses for every main article. |
| `check_links.py` | Opens every article link like a browser and reports broken ones (404, removed, empty, sent to the home page). Many news sites refuse scripts (403/429): those are listed as blocked, not broken; Exa having the page's text shows the article exists. Report: `output/link-check-<time>.md`. |
| `link_sites.py` | Gives every main article with a full street address a site: Google Maps confirms the address, then the account's site at that address is used, or a new site (and account, found by the company's website) is created. Market Watch shows Add Facility only for an article with a site. `run.py --write` runs it (after `review_articles.py`) for the articles of the run; on its own: dry run, then `--write`. |
| `migration/recheck_missed_tags.py` | Classifies each main article on its own, to find events the batched run missed. A fact is added only in a category the article has no tag of yet. `--since 2026-12-03` (dry run), then `--write`. |
| `pipeline/migrate_events.py` | The daily "save tags" step: event rows → `automatisor_article_categories`, in the v2 shape. `run.py --migrate` runs it. |
| `migration/` | One-off clean-up scripts and the SQL already run on the database. Not in git: it stays on the machine that has it. |
| `docs/` | Reference: `category-reference.md` (status, value and vendor for each category), the table docs, the queries doc and the vendor events doc. |
| `output/` | Run reports, backups, undo files, `processed.jsonl` and the saved model answers (`duplicate-pairs.jsonl`, `standardize-answers.jsonl`). Not in git: they stay on the machine that ran them. In the container they go when it stops; the report is in the log. |

## Events and tables

Each event is written to the table of its category, as the event manager does.

| Table | Events |
|---|---|
| `account_event_business` | 1 New facility, 2 Job creation, 5 Volume growth, 7 Leadership, 9 Acquisitions, 13 Layoffs, 16 Facility expansion |
| `account_event_finance` | 3 Government incentive, 4 Investments over $100k, 8 Ownership change |
| `account_event_customer` | 6 New customer win |
| `account_event_labor` | 10 Labor scarcity, 11 Peak season hiring, 12 Labor unions |
| `account_event_operational` | 14 Automation, 15 Supply chain software, 17 Site size, 18 Operation type, 19 Inventory type |

**One row per group of articles.** Each event row covers one company, site and event type, with one `metadata.source_values` entry per supporting article. That entry also holds the news feed fields: `article_id`, `category_status`, `category_value`, `category_vendor` and `category_value_text`.

**`extraction_method`** is `newsfeed_classifier`, so these rows can be told apart from the event manager's own rows.

**The event type comes from the event's first event type, with two exceptions:**
- Category 15 uses the event type for the kind of software. For example, `tms` is "TMS detector" and `wms` is "WMS age/upgrade history".
- Category 7 is "Supply chain leadership appointment detector" for supply chain, logistics, distribution and fulfillment roles. It is "Operations leadership appointment detector" for the rest.

**Site or company:** an account-only event, such as an acquisition, is stored with `site_id` null, as the event manager does.

**Which rubric runs:**
- A site article runs all 19 events. It uses the site rubric when an event has one, and the account rubric otherwise.
- An account article runs every event with an account rubric. Site size and operation type need a site, so they don't run for it.

## Run

Keys come from the environment, or the ABM-poc root `.env` (`VITE_OPENAI_API_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GOOGLE_MAPS_API_KEY`, and `EXA_API_KEY`). It uses only the standard library, so there are no packages to install.

```bash
cd newsfeed-main-prod
python3 -I run.py --limit 20                   # dry run: the 20 newest articles with no categories
python3 -I run.py --article-ids <uuid> <uuid>  # dry run on chosen articles
python3 -I run.py --write                      # write title/summary and the event tables
python3 -I run.py --write --migrate            # and copy into automatisor_article_categories
```

A dry run reads and calls the model, but writes nothing to the database. Every run saves `output/run-<time>.json`, with every hit, the fact-check verdicts and the event rows it would write.

`output/processed.jsonl` is a log of the articles a `--write` run handled. What is run is decided by `Visited` alone. An article whose event rows a stopped run already wrote is not classified again: the next run copies its tags and sets `Visited`.

## Checks on each hit

1. **Fact check.** The claim (the text, value, vendor and status) is checked against the cited article only. A hit that isn't `supported` is not written, but it stays in the run file.
2. **Allowed lists.** The status and value are checked against the prompts' lists (`queries/spec.json`). A hit outside a list is written with `metadata.validation_flags`, and the migration doesn't copy it. The vendor is checked against `automatisor_category_spec` when the tag is written: a new vendor goes in its `allowed_values`.

## First test

A dry run on 4 articles that the backfill already covered gave these results:

- **22 hits.** All 22 passed the fact check and fit the lists. They would make 15 event rows.
- **18 of the 26 backfill rows came out the same.**
- **4 rows differed in detail:** 2 incentive types (`grant` became `other` or `unknown`), one investment status (`planned` became `in_progress`) and one inventory status (`planned` became `present`).
- **4 rows were not found.**
  - 3 are inventory type for AutoZone articles. Those articles don't name the goods, and the backfill used the company name. The pipeline only uses facts the article states.
  - 1 is a job count from a news story, not from an economic development announcement.

The batch call puts one category's events in each prompt. That's cheaper than the backfill, which asked about one category per article, but a little less thorough. Review a sample of the first real run before you run it on everything.

## Tags on the v2 spec (2026-11-30)

`automatisor_article_categories` follows `automatisor_category_spec`: each tag has `spec_id`,
the v2 `category_name`, `sub_type_category` and `category_value`. `automatisor_category_values`
stays a separate table and is not written by this pipeline.

The classifier still answers with the old 19 categories (`queries/`, `queries/spec.json`); the first category table was dropped on 2026-12-03, and the v2 table took its name, `automatisor_category_spec`.
The last step (`pipeline/migrate_events.py`) turns each answer into the v2 shape with
`pipeline/to_v2.py` and checks it against the v2 spec before writing. The old tags were moved once
with `migration/standardize_article_categories.py` (backup in `output/article-categories-backup-*.json`).

## Deploy the morning job (AWS)

The job runs once a day as a container that starts, works for about two hours, and stops. On AWS that is an ECS
Fargate task started by EventBridge Scheduler: no server runs between mornings. Region `us-east-1`, as the rest of
the app (`src/Docs/AWS_AMPLIFY_ECS_DEPLOYMENT_PLAYBOOK.md`).

**1. Try it on your machine** (from the ABM-poc folder):

```bash
docker build -t newsfeed-daily newsfeed-main-prod
docker run --rm --env-file .env newsfeed-daily                 # dry run: prints the watch list
docker run --rm --env-file .env newsfeed-daily --go --max-zips 1 --max-sites 1 --max-accounts 1   # small real run
```

**2. Push the image to ECR:**

```bash
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REPO=$ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/newsfeed-daily
aws ecr create-repository --repository-name newsfeed-daily --region us-east-1     # once
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin $ACCOUNT.dkr.ecr.us-east-1.amazonaws.com
docker build --platform linux/amd64 -t $REPO:latest newsfeed-main-prod
docker push $REPO:latest
```

**3. The keys:** one Secrets Manager secret (for example `newsfeed-daily`) with the five keys as JSON:
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `EXA_API_KEY`, `VITE_OPENAI_API_KEY`, `VITE_GOOGLE_MAPS_API_KEY`.

**4. The task definition** (ECS, Fargate): the image above, 1 vCPU and 2 GB, the `ecsTaskExecutionRole` (it must be
allowed to read the secret), logs to CloudWatch (`awslogs`, group `/ecs/newsfeed-daily`), command `["--go"]`, and
each key as a task secret: `valueFrom` = `arn:aws:secretsmanager:us-east-1:<account>:secret:newsfeed-daily-XXXXXX:EXA_API_KEY::`
(one line per key). The task needs internet access (a public subnet with a public IP, or a NAT gateway).

**5. The schedule:** EventBridge Scheduler, `cron(0 10 * * ? *)` (10:00 UTC, 5 AM Eastern), target "ECS RunTask"
with that task definition, launch type Fargate, the subnet and security group (outbound only), and a role that may
run the task. Turn off retries: a second copy at the same time would process the same articles.

**After a code change:** build and push the image again (step 2). The next morning's run uses it; the task
definition and the schedule stay as they are (they point at `:latest`).

**Did it work?** CloudWatch log group `/ecs/newsfeed-daily`: the report is at the end of each run. A failed step
makes the task exit with code 1, which ECS shows as a failed task (an EventBridge rule on "ECS Task State Change"
with a non-zero exit code can send an email).
