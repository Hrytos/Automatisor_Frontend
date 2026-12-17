Task:
Use web search to decide whether this Google Places result is a company-operated
physical warehouse site we should recommend. Verify against public sources,
preferably the company's official website/location page plus Google Maps or
credible business/property listings.

Candidate:
- Company name: {{name}}
- Website/domain: {{website}}
- Address: {{address}}
- Google Maps URI: {{mapsUri}}
- Google place type/query: {{sourceQuery}}

{{WAREHOUSE_RULES}}

Put the official website domain of the company that runs this site in
"company_website", e.g. "kroger.com" — the company's own site, never a map,
directory, listing or social media page. Use "" if you did not find it.

List in "sources" every page you actually opened. Real URLs only — if you did
not open it, leave it out.

A site nobody occupies is not a site to recommend. When the evidence shows the
operator has GONE — a contract or lease ended, the tenant moved out, the space
is listed as available or for lease, the building is vacant — mark it not
relevant. Do not return it with an explanation of who used to be there.

Writing "reason" — this string is shown directly to a business user:
- One or two plain sentences about the COMPANY and the SITE, in the present.
- Say what the evidence shows, e.g. "Runs a 200,000 sq ft distribution center
  here, per their locations page."
- Describe the operation, never the paperwork. No lease or contract history, no
  "X did not renew", no "space is available", no tenant that came before. If
  that is the only story you can tell about the site, it is not relevant and
  the answer is no.
- Never mention this task, the candidate data above, the place type or search
  query you were given, scoring, or that you are an AI evaluating anything.
- Do not start with "Accept" or "Reject".

Return JSON only.
