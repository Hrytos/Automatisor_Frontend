const STORAGE_PREFIX = 'abm_onboarding_draft:'

function storageKey(scopeId) {
  return `${STORAGE_PREFIX}${scopeId}`
}

/** @param {string} scopeId — team_id (preferred). @param {{ legacyScopeId?: string }} [options] */
export function loadOnboardingDraft(scopeId, options = {}) {
  if (!scopeId || typeof window === 'undefined') return null
  try {
    let raw = sessionStorage.getItem(storageKey(scopeId))
    const legacyScopeId = options.legacyScopeId
    if (!raw && legacyScopeId) {
      raw = sessionStorage.getItem(storageKey(legacyScopeId))
    }
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function saveOnboardingDraft(scopeId, payload) {
  if (!scopeId || typeof window === 'undefined') return
  try {
    sessionStorage.setItem(storageKey(scopeId), JSON.stringify(payload))
  } catch (err) {
    console.warn('[onboardingDraft] Failed to persist wizard progress:', err.message)
  }
}

export function clearOnboardingDraft(scopeId) {
  if (!scopeId || typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(storageKey(scopeId))
  } catch {
    // ignore
  }
}

/** First-login intro video (sessionStorage root fields, not inside draft). */
export function readIntroVideoState(scopeId, options = {}) {
  const saved = loadOnboardingDraft(scopeId, options)
  return {
    introVideoCompleted: Boolean(saved?.introVideoCompleted),
    researchSettled: Boolean(saved?.researchSettled),
    researchError: saved?.researchError ?? null,
  }
}

export function markIntroVideoCompleted(scopeId, options = {}) {
  const saved = loadOnboardingDraft(scopeId, options) || {}
  saveOnboardingDraft(scopeId, { ...saved, introVideoCompleted: true })
}

export function persistResearchSettled(scopeId, { ok, error }, options = {}) {
  const saved = loadOnboardingDraft(scopeId, options) || {}
  saveOnboardingDraft(scopeId, {
    ...saved,
    researchSettled: true,
    researchError: ok ? null : String(error || 'Research failed'),
  })
}

export const EMPTY_ONBOARDING_DRAFT = {
  vendorDomain: '',
  companyName: '',
  research: null,
  solutions: [],
  selectedOffering: null,
  fit: null,
  segments: [],
  discover: null,
}

/** Research API offerings → wizard solution cards. */
export function solutionsFromResearch(research) {
  return (research?.offerings || []).map((offering, index) => ({
    key: `o-${index}`,
    title: offering.name || `Offering ${index + 1}`,
    description: offering.description || '',
    source: 'research',
    offering,
  }))
}

export function isManualOffering(offering) {
  if (!offering) return false
  if (offering.source === 'manual') return true
  return offering.offering == null && String(offering.key || '').startsWith('s-')
}

/** Fit profile payload for ICP generation (draft is source of truth). */
export function buildIcpInputFromDraft({ vendorDomain, companyName, selectedOffering, fit }) {
  return {
    domain: vendorDomain || '',
    vendor: companyName || '',
    name: String(fit?.name || selectedOffering?.title || '').trim(),
    description: String(fit?.description || selectedOffering?.description || '').trim(),
    goodFitText: fitSideTextFromDraft(fit, 'good'),
    badFitText: fitSideTextFromDraft(fit, 'bad'),
  }
}

export function clearDownstreamFromOffering(draft) {
  return { ...draft, fit: null, segments: [], discover: null }
}

export function clearDownstreamFromFit(draft) {
  return { ...draft, segments: [], discover: null }
}

export function countFitLines(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean).length
}

/** Stable key for ICP segment list — used to detect when step 4 ambiguity must re-run. */
export function segmentsKeyFromList(segments) {
  return (segments || [])
    .map((row) => `${row.rank}:${String(row.criteria || '').trim()}`)
    .join('|')
}

/** Stable key for fit profile — detect when step 3 ICP must re-run. */
export function fitFetchKey({ offeringKey, fit } = {}) {
  const goodFit = fitSideTextFromDraft(fit, 'good')
  const badFit = fitSideTextFromDraft(fit, 'bad')
  return `${offeringKey || ''}:${goodFit}:${badFit}`
}

export function fitPayloadKey(fit) {
  if (!fit) return ''
  return `${fit.offeringKey || ''}:${String(fit.goodFitText || '').trim()}:${String(fit.badFitText || '').trim()}`
}

/** Detect card switch vs in-place edit — fit must re-run when this changes. */
export function offeringContentKey(offering) {
  if (!offering?.key) return ''
  return `${offering.key}:${String(offering.title || '').trim()}:${String(offering.description || '').trim()}`
}

/** Prefer goodFitText/badFitText; fall back to structured API rows. */
export function fitSideTextFromResult(result, side) {
  const textKey = side === 'good' ? 'goodFitText' : 'badFitText'
  const rowsKey = side === 'good' ? 'goodFit' : 'badFit'
  const text = String(result?.[textKey] || '').trim()
  if (text) return text
  return (result?.[rowsKey] || [])
    .map((row) => String(row?.line || row || '').trim())
    .filter(Boolean)
    .join('\n')
}

export function fitSideTextFromDraft(fit, side) {
  const textKey = side === 'good' ? 'goodFitText' : 'badFitText'
  const rowsKey = side === 'good' ? 'goodFit' : 'badFit'
  const text = fit?.[textKey]
  if (text != null && String(text) !== '') return String(text)
  return (fit?.[rowsKey] || [])
    .map((row) => String(row?.line || row || '').trim())
    .filter(Boolean)
    .join('\n')
}

function draftOfferingKey(draft) {
  return draft?.selectedOffering?.key || null
}

/** Prerequisites to view a wizard step (Option 1 — still checked when jumping back forward). */
export function canEnterStep(step, draft) {
  const d = draft || EMPTY_ONBOARDING_DRAFT
  if (step <= 1) return { ok: true }
  if (!d.selectedOffering?.key) {
    return { ok: false, reason: 'Select a solution in Step 1 first.' }
  }
  if (step <= 2) return { ok: true }

  const offeringKey = draftOfferingKey(d)
  const goodFit = fitSideTextFromDraft(d.fit, 'good')
  const badFit = fitSideTextFromDraft(d.fit, 'bad')
  const fitReady =
    d.fit?.offeringKey === offeringKey &&
    countFitLines(goodFit) > 0 &&
    countFitLines(badFit) > 0
  if (!fitReady) {
    return { ok: false, reason: 'Complete Step 2 with good and bad fit points first.' }
  }
  if (step <= 3) return { ok: true }

  if (!(d.segments?.length > 0)) {
    return { ok: false, reason: 'Generate or add ideal facility profiles in Step 3 first.' }
  }
  return { ok: true }
}

/**
 * Guard sidebar / stepper navigation. Proceed buttons use viaProceed to bump maxReachedStep.
 * Backward jumps are always allowed; discover resets when fit/segments/offering change upstream.
 */
export function canNavigateToStep({ from, to, maxReachedStep, draft }) {
  if (to === from) return { ok: true }
  if (to < from) return { ok: true }

  if (to > maxReachedStep) {
    return {
      ok: false,
      reason: 'Use Proceed on the current step to continue — you cannot skip ahead.',
    }
  }

  return canEnterStep(to, draft)
}
