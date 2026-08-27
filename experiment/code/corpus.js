import { flattenContextColumn } from './flatten.js'
import { addressOf, loadCorpus } from './data.js'
import { loadEnv } from './env.js'
import { estimateTokens } from './openai.js'

/**
 * The research, grouped by account.
 *
 * Only the account and site research context is sent. The extracted buying signals
 * (facility_level_signals / account_level_signals) are deliberately excluded: they are written to
 * assess fit for the seller's own product, not to describe the site, and they speculate in the
 * criteria's own vocabulary — "may align ... if outbound case picking is performed to pallets",
 * "though case-pick-to-pallet volumes are not confirmed". Rendered as [SITE ...] lines they were
 * indistinguishable from research, and made up 10% of every ranking prompt.
 *
 * Facts carry their description rather than their value: a description restates
 * the value and adds detail, so sending both ships each fact twice. Facts with no
 * description are dropped — almost all of those are identity fields (Company,
 * Facility, Full address) already carried in each block's header.
 */

function factsFrom(column) {
  const out = []
  for (const fact of flattenContextColumn(column)) {
    const text = String(fact.description || '').trim()
    if (!text) continue
    out.push({ section: fact.section, label: fact.label, text })
  }
  return out
}


/** All accounts, each with its own sites attached. */
export async function loadAccounts({ refresh = false, cache = true } = {}) {
  loadEnv()
  const corpus = await loadCorpus({ refresh, cache })

  const named = new Map(corpus.accounts.map((a) => [a.account_id, a]))
  const siteRows = new Map(corpus.sites.map((s) => [s.site_id, s]))

  const accounts = new Map()
  for (const row of corpus.accountResearch) {
    accounts.set(row.account_id, {
      accountId: row.account_id,
      name: named.get(row.account_id)?.company_name || row.account_id,
      facts: factsFrom(row.account_level_context),
      sites: [],
    })
  }

  const sites = []
  const skipped = []
  for (const row of corpus.siteResearch) {
    const facts = factsFrom(row.site_level_context)
    // No research at all. Not Low, not ranked — never assessed. Kept so a run can say so, and
    // so a criteria answerable from the postal address alone can still include it.
    if (!facts.length) {
      skipped.push({
        siteId: row.site_id,
        accountId: row.account_id,
        accountName: named.get(row.account_id)?.company_name || '',
        address: addressOf(siteRows.get(row.site_id)),
      })
      continue
    }

    const site = {
      siteId: row.site_id,
      accountId: row.account_id,
      address: addressOf(siteRows.get(row.site_id)),
      accountName: named.get(row.account_id)?.company_name || '',
      facts,
    }
    sites.push(site)
    accounts.get(row.account_id)?.sites.push(site)
  }

  // An account with no researched sites has nothing to rank.
  for (const [id, account] of accounts) if (!account.sites.length) accounts.delete(id)

  return { accounts: [...accounts.values()], sites, skipped }
}

/**
 * Every line carries its own scope tag.
 *
 * A header alone is not enough: one account block is followed by many site blocks,
 * and attribution decays with distance. Tagging every line makes it impossible to
 * read a line out of its context.
 */
function renderBlock(unit, header, tag) {
  const lines = [header]
  for (const fact of unit.facts) lines.push(`  ${tag} | ${fact.section} | ${fact.label}: ${fact.text}`)
  return lines.join('\n')
}

export function renderAccountBlock(account) {
  return renderBlock(account, `ACCOUNT-LEVEL RESEARCH: ${account.name}`, `[ACCOUNT ${account.name}]`)
}

export function renderSiteBlock(site) {
  const label = site.address || site.siteId
  return renderBlock(site, `SITE-LEVEL RESEARCH: ${label}`, `[SITE ${label}]`)
}

/** One account and its sites — the unit a ranking call receives. */
export function renderAccount(account) {
  return [renderAccountBlock(account), ...account.sites.map(renderSiteBlock)].join('\n\n')
}

/** The whole corpus — the unit the ambiguity call receives. */
export function renderCorpus({ accounts }) {
  return accounts.map(renderAccount).join('\n\n')
}

export function corpusTokens(data) {
  return estimateTokens(renderCorpus(data))
}
