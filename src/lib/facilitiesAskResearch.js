import { flattenContextTier, serializeContextTier } from '../utils/contextSerialize.js'

function unpackContextColumn(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function tierHasFacts(tier) {
  const text = serializeContextTier(tier)
  return Boolean(text) && text !== '(no data)'
}

function formatTierBlock(raw) {
  const pack = unpackContextColumn(raw)
  const highHas = tierHasFacts(pack.high)
  const allHas = tierHasFacts(pack.all)
  if (!highHas && !allHas) return ''
  return [
    '#### Well-verified',
    highHas ? serializeContextTier(pack.high) : '(none)',
    '',
    '#### Additional findings',
    allHas ? serializeContextTier(pack.all) : '(none)',
  ].join('\n')
}

/**
 * One block per portfolio facility. Company research is written in full on the
 * first site of that account; later sites point back to it so figures are not
 * repeated as if they belonged to every building.
 */
export function formatFacilitiesResearch(rows, accountNames) {
  const list = (rows || []).filter((row) => row?.site_id)
  if (!list.length) return 'No facilities are in this portfolio yet.'

  const names = accountNames || new Map()
  const sorted = [...list].sort((a, b) => {
    const byName = String(names.get(a.account_id) || '').localeCompare(String(names.get(b.account_id) || ''))
    if (byName) return byName
    return String(a.site_address || '').localeCompare(String(b.site_address || ''))
  })

  const companyWritten = new Set()
  return sorted
    .map((row) => {
      const company = names.get(row.account_id) || 'Unknown account'
      const address = String(row.site_address || '').trim() || 'Address unknown'
      const lines = [`## FACILITY: ${company} — ${address}`, '']
      const companyBody = formatTierBlock(row.account_level_context)
      if (!companyBody) {
        lines.push('### Company (shared)', 'No company research yet.', '')
      } else if (companyWritten.has(row.account_id)) {
        lines.push(
          '### Company (shared)',
          `Same company research as the other ${company} facilities in this portfolio. Use it as company or network background only. Do not treat it as this building.`,
          '',
        )
      } else {
        companyWritten.add(row.account_id)
        lines.push('### Company (shared)', companyBody, '')
      }

      const siteBody = formatTierBlock(row.site_level_context)
      if (siteBody) {
        lines.push('### This facility', siteBody)
      } else {
        lines.push(
          '### This facility',
          'Research for this facility is not ready. Do not infer its operations from sibling sites or from the company research.',
        )
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

const STOPWORDS = new Set([
  'about', 'across', 'and', 'are', 'ask', 'best', 'can', 'compare', 'disqualify', 'does',
  'facility', 'facilities', 'focus', 'for', 'from', 'give', 'have', 'has', 'help', 'how',
  'into', 'its', 'me', 'most', 'now', 'our', 'please', 'portfolio', 'priority', 'rank',
  'recommend', 'research', 'right', 'should', 'show', 'site', 'sites', 'tell', 'that',
  'the', 'their', 'these', 'this', 'those', 'top', 'warehouse', 'warehouses', 'what',
  'when', 'where', 'which', 'who', 'why', 'with', 'would', 'your', 'many', 'much', 'does',
])

const ADDRESS_NOISE = new Set([
  'ave', 'avenue', 'blvd', 'boulevard', 'court', 'ct', 'dr', 'drive', 'highway', 'hwy',
  'lane', 'ln', 'rd', 'road', 'st', 'street', 'way',
])

const SYNONYM_GROUPS = [
  ['labor', 'labour', 'headcount', 'workforce', 'hiring', 'overtime', 'staffing'],
  ['dock', 'docks', 'yard', 'trailer', 'loading'],
  ['workflow', 'picking', 'conveyor', 'automation', 'asrs', 'wms'],
  ['sqft', 'square', 'footprint', 'size'],
  ['shift', 'shifts'],
]

const THIN_SITE_CAP = 8
const THIN_COMPANY_CAP = 6

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokensOf(text) {
  return normalize(text)
    .split(' ')
    .filter((token) => token && !STOPWORDS.has(token) && (token.length >= 4 || /^\d{3,}$/.test(token)))
}

function addressTokens(address) {
  return normalize(address)
    .split(' ')
    .filter((token) => {
      if (!token || STOPWORDS.has(token) || ADDRESS_NOISE.has(token)) return false
      if (/^\d+$/.test(token)) return token.length >= 3
      return token.length >= 4
    })
}

function factsFromTier(tier, tierName) {
  if (!tier || typeof tier !== 'object') return []
  const flat = flattenContextTier(tier)
  if (flat.length) {
    return flat.map((fact) => ({
      section: fact.section || '',
      label: fact.label || '',
      value: fact.value || '',
      description: fact.description || '',
      tier: tierName,
    }))
  }
  const text = serializeContextTier(tier)
  if (!text || text === '(no data)') return []
  return [{ section: '', label: 'Research', value: text, description: '', tier: tierName }]
}

function dedupePreferVerified(facts) {
  const byKey = new Map()
  for (const fact of facts) {
    const key = `${fact.section}|${fact.label}|${fact.value}`.toLowerCase()
    const existing = byKey.get(key)
    if (!existing || (existing.tier !== 'high' && fact.tier === 'high')) byKey.set(key, fact)
  }
  return [...byKey.values()]
}

function factsFromContext(raw) {
  const pack = unpackContextColumn(raw)
  return dedupePreferVerified([
    ...factsFromTier(pack.high, 'high'),
    ...factsFromTier(pack.all, 'all'),
  ])
}

function collectRecords(rows, accountNames) {
  const names = accountNames || new Map()
  return (rows || [])
    .filter((row) => row?.site_id)
    .map((row) => ({
      siteId: String(row.site_id),
      accountId: row.account_id,
      company: names.get(row.account_id) || 'Unknown account',
      address: String(row.site_address || '').trim() || 'Address unknown',
      companyFacts: factsFromContext(row.account_level_context),
      siteFacts: factsFromContext(row.site_level_context),
    }))
    .sort((a, b) => {
      const byName = a.company.localeCompare(b.company)
      if (byName) return byName
      return a.address.localeCompare(b.address)
    })
}

function siteNamedInQuery(record, query) {
  const company = normalize(record.company)
  if (company.length >= 3 && query.includes(company)) return true

  const parts = addressTokens(record.address)
  const numbers = parts.filter((token) => /^\d+$/.test(token))
  const words = parts.filter((token) => !/^\d+$/.test(token))
  const queryTokens = new Set(query.split(' '))
  const numberHit = numbers.some((token) => queryTokens.has(token))
  const wordHits = words.filter((token) => queryTokens.has(token))
  if (numberHit && wordHits.length) return true
  return wordHits.some((token) => token.length >= 5)
}

function expandTopicTerms(query) {
  const base = tokensOf(query).filter((token) => !/^\d+$/.test(token))
  const terms = new Set(base)
  for (const token of base) {
    const group = SYNONYM_GROUPS.find((items) => items.some((item) => token.startsWith(item) || item.startsWith(token)))
    if (group) group.forEach((item) => terms.add(item))
  }
  return [...terms]
}

function factHaystack(fact) {
  const leaf = String(fact.section || '')
    .split('›')
    .pop()
  return normalize(`${leaf || ''} ${fact.label || ''}`)
}

function factMatches(fact, terms) {
  const haystack = factHaystack(fact)
  if (!haystack) return false
  return terms.some((term) => term.length >= 4 && (haystack.includes(term) || term.includes(haystack)))
}

function factLine(fact) {
  const desc = fact.description ? ` — ${String(fact.description).slice(0, 400)}` : ''
  const section = fact.section ? `[${fact.section}] ` : ''
  return `${section}${fact.label}: ${fact.value}${desc}`
}

function capFacts(facts, limit, verifiedOnly) {
  const verified = facts.filter((fact) => fact.tier === 'high')
  const chosen = verifiedOnly && verified.length ? verified : verified.length ? verified : facts
  const pool = verifiedOnly && verified.length ? verified : chosen
  return pool.slice(0, limit)
}

function renderFactTiers(facts) {
  const verified = facts.filter((fact) => fact.tier === 'high')
  const additional = facts.filter((fact) => fact.tier !== 'high')
  const lines = []
  if (verified.length) {
    lines.push('#### Well-verified', verified.map(factLine).join('\n'), '')
  }
  if (additional.length) {
    lines.push('#### Additional findings', additional.map(factLine).join('\n'), '')
  }
  return lines.join('\n').trimEnd()
}

/**
 * Build the research packet for one question.
 * Named site or company → full research for those sites only.
 * A topic that matches labels → every site, matching facts only.
 * Otherwise → every site, well-verified findings only.
 * Every facility still gets a block, so an omitted detail is not treated as a missing site.
 */
export function selectFacilitiesResearch(rows, accountNames, userText) {
  const records = collectRecords(rows, accountNames)
  if (!records.length) return 'No facilities are in this portfolio yet.'

  const query = normalize(userText)
  const named = query ? records.filter((record) => siteNamedInQuery(record, query)) : []
  const terms = query && !named.length ? expandTopicTerms(query) : []
  const topicHit =
    terms.length > 0 &&
    records.some(
      (record) =>
        record.siteFacts.some((fact) => factMatches(fact, terms)) ||
        record.companyFacts.some((fact) => factMatches(fact, terms)),
    )

  let mode = 'thin'
  if (named.length) mode = 'named'
  else if (topicHit) mode = 'topic'

  const namedIds = new Set(named.map((record) => record.siteId))
  const scope =
    mode === 'named'
      ? `Included for this question: full research for ${named.map((record) => `${record.company} — ${record.address}`).join('; ')}. Other facilities are listed so you know they exist; their research was not expanded.`
      : mode === 'topic'
        ? 'Included for this question: every facility, limited to facts whose labels match what was asked. A facility with no matching facts still has research; it just has nothing on this topic.'
        : 'Included for this question: every facility, limited to well-verified findings. Additional estimates were left out so the whole portfolio can be compared.'

  const companyWritten = new Set()
  const blocks = records.map((record) => {
    const lines = [`## FACILITY: ${record.company} — ${record.address}`, '']
    const expanded = mode !== 'named' || namedIds.has(record.siteId)
    if (!expanded) {
      lines.push('Not expanded for this question. Do not invent this facility’s operations from the sites that were expanded.')
      return lines.join('\n')
    }

    let companyFacts = record.companyFacts
    let siteFacts = record.siteFacts
    if (mode === 'topic') {
      companyFacts = companyFacts.filter((fact) => factMatches(fact, terms))
      siteFacts = siteFacts.filter((fact) => factMatches(fact, terms))
    } else if (mode === 'thin') {
      companyFacts = capFacts(companyFacts, THIN_COMPANY_CAP, true)
      siteFacts = capFacts(siteFacts, THIN_SITE_CAP, true)
    }

    if (!record.companyFacts.length) {
      lines.push('### Company (shared)', 'No company research yet.', '')
    } else if (companyWritten.has(record.accountId)) {
      lines.push(
        '### Company (shared)',
        `Same company research as the other ${record.company} facilities in this portfolio. Use it as company or network background only. Do not treat it as this building.`,
        '',
      )
    } else if (!companyFacts.length) {
      companyWritten.add(record.accountId)
      lines.push('### Company (shared)', 'No company facts match this question.', '')
    } else {
      companyWritten.add(record.accountId)
      lines.push('### Company (shared)', renderFactTiers(companyFacts), '')
    }

    if (!record.siteFacts.length) {
      lines.push(
        '### This facility',
        'Research for this facility is not ready. Do not infer its operations from sibling sites or from the company research.',
      )
    } else if (!siteFacts.length) {
      lines.push(
        '### This facility',
        'No labeled facts at this facility match the question. That is not the same as missing research. Do not borrow another site’s figures.',
      )
    } else {
      lines.push('### This facility', renderFactTiers(siteFacts))
    }
    return lines.join('\n')
  })

  return `${scope}\n\n${blocks.join('\n\n')}`
}
