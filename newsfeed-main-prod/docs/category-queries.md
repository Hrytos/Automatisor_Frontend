# Category queries for the news feed

These are the queries for the 19 news feed categories. Categories 1–16 are the events in `../automation_vendor_events.md`. Categories 17–19 are the Fit group: site size, operation type and inventory type.

## How they differ from the event manager

The event manager (`Event_manager/event_manager/queries/*.py`) has three queries per category. Two of them are SerpAPI web searches. The third, `source_mode`, is the rubric that judges the evidence. The news feed does not search: the article is already in `automatisor_global_articles`. So only the rubric is needed.

Each rubric below is the event manager's `source_mode` text with these changes:

- "Find ..." now means "find in this article". The model judges one article, not search results.
- `{site_address}` is used only for a site article. For an account article, the account rubric is used.
- Each category has a **status** and a **value**, and categories 14 and 15 also have a **vendor**. The lists are in `automatisor_category_spec` (`status_values`, `data_type`, `allowed_values`, `vendor_values`), filled by `fill-category-spec.sql`. `category-status-proposal.md` is the reference for all of them.
- Each category also lists the **rules from the migration**: the cases that review showed the rubric needed to settle. `judge_category.py` uses the same rules.
- Each category lists what to **mention in the text**, such as square footage or the automation vendor. These facts go into `category_value_text`.
- Category 7 merges two leadership categories. Category 14 is widened to planned projects. Category 15 is widened from WMS to all supply chain software. Category 16 is new. Categories 17–19 come from the event manager as they are.

## How a run works

- **One model call per article.** The call checks all 19 categories at the same time. This keeps the cost at one call per article, and an article is never read twice.
- **Scope picks the rubric.** If the article row has a `site_id`, the call uses the site rubric of each category, and the account rubric when a category is account only. If the row has no `site_id`, the call uses the account rubric, and leaves out the site-only categories (17 and 18).
- **Only found categories are returned.** Each found category becomes one row in `automatisor_article_categories` (see `table-article-categories.md`).
- **Category names link the rows.** The model returns the category name. The run script looks up its `category_id` (a uuid) in `automatisor_category_spec`, and writes both to the row.

---

## The prompt

Placeholders:

- `{name}`: `accounts.company_name`
- `{site_address}`: the street address, city, state and zip from `account_sites`. Empty for an account article.
- `{title}`, `{published_date}`, `{text}`: from the article row and the saved Exa text.
- `{category_rubrics}`: for each category, the line `<category_name>: <rubric>`, then `Value: <value line>`, then the rules from the migration, then `Mention in the text: <facts>`. The rubric is the site rubric or the account rubric, as described above.

```text
You read one news article or press release about {name}. You decide which of the categories below the article reports, and you write the value and a short text for each category that you find.

## The company
Company: {name}
Site address: {site_address}

When "Site address" is empty, the article is about the company as a whole.

## The article
Title: {title}
Published date: {published_date}

{text}

## The categories
{category_rubrics}

## Rules
- Use only facts that the article states. Do not use what you know about the company from elsewhere.
- A category is found only when the article states it about {name}, or about a brand or facility of {name}. A category of another company named in the article is not found.
- One article can report more than one category. Check every category.
- When a category is not reported, leave it out. Do not return categories that are not found.
- When the rubric says to exclude something, the category is not found for that evidence.

## Output
Return one JSON object:

{
  "categories": [
    {
      "category_name": "Facility expansion detector",
      "category_status": "planned",
      "category_value": "200000",
      "category_vendor": null,
      "category_value_text": "One or two plain sentences that state the category, with the facility, numbers, names and dates the article gives.",
      "confidence": 0.9
    }
  ]
}

- "category_name": exactly as written in the list of categories.
- "category_status": the stage, as the category's "Status" line asks: one of `planned`, `in_progress`, `present`, `cancelled`, `unknown`.
- "category_value": the short value, as the category's "Value" line asks.
  - A number: digits only, with no commas or units. "about 250,000 sq ft" is "250000". "$40 million" is "40000000".
  - A list of allowed values: exactly one of them, such as "asrs" or "manhattan".
  - Text: the name the article gives, such as a customer name.
  Use null when the article states the category but not the value.
- "category_vendor": only for categories 14 and 15, as their "Vendor" line asks. Null for the others.
- "category_value_text": one or two plain sentences for the feed. Include the facts listed under "Mention in the text" when the article states them. Include the date of the event when the article gives it, such as "opens in mid-2027".
- "confidence": 0 to 1. Use 0.9 or more only when the article states the category in plain words.

Return JSON only.
```

---

## The 19 categories

### Timing

#### 1. New facility opening detector

- **Scope:** account
- **Source:** "New facility opening detector" (`business_queries.py`)
- **Account rubric:** Find an explicit opening, launch, or planned opening of a new facility by {name}. The category is not found when the article describes an existing facility's opening history, renovation, anniversary, expansion, or current operations rather than a new opening. Exclude stores or facilities opened by partners, and vague plans without a distinct new facility at a named location. An expansion of an existing facility is category 16, not this category.
- **Mention in the text:** `facility_type`, `city`, `state`, `square_feet`, `jobs`, `investment_amount`, `opening_date`
- **Value:** enum, the type of the new facility, one of: `manufacturing`, `distribution_center`, `fulfillment_center`, `cross_dock`, `storage_only`, `returns_center`, `other`, `unknown`. `fulfillment_center` ships e-commerce or direct-to-consumer orders. `storage_only` is cold storage or a warehouse that mainly stores. `unknown`: the article does not say what the facility does.
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `cancelled`, `unknown`. planned = announced; in_progress = under construction or groundbreaking done; present = open; cancelled = called off.
- **Rules from the migration:**
  - Count only warehouses, distribution and fulfillment centers, cross-docks, cold storage, plants and other logistics or production sites. Stores, offices, showrooms and headquarters are not found.
  - The facility must be in the United States.

#### 2. Economic development job creation announcement detector

- **Scope:** both
- **Source:** "Economic development job creation announcement detector" (`business_queries.py`)
- **Site rubric:** Find an official or economic-development announcement that {name} will create a stated number of jobs at or tied to the facility at "{site_address}". Exclude current employee counts, general hiring, indirect jobs, announcements for another location, and jobs created by another company.
- **Account rubric:** Find an official or economic-development announcement that {name} will create a stated number of jobs. Exclude current employee counts, general hiring, indirect jobs, and jobs created by another company.
- **Mention in the text:** `jobs`, `investment_amount`, `city`, `state`, `announcing_agency`, `incentive_amount`
- **Value:** number, digits only, in jobs
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = jobs to be created; present = jobs already filled.
- **Rules from the migration:**
  - The announcement must come from the company, a government or an economic-development group, and be tied to a facility project. Store openings and seasonal hiring are not found.
  - The jobs must be in the United States.

#### 3. Government incentive detector

- **Scope:** both
- **Source:** "Government incentive detector" (`Financial_queries.py`)
- **Site rubric:** Find an explicit grant, tax credit, subsidy, or government incentive awarded or approved for {name} in connection with the facility at "{site_address}" or its city, county, or state. Exclude tax refunds from disputes, ordinary deductions, public contracts, incentives tied to another location, and incentives awarded to another company.
- **Account rubric:** Find an explicit grant, tax credit, subsidy, or government incentive awarded or approved for {name}. Exclude tax refunds from disputes, ordinary deductions, public contracts, and incentives awarded to another company.
- **Mention in the text:** `incentive_type`, `incentive_amount`, `granting_body`, `purpose`, `jobs`
- **Value:** enum, one of: `tax_abatement`, `tax_credit`, `grant`, `training_grant`, `loan`, `ftz`, `other`, `unknown`. `ftz` is a foreign-trade zone. `unknown`: the article does not say the kind.
- **Status:** `category_status`, one of: `planned`, `present`, `cancelled`, `unknown`. planned = proposed or pending a vote or approval; present = approved or awarded; cancelled = withdrawn or clawed back.
- **Rules from the migration:**
  - An incentive that is only requested or proposed is found only when the article names the amount and the government body.

#### 4. Investments more than $100k

- **Scope:** account
- **Source:** "Investments more than $100k (last 3 years)" (`Financial_queries.py`)
- **Account rubric:** Find an explicit investment or capital expenditure by {name} exceeding $100,000, such as an investment in a facility, equipment, or technology. Exclude funding received, transaction valuations, routine operating costs, and investments made by another company.
- **Mention in the text:** `investment_amount`, `purpose`, `facility`, `city`, `state`
- **Value:** number, digits only, in US dollars
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `cancelled`, `unknown`. the stage of the project the money is for: planned = announced; in_progress = being built or installed; present = finished.
- **Rules from the migration:**
  - The article must state the amount. Acquisition prices, funding rounds, equity raised, revenue, wages and gifts are not found.
  - Share buybacks, financial investments, research budgets, and spending on education, training, benefits, community or supplier programs are not found.
  - A developer's spending counts only when the article says the company invests it.
  - The investment must be in the United States.
  - When the article gives several investments, the value is the largest one.

#### 5. Volume growth signal

- **Scope:** both
- **Source:** "Volume growth signal" (`business_queries.py`)
- **Site rubric:** Find explicit growth in orders, shipments, sales volume, demand, throughput, or capacity at the {name} facility at "{site_address}". Exclude price increases, revenue growth with no volume indication, broad market growth, growth reported only for another location, and growth of another company.
- **Account rubric:** Find explicit growth in {name}'s orders, shipments, sales volume, demand, throughput, or capacity. Exclude price increases, revenue growth with no volume indication, broad market growth, and growth of another company.
- **Mention in the text:** `metric`, `growth_amount`, `period`
- **Value:** enum, one of: `up`, `flat`, `down`. Only `up` has been found so far.
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = a forecast or expected growth; present = growth already reported.
- **Rules from the migration:**
  - Count only orders, units, shipments, deliveries, transactions, demand, pallets or throughput. Sales or revenue growth alone is not found.
  - Capacity added by a new facility, an expansion, an acquisition or a lease is not found, because other categories hold it.

#### 6. New customer win detector

- **Scope:** account
- **Source:** "New customer win detector" (`customer_queries.py`)
- **Account rubric:** Find an explicit announcement that {name} won, signed, or was selected by a new customer or client. The customer must be a United States-based organization or a U.S. federal, state, or local government entity, and must be named in the article. Exclude anonymous references such as "a leading retailer" or "nationally recognized customer". Exclude international customers, foreign government contracts, and wins attributed only to non-U.S. subsidiaries or regional affiliates unless the end customer is explicitly U.S.-based. Exclude case studies or install stories that describe past product use without win, selection, or contract language; strategic or technology partnerships and sponsorship designations; suppliers selected by {name}; and announcements where another company selected {name} as a distributor, reseller, warehouse partner, or sales channel for that company's products.
- **Mention in the text:** `customer_name`, `contract_scope`, `contract_value`, `facility`
- **Value:** text. The name of the new customer, as the article gives it.
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = signed or selected but work not started; present = the work is running.
- **Rules from the migration:**
  - The company must be the one that won the customer. A supplier the company buys from is not found.

#### 7. Operations / supply chain leadership appointment (merged)

- **Scope:** account
- **Source:** "Operations leadership appointment detector" and "Supply chain leadership appointment detector" (`business_queries.py`)
- **Account rubric:** Find an explicit appointment or hire into operations, supply-chain, logistics, distribution, or fulfillment leadership at {name}. Preserve the person's name and title. Exclude board members, general executives without operations or supply-chain responsibility, vendor executives, departures without a replacement, and appointments at another company.
- **Mention in the text:** `person_name`, `title`, `previous_employer`, `start_date`
- **Value:** enum, the function of the role, one of: `operations`, `supply_chain`, `logistics`, `distribution`, `fulfillment`, `other`. When the leader leaves and the article names the replacement, the row describes the replacement.
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = announced with a later start date; present = in the role now.
- **Rules from the migration:**
  - A chief operating officer counts. CEO, CFO, sales, marketing, HR, IT, store, merchandising and sourcing leaders are not found unless the title includes operations or supply chain.
  - The person must be named, and must be a leader (vice president, director, head, chief, or a distribution center general manager).
  - A past appointment mentioned only as background is not found.

#### 8. Recent ownership change detector

- **Scope:** account
- **Source:** "Recent ownership change detector" (`Financial_queries.py`)
- **Account rubric:** Find an explicit change in the owner, parent, controlling shareholder, or ownership structure of {name}, stated as an announcement or transaction with a named buyer, seller, or new parent (acquisition, sale, merger, or buyout). Exclude leadership or management changes, minority investments without control, review pages that mention "ownership" without transaction details, and ownership changes at another company.
- **Mention in the text:** `new_owner`, `previous_owner`, `deal_type`, `deal_value`
- **Value:** enum, one of: `acquired`, `sold`, `merger`, `spin_off`, `ipo`, `recapitalization`, `management_buyout`, `other`. `acquired`: another company bought it. `sold`: the owner sold it, or the company sold one of its units. `merger`: a combination of equals. `spin_off`: the parent made it a separate company. `ipo`: a public listing. `recapitalization`: a private-equity recapitalization or a new controlling stake.
- **Status:** `category_status`, one of: `planned`, `present`, `cancelled`, `unknown`. planned = announced or pending; present = completed; cancelled = terminated.
- **Rules from the migration:**
  - The owner of the company, or of the unit the article is about, must change. The company buying another company is not found.
  - A past ownership change mentioned only as background is not found.

#### 9. Acquisitions

- **Scope:** account
- **Source:** "Acquisitions" (`business_queries.py`)
- **Account rubric:** Find a completed or announced acquisition in which {name} is explicitly the buyer or the acquired business. Preserve which party acquired which. Exclude partnerships, investments without control, and asset purchases by unrelated companies.
- **Mention in the text:** `acquirer`, `acquired`, `deal_value`, `facilities_included`
- **Value:** enum, what was bought, one of: `company` (a whole company), `business_unit` (a division, brand or part of a company), `facility` (one or more buildings or sites), `other`.
- **Status:** `category_status`, one of: `planned`, `present`, `cancelled`, `unknown`. planned = announced, agreed or pending; present = completed; cancelled = terminated.
- **Rules from the migration:**
  - Buying a business, brand or unit counts. Buying operating facilities with their operations, customers or workers also counts. An empty building, land or real estate alone is not found.
  - Merger talks or rumors without an agreement are not found.
  - A past deal mentioned only as background is not found.
  - The business, unit or facilities that were bought must be in the United States, or have operations there. A deal for a business only outside the United States is not found, such as Lineage buying VersaCold in Canada. The buyer's home country does not matter, so GEODIS buying a US company counts.

### Pain

#### 10. Mentions about labor scarcity/challenges

- **Scope:** both
- **Source:** "Mentions about labor scarcity/challenges" (`labour_queries.py`)
- **Site rubric:** Find explicit labor shortages, hiring difficulty, retention problems, absenteeism, or turnover affecting the {name} facility at {site_address} or its immediate labor market. Exclude generic industry shortages and unrelated workforce incidents.
- **Account rubric:** Find explicit labor shortages, hiring difficulty, retention problems, absenteeism, or turnover affecting {name}'s warehouse or distribution workforce at any location. Exclude generic industry shortages and unrelated workforce incidents.
- **Mention in the text:** `challenge_type`, `roles_affected`, `numbers`
- **Value:** enum, the level, one of: `low` (a small shortage, or one that is easing), `mild` (some difficulty in hiring or keeping workers), `high` (the shortage hurts operations, such as unfilled shifts or high turnover), `severe` (the shortage stops or limits operations, such as closed lines or missed orders).
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = an expected or future shortage; present = a current or past shortage.
- **Rules from the migration:**
  - Using automation to deal with labor counts only when the article says the company has the labor problem.

#### 11. Peak season hiring spike detector

- **Scope:** both
- **Source:** "Peak season hiring spike detector" (`labour_queries.py`)
- **Site rubric:** Find an explicit peak-season or holiday warehouse-hiring surge by {name} at the facility at "{site_address}". Exclude ordinary hiring, consumer promotions, seasonal demand without hiring, and hiring at another location.
- **Account rubric:** Find an explicit peak-season or holiday warehouse-hiring surge by {name}. Exclude ordinary hiring, consumer promotions, and seasonal demand without hiring.
- **Mention in the text:** `hires`, `roles`, `pay_rate`, `season`
- **Value:** number, digits only, in seasonal hires
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = announced hiring; present = hires already made.

The event manager's site rubric does not name the site. The site rubric above adds the site, as the other site rubrics do.

#### 12. Legal cases/mentions with labor unions

- **Scope:** both
- **Source:** "Legal cases/mentions with labor unions" (`labour_queries.py`)
- **Site rubric:** Find an explicit union-related legal case, organizing action, grievance, strike, or labor-board matter involving the {name} facility at {site_address}. Exclude union matters at other facilities and general statements about organized labor.
- **Account rubric:** Find an explicit union-related legal case, organizing action, grievance, strike, or labor-board matter involving {name}'s warehouse, distribution, or logistics workforce at any location. Exclude general statements about organized labor and matters involving another company.
- **Mention in the text:** `union_name`, `action_type`, `workers_affected`, `status`
- **Value:** enum, the type of event, one of: `organizing` (a drive or a petition), `election` (a union vote), `strike` (a strike, walkout or lockout), `labor_board_case` (an NLRB charge or case), `lawsuit` (a court case), `contract` (bargaining or a contract), `other`.
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `unknown`. planned = a threatened strike or a scheduled vote; in_progress = an open case, an organizing drive or a strike under way; present = finished: settled, decided, ratified or dismissed.

#### 13. layoffs/downsizing

- **Scope:** both
- **Source:** "layoffs/downsizing" (`business_queries.py`)
- **Site rubric:** Find explicit layoffs, furloughs, closures, or workforce reductions by {name} at the facility at "{site_address}". Exclude hiring slowdowns, unrelated industry layoffs, ordinary turnover, reductions at another location, and job losses only projected by commentators.
- **Account rubric:** Find explicit layoffs, furloughs, closures, or workforce reductions by {name}. Exclude hiring slowdowns, unrelated industry layoffs, ordinary turnover, and job losses only projected by commentators.
- **Mention in the text:** `jobs_cut`, `facility_closed`, `reason`, `effective_date`
- **Value:** enum, the type, one of: `layoff` (jobs cut), `facility_closure` (a site closes), `furlough`, `other`.
- **Status:** `category_status`, one of: `planned`, `present`, `unknown`. planned = announced, not done yet; present = done; unknown = only a rumor or the stage is not stated.
- **Rules from the migration:**
  - Closures count for warehouses, distribution centers, plants and offices, and for store closures with a stated number of stores or jobs. Temporary closures are not found.
  - Past layoffs mentioned only as background, and plans only to "explore options" or "cut costs", are not found.
  - The jobs cut or the sites closed must be in the United States, or include US jobs or sites. Cuts only outside the United States are not found, such as Target closing its 133 Canadian stores.

This category also counts as Timing. A closure can also mark an account or site to avoid, so the feed should show the value, not only the category name.

### Readiness

#### 14. Automation deployment age/history (widened)

- **Scope:** both
- **Source:** "Automation deployment age/history" (`operational_queries.py`), widened as written in `../automation_vendor_events.md`
- **Site rubric:** Find an explicit announced, planned, or completed deployment, installation, rollout, or upgrade of warehouse or logistics automation by {name} at {site_address}. Include investment announcements that name automation, robotics, AS/RS, conveyors, sortation, or a named automation vendor. Exclude generic technology strategy, automation used only by another company, automation at another location, and vendor marketing that does not name {name} as the buyer.
- **Account rubric:** Find an explicit announced, planned, or completed deployment, installation, rollout, or upgrade of warehouse or logistics automation by {name} anywhere in {name}'s operations. Include investment announcements that name automation, robotics, AS/RS, conveyors, sortation, or a named automation vendor. Exclude generic technology strategy, automation used only by another company, and vendor marketing that does not name {name} as the buyer.
- **Mention in the text:** `vendor`, `system`, `investment_amount`, `facility`, `go_live_date`
- **Value:** enum, the main kind of system, one of: `asrs`, `amr`, `conveyor_sortation`, `robotic_picking`, `palletizing`, `truck_unloading`, `packing`, `voice_picking`, `automated_receiving`, `autonomous_delivery`, `production_line`, `other`, `unknown`.
  - `asrs`: automated storage and retrieval, such as cranes, shuttles, mini-loads or cube storage. `amr`: mobile robots, AGVs, autonomous forklifts and pallet jacks.
  - `other`: automation is used or planned, but the article does not say which kind, such as "a fully automated warehouse". Use only the kind the article names or describes, never the kind worked out from the vendor: an article that names Symbotic but no kind of system is `other`. `unknown`: the article does not make clear that automation is used or planned, such as money raised partly for "technology and automation".
  - When several systems are named, the value is the one the article stresses most, or else the first one named.
  - A new kind of system is added to `allowed_values`.
- **Vendor:** `category_vendor`, the company that makes the main system, one of `vendor_values`, such as `symbotic`, `knapp`, `autostore` or `locus`. If only an integrator is named, the integrator is the vendor. `other`: the article names no vendor.
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `cancelled`, `unknown`. planned = selected, announced or planned; in_progress = being installed, built or piloted; present = live; cancelled = called off.
- **Rules from the migration:**
  - Automation in stores, offices, or software only (AI, chatbots, tracking sensors) is not found. Warehouse, fulfillment, manufacturing-floor material handling and delivery automation count.
  - A report that the company could buy automation, and a general plan with no system or facility named, are not found.


#### 15. WMS age/upgrade history

- **Scope:** both
- **Source:** "WMS age/upgrade history", "TMS detector", "OMS detector", "LMS detector", "WCS detector" and "ERP detector" (`operational_queries.py`). The category covers supply chain software and keeps its name.
- **Site rubric:** Find explicit use, selection, implementation, replacement, or upgrade of supply chain software by {name} at {site_address}: a warehouse management system (WMS), warehouse execution system (WES), warehouse control system (WCS), labor management system (LMS), order management system (OMS), transportation management system (TMS) or enterprise resource planning system (ERP). Include the vendor when stated. Exclude generic software discussion and software at another location.
- **Account rubric:** Find explicit use, selection, implementation, replacement, or upgrade of supply chain software by {name}: a warehouse management system (WMS), warehouse execution system (WES), warehouse control system (WCS), labor management system (LMS), order management system (OMS), transportation management system (TMS) or enterprise resource planning system (ERP). Include the vendor when stated. Company-wide evidence is valid. Exclude generic software discussion.
- **Mention in the text:** `product`, `previous_system`, `other_systems_named`, `facilities`, `go_live_date`
- **Value:** enum, the kind of software, one of: `wms`, `wes`, `wcs`, `lms`, `oms`, `tms`, `erp`, `other`, `unknown`. `wes`: warehouse execution system. `wcs`: warehouse control system. `lms`: labor management system. `other`: other named supply chain software, such as a yard management system. `unknown`: the article does not make clear which kind. When several are named, the value is the one the article stresses most.
- **Vendor:** `category_vendor`, the company that makes the software, one of: `manhattan`, `blue_yonder`, `sap`, `oracle`, `korber`, `infor`, `softeon`, `veracore`, `boltrics`, `mercurygate`, `descartes`, `salesforce`, `ukg`, `honeywell_intelligrated`, `dematic`, `swisslog`, `vanderlande`, `knapp`, `microsoft_dynamics`, `netsuite`, `epicor`, `vai`, `e2open`, `leanlogistics`, `easy_metrics`, `turvo`, `deck_commerce`, `smart_software`, `amber_road`, `grand_junction`, `wisetech`, `marel`, `vargo`, `homegrown`, `other`. A product name becomes its vendor (Oracle OTM is `oracle`). `homegrown`: built by the company. `other`: the article does not name the vendor. A newly named vendor is added to `vendor_values`.
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `cancelled`, `unknown`. planned = selected or announced; in_progress = being implemented; present = live or in use; cancelled = called off.
- **Rules from the migration:**
  - The software must be used by the company. Software that the company sells or offers to others is not found.
  - An ERP counts only when the article ties it to operations, inventory, warehouses or the supply chain.
  - A device, camera or robot that only connects to the software, and AI tools or analytics alone, are not found.
  - Ad sales or customer relationship software, such as a retail media OMS, is not found.

### Timing (new)

#### 16. Facility expansion detector (new)

- **Scope:** both
- **Source:** new. The catalog puts it in `account_event_business`. No query exists in the event manager yet.
- **Site rubric:** Find an explicit announced, planned, or completed expansion of the {name} facility at "{site_address}". Accept an addition to the building, an increase in square footage, a new building on the same campus, or a capacity build-out such as new racking, mezzanines, or dock doors. Exclude renovations or repairs that add no space or capacity, a new facility at another location, expansions at another location, and expansions by another company.
- **Account rubric:** Find an explicit announced, planned, or completed expansion of an existing facility of {name}. Accept an addition to a building, an increase in square footage, a new building on an existing campus, or a capacity build-out such as new racking, mezzanines, or dock doors. Exclude renovations or repairs that add no space or capacity, the opening of a new facility at a new location (category 1), vague growth plans without a named facility, and expansions by another company.
- **Mention in the text:** `facility`, `city`, `state`, `square_feet_added`, `total_square_feet`, `investment_amount`, `jobs`, `completion_date`
- **Value:** number, digits only, in square feet added
- **Status:** `category_status`, one of: `planned`, `in_progress`, `present`, `cancelled`, `unknown`. planned = announced; in_progress = under construction; present = finished; cancelled = called off.

### Fit

These three answer the Fit question: is this site the right kind of building for automation? Their rubrics are the event manager's `source_mode` text, changed only to judge one article.

#### 17. Site size detector

- **Scope:** site
- **Source:** "Site size detector" (`operational_queries.py`)
- **Site rubric:** Find an explicit square-footage or area figure for the {name} facility at {site_address}. Prefer the total building, plant, warehouse, or manufacturing facility size over tenant-improvement, office build-out, mezzanine, or partial-suite figures. Accept, in this order: (1) a figure tied to that address or the same campus or building name; (2) when no address matches, a total-facility figure for a {name} plant, warehouse, or manufacturing facility in the same city, and say which address or site name the article used. Exclude figures for other cities, other companies, company-wide network totals without a specific facility, and site acreage without building area.
- **Mention in the text:** `area_type` (building, leased_area or campus), `address_used`, `is_planned_area`
- **Value:** number, digits only, in square feet
- **Status:** `category_status`, one of: `planned`, `present`. planned = the size of a building not built yet; present = an existing building.

#### 18. Warehouse operation type classifier

- **Scope:** site
- **Source:** "Warehouse operation type classifier" (`operational_queries.py`)
- **Site rubric:** Find evidence of the primary operation performed at the {name} facility at {site_address}, such as distribution, fulfillment, cross-docking, cold storage, returns, retail replenishment, or 3PL services. Exclude generic company operations.
- **Mention in the text:** `operation_wording`, `serves`
- **Value:** enum, one of: `manufacturing`, `distribution_center`, `fulfillment_center`, `cross_dock`, `storage_only`, `returns_center`, `other`, `unknown`. An import or receive center is `distribution_center`.
- **Status:** `category_status`, one of: `planned`, `present`, `cancelled`, `unknown`. planned = an operation the site will add or a building not open yet; present = what the site does now; cancelled = an operation closed or dropped at the site.
- **Rules from the migration:**
  - The article must describe this facility, not another facility of the company.

#### 19. Inventory type

- **Scope:** both
- **Source:** "Inventory type" (`operational_queries.py`)
- **Site rubric:** Find explicit goods, products, commodities, or materials handled or stored by {name} at the facility at {site_address}. The category is not found when products appear only in promotions, recalls, retail sales, or general merchandise descriptions.
- **Account rubric:** Find explicit goods, products, commodities, or materials handled or stored by {name}. Company-wide warehouse, distribution, fulfillment, logistics, or shipping evidence is valid. The category is not found when products appear only in promotions, recalls, retail sales, or general merchandise descriptions.
- **Mention in the text:** `products`, `handling` (for example cold chain or hazmat)
- **Value:** enum, one of: `frozen_refrigerated_food`, `grocery_food`, `food_ingredients`, `general_merchandise`, `apparel_footwear`, `health_beauty`, `pharma_medical`, `auto_parts`, `home_goods`, `furniture_bulky`, `jansan_packaging`, `industrial_products`, `electronics`, `other`, `unknown`. The main kind of goods. Frozen or chilled food is `frozen_refrigerated_food` even when ambient food is also named. `general_merchandise` is a mix of many unrelated categories. `unknown`: the article says only "products" or "goods". `spec.json` lists stages instead (raw material, finished goods ...), but 228 of 272 rows were finished goods, so the stage told the reader almost nothing.
- **Status:** `category_status`, one of: `planned`, `present`, `cancelled`, `unknown`. planned = goods the site will start to handle or a building not open yet; present = goods it handles now; cancelled = goods it stopped handling.
- **Rules from the migration:**
  - The article must say the goods are stored, handled, made or shipped in a warehouse, distribution center, plant or logistics operation of the company. Products on store shelves are not found.

---

## Categories that overlap

One article can match more than one category. This is expected, so the prompt returns every match.

- An expansion with new jobs and money can match 16, 2 and 4.
- An automation investment can match 14 and 4.
- A sale of the company can match 8 and 9.
- An expansion can match 16 and 17. Category 16 holds the square feet added. Category 17 holds the total size, when the article gives it.
