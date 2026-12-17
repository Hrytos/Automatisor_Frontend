import { isSeedAccount, isSeedSite } from './seedPortfolio.js'

/** @typedef {'accounts' | 'facilities'} ResourceKind */

export function planLimitsActive(planContext) {
  return Boolean(planContext?.processing?.applyLimits)
}

function limitKey(kind) {
  return kind === 'accounts' ? 'user_accounts' : 'user_facilities'
}

function usageKeys(kind) {
  if (kind === 'accounts') {
    return {
      used: 'user_accounts',
      processed: 'processed_user_accounts',
      queued: 'queued_user_accounts',
    }
  }
  return {
    used: 'user_facilities',
    processed: 'processed_user_facilities',
    queued: 'queued_user_facilities',
  }
}

export function resourceLabel(kind, count) {
  if (kind === 'accounts') return count === 1 ? 'account' : 'accounts'
  return count === 1 ? 'facility' : 'facilities'
}

/** Remaining FIFO processing slots for a resource kind. null when limits are off or unlimited. */
export function getResourceCapacity(planContext, kind) {
  if (!planLimitsActive(planContext)) return null

  const limit = planContext.limits?.[limitKey(kind)]
  if (limit == null || !Number.isFinite(Number(limit))) return null

  const keys = usageKeys(kind)
  const used = planContext.usage?.[keys.used] ?? 0
  const processed = planContext.usage?.[keys.processed] ?? 0
  const queued = planContext.usage?.[keys.queued] ?? 0
  const cap = Number(limit)

  return {
    limit: cap,
    used,
    processed,
    queued,
    remaining: Math.max(0, cap - processed),
  }
}

export function isResourceEligible(planContext, kind, resourceId) {
  if (!planLimitsActive(planContext)) return true
  const id = String(resourceId || '').trim()
  if (!id) return false
  // The default sites and accounts everyone has never wait for a slot.
  if (kind === 'accounts' ? isSeedAccount(id) : isSeedSite(id)) return true
  const eligible =
    kind === 'accounts'
      ? planContext.processing?.eligibleAccountIds
      : planContext.processing?.eligibleSiteIds
  return (eligible || []).some((value) => String(value) === id)
}

/** Proactive hint shown before adding (modal / page). */
export function formatCapacityHint(planContext, kind) {
  const cap = getResourceCapacity(planContext, kind)
  if (!cap) return null

  const planName = planContext.planName || 'your plan'
  const label = resourceLabel(kind, cap.remaining)
  const limitLabel = resourceLabel(kind, cap.limit)

  if (cap.remaining === 0) {
    return `Your ${planName} processes ${cap.limit} ${limitLabel} at a time. You can still add more — extras wait in queue.`
  }

  if (cap.remaining === 1) {
    return `1 ${label} slot left for processing on your ${planName}.`
  }

  return `${cap.remaining} ${label} slots left for processing on your ${planName}.`
}

/** Compact summary for page headers. */
export function formatPageCapacitySummary(planContext, kind) {
  const cap = getResourceCapacity(planContext, kind)
  if (!cap) return null

  const planName = planContext.planName || 'your plan'
  const label = resourceLabel(kind, cap.remaining)

  if (cap.remaining > 0) {
    return `${cap.remaining} ${label} ${cap.remaining === 1 ? 'slot' : 'slots'} left for processing on your ${planName}.`
  }

  if (cap.queued > 0) {
    const queuedLabel = resourceLabel(kind, cap.queued)
    return `${cap.queued} ${queuedLabel} in queue on your ${planName}. Oldest items process first.`
  }

  return `All ${cap.limit} ${resourceLabel(kind, cap.limit)} processing slots are in use on your ${planName}.`
}

function formatQueuedOnly(planContext, kind, count) {
  const cap = getResourceCapacity(planContext, kind)
  const planName = planContext.planName || 'your plan'
  const label = resourceLabel(kind, count)
  const limitLabel = resourceLabel(kind, cap?.limit ?? count)

  if (count === 1) {
    return `It's in queue and won't be processed on your ${planName} (${cap?.limit ?? 1} ${limitLabel} limit).`
  }
  return `All ${count} are in queue on your ${planName}.`
}

function appendPlanSlotsAfterProcessing(planContext, kind, baseMsg) {
  const cap = getResourceCapacity(planContext, kind)
  if (!cap) return baseMsg
  const planName = planContext.planName || 'your plan'
  const limitLabel = resourceLabel(kind, cap.limit)
  if (cap.remaining > 0) {
    const slotLabel = resourceLabel(kind, cap.remaining)
    return `${baseMsg} ${cap.remaining} processing ${slotLabel} remaining on your ${planName}.`
  }
  return `${baseMsg} Your ${planName} processes ${cap.limit} ${limitLabel} at a time; additional items wait in queue.`
}

function formatProcessingWithRemaining(planContext, kind, count, eligibleCount) {
  const planName = planContext.planName || 'your plan'
  const queuedCount = count - eligibleCount
  const resource = resourceLabel(kind, count)

  if (eligibleCount === count) {
    const base =
      count === 1
        ? kind === 'facilities'
          ? 'Facility added — research will start shortly.'
          : 'Account added — research will start shortly.'
        : `Added ${count} ${resource} — research will start shortly.`
    return appendPlanSlotsAfterProcessing(planContext, kind, base)
  }

  const eligibleLabel = resourceLabel(kind, eligibleCount)
  const queuedPhrase = queuedCount === 1 ? 'is in queue' : 'are in queue'
  const addedLabel = resourceLabel(kind, count)
  return `Added ${count} ${addedLabel}. ${eligibleCount} ${eligibleLabel} will start processing; ${queuedCount} ${queuedPhrase} on your ${planName}.`
}

/** Post-add toast for portfolio account adds. */
export function formatAddAccountSuccess(planContext, { addedIds = [] } = {}) {
  const count = addedIds.length
  if (!count) return 'Account added.'

  if (!planLimitsActive(planContext)) {
    return count === 1
      ? 'Account added — research will start shortly.'
      : `Added ${count} accounts — research will start shortly.`
  }

  const eligible = addedIds.filter((id) => isResourceEligible(planContext, 'accounts', id))
  const queued = count - eligible.length
  const planName = planContext.planName || 'your plan'

  if (queued === 0) {
    return formatProcessingWithRemaining(planContext, 'accounts', count, eligible.length)
  }

  if (eligible.length === 0) {
    if (count === 1) {
      return `Account added to your portfolio. It's in queue and won't be processed according to your ${planName}.`
    }
    return `Added ${count} accounts to your portfolio. ${formatQueuedOnly(planContext, 'accounts', count)}`
  }

  return formatProcessingWithRemaining(planContext, 'accounts', count, eligible.length)
}

/** Post-add toast for facility adds (may also consume an account slot). */
/**
 * After adding several facilities at once: how many started and how many wait
 * in the queue.
 */
export function formatAddFacilitiesSuccess(planContext, siteIds = []) {
  const ids = siteIds.filter(Boolean)
  const count = ids.length
  if (!planLimitsActive(planContext) || !count) return `Added ${count || 'the'} facilities — research will start shortly.`
  const queued = ids.filter((id) => !isResourceEligible(planContext, 'facilities', id)).length
  if (!queued) return `Added ${count} facilities — research will start shortly.`
  const planName = planContext.planName || 'your plan'
  if (queued === count) {
    return `Added ${count} facilities. They are in the queue because your ${planName} research limit is reached. Upgrade your plan to research them.`
  }
  return `Added ${count} facilities. Research starts on ${count - queued}; ${queued} ${queued === 1 ? 'waits' : 'wait'} in the queue because your ${planName} research limit is reached.`
}

// status 'already_exists' only means the address was already in our sites
// (often another team's), not in this team's portfolio, so it reads the same
// as a new facility.
export function formatAddFacilitySuccess(planContext, { accountId, siteId } = {}) {
  if (!planLimitsActive(planContext)) {
    return 'Facility added — research will start shortly.'
  }

  const accountEligible = accountId ? isResourceEligible(planContext, 'accounts', accountId) : true
  const siteEligible = siteId ? isResourceEligible(planContext, 'facilities', siteId) : true
  const planName = planContext.planName || 'your plan'

  if (accountEligible && siteEligible) {
    return appendPlanSlotsAfterProcessing(
      planContext,
      'facilities',
      'Facility added — research will start shortly.',
    )
  }

  const parts = ['Facility saved to your portfolio.']
  if (!accountEligible) {
    parts.push(`The account is in queue on your ${planName}.`)
  }
  if (!siteEligible) {
    const cap = getResourceCapacity(planContext, 'facilities')
    parts.push(
      `The facility is in queue on your ${planName}${cap?.limit ? ` (${cap.limit} facility limit)` : ''}.`,
    )
  }
  parts.push('Queued items process in order when a slot opens.')
  return parts.join(' ')
}

/** Post-Request toast (Accounts page → Facilities catalog panel). */
export function formatRequestSiteSuccess(
  planContext,
  { accountId, siteId, promoted = false, started = false } = {},
) {
  if (!planLimitsActive(planContext)) {
    if (started) return 'Site added to your portfolio — research will start shortly.'
    if (promoted) return 'Site added to your portfolio.'
    return 'This site is already in your portfolio.'
  }

  const planName = planContext.planName || 'your plan'
  const accountEligible = accountId ? isResourceEligible(planContext, 'accounts', accountId) : true
  const siteEligible = siteId ? isResourceEligible(planContext, 'facilities', siteId) : false
  const cap = getResourceCapacity(planContext, 'facilities')

  if (started) {
    return appendPlanSlotsAfterProcessing(
      planContext,
      'facilities',
      'Site added to your portfolio — research will start shortly.',
    )
  }

  if (promoted) {
    const parts = ['Site saved to your portfolio.']
    if (!accountEligible) {
      parts.push(`The account is in queue on your ${planName}.`)
    }
    if (!siteEligible) {
      parts.push(
        `Research is in queue on your ${planName}${cap?.limit ? ` (${cap.limit} ${resourceLabel('facilities', cap.limit)} limit)` : ''}.`,
      )
    } else {
      parts.push(`Research will start when a processing slot is available on your ${planName}.`)
    }
    parts.push('Queued items process in order when a slot opens.')
    return parts.join(' ')
  }

  if (siteEligible) {
    return appendPlanSlotsAfterProcessing(
      planContext,
      'facilities',
      'This site is in your portfolio — research will continue when a slot is free.',
    )
  }

  return `This site is in your portfolio. It's in queue on your ${planName}${cap?.limit ? ` (${cap.limit} facility limit)` : ''}.`
}

/**
 * Facilities header: how many research slots the plan has and how many are
 * used. Only requested sites use a slot; saved ones do not. null when the
 * plan has no limit.
 */
export function formatResearchSlotUsage(planContext) {
  const cap = getResourceCapacity(planContext, 'facilities')
  if (!cap) return null
  const planName = planContext.planName || 'your plan'
  const base = `Research slots: ${cap.processed} of ${cap.limit} used on ${planName}.`
  return cap.queued > 0 ? `${base} ${cap.queued} ${resourceLabel('facilities', cap.queued)} in queue.` : base
}

/**
 * The popup before Request / Research: what it will use on the plan.
 * Returns { title, body, okText }. `queued` when no slot is free.
 */
export function formatResearchConfirm(planContext, count = 1) {
  const n = Math.max(1, Number(count) || 1)
  const cap = getResourceCapacity(planContext, 'facilities')
  const planName = planContext?.planName || 'your plan'
  const these = n === 1 ? 'this facility' : `these ${n} facilities`
  if (!cap) {
    return { title: 'Start research?', body: `Research on ${these} will start now.`, okText: 'Start research', queued: false }
  }
  const unit = (k) => resourceLabel('facilities', k)
  const free = Math.max(0, cap.limit - cap.processed)
  if (free === 0) {
    return {
      title: 'Your research slots are full',
      body: `You're using all ${cap.limit} research ${unit(cap.limit)} on ${planName}. ${n === 1 ? 'This facility' : `These ${n} facilities`} will wait in the queue until a slot frees up. Upgrade your plan to research more at once.`,
      okText: 'Add to queue',
      queued: true,
    }
  }
  if (n > free) {
    return {
      title: 'Not enough research slots',
      body: `You're using ${cap.processed} of ${cap.limit} research ${unit(cap.limit)} on ${planName}. ${free} of ${these} will start research now and use your last ${free === 1 ? 'slot' : `${free} slots`}. The other ${n - free} will wait in the queue. Upgrade your plan to research more at once.`,
      okText: 'Start research',
      queued: false,
    }
  }
  const after = cap.processed + n
  return {
    title: n === 1 ? 'This uses a research slot' : `This uses ${n} research slots`,
    body: `Research uses ${n} ${n === 1 ? 'slot' : 'slots'} on ${planName}. You're using ${cap.processed} of ${cap.limit}; after this you'll use ${after} of ${cap.limit}.`,
    okText: 'Start research',
    queued: false,
  }
}

/** Shown when Request or Research goes past the plan's limit. */
export function formatResearchQueuedMessage(planContext) {
  const cap = getResourceCapacity(planContext, 'facilities')
  const planName = planContext?.planName || 'your plan'
  const limit = cap ? ` (${cap.limit} ${resourceLabel('facilities', cap.limit)} at a time)` : ''
  return `You've reached the research limit on ${planName}${limit}. Upgrade your plan to research more — this site is in the queue for now.`
}
