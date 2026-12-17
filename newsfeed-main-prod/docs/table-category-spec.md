# Table: automatisor_category_spec

The fixed list of the 19 news feed categories, one row per category. The plan (`../plan.excalidraw`) calls this table `categories_spec`.

- **To create it:** run `create-category-spec.sql` in the Supabase SQL editor.
- **To add the status and vendor columns:** run `add-status-vendor-columns.sql` once. It also fills all the lists.
- **To fill the lists again after a change:** run `fill-category-spec.sql`. It is safe to run again.
- **The reference for the status, value and vendor of each category** is `category-status-proposal.md`.
- **The rows** are also in `categories.json`.
- **The value types** started from `spec.json`, the event manager's value spec, and were then checked against the rows migrated into `automatisor_article_categories`.

Other tables point to it by `category_id`:

- `automatisor_article_categories.category_id` (see `table-article-categories.md`)
- `automatisor_global_articles.category_ids` (`uuid[]`), the list of categories found in each article

## Columns

| Column | Type | Null | Meaning |
|---|---|---|---|
| `category_id` | uuid | no | Primary key, made by the database. The numbers 1–19 in `category-queries.md` are only for reading; scripts match a category by `category_name`. |
| `category_name` | text | no | Unique. For example "Facility expansion detector". |
| `category_group` | text | yes | `timing`, `pain`, `readiness` or `fit`. |
| `scope` | text | no | `account`, `site` or `both`. It says which rubric in `category-queries.md` can run. |
| `source_category` | text | no | `Business`, `Finance`, `Customer`, `Labor` or `Operational`, as in the event manager. |
| `subcategory` | text | yes | The subcategory from `spec.json`, such as "Physical Attributes". |
| `source_event_types` | text[] | no | The event manager event types this category comes from. Two names for category 7. Empty for category 16, which is new. |
| `data_type` | text | yes | The type of `category_value`: `enum`, `number` or `text`. |
| `allowed_values` | text[] | yes | For an `enum`: the only values that `category_value` can take. Null for `number` and `text`. |
| `status_values` | text[] | yes | The values that `category_status` can take in this category, from `planned`, `in_progress`, `present`, `cancelled` and `unknown`. |
| `vendor_values` | text[] | yes | The values that `category_vendor` can take. Only categories 14 and 15 have a list. Null for the others. |
| `created_at` | timestamptz | no | Set on insert. |
| `updated_at` | timestamptz | no | Set on insert and on each change. |

The table has no unit column. The unit of each number is fixed per category and is listed below and in `category-queries.md`.

The rubrics are not in this table. They are in `category-queries.md` and `judge_category.py`.

## How the value type is used

The model returns `category_value`. The script that writes the row checks it against this table:

- **number:** digits only, no units or commas, in the category's unit. "about 250,000 square feet" is `250000`. "$40 million" is `40000000`. It can be cast with `category_value::numeric`.
- **enum:** exactly one of `allowed_values`. Any other value is rejected.
- **text:** free text, such as a customer name.

`category_value` can be null in every category when the article reports the category but not the value.

## The 19 rows

| # | category_name | group | scope | status_values | data_type | unit or allowed values |
|---|---|---|---|---|---|---|
| 1 | New facility opening detector | timing | account | planned, in_progress, present, cancelled, unknown | enum | manufacturing, distribution_center, fulfillment_center, cross_dock, storage_only, returns_center, other, unknown |
| 2 | Economic development job creation announcement detector | timing | both | planned, present, unknown | number | jobs |
| 3 | Government incentive detector | timing | both | planned, present, cancelled, unknown | enum | tax_abatement, tax_credit, grant, training_grant, loan, ftz, other, unknown |
| 4 | Investments more than $100k | timing | account | planned, in_progress, present, cancelled, unknown | number | US dollars |
| 5 | Volume growth signal | timing | both | planned, present, unknown | enum | up, flat, down |
| 6 | New customer win detector | timing | account | planned, present, unknown | text | the customer's name |
| 7 | Operations / supply chain leadership appointment | timing | account | planned, present, unknown | enum | operations, supply_chain, logistics, distribution, fulfillment, other |
| 8 | Recent ownership change detector | timing | account | planned, present, cancelled, unknown | enum | acquired, sold, merger, spin_off, ipo, recapitalization, management_buyout, other |
| 9 | Acquisitions | timing | account | planned, present, cancelled, unknown | enum | company, business_unit, facility, other |
| 10 | Mentions about labor scarcity/challenges | pain | both | planned, present, unknown | enum | low, mild, high, severe |
| 11 | Peak season hiring spike detector | pain | both | planned, present, unknown | number | seasonal hires |
| 12 | Legal cases/mentions with labor unions | pain | both | planned, in_progress, present, unknown | enum | organizing, election, strike, labor_board_case, lawsuit, contract, other |
| 13 | layoffs/downsizing | pain | both | planned, present, unknown | enum | layoff, facility_closure, furlough, other |
| 14 | Automation deployment age/history | readiness | both | planned, in_progress, present, cancelled, unknown | enum | asrs, amr, conveyor_sortation, robotic_picking, palletizing, truck_unloading, packing, voice_picking, automated_receiving, autonomous_delivery, production_line, other, unknown. Vendor: 35 vendors in `vendor_values`. |
| 15 | WMS age/upgrade history | readiness | both | planned, in_progress, present, cancelled, unknown | enum | wms, wes, wcs, lms, oms, tms, erp, other, unknown. Vendor: 35 vendors in `vendor_values`. |
| 16 | Facility expansion detector | timing | both | planned, in_progress, present, cancelled, unknown | number | square feet added |
| 17 | Site size detector | fit | site | planned, present | number | square feet |
| 18 | Warehouse operation type classifier | fit | site | planned, present, cancelled, unknown | enum | manufacturing, distribution_center, fulfillment_center, cross_dock, storage_only, returns_center, other, unknown |
| 19 | Inventory type | fit | both | planned, present, cancelled, unknown | enum | frozen_refrigerated_food, grocery_food, food_ingredients, general_merchandise, apparel_footwear, health_beauty, pharma_medical, auto_parts, home_goods, furniture_bulky, jansan_packaging, industrial_products, electronics, other, unknown |

Some allowed values have no rows yet, such as `flat`, `down`, `loan`, `storage_only` and `furlough`. They stay in the list because articles can report them.

## Where the rows differ from spec.json

One article cannot always give the value that `spec.json` asks for, and the migration showed where the lists were too small:

- **1. New facility:** `closed` is removed. A closure belongs to "layoffs/downsizing".
- **6. Customer win:** `spec.json` has `won` or `rumored`. A found row already means won, so the value is the customer's name, and the type is `text`.
- **8. Ownership change:** `merger`, `spin_off` and `recapitalization` are added. Before, these were 12 of 35 rows under `other`, such as Imperial Dade with BradyPLUS and the GE HealthCare spin-off.
- **11. Peak season hiring:** `spec.json` says yes or no. A found row already means yes, so the value is the number of hires.
- **14. Automation deployment:** `spec.json` makes this an age in years, worked out from several rows. The value is the main kind of system instead, such as `asrs` or `amr`. The vendor is in `category_vendor` and the stage is in `category_status`. `other` means automation is used but the article does not say which kind. `unknown` means the article does not make clear that automation is used.
- **15. WMS:** `spec.json` makes this an age in years. The category now covers all supply chain software, and takes in the event manager's TMS, OMS, LMS, WCS and ERP detectors. The value is the kind of software (`wms`, `wes`, `wcs`, `lms`, `oms`, `tms`, `erp`), and the vendor is in `category_vendor`. The name stays "WMS age/upgrade history".
- **Status in every category:** the stage that some values used to hold (`announced`, `completed`, `open`, `appointed` and so on) is now in `category_status`. Categories 1, 7, 9, 12 and 13 got a new value: the facility type, the function, what was bought, the event type and the layoff type.
- **16. Facility expansion:** not in `spec.json`. The value is the square feet added.
- **19. Inventory type:** `spec.json` lists stages (`raw_material`, `wip`, `finished_goods`, `spare_parts`, `returns`). 228 of 272 rows were `finished_goods`, so the value is now the kind of goods instead, such as `frozen_refrigerated_food` or `auto_parts`. Temperature-controlled food has its own value because it changes which automation fits.
