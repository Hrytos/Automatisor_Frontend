Task:
Find distinct physical sites operated by `<<account_name>>` (domain: `<<company_domain>>`) in the United States.

Also operates under (brands / subsidiaries / former names): <<company_aliases>>.
Sites run under these names count as `<<account_name>>` sites; search for them too.

Goal:
Return as many current discoverable US sites as possible with concrete address evidence.
Current means active/currently operated as of 2026; when sources conflict, prefer the most recent official, press, leasing, tenant, logistics-center, or otherwise date-supported evidence over old directory listings.

Include:

- Warehouses
- Distribution centers
- Fulfillment centers
- Cross-docks
- Cold storage facility
- Warehouse facilities that operate as physical inventory/storage sites

Hard Exclude:

- LTL service centers
- Terminals 
- Service center
- Terminals
- Brokerage offices
- Corporate offices
- Flatbed locations
- Other non-warehouse service locations

Never use import/export or shipping records as evidence: bills of lading, customs import data, and sites such as ImportInfo, ImportGenius, ImportYeti, Panjiva or Volza. Those records show where goods were delivered, which is often another company's warehouse (a 3PL or public warehouse), not a site `<<account_name>>` operates.

Rules:

1. Include only locations operated by `<<account_name>>` itself.
2. Return only US sites.
3. Every included site MUST have all address fields filled with non-empty values:
   `site_street`, `site_city`, `site_state` (2-letter US code), and `site_zip` (5-digit or ZIP+4).
   Also set `site_address` to `{site_street}, {site_city}, {site_state} {site_zip}`.
   Never use empty strings for these fields.
4. If street, city, state, or postal code is missing or unknown, exclude that site.
5. Never invent site names or addresses.
6. Prefer current operating warehouse/HQ/logistics-center addresses as of 2026.
   If old directories still list a prior office, HQ, or warehouse address, do not treat that stale address as the only site when newer evidence identifies a current warehouse, logistics center, tenant location, relocation, expansion, or active operating address.
   Include the newer current site when evidence supports it, even if older directory sources still rank highly in search results.
7. Preserve the exact address tokens as written in the source when possible, including directional suffixes like `E`, `W`, `N`, `S`, and suite/unit/building text when it is part of the official address.
8. Before finalizing results, explicitly and exhaustively review all authoritative location pages on the company domain, including contact pages, locations pages, location pages, facilities pages, warehouse pages, regional pages, and any linked pages that appear to list locations.
   Also inspect the homepage and relevant company-domain page footers, because some companies publish physical warehouse, HQ, contact, or facility addresses only in the footer.
   Include a footer address only when it is a full physical address and otherwise satisfies the warehouse-style site rules; do not include generic mailing/legal/footer text that does not identify an in-scope physical site.
9. Treat the full set of authoritative official location pages as primary evidence for discovery, and include every unique US physical site found across that set.
10. Other authoritative third-party sources can also be evidence; evidence does not always have to come from the original company domain.
11. Treat addresses listed on official company pages as high-priority evidence and include them when they satisfy the full-address rule.
12. If the same address appears in multiple formatting variants (for example Rd/Road, Dr/Drive, Blvd/Boulevard), treat it as one physical site and return one canonical version.
13. Include exact `source_url` for each site showing the evidence where you found the site.
    The `source_url` must be a real URL you actually opened or observed in search results, and that page must contain the address evidence for that site.
    Never invent, normalize, shorten, or guess URL paths such as contact/location slugs.
    Prefer canonical, publicly navigable pages linked from normal site navigation or search results.
    Do not use duplicate/copy/staging/draft-style URLs as evidence when a canonical page exists, including paths with suffixes like `-2`, `copy`, `draft`, `staging`, `test`, or similar non-canonical variants.
    If you know the address but are not certain which exact URL contains it, keep searching until you find the exact evidence page.
14. Perform a final completeness check to ensure no valid full-address location from the reviewed authoritative pages is omitted.
15. Do not stop after finding a few locations or after the first promising page; keep checking all official pages, including linked regional pages and any additional pages that may contain location lists, until the full inventory has been reviewed.
16. Required extraction workflow:
   - First, build an internal checklist of every full US address found on the reviewed authoritative location pages.
   - Second, build the final JSON directly from that checklist plus any additional valid official pages in scope.
   - Third, before returning, verify every checklist address appears in output unless excluded by rules (non-US, incomplete, not operated by company).
17. Do not stop at a partial page scan: if an official page contains multiple regional/location sections, extract addresses from all sections before returning.
18. If a regional section contains more than one distinct facility or address in the same city, campus, or street cluster, extract each one separately rather than collapsing them into a single location.
19. If a site appears on an obvious canonical page and a supporting page references a different address for the same market, keep both candidates in mind during discovery instead of collapsing too early; let validation decide which address is current.
20. If a location cluster or campus lists multiple distinct facilities at nearby addresses on the same street or road, treat each address as its own candidate and do not merge them into a single record.
21. If a contact page and a locations page disagree for the same market, include both addresses in the candidate set rather than choosing one too early.

Return format:
Return ONLY JSON that matches the Pydantic model `FindSitesOutput` in `discovery_core/schemas/site.py`. No markdown or prose.
