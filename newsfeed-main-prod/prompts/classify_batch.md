<!--
One classification call (pipeline/classify.py).
One call = up to 15 articles about one company and site, and the events of one
event category (Business, Finance, Customer, Labor or Operational). This is the
same batching as the event manager's link-source path (tub_classifier.py).

Everything before {entity} is the same in every call of a category: it goes in the system message
(after classify_system.md), so OpenAI bills it at the cached rate. The events are written for
"the target company" and "the target site"; the [TARGET ENTITY] block names them. {entity} and
everything after it is the user message. Tested on 2026-12-04 (experiments/cost/RESULTS.md).

Placeholders:
  {events}    one block per event: rubric, rules, mention, status, value, vendor
  {keys}      the event names, for the output example
  {entity}    the [TARGET ENTITY] block
  {articles}  the articles, each headed "[A1] [2026-05-01] Title  <https://...>"
-->

[EVENTS]
{events}

[RULES]
- Use only facts that the articles state.
- The event must be about the target entity, or a brand or unit of it. The same news about another company named in an article is not found.
- One article can report several events. Check every event against every article.
- When the rubric or a rule says to exclude something, the event is not found for that evidence.
- An event with no supporting article gets an empty list.

[OUTPUT]
Return one JSON object. Its keys are the event names below, exactly as written. Each value is a list with one item per supporting article and fact.
When one article reports several different facts for the same event (for example a WMS and a TMS, two kinds of automation, or two new facilities of different types), give one item for each fact, all with the same "article":

{{
  "<event name>": [
    {{
      "article": "A1",
      "category_status": "...",
      "category_value": "...",
      "category_vendor": null,
      "category_value_text": "One or two plain sentences for the feed.",
      "confidence": 0.9
    }}
  ]
}}

Event names: {keys}

"category_vendor" is null for every event that has no Vendor line. Return JSON only.

{entity}

[ARTICLES]
Each article starts with its reference in square brackets, such as [A1], then its published date, title and URL.

{articles}

Return the JSON object described in [OUTPUT] for the articles above.
