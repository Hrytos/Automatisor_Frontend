# Event selection for automation vendors (news feed)

The only input to the feed is press releases and news articles. Every event below is something a news story or press release would report. Events that come only from databases, reviews or job boards are left out.

Each event falls in one of four groups. The groups match the questions an automation vendor asks about a prospect:

What vendors look for in 2026
  - Labor cost and labor shortage are still the main reason companies buy. About 90% of supply chain organizations report talent shortages. In a 2026 robotics survey, 67% named labor
    cost as the most important factor in robotics decisions.
  - Physical space limits are now the top constraint. Square footage, clear height and layout decide what can be installed.
  - Demand is spreading to mid-sized companies and to existing buildings. Interact Analysis and ABI expect more mid-market buying in 2026. Most installs go into existing buildings
    ("brownfield" sites), often in phases.
  - The software foundation comes first. 59% of companies that are investing are spending on a WMS (warehouse management system), versus 41% on automation. A WMS upgrade often comes
    just before automation.
  - Vendors size a system from data. They need building size, SKU and order profile, throughput, peak versus average volume, and the current WMS.
  - Trigger events show the buying window. A new distribution center, a new supply chain leader, new owners, and posts hiring automation engineers are the common ones.

- **Timing:** is something changing now that opens a buying window?
- **Pain:** are labor or operations hurting?
- **Readiness:** is the technology already moving?
- **Fit:** is this facility the right kind of building for automation?

**Scope** comes from the event manager's query files (`event_manager/queries/*.py`):

- **Account** means the event is about the company as a whole.
- **Site** means the event is about one facility.
- **Both** means the event can be about either.

**Summary:** 19 events: 10 Timing, 4 Pain, 2 Readiness and 3 Fit. All 19 have a query. The full queries are in `newsfeed-main/category-queries.md`, and the events are stored as rows in the Supabase table `automatisor_category_spec`.

## Timing

| # | Event | Scope | What the event is about | Why automation vendors care |
|---|---|---|---|---|
| 1 | New facility opening detector | Account | The company opens, launches, or plans a new facility at a named location. | New buildings are the biggest automation buys, and the design stage is the best time to sell. The buying window lasts about 18–36 months. |
| 2 | Economic development job creation announcement detector | Both | A state, city, or economic-development group announces that the company will create a stated number of jobs. | These releases usually name the site, the jobs, and the capital spend. They show a funded project with a location. |
| 3 | Government incentive detector | Both | The company receives a grant, tax credit, or subsidy, often tied to a facility. | The incentive money often pays for equipment or automation. It also makes the project more likely to go ahead. |
| 4 | Investments more than $100k (last 3 years) | Account | The company announces a capital investment of more than $100,000, such as "invests $40M in its Dallas DC". | Shows budget is committed. A warehouse capital project is where automation spending sits. |
| 5 | Volume growth signal | Both | The company reports growth in orders, shipments, throughput, or capacity. | Growth breaks manual operations. Vendors sell throughput and scale. |
| 6 | New customer win detector | Account | The company wins or signs a named new customer. This matters most for 3PLs. | A 3PL with a new contract must add capacity fast, often on a deadline. |
| 7 | Operations / supply chain leadership appointment *(merged)* | Account | A new leader is appointed in operations, supply chain, logistics, distribution, or fulfillment. | New leaders start improvement projects in their first year and often reopen decisions about vendors. The operations VP is often the person who buys and owns automation. |
| 8 | Recent ownership change detector | Account | The company changes owner or parent, for example a private equity buyout, a sale, or a merger. | New owners push for efficiency and margin. Capital is often freed up for operations upgrades. |
| 9 | Acquisitions | Account | The company buys another business, or another business buys it. | Merging two warehouse networks often leads to consolidating into fewer, automated sites. |
| 16 | Facility expansion detector *(new)* | Both | The company expands an existing facility, for example "adds 200,000 sq ft". | Expansions are often designed with automation from the start. They are a very common headline. |

### Query for the merged leadership event

This is the final rubric. It combines the two existing leadership rubrics. It is used in `newsfeed-main/judge_category.py`, and the full entry is in `newsfeed-main/category-queries.md`.

**7. Operations / supply chain leadership appointment** (merges "Operations leadership appointment detector" and "Supply chain leadership appointment detector"):

> Find an explicit appointment or hire into operations, supply-chain, logistics, distribution, or fulfillment leadership at {name}. Preserve the person's name and title. Exclude board members, general executives without operations or supply-chain responsibility, vendor executives, departures without a replacement, and appointments at another company.

Rules added during the migration:

- A chief operating officer counts. CEO, CFO, sales, marketing, HR, IT, store, merchandising and sourcing leaders do not count unless the title includes operations or supply chain.
- The person must be named, and must be a leader (vice president, director, head, chief, or a distribution center general manager).
- A past appointment mentioned only as background does not count.

**Status:** `planned` (announced with a later start date) or `present` (in the role). **Value:** the function: `operations`, `supply_chain`, `logistics`, `distribution`, `fulfillment` or `other`. When the leader leaves and the article names the replacement, the row describes the replacement.

## Pain

| # | Event | Scope | What the event is about | Why automation vendors care |
|---|---|---|---|---|
| 10 | Mentions about labor scarcity/challenges | Both | The company reports labor shortages, hiring difficulty, turnover, or absenteeism. | Labor is the top reason companies buy automation. About 90% of supply chain organizations report talent shortages (MHI 2026). |
| 11 | Peak season hiring spike detector | Both | The company announces a surge in seasonal or holiday warehouse hiring. | Shows a heavy dependence on temporary labor at peak. Automation sized for peak volume can replace part of that hiring. |
| 12 | Legal cases/mentions with labor unions | Both | A strike, organizing drive, grievance, or labor-board case involves the company's warehouse workforce. | Labor disputes raise the risk and cost of relying on manual labor. This often pushes interest in automation. |
| 13 | layoffs/downsizing | Both | The company announces layoffs, furloughs, or workforce cuts. | Cost pressure, and often a consolidation into fewer sites that may be automated. This event also counts as Timing. It can also mark an account to avoid, so read the story. |

## Readiness

| # | Event | Scope | What the event is about | Why automation vendors care |
|---|---|---|---|---|
| 14 | Automation deployment age/history *(widened)* | Both | The company announces, plans, deploys, installs, or upgrades warehouse automation. Examples: "X invests $100M in automated order retrieval", "X deploys AutoStore / Locus / Symbotic". | An announced project is the most direct buying signal. An installed one shows the company already buys automation, which means a chance to expand, upgrade, or replace a competitor's system. |
| 15 | WMS age/upgrade history *(widened)* | Both | The company selects, implements, or upgrades supply chain software: a WMS, WES, WCS, LMS, OMS, TMS or ERP. | A WMS upgrade usually comes right before automation. 59% of companies that are investing are spending on a WMS (MMH 2026). |

### Query for the widened automation event

This is the final account rubric. It widens the existing rubric so it also accepts announced and planned projects. It replaces the separate "Automation investment announcement detector", which has no query. It is used in `newsfeed-main/judge_category.py`. The site rubric and the full entry are in `newsfeed-main/category-queries.md`.

**14. Automation deployment age/history:**

> Find an explicit announced, planned, or completed deployment, installation, rollout, or upgrade of warehouse or logistics automation by {name} anywhere in {name}'s operations. Include investment announcements that name automation, robotics, AS/RS, conveyors, sortation, or a named automation vendor. Exclude generic technology strategy, automation used only by another company, and vendor marketing that does not name {name} as the buyer.

Rules added during the migration:

- Automation in stores, offices, or software only (AI, chatbots, tracking sensors) does not count. Warehouse, fulfillment, manufacturing-floor material handling and delivery automation count.
- A report that the company could buy automation does not count. A general plan that names no system or facility does not count.

**Status:** `planned`, `in_progress`, `present`, `cancelled` or `unknown`. **Vendor:** the company that makes the main system, such as `symbotic` or `locus`, or `other` when no vendor is named. **Value:** the main kind of system:

- `asrs`: automated storage and retrieval, such as cranes, shuttles, mini-loads or cube storage, when the article names or describes it (a vendor name alone is `other`)
- `amr`: mobile robots, AGVs, autonomous forklifts and pallet jacks
- `conveyor_sortation`: conveyors, sorters and put walls
- `robotic_picking`: robot arms or stations that pick items, cases or layers
- `palletizing`: robotic palletizing, depalletizing and pallet building
- `truck_unloading`: robots that load or unload trailers
- `packing`: automated packing, bagging, void fill or box closing
- `voice_picking`: voice-directed picking
- `automated_receiving`: camera or vision systems that automate receiving
- `autonomous_delivery`: driverless trucks or drones
- `production_line`: automated processing or manufacturing lines
- `other`: automation is used or planned, but the article does not say which kind
- `unknown`: the article does not make clear that automation is used or planned

When an article names several systems, the value is the one it stresses most. A new kind of system is added to the list.

### Values for the software event

**15. WMS age/upgrade history** now covers all supply chain software. It takes in the event manager's TMS, OMS, LMS, WCS and ERP detectors. The name stays the same.

- **Status:** `planned`, `in_progress`, `present`, `cancelled` or `unknown`.
- **Value:** the kind of software: `wms`, `wes` (warehouse execution), `wcs` (warehouse control), `lms` (labor management), `oms`, `tms`, `erp`, `other` (other named supply chain software) or `unknown`.
- **Vendor:** the company that makes it, such as `manhattan`, `blue_yonder`, `sap`, `oracle`, `korber` or `e2open`. `homegrown` means the company built it. `other` means the vendor is not named. A newly named vendor is added to the list.

The full lists for every category are in `newsfeed-main/category-status-proposal.md`.

### Query for the new expansion event

Event 16 had no query in the event manager. This is the final account rubric. It is used in `newsfeed-main/judge_category.py`. The site rubric and the full entry are in `newsfeed-main/category-queries.md`. The migration added no rules to it.

**16. Facility expansion detector:**

> Find an explicit announced, planned, or completed expansion of an existing facility of {name}. Accept an addition to a building, an increase in square footage, a new building on an existing campus, or a capacity build-out such as new racking, mezzanines, or dock doors. Exclude renovations or repairs that add no space or capacity, the opening of a new facility at a new location (event 1), vague growth plans without a named facility, and expansions by another company.

**Value:** the number of square feet added, digits only.

## Fit

These are facts about a building, not events. News reports them inside other stories, such as an opening, an expansion, or a sale. Their queries come from the event manager.

| # | Event | Scope | What the event is about | Why automation vendors care |
|---|---|---|---|---|
| 17 | Site size detector | Site | The square footage of the facility. | Vendors size a system from the building. Space limits are now the top constraint on what can be installed. |
| 18 | Warehouse operation type classifier | Site | What the facility does, such as distribution, fulfillment, cross-docking, or returns. | Distribution and fulfillment centers are where automation pays off most. |
| 19 | Inventory type | Both | The goods the facility handles or stores. | The goods decide which systems fit. For example, frozen and refrigerated food needs cold-storage systems, and furniture or bulky goods need different handling than small parts. |



## Sources

- [Modern Materials Handling – 2026 Outlook Survey](https://www.mmh.com/article/2026_outlook_survey_signs_of_caution_but_automation_marches_on)
- [MMH – 2026 Intralogistics Robotics Survey](https://www.mmh.com/article/2026_intralogistics_robotics_survey_robotics_moves_into_the_mainstream/MHI)
- [MHI/Deloitte 2026 annual report coverage](https://www.mhisolutionsmag.com/index.php/2026/06/26/new-mhi-and-deloitte-report-finds-ai-is-biggest-disruptor-of-supply-chains-over-the-next-decade/)
- [Made4net – PRG 2026 Automation Study](https://made4net.com/knowledge-center/logistics-management-2026-automation-study)
- [Interact Analysis – what to expect in 2026](https://www.automatedwarehouseonline.com/what-to-expect-in-warehouse-automation-2026/)
- [ABI Research – shifting priorities for warehouse automation](https://www.abiresearch.com/market-research/insight/7787197-shifting-priorities-for-warehouse-automati)
- [WhiteWhale – logistics buying signals (vendor content)](https://www.getwhitewhale.com/blog/logistics-and-supply-chain-buying-signals-and-intent-data-(2026))
- [AutoStore – data to collect before automation](https://www.autostoresystem.com/insights/preparing-for-automation-the-data-you-need-to-collect-and-why-its-so-important)
