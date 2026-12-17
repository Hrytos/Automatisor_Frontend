# Reference: status, value and vendor for each category

Each row in `automatisor_article_categories` describes one category found in one article. A row has three short fields for queries:

- **`category_status`:** what stage the event is at, such as `planned` or `present`. The same five words are used in every category.
- **`category_value`:** the detail from the category's allowed list, such as `asrs` or `fulfillment_center`, or a number such as `250000`.
- **`category_vendor`:** the vendor, such as `symbotic` or `manhattan`. Only categories 14 (automation) and 15 (WMS) use it.

`category_value_text` keeps the one or two sentences for the feed, with all the details.

## Example queries

```sql
-- Live Manhattan WMS sites
where category_name = 'WMS age/upgrade history'
  and category_status = 'present' and category_value = 'wms' and category_vendor = 'manhattan';

-- Every company that is putting in a new TMS, from any vendor
where category_name = 'WMS age/upgrade history' and category_status = 'planned' and category_value = 'tms';

-- Planned Symbotic AS/RS projects
where category_name = 'Automation deployment age/history'
  and category_status = 'planned' and category_value = 'asrs' and category_vendor = 'symbotic';

-- Fulfillment operations that were cancelled
where category_name = 'Warehouse operation type classifier'
  and category_status = 'cancelled' and category_value = 'fulfillment_center';

-- Every planned project in any category
where category_status = 'planned';

-- Facility expansions of 100,000 sq ft or more that are under way
where category_name = 'Facility expansion detector'
  and category_status = 'in_progress' and category_value::numeric >= 100000;
```

## The columns

**`automatisor_article_categories`:**

| Column | Type | Holds |
|---|---|---|
| `category_status` | text | The status. Must be in the category's `status_values`. |
| `category_value` | text | The value. It follows the category's `data_type`: one of `allowed_values` for an enum, digits only for a number, free text for text. |
| `category_vendor` | text | The vendor. Must be in the category's `vendor_values`. Null in every category except 14 and 15. |
| `category_value_text` | text | The sentences for the feed. |

**`automatisor_category_spec`:** one row per category, with the lists the columns above must follow.

| Column | Type | Holds |
|---|---|---|
| `data_type` | text | `enum`, `number` or `text`. The type of `category_value`. |
| `allowed_values` | text[] | The values for an enum. Null for a number or text. |
| `status_values` | text[] | The statuses the category can use. |
| `vendor_values` | text[] | The vendors. Null except for categories 14 and 15. |
| `source_event_types` | text[] | The event manager event types the category comes from. |

The table has no check rules, so the script that writes rows must check each field against these lists.

## The status list

| Status | Meaning |
|---|---|
| `planned` | Announced or expected, not started yet. |
| `in_progress` | Started but not finished, such as under construction, being installed, or a case still open. |
| `present` | Done, live or in place now. |
| `cancelled` | Stopped before it finished or taken away, such as a terminated deal, a withdrawn incentive, or a fulfillment operation that was closed. |
| `unknown` | The article does not say the stage. |

A category uses only the statuses that make sense for it.

## `other` and `unknown`

These two words mean the same thing in every list:

- **`other`:** the thing is there, but the article does not say which kind or which vendor.
- **`unknown`:** the article does not make clear that the thing is there.

A newly named kind or vendor is added to the list. It is never stored as `other`.

## The 19 categories

| # | Category name | Status values | Value type | Allowed values or unit |
|---|---|---|---|---|
| 1 | New facility opening detector | planned, in_progress, present, cancelled, unknown | enum | The facility type: manufacturing, distribution_center, fulfillment_center, cross_dock, storage_only, returns_center, other, unknown |
| 2 | Economic development job creation announcement detector | planned, present, unknown | number | Jobs |
| 3 | Government incentive detector | planned, present, cancelled, unknown | enum | tax_abatement, tax_credit, grant, training_grant, loan, ftz, other, unknown |
| 4 | Investments more than $100k | planned, in_progress, present, cancelled, unknown | number | US dollars |
| 5 | Volume growth signal | planned, present, unknown | enum | up, flat, down |
| 6 | New customer win detector | planned, present, unknown | text | The customer's name |
| 7 | Operations / supply chain leadership appointment | planned, present, unknown | enum | The function: operations, supply_chain, logistics, distribution, fulfillment, other |
| 8 | Recent ownership change detector | planned, present, cancelled, unknown | enum | acquired, sold, merger, spin_off, ipo, recapitalization, management_buyout, other |
| 9 | Acquisitions | planned, present, cancelled, unknown | enum | What was bought: company, business_unit, facility, other |
| 10 | Mentions about labor scarcity/challenges | planned, present, unknown | enum | low, mild, high, severe |
| 11 | Peak season hiring spike detector | planned, present, unknown | number | Seasonal hires |
| 12 | Legal cases/mentions with labor unions | planned, in_progress, present, unknown | enum | organizing, election, strike, labor_board_case, lawsuit, contract, other |
| 13 | layoffs/downsizing | planned, present, unknown | enum | layoff, facility_closure, furlough, other |
| 14 | Automation deployment age/history | planned, in_progress, present, cancelled, unknown | enum | The kind of system, see below. Also has a vendor. |
| 15 | WMS age/upgrade history | planned, in_progress, present, cancelled, unknown | enum | The kind of software, see below. Also has a vendor. |
| 16 | Facility expansion detector | planned, in_progress, present, cancelled, unknown | number | Square feet added |
| 17 | Site size detector | planned, present | number | Square feet |
| 18 | Warehouse operation type classifier | planned, present, cancelled, unknown | enum | manufacturing, distribution_center, fulfillment_center, cross_dock, storage_only, returns_center, other, unknown |
| 19 | Inventory type | planned, present, cancelled, unknown | enum | frozen_refrigerated_food, grocery_food, food_ingredients, general_merchandise, apparel_footwear, health_beauty, pharma_medical, auto_parts, home_goods, furniture_bulky, jansan_packaging, industrial_products, electronics, other, unknown |

### What the status means in each category

- **1. New facility:** `planned` is announced, `in_progress` is under construction, `present` is open, and `cancelled` is called off.
- **2. Job creation:** `planned` is jobs to be created. `present` is jobs already filled.
- **3. Government incentive:** `planned` is proposed or pending a vote. `present` is approved or awarded. `cancelled` is withdrawn or clawed back.
- **4. Investments:** the stage of the project the money is for.
- **5. Volume growth:** `planned` is a forecast. `present` is growth that has been reported.
- **6. Customer win:** `planned` means the deal is signed but the work hasn't started. `present` means the work is running.
- **7. Leadership:** `planned` is announced with a later start date. `present` is in the role. A departure with a named replacement is stored as the replacement's appointment.
- **8 and 9. Ownership change and acquisitions:** `planned` is announced or pending. `present` is completed. `cancelled` is terminated.
- **10. Labor scarcity:** `planned` is an expected shortage. `present` is a current one.
- **11. Peak hiring:** `planned` is announced hiring. `present` is hires already made.
- **12. Labor unions:** `planned` is a threatened strike or a scheduled vote. `in_progress` is an open case, a drive or a strike. `present` is finished: settled, decided or dismissed.
- **13. Layoffs:** `planned` is announced. `present` is done. A rumor is `unknown`.
- **14, 15 and 16. Automation, WMS and expansion:** `planned` is selected or announced, `in_progress` is being installed or built, `present` is live or finished, and `cancelled` is called off.
- **17. Site size:** `planned` is the size of a building not built yet. `present` is an existing building.
- **18. Operation type:** `planned` is an operation the site will add, such as a new fulfillment operation. `present` is what the site does now. `cancelled` is an operation that was closed or dropped at the site.
- **19. Inventory type:** `planned` is goods the site will start to handle. `present` is goods it handles now. `cancelled` is goods it stopped handling.

### Labor scarcity levels (category 10)

| Value | Meaning |
|---|---|
| `low` | A small shortage, or a shortage that is easing. |
| `mild` | Some difficulty in hiring or keeping workers. |
| `high` | The shortage hurts operations, for example unfilled shifts, high turnover or a large wage increase to attract workers. |
| `severe` | The shortage stops or limits operations, for example a closed line, missed orders or a delayed opening. |

## Vendors (categories 14 and 15)

`category_vendor` is the company that makes the main system, written in lowercase with underscores. These rules apply to both categories:

- **If several vendors are named,** the vendor of the main system is used. That is the same system as `category_value`. The other vendors stay in `category_value_text`.
- **A product name becomes its vendor.** For example, Oracle OTM is `oracle` and SAP EWM is `sap`. The product name stays in `category_value_text`.
- **`homegrown`** means the company built the system itself.
- **`other`** means the article doesn't name the vendor.
- **A vendor that isn't in the list yet is added to `vendor_values`.**

Some vendors, such as Dematic, Knapp and Swisslog, make both automation and control software. They can appear in both categories.

### 14. Automation deployment: the kind of system

| Value | Meaning |
|---|---|
| `asrs` | Automated storage and retrieval: cranes, shuttles, mini-loads, cube storage and goods-to-person storage, when the article names or describes it. A vendor name alone (such as Symbotic) is `other`. |
| `amr` | Mobile robots, AGVs, autonomous forklifts and pallet jacks, such as Locus, OTTO, Vecna or Fox Robotics. |
| `conveyor_sortation` | Conveyors, sorters and put walls. |
| `robotic_picking` | Robot arms or stations that pick items, cases or layers. |
| `palletizing` | Robotic palletizing, depalletizing and pallet building. |
| `truck_unloading` | Robots that load or unload trailers. |
| `packing` | Automated packing, bagging, void fill or box closing. |
| `voice_picking` | Voice-directed picking. |
| `automated_receiving` | Camera or vision systems that automate receiving. |
| `autonomous_delivery` | Driverless trucks or drones. |
| `production_line` | Automated processing or manufacturing lines. |
| `other` | Automation is used or planned, but the article does not say which kind. |
| `unknown` | The article does not make clear that automation is used or planned. |

When several systems are named, the value is the one the article stresses most, or else the first one named.

### 14. Automation deployment: vendors

If only the integrator is named, the integrator is the vendor, for example `bastian` or `vargo`.

| Vendor | Makes |
|---|---|
| `symbotic`, `witron`, `autostore`, `alert_innovation`, `fabric`, `exotec`, `swisslog`, `tgw`, `hk_systems`, `cartesian_kinetics` | Storage and retrieval systems |
| `knapp`, `dematic`, `honeywell_intelligrated`, `vanderlande` | Storage, conveyor, sortation and control systems |
| `locus`, `vecna`, `otto` (OTTO Motors), `fox_robotics`, `prime_robotics` | Mobile robots and autonomous forklifts |
| `cimcorp`, `kindred`, `kuka` | Picking and palletizing robots |
| `contoro` | Truck unloading robots |
| `kargo` | Automated receiving |
| `vangard` | Voice picking |
| `gatik` | Autonomous delivery trucks |
| `ranpak`, `sparck` (Sparck Technologies) | Packing machines |
| `marel` | Food processing lines |
| `grand_junction` | Sortation and route software |
| `korber` | Layer picking |
| `vargo`, `bastian`, `ahs` (Advanced Handling Systems), `hoj_innovations` (HOJ Innovations) | Integrators |
| `homegrown` | Built by the company |
| `other` | The article does not name the vendor |

### 15. WMS: the kind of software

The category covers supply chain software, not only WMS. It takes in the event manager's TMS, OMS, LMS, WCS and ERP detectors, so their names are in `source_event_types`. The category keeps its name.

| Value | Meaning | Event manager detector |
|---|---|---|
| `wms` | Warehouse management system | WMS age/upgrade history |
| `wes` | Warehouse execution system, which plans the work across people and automation, such as Vargo COFE | none |
| `wcs` | Warehouse control system, which runs the conveyors, sorters and robots | WCS detector |
| `lms` | Labor management system | LMS detector |
| `oms` | Order management system | OMS detector |
| `tms` | Transportation management system | TMS detector |
| `erp` | Enterprise resource planning system | ERP detector |
| `other` | Other supply chain software that the article names, such as a yard management system | none |
| `unknown` | The article does not make clear which kind of system it is | none |

### 15. WMS: vendors

The list joins the `spec.json` vendor lists of the six detectors and the vendors that the current rows name.

| Vendor | Makes |
|---|---|
| `manhattan` | wms, oms, lms |
| `blue_yonder` (also JDA) | wms, tms, lms |
| `sap` | wms, tms, oms, lms, erp |
| `oracle` | wms, tms, oms, erp |
| `korber` (also HighJump) | wms |
| `infor` | wms, erp |
| `softeon`, `veracore`, `boltrics` | wms |
| `mercurygate`, `descartes` | tms |
| `salesforce` | oms |
| `ukg` | lms |
| `honeywell_intelligrated`, `dematic`, `swisslog`, `vanderlande`, `knapp` | wcs |
| `microsoft_dynamics`, `netsuite`, `epicor`, `vai` | erp |
| `e2open`, `leanlogistics`, `grand_junction` | tms |
| `easy_metrics` | lms |
| `deck_commerce` | oms |
| `vargo` | wes |
| `turvo`, `wisetech` (CargoWise), `smart_software`, `amber_road`, `marel` | other supply chain software: visibility, freight forwarding, demand planning, trade compliance, food plant software |
| `homegrown` | Built by the company |
| `other` | The article does not name the vendor |

## Files

| File | What it does |
|---|---|
| `add-status-vendor-columns.sql` | Adds `category_status` and `category_vendor` to `automatisor_article_categories`, and `status_values` and `vendor_values` to `automatisor_category_spec`. Then it fills all the lists for the 19 categories. Run it once in the Supabase SQL editor. It is safe to run again. |
| `fill-category-spec.sql` | Fills only the lists, with the same values. Use it after a list changes. |
| `judge_category.py` | The prompt for each category. |
| `output/automation-status-before.json` | The old `planned` and `present` values of the automation rows. They are used to fill the automation status. |
| `output/wms-vendor-before.json` | The old WMS values from before the vendor change. |

## Migration steps

| Step | What happened | State |
|---|---|---|
| 1 | `category_status` and `category_vendor` were added to `automatisor_article_categories`. `data_type`, `allowed_values` and `source_event_types` were updated in the spec table. | Done |
| 1b | `status_values` and `vendor_values` were added to `automatisor_category_spec` and filled for all 19 categories. They match `fill-category-spec.sql`. | Done |
| 2 | `category_status` was filled for all rows from `category_value_text`. 16 leadership rows that the model marked `unknown` were set to `present`, because each says the person was hired or appointed. | Done |
| 3 | The stage was moved out of `category_value` in categories 1, 7, 9, 12 and 13, and the new value was filled. | Done |
| 4 | Category 10 was checked against the four levels: 16 `mild`, 3 `severe` and 2 `high`. Of the 6 old `severe` rows, 2 became `high` and 1 became `mild`. | Done |
| 5 | Automation: the vendor was filled, 3 by hand (`vangard` for AccuSpeech, `other` for Sedlak, a consulting firm). The status started from `output/automation-status-before.json`. | Done |
| 6 | WMS: the vendor was moved to `category_vendor`. | Done |
| 7 | Software: the judge ran again over 158 candidates, from the TMS, OMS, LMS, WCS and ERP event rows and a keyword scan. 84 were found, 9 were removed in review and 5 were fixed by hand (`output/wms-review-fixes.json`). 75 rows are in the table, up from 26. | Done |
| 7b | Acquisitions are US only: the business, unit or facilities that were bought must be in the US or have operations there. 31 of 205 rows were removed: 29 deals only outside the US (mostly Lineage cold storage in Canada, Europe and Asia-Pacific, and GE HealthCare in Europe and Canada) and 2 found in review (Intelligent Ultrasound, UK, and Emergent Cold, Asia-Pacific). 174 rows are left. The removed rows are in `output/acquisition-non-us-removed.json`. | Done |
| 7c | Layoffs are US only: the jobs cut or the sites closed must be in the US, or include US jobs or sites. 1 of 59 rows was removed: Target closing its 133 Canadian stores (2015). The 18 rows with no place stated are corporate, supply chain or store cuts at US companies and stay. The removed row is in `output/layoffs-non-us-removed.json` (in `migration/legacy/output/`). | Done |
| 8 | `judge_category.py`, `insert_judged.py`, `categories.json`, both SQL files, `category-queries.md`, `table-category-spec.md`, `table-article-categories.md` and `../automation_vendor_events.md` were updated to match this doc. | Done |

The 9 software rows removed in review:

- 6 rows where only a device or robot connects to the WMS: the Kargo cameras at Lineage and the Vecna robot software at GEODIS. These are already in category 14.
- Costco's Boostr OMS, which is ad-sales software for its retail media business.
- G&B Fulfillment's "ERP integration", which is its clients' systems.
- A GEODIS plan to make "advancements to warehouse management systems", with no system named.

### Undo files

| File | Holds |
|---|---|
| `output/status-migration-before.json` | `category_value`, `category_status` and `category_vendor` of all 1,714 rows before steps 2 to 6. |
| `output/automation-status-before.json` | The old `planned` and `present` values of the automation rows. |
| `output/wms-vendor-before.json` | The WMS values before the vendor change. |
| `output/wms-judged-v1.jsonl` | The WMS judgments under the old WMS-only rule. |

## Counts after the migration

1,732 rows across 955 articles, after the non-US acquisitions were removed. Every status, value and vendor fits its list.

| Status | Rows |
|---|---|
| `present` | 970 |
| `planned` | 682 |
| `in_progress` | 71 |
| `unknown` | 7 |
| `cancelled` | 2 |

| Category 15 software | Rows |
|---|---|
| `wms` | 31 |
| `tms` | 11 |
| `wes` | 8 |
| `oms` | 8 |
| `other` | 8 |
| `erp` | 5 |
| `lms` | 2 |
| `wcs` | 2 |
