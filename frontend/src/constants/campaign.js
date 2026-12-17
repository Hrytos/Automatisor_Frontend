export const DEPARTMENTS = ['Fulfillment', 'Distribution', 'C-Suite']
export const SENIORITIES = ['C-Suite', 'Functional Leadership', 'Mid-level Management', 'Execution']

/** Departments that have at least one targeted person (known depts first, then e.g. Others). */
export function campaignDepartmentOptionsForTargets(targetedPeople) {
  if (!targetedPeople?.length) return []
  const extra = [
    ...new Set(
      targetedPeople
        .map((p) => p.department)
        .filter((d) => d && !DEPARTMENTS.includes(d)),
    ),
  ]
  return [
    ...DEPARTMENTS.filter((d) => targetedPeople.some((p) => p.department === d)),
    ...extra,
  ]
}

/** Seniority values among targets in a department (known seniorities first). */
export function campaignSeniorityOptionsForTargets(targetedPeople, department) {
  const fromPeople = [
    ...new Set(
      targetedPeople
        .filter((p) => p.department === department)
        .map((p) => p.seniority)
        .filter(Boolean),
    ),
  ]
  return [
    ...SENIORITIES.filter((s) => fromPeople.includes(s)),
    ...fromPeople.filter((s) => !SENIORITIES.includes(s)),
  ]
}

/** messaging_content key for trial/starter (account-level formulate). */
export const ACCOUNT_MESSAGING_KEY = 'Account'

export function isAccountLevelMessagingContent(content) {
  if (!content || typeof content !== 'object') return false
  const block = content[ACCOUNT_MESSAGING_KEY]
  if (!block || typeof block !== 'object') return false
  const strategy = String(block.strategy || '').trim()
  const signals = Array.isArray(block.relevantSignals) ? block.relevantSignals : []
  return Boolean(strategy && signals.length > 0)
}

/** Single generic block for account-level messaging UI (falls back to legacy per-department keys). */
export function resolveAccountGenericMessagingBlock(content) {
  if (!content || typeof content !== 'object') return null
  const account = resolveMessagingDepartmentBlock(content, ACCOUNT_MESSAGING_KEY)
  if (String(account?.strategy || '').trim()) return account
  for (const department of DEPARTMENTS) {
    const block = resolveMessagingDepartmentBlock(content, department)
    if (String(block?.strategy || '').trim()) return block
  }
  return null
}

/** Department block for UI/sequences — account-level content is reused for every department. */
export function resolveMessagingDepartmentBlock(content, department) {
  if (isAccountLevelMessagingContent(content)) {
    return content[ACCOUNT_MESSAGING_KEY]
  }
  const block = content?.[department]
  return block && typeof block === 'object' ? block : null
}

/**
 * Strategy text for Campaign tab summary — matches Messaging tab fallbacks, then sequence bundle.
 */
export function resolveCampaignSummaryStrategy({
  messagingContent,
  campaignSequence,
  department,
  seniority,
  accountLevelOnly = false,
}) {
  let block = null
  if (accountLevelOnly) {
    block = resolveAccountGenericMessagingBlock(messagingContent)
  } else {
    block =
      resolveMessagingDepartmentBlock(messagingContent, department) ||
      resolveAccountGenericMessagingBlock(messagingContent)
  }
  const fromMessaging = String(block?.strategy || '').trim()
  if (fromMessaging) return fromMessaging

  const raw = campaignSequence && typeof campaignSequence === 'object' ? campaignSequence : null
  const campaigns = Array.isArray(raw?.campaigns) ? raw.campaigns : []
  if (!campaigns.length) return ''

  const pick = (row) => String(row?.strategy || '').trim()
  if (accountLevelOnly) {
    const accountRow =
      campaigns.find((c) => c.key === `${ACCOUNT_MESSAGING_KEY}::${ACCOUNT_MESSAGING_KEY}`) ||
      campaigns.find((c) => c.department === ACCOUNT_MESSAGING_KEY)
    if (pick(accountRow)) return pick(accountRow)
  } else if (department && seniority) {
    const scoped =
      campaigns.find((c) => c.key === `${department}::${seniority}`) ||
      campaigns.find((c) => c.department === department && c.seniority === seniority)
    if (pick(scoped)) return pick(scoped)
  }
  const any = campaigns.find((c) => pick(c))
  return any ? pick(any) : ''
}

/** Legacy funnel label; derived from scope selections for older pipelines. */
export const PERSONALISATION_LEVELS = [
  'Account',
  'Department',
  'Seniority',
  'Area of Influence',
  'Individual',
]

export const AREA_OF_INFLUENCE_OPTIONS = [
  { value: 'department_influence', label: 'Department influence' },
  { value: 'cross_functional', label: 'Cross-functional' },
  { value: 'executive', label: 'Executive circle' },
  { value: 'operational', label: 'Operational network' },
]

export const DEFAULT_PERSONALISATION_SETTINGS = Object.freeze({
  level: 'Account',
  accountIds: [],
  departments: [],
  seniorities: [],
  areasOfInfluence: [],
  individualPersonKeys: [],
})

export function personalisationLevelAllowed(level, planAllowsAdvanced) {
  return level === 'Account' || planAllowsAdvanced
}

export function emptyPersonalisationScopeFields() {
  return {
    departments: [],
    seniorities: [],
    areasOfInfluence: [],
    individualPersonKeys: [],
  }
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)))
}

export function departmentsFromPeople(people) {
  return uniqueSorted((people || []).map((p) => p.department))
}

export function senioritiesFromPeople(people, selectedDepartments = []) {
  let pool = people || []
  if (selectedDepartments?.length) {
    pool = pool.filter((p) => selectedDepartments.includes(p.department))
  }
  return uniqueSorted(pool.map((p) => p.seniority))
}

export function pruneSenioritySelection(people, selectedDepartments, selectedSeniorities) {
  const allowed = new Set(senioritiesFromPeople(people, selectedDepartments))
  return (selectedSeniorities || []).filter((s) => allowed.has(s))
}

export function filterPeopleByPersonalisationScope(
  people,
  settings,
  planAllowsAdvancedPersonalisation,
  { applyIndividualFilter = true } = {},
) {
  if (!planAllowsAdvancedPersonalisation) return people || []
  const level = derivePersonalisationLevel(settings)
  let list = people || []
  const departments = settings?.departments || []
  const seniorities = settings?.seniorities || []
  const individualPersonKeys = settings?.individualPersonKeys || []

  if (level === 'Department' && departments.length) {
    list = list.filter((p) => departments.includes(p.department))
  }
  if (level === 'Seniority') {
    if (departments.length) list = list.filter((p) => departments.includes(p.department))
    if (seniorities.length) list = list.filter((p) => seniorities.includes(p.seniority))
  }
  if (level === 'Individual' && applyIndividualFilter && individualPersonKeys.length) {
    list = list.filter((p) => individualPersonKeys.includes(p.key))
  }
  return list
}

export function pruneIndividualSelection(people, settings, selectedIndividualKeys) {
  const pool = filterPeopleByPersonalisationScope(people, settings, true, {
    applyIndividualFilter: false,
  })
  const allowed = new Set(pool.map((p) => p.key))
  return (selectedIndividualKeys || []).filter((key) => allowed.has(key))
}

function migrateLegacyPersonalisationObject(raw, legacyLevel) {
  const next = {
    level: 'Account',
    accountIds: [],
    departments: [],
    seniorities: [],
    areasOfInfluence: [],
    individualPersonKeys: [],
  }
  if (!raw || typeof raw !== 'object') return next

  if (typeof raw.level === 'string' && PERSONALISATION_LEVELS.includes(raw.level)) {
    next.level = raw.level
  }

  if (Array.isArray(raw.accountIds)) next.accountIds = raw.accountIds.filter(Boolean)
  if (typeof raw.accountId === 'string' && raw.accountId) next.accountIds = [raw.accountId]
  if (Array.isArray(raw.departments)) next.departments = raw.departments.filter(Boolean)
  if (Array.isArray(raw.seniorities)) next.seniorities = raw.seniorities.filter(Boolean)
  if (Array.isArray(raw.areasOfInfluence)) next.areasOfInfluence = raw.areasOfInfluence.filter(Boolean)
  if (Array.isArray(raw.individualPersonKeys)) {
    next.individualPersonKeys = raw.individualPersonKeys.filter(Boolean)
  }

  if (typeof raw.Department === 'string' && raw.Department !== 'off') {
    if (raw.Department !== 'all') next.departments = [raw.Department]
  }
  if (typeof raw.Seniority === 'string' && raw.Seniority !== 'off') {
    if (raw.Seniority !== 'all') next.seniorities = [raw.Seniority]
  }

  if (!next.departments.length && !next.seniorities.length && legacyLevel) {
    switch (legacyLevel) {
      case 'Department':
        break
      case 'Seniority':
        break
      case 'Individual':
        break
      default:
        break
    }
  }

  return next
}

export function normalizePersonalisationSettings(raw, legacyLevel, fallbackAccountId) {
  const next = migrateLegacyPersonalisationObject(raw, legacyLevel)
  if (!raw?.level) {
    const inferred =
      legacyLevel && PERSONALISATION_LEVELS.includes(legacyLevel)
        ? legacyLevel
        : derivePersonalisationLevel(next)
    next.level = inferred
  }
  if (!next.accountIds.length && fallbackAccountId) {
    next.accountIds = [fallbackAccountId]
  }
  return next
}

export function derivePersonalisationLevel(settings) {
  if (settings?.level && PERSONALISATION_LEVELS.includes(settings.level)) {
    return settings.level
  }
  if (settings?.individualPersonKeys?.length) return 'Individual'
  if (settings?.areasOfInfluence?.length) return 'Area of Influence'
  if (settings?.seniorities?.length) return 'Seniority'
  if (settings?.departments?.length) return 'Department'
  return 'Account'
}

export function allDepartmentSeniorityPairs() {
  const pairs = []
  for (const department of DEPARTMENTS) {
    for (const seniority of SENIORITIES) {
      pairs.push({ department, seniority, key: `${department}::${seniority}` })
    }
  }
  return pairs
}
