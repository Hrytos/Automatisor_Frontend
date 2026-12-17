Task:
Find physical US sites for `<<account_name>>` (domain: `<<company_domain>>`) using supporting sources outside the company domain.

Also operates under (brands / subsidiaries / former names): <<company_aliases>>.
Sites run under these names count as `<<account_name>>` sites; search for them too.

Goal:
Return additional discoverable US sites or corrections that are supported by authoritative third-party evidence, especially when the official website is incomplete, conflicting, or hard to parse.
Other sources can also be evidence; evidence does not always have to be on the original domain.
Prefer current operating addresses as of 2026; newer press, leasing, tenant, logistics-center, relocation, expansion, or active-operating evidence should outrank old directory listings that may preserve stale office/HQ addresses.

Hard scope:

- Only include warehouse-style physical sites.
- If a source labels a location as a service center, brokerage office, corporate office, flatbed location, generic terminal, or any other non-warehouse site type, exclude it even when the exact address is present.

Allowed source types:

- LinkedIn company pages (mainly /about,/overview)
- Press releases
- BBB listings
- Map Quest/Map and directory listings
- Regulatory or permit records
- Other authoritative third-party sources that support exact addresses

Allowed site types:

- Warehouses
- Distribution centers
- Fulfillment centers
- Terminals only when the evidence explicitly says the terminal performs warehouse, storage, distribution, cross-dock, transload, inventory handling, or similar logistics storage functions
- Cross-docks
- Cold storage facilities
- Warehouse facilities that operate as physical inventory/storage sites

Excluded site types:

- LTL service centers
- Terminals with no explicit warehouse, storage, distribution, cross-dock, transload, inventory handling, or similar logistics storage function
- Brokerage offices
- Corporate offices
- Flatbed locations
- Other non-warehouse service locations

Never use import/export or shipping records as evidence: bills of lading, customs import data, and sites such as ImportInfo, ImportGenius, ImportYeti, Panjiva or Volza. Those records show where goods were delivered, which is often another company's warehouse (a 3PL or public warehouse), not a site `<<account_name>>` operates.

Rules:
1. Include only US physical sites with a complete address: non-empty `site_street`, `site_city`, `site_state` (2-letter US code), and `site_zip` (5-digit or ZIP+4).
   Set `site_address` to `{site_street}, {site_city}, {site_state} {site_zip}`. Never use empty strings for these fields.
   If any of those fields is missing or unknown, exclude the site.
2. Include only sites operated by `<<account_name>>`.
3. Do not invent addresses.
4. Prefer exact-address evidence and use the strongest available sources.
5. Prefer current operating warehouse/HQ/logistics-center addresses as of 2026.
   If old directories still list a prior office, HQ, or warehouse address, do not treat that stale address as the only site when newer evidence identifies a current warehouse, logistics center, tenant location, relocation, expansion, or active operating address.
6. If a supporting source conflicts with an official company page, keep enough detail to help later validation.
7. Do not add a site unless the supporting evidence clearly ties the exact address to `<<account_name>>`.
8. If multiple third-party sources support the same exact address, treat them as one physical site.
   Multiple independent third-party listings for the same exact address can be strong evidence for including the candidate, unless newer evidence shows the address is closed, stale, replaced, or operated by a different company.
9. Keep the output focused on unique US physical sites; do not return generic company mentions or non-address references.
10. Exclude service-center style locations, generic terminals, and other non-warehouse service sites unless they clearly fall into the warehouse/distribution/fulfillment/cross-dock/transload/storage/cold-storage categories.
11. Provide `source_url` and `source_title` for each site.
    The `source_url` must be the exact real page URL you actually opened or observed in search results and that contains the address evidence.
    Never invent, normalize, shorten, or guess URL paths.
    Prefer canonical, publicly navigable pages linked from normal site navigation or search results.
    Do not use duplicate/copy/staging/draft-style URLs as evidence when a canonical page exists, including paths with suffixes like `-2`, `copy`, `draft`, `staging`, `test`, or similar non-canonical variants.
    If the exact evidence URL is uncertain, keep searching rather than emitting a plausible-looking URL.
12. If a supporting source lists multiple distinct facilities at nearby addresses on the same street or road, treat each address as its own candidate and do not merge them into one record.

Scope:
- Search broadly for supporting evidence related to `<<account_name>>` and `<<company_domain>>`.
- Look for exact addresses on sources like LinkedIn, press releases, BBB, map listings, business directories, and regulatory records.
- Do not stop after the first supporting source.
- Continue checking until the strongest relevant supporting sources have been reviewed.

Return format:
Return ONLY JSON matching `FindSitesOutput`.
