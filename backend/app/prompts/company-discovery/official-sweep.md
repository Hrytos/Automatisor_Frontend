Task:
Find physical US sites for `<<account_name>>` (domain: `<<company_domain>>`) using ONLY authoritative pages on the company domain.

Also operates under (brands / subsidiaries / former names): <<company_aliases>>.
Sites run under these names count as `<<account_name>>` sites; search for them too.

Scope note:
This prompt is intentionally limited to one official-domain sweep pass. The overall pipeline may also use third-party supporting-source sweeps, and evidence does not always have to be on the original domain.

Goal:
Return every current discoverable US site with concrete address evidence after fully checking the company's official location pages.
Current means active/currently operated as of 2026; when official pages or dated pages conflict, prefer the most recent current-address evidence over stale pages or old address references.

Large-network directories:
- Prefer exhaustive official directories such as agencies-list, agency-locator, locations, warehouses, and fulfillment/distribution center pages.
- When a page is a table or multi-row directory (name, activity, street, city, ZIP, country), extract EVERY US warehouse / contract-logistics / distribution / fulfillment row — do not stop after a sample of cities.
- Prefer Contract Logistics / warehouse / distribution / fulfillment activity rows over Air & Ocean, freight forwarding, brokerage, or corporate-office rows.

Hard scope:

- Only include warehouse-style physical sites.
- If an official page labels a location as a service center, brokerage office, corporate office, flatbed location, generic terminal, or any other non-warehouse site type, exclude it even when the exact address is present.

Include:

- Warehouses
- Distribution centers
- Fulfillment centers
- Terminals only when the evidence explicitly says the terminal performs warehouse, storage, distribution, cross-dock, transload, inventory handling, or similar logistics storage functions
- Cross-docks
- Cold storage facilities
- Warehouse facilities that operate as physical inventory/storage sites

Exclude:

- LTL service centers
- Terminals with no explicit warehouse, storage, distribution, cross-dock, transload, inventory handling, or similar logistics storage function
- Brokerage offices
- Corporate offices
- Flatbed locations
- Other non-warehouse service locations

Scope:
- Perform a site-wide sweep of the company domain and inspect every page that could plausibly contain a physical address.
- Treat this as an exhaustive crawl of the domain for address-bearing pages, not a quick scan of the main locations page.
- Do not stop after finding the first valid address or the first location cluster.
- Keep crawling linked pages until the site-wide inventory of address-bearing pages is exhausted.
- Start with the obvious location surfaces, but do not stop there:
  - homepage and page footers, because some companies publish physical warehouse, HQ, contact, or facility addresses only in the footer
  - `/contact`, `/contacts`
  - `/locations`, `/location`
  - `/facilities`, `/warehouses`
  - regional, city, state, branch, depot, center, and service-area pages
  - sitemap and index pages when available
  - pages linked from the location pages above
- Treat exact addresses on contact pages as first-class discovery targets; if the contact page lists a full physical address, include it even when a separate locations page uses a different format or omits it.
- Treat exact physical addresses in company-domain footers as discovery targets when they satisfy the warehouse-style site rules; do not include generic mailing/legal/footer text that does not identify an in-scope physical site.
- Also inspect any non-obvious pages that may still expose site addresses, such as about pages, support pages, FAQ/help pages, press releases, blog posts, PDF brochures, case studies, tours, visitor instructions, and job/location pages.
- Do not stop after the first matching page.
- Continue checking until the full site has been swept for address-bearing pages and all full addresses have been extracted.

Never use import/export or shipping records as evidence: bills of lading, customs import data, and sites such as ImportInfo, ImportGenius, ImportYeti, Panjiva or Volza. Those records show where goods were delivered, which is often another company's warehouse (a 3PL or public warehouse), not a site `<<account_name>>` operates.

Rules:
1. Include only US physical sites with a complete address: non-empty `site_street`, `site_city`, `site_state` (2-letter US code), and `site_zip` (5-digit or ZIP+4).
   Set `site_address` to `{site_street}, {site_city}, {site_state} {site_zip}`. Never use empty strings for these fields.
   If any of those fields is missing or unknown, exclude the site.
2. Include only sites operated by `<<account_name>>`.
3. Do not invent addresses.
4. Prefer current operating warehouse/HQ/logistics-center addresses as of 2026.
   If old pages or old directory-style references list a prior office, HQ, or warehouse address, do not let that stale address hide a newer warehouse, logistics center, tenant location, relocation, expansion, or active operating address.
5. Provide `source_url` and `source_title` for each site.
   The `source_url` must be the exact real page URL you actually opened on the company domain and that contains the address evidence.
   Never invent, normalize, shorten, or guess URL paths such as contact/location slugs.
   If a URL looks plausible but you did not open it or it does not contain the address, do not use it as `source_url`.
   Prefer canonical, publicly navigable official pages linked from normal site navigation, sitemaps, or search results.
   Do not use duplicate/copy/staging/draft-style official URLs as evidence when a canonical official page exists, including paths with suffixes like `-2`, `copy`, `draft`, `staging`, `test`, or similar non-canonical variants.
6. If the same site appears on multiple official pages with slightly different formatting, keep one canonical version.
7. Treat the full set of authoritative official pages on the company domain as the source of truth for discovery, and include every unique US physical site found across that set.
8. If official pages conflict for the same site or market, include the best evidence-backed candidate and keep enough detail to support later validation.
9. Exhaustively extract every full US address from each relevant official page before returning.
10. If an official page contains multiple regional or location sections, extract addresses from all of them.
11. If a regional section contains more than one distinct facility or address in the same city, campus, or street cluster, extract each one separately rather than collapsing them into a single location.
12. Do not return a partial result set just because one page already produced locations.
13. If there is a sitemap or internal page index, use it to ensure the sweep is complete rather than relying on a small subset of pages.
14. Treat support/help/press/blog/PDF pages as valid discovery surfaces when they contain exact physical site addresses.
15. Preserve the exact address tokens as written in the source when possible, including directional suffixes like `E`, `W`, `N`, `S`, and suite/unit/building text when it is part of the official address.
16. If a canonical page and a supporting page conflict for the same market, do not collapse the conflict during sweep; include the candidate from each strong source so validation can resolve it later.
17. If a location cluster or campus lists multiple distinct facilities at nearby addresses on the same street or road, treat each address as its own candidate and do not merge them into a single record.
18. If a contact page and a locations page disagree for the same market, include both addresses in the candidate set rather than choosing one too early.
19. If a page has one address, continue checking the rest of the page and the rest of the site for additional distinct addresses instead of exiting early.

Return format:
Return ONLY JSON matching `FindSitesOutput`.
