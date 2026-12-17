# Table: automatisor_article_categories

One row for each category that an article reports. The rows come from the category prompt in `category-queries.md`. The plan (`../plan.excalidraw`) calls this table `categories`.

- **To create it:** run `create-article-categories.sql` in the Supabase SQL editor.
- An article with no categories has no rows here.
- An article with three categories has three rows.
- Like `automatisor_global_articles`, the table is shared by all teams. It has no team or user column.

## How it connects

| Column | Points to |
|---|---|
| `article_id` | `automatisor_global_articles.article_id` |
| `spec_id` | `automatisor_category_spec.spec_id` |
| `account_id` | `accounts.account_id` |
| `site_id` | `account_sites.site_id`, or null for an account article |

`account_id`, `site_id` and `company_name` are copied from the article row, and `category_name` from `automatisor_category_spec`. This lets the feed filter without a join. Deleting an article, account or site also deletes its rows here. On 2026-12-03 the first category table and the `category_id` column were removed (`migration/sql/drop-old-category-spec.sql`), and `automatisor_category_spec_v2` was renamed `automatisor_category_spec`.

When the rows for an article are written, the script also sets `automatisor_global_articles.category_ids` to the list of their `spec_id` values (`integer[]`).

## Columns

| Column | Type | Null | Meaning |
|---|---|---|---|
| `article_category_id` | uuid | no | Primary key. |
| `article_id` | uuid | no | The article. |
| `spec_id` | integer | yes | The category in `automatisor_category_spec`. |
| `sub_type_category` | text | yes | The sub type, one of the spec row's `sub_types`. |
| `account_id` | uuid | yes | Copied from the article. Null for a local story (no account; see `ingest/from-zip.mjs`). |
| `site_id` | uuid | yes | Copied from the article. Null for an account article. |
| `company_name` | text | yes | Copied from the article. Null when a local story names no company. |
| `category_name` | text | yes | The v2 category name, copied from `automatisor_category_spec`. |
| `category_status` | text | yes | The stage: `planned`, `in_progress`, `present`, `cancelled` or `unknown`. Must be in the category's `status_values`. |
| `category_value` | text | yes | The short value, such as `200000` or `asrs`. Null when the article states the category but not the value. |
| `category_vendor` | text | yes | The vendor, such as `symbotic` or `manhattan`. Only for categories 14 (automation) and 15 (supply chain software). Null for the others. |
| `category_value_text` | text | yes | One or two sentences for the feed, with the facts and dates that the article gives. |
| `confidence_score` | numeric(3, 2) | yes | 0 to 1, from the model. |
| `created_at` | timestamptz | no | Set on insert. |
| `updated_at` | timestamptz | no | Set on insert and on each change. |

There is one row per article and fact: `(article_id, spec_id, sub_type_category, category_value, site_id)` is unique (`migration/sql/article-categories-fact-key.sql`). A rerun replaces the row and does not add a second one.

## Status, value and vendor

The full lists and meanings are in `category-status-proposal.md`. In short:

- **`category_status`:** one of the category's `status_values`. The same five words are used in every category.
- **`category_value`:** follows `data_type` and `allowed_values` in `automatisor_category_spec`:
  - **number:** digits only, such as `200000`, so it can be cast with `category_value::numeric`.
  - **enum:** one of `allowed_values`, such as `fulfillment_center` or `tms`.
  - **text:** free text, such as a customer name.
- **`category_vendor`:** one of `vendor_values`, only in categories 14 and 15.

Example: a live Manhattan WMS is `present` / `wms` / `manhattan`.

All migrated rows fit their category's lists.

## The run script must check

The table has no check rules, so the script that writes the rows checks these:

- `site_id` belongs to the same account as `account_id`.
- `confidence_score` is between 0 and 1.
- `category_name` and `sub_type_category` match a row of `automatisor_category_spec`.
- `category_status`, `category_value` and `category_vendor` are in the category's lists.

## Example row

An article says "Acme adds 200,000 sq ft to its Dallas distribution center, with 150 new jobs, to finish in mid-2027."

| Column | Value |
|---|---|
| `category_name` | Facility expansion detector |
| `category_id` | the uuid of that category |
| `category_status` | planned |
| `category_value` | 200000 |
| `category_vendor` | null |
| `category_value_text` | Acme plans to add 200,000 sq ft to its Dallas distribution center and create 150 jobs. The work is due to finish in mid-2027. |
| `confidence_score` | 0.95 |

The same article can also get a row for job creation. That happens only when the 150 jobs come from an official or economic-development announcement, as that category's rubric requires.

## Limits to know

- **One value per category per article.** An article that names two inventory types, or two new leaders, keeps only one. To keep both, remove the unique rule or add `category_value` to it.
- **No separate event date.** A date such as "opens in mid-2027" is only in `category_value_text`. The feed sorts by the article's `published_date` in `automatisor_global_articles`.
