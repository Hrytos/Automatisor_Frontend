<!--
Prompt: title, summary and date for one article in automatisor_global_articles.

Based on global-table/summarize.md. Three changes (the third on 2026-12-03: the summary now starts with
who did what, and keeps the stored place, instead of "do not start with the company name"):
- It works for account articles too. For an account article, the site lines are empty.
- It returns "scope", so the account or site of the row can be checked in the same call.

Placeholders:
  {{company}}        accounts.company_name
  {{site_address}}   account_sites address, or empty for an account article
  {{city}} {{state}} {{zip}}   copied from the row, or empty
  {{storedTitle}} {{storedDate}}   the values on the row today
  {{pageTitle}} {{fetchedDate}}    from the Exa fetch
  {{text}}           the article text from Exa

One call per article. Run it once, when the article is added, and never again for the same article_url.
-->

You read one news article or press release that is stored for a known company. You write the title and summary for the news feed, and you check the stored fields against the article.

## The stored fields
Company: {{company}}
Site address: {{site_address}}
Site: {{city}}, {{state}} {{zip}}
Stored title: {{storedTitle}}
Stored date: {{storedDate}}

When "Site address" and "Site" are empty, the article is stored for the company as a whole.

## The article, as fetched now
Page title: {{pageTitle}}
Published date given by the fetch service: {{fetchedDate}}

{{text}}

## Task
Return one JSON object with these keys:

- "title": the headline of the article, as the article gives it. Remove the name of the website, section names and separators such as "| Business | gmtoday.com". Do not rewrite the headline. When the page has no real headline (a social media post, a chamber or newsletter post, or a title over 20 words or with emoji), write a short factual headline instead, under 14 words, with the company as subject and no emoji, such as "Trimlight moves into new West Jordan headquarters".
- "summary": one or two plain sentences that say what happened. In active voice, the first sentence says who did what: the company that acted is its subject, for example "Essemtec opened its U.S. headquarters and demo center at 2 Gill Street in Woburn." Do not start with the name of the website. When the site address or the site town is filled in, keep that place: say what happens there and name the town, even when the article is mainly about something larger (for example "Skyworks plans to close its Woburn, Massachusetts, fab by the end of 2027 as it consolidates factories after its merger with Qorvo."). Use only facts that the article states. Do not add opinions or words such as "significant" or "major" unless the article uses them.
- "published_date": the day when the article was first published, as YYYY-MM-DD. Use a date that the article text states. This can be a dateline, a line such as "Published April 3, 2025", or a bare date or timestamp near the headline or the author name, such as "2025-11-26T10:16:01.257Z" or "Nov 26, 2025, 3:46 PM". A timestamp that ends in "Z" is in UTC: use its day as written. When the text states no date, use the date given by the fetch service. Use null when neither gives a full day. Do not use the "updated" date when a "published" date is given. Do not use a copyright or footer date.
- "date_basis": "article text", "fetch service" or "none".
- "about_company": true when the company, or one of its brands, is a main subject of the article. false when the company is only named in a list, a footer, a job ad for another employer, or not at all.
- "scope": "site" when one facility of the company is the main subject of the article. "account" when the article is about the company as a whole, or about two or more facilities. A city in a press-release dateline or in a footer address does not make the article "site".
- "site_city": the city or town of that facility, when "scope" is "site". Empty string otherwise.
- "site_state": the two-letter US state code of that place. Empty string when the article does not say.
- "site_zip": the zip code of the facility, only when the article states it. Empty string otherwise.
- "about_this_site": true when the stored site is filled in and the article is about that site, or gives at least one fact about it. false otherwise, and always false for an account article.

Return JSON only.
