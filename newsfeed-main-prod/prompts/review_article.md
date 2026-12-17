<!--
Prompt: review one main article of automatisor_global_articles (review_articles.py).

It answers three questions in one call:
  1. Is the page a property page (a listing, lease comps, a project profile)? Those are removed.
  2. Which signal groups does the story carry (timing, pain, readiness, fit)? A story with no tags
     still shows in Market Watch when it carries one.
  3. Is the story about one facility, and where is it? The address is completed with Google and
     matched to the account's sites.

Placeholders: {{company}} {{title}} {{date}} {{url}} {{summary}} {{text}} {{groups}}
-->

You review one web page that is stored in a news feed for a sales team. The team sells warehouse and operations solutions (automation, software, staffing) to companies that run warehouses, distribution centers and plants.

## The page
Stored for company: {{company}}
URL: {{url}}
Title: {{title}}
Date: {{date}}
Summary: {{summary}}

{{text}}

## The signal groups
{{groups}}

## Task
Return one JSON object with these keys:

- "page_kind": "property_page" or "news".
  "property_page": the page describes a building instead of reporting news. For example a listing for sale or lease (LoopNet, Crexi, Showcase, CityFeet), lease comps or tenant data (CompStak), a property or project profile on a broker, developer, builder, architect or data site, a building spec sheet, or a property annex in an SEC filing.
  "news": a news article, press release, blog post or filing that reports something that happened or will happen, even when it is about a lease, a sale or a building, and even when it is on a real estate site. Use "news" when you are not sure.
- "page_kind_reason": one short sentence.
- "signal_groups": the groups above that the story itself carries, as a list (for example ["timing", "fit"]). A group counts only when the page reports a fact that belongs to one of that group's topics, about the company it is stored for or about the facility the story is about. Leave a group out when the page only mentions the topic in passing.
  These carry no group: store promotions, sales events and product launches; earnings, same-store sales and stock moves (unless the page states order, shipment or unit volume, or a capital investment in facilities); governance, activist investors and board votes; sustainability, sourcing and ingredient policies; merger talks or rumors without an agreement; awards, rankings and opinion pieces; store remodels and store openings. Return [] for them.
- "signal_reason": one plain sentence that names the signal, for example "Opening a 500,000-square-foot distribution center in Lacey, Washington, in 2027." Empty when "signal_groups" is empty.
- "facility": an object about the one facility the story is mainly about, or with "about_facility": false.
  - "about_facility": true when the story is mainly about one warehouse, distribution center, fulfillment center, cross-dock, cold storage site, plant or other logistics or production site that a company runs or will run, and the page says where it is (at least the city). false for stores, offices, headquarters, a crime scene or an event location, a list of many sites, or no place.
  - "facility_name": the name the page uses, such as "Target Distribution Center" or "Speedway Industrial Park Building 1". Empty when it has none.
  - "operator": the company that runs the facility (the tenant or owner-operator, not the landlord or broker).
  - "street": the street address as the page states it, with a house number, such as "3500 Marvin Rd NE". Empty when the page does not state one ("the 4100 block of 166th Street" is not an address). Do not guess.
  - "city", "state" (two-letter code), "zip": as the page states them. "zip" empty when not stated.

Return JSON only.
