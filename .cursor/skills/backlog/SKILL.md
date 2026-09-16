---
name: backlog
description: >-
  Show the project backlog from docs/BACKLOG.md grouped by category. Use when
  the user sends /backlog, asks to see the backlog, deferred work, or what is
  still pending before Stripe, delete, or integrations.
disable-model-invocation: true
---

# Backlog

## Trigger

Apply this skill when the user message is **`/backlog`** or they ask to view, list, or summarize the project backlog.

## Instructions

1. Read [docs/BACKLOG.md](../../docs/BACKLOG.md) (path from repo root: `docs/BACKLOG.md`).
2. If the file is missing, say so and offer to recreate it from git history.
3. Present the backlog **by category** using the sections in the file. Do not dump the raw table as the only output.
4. For each category, show:
   - Category name
   - Count of **pending** / **in_progress** items (skip completed unless the user asks for history)
   - Bullet list: `ID — title` plus one short note if helpful
5. End with:
   - **Last updated** date from the file
   - One line on how to add items (edit `docs/BACKLOG.md`)

## Output template

```markdown
# Backlog

**Last updated:** [date from file]

## [Category name] ([n] open)

- **[ID]** [Item title] — [short note or status]

## Summary

| Category | Open |
|----------|------|
| ... | n |

**Next likely sequence:** [1–2 sentences only if obvious from priorities, e.g. Stripe before delete slot recycling]
```

## Rules

- **Read the file every time** — do not answer from memory alone; backlog changes in repo.
- Keep the response scannable; omit the Completed section unless asked.
- If the user asks to **add** a backlog item, edit `docs/BACKLOG.md` (correct category, new ID, bump Last updated).
- If the user asks to **mark done**, move the row to **Completed** with today's date and bump Last updated.
- Do not start implementing backlog items unless the user explicitly asks to work on one.

## Categories (current)

| Section in BACKLOG.md | Prefix | Topics |
|-------------------------|--------|--------|
| Plans & billing | P | Stripe, delete, slot recycling, overrides |
| Plans & product gaps | G | Plan enforcement gaps, testing |
| Features | F | Integrations, Discover geo |
| Infrastructure & ops | O | Migrations, backfills |
| Completed | C | Done items (reference only) |
