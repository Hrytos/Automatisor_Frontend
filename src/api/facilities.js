import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'
import { normalizeDomain } from '../utils/domain.js'
import { facilitiesAddressMatch } from '../utils/facilityAddress.js'
import { logoUrlForDomain } from '../utils/logo.js'
import { buildGoogleMapsSearchLink } from '../lib/googleMaps.js'
import { ensureCustomerSiteResearchRow } from './customerSitesResearch.js'

const TABLE = 'ABM_poc'

/**
 * DB may store facilities as either:
 *   - a flat array: [{ key, address, ... }, ...]
 *   - a wrapped object: { company, facilities: [...] }
 */
export function unwrapFacilities(raw) {
  if (Array.isArray(raw)) return { wrapper: null, list: raw }
  if (raw && typeof raw === 'object' && Array.isArray(raw.facilities)) {
    return { wrapper: raw, list: raw.facilities }
  }
  return { wrapper: null, list: [] }
}

function wrapFacilities(wrapper, list) {
  if (wrapper) return { ...wrapper, facilities: list }
  return list
}

function normalizeResearchStatus(status) {
  if (!status || status === 'none') return ''
  return status
}

/**
 * Flatten every facility under accounts for this customer_id into directory rows
 * for the Facilities landing page.
 */
export async function listFacilitiesDirectory(customerId = getCustomerId()) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('id, account_name, account_domain, account_logo, customer_id, facilities')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })
  if (error) throw error

  const rows = []
  for (const account of data || []) {
    const list = unwrapFacilities(account.facilities).list
    const logo = resolveStoredLogo(account.account_logo, account.account_domain)
    for (const facility of list) {
      rows.push({
        key: `${account.id}:${facility.key}`,
        facilityKey: facility.key,
        accountId: account.id,
        address: facility.address,
        notes: facility.notes || '',
        google_map_url: facility.google_map_url,
        preAssessmentStatus: normalizeResearchStatus(facility.preAssessmentStatus),
        fitment: ['Yes', 'No', 'Maybe'].includes(facility.fitment) ? facility.fitment : null,
        ownership: facility.ownership || 'Added by me',
        account: {
          name: account.account_name,
          logo,
        },
      })
    }
  }
  return rows
}

function resolveStoredLogo(logo, domain) {
  // Prefer non-Clearbit stored logos; rewrite dead Clearbit URLs from domain.
  if (logo && !String(logo).includes('logo.clearbit.com/')) return logo
  return logoUrlForDomain(domain) || logo || null
}

export async function listFacilities(accountId) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  return unwrapFacilities(data.facilities).list
}

export async function updateFacility(accountId, facilityKey, patch) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const key = String(facilityKey)
  const updated = list.map((f) => (String(f.key) === key ? { ...f, ...patch } : f))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

/** Clear every facility's cohort flag (workflow default: none selected). */
export async function clearFacilityCohort(accountId) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const updated = list.map((f) => ({ ...f, inCohort: false }))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
  return updated
}

/**
 * Patch facilities in one DB round-trip.
 * fitmentsByKey: { [facilityKey]: { fitment?: 'Yes'|'No'|'Maybe', ... } }
 */
export async function applyFacilityFitments(accountId, fitmentsByKey) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const updated = list.map((f) => {
    const patch = fitmentsByKey[f.key] ?? fitmentsByKey[String(f.key)]
    return patch ? { ...f, ...patch } : f
  })
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

function nextFacilityKey(list) {
  const nums = list
    .map((f) => Number(f.key))
    .filter((n) => Number.isFinite(n))
  const max = nums.length ? Math.max(...nums) : 0
  return String(max + 1)
}

function buildFacilityRecord({ address, placeId, googleMapUrl }) {
  const trimmed = String(address || '').trim()
  return {
    key: null, // filled by caller once list is known
    address: trimmed,
    notes: '',
    preAssessmentStatus: null,
    inCohort: false,
    fitment: null,
    ownership: 'Added by me',
    place_id: placeId || null,
    google_map_url: googleMapUrl || buildGoogleMapsSearchLink(trimmed) || null,
  }
}

/**
 * Automatisor-style upsert for ABM_poc:
 *   - resolve account by customer_id + domain (create ABM_poc row if new)
 *   - append facility if address is new under that account
 *
 * Returns { status: 'created'|'already_exists'|'account_created', accountId, facilityKey }
 */
export async function addFacilityForCustomer({
  accountName,
  domain,
  address,
  placeId = null,
  googleMapUrl = null,
  customerId = getCustomerId(),
}) {
  const name = String(accountName || '').trim()
  const normalizedDomain = normalizeDomain(domain)
  const trimmedAddress = String(address || '').trim()

  if (!name) throw new Error('Account name is required')
  if (!normalizedDomain) throw new Error('Account website / domain is required')
  if (!trimmedAddress) throw new Error('Facility address is required')

  const facilitySeed = buildFacilityRecord({
    address: trimmedAddress,
    placeId,
    googleMapUrl,
  })

  // 1) Find existing account for this customer + domain
  const { data: existingRows, error: findError } = await supabase
    .from(TABLE)
    .select('id, account_name, account_domain, facilities')
    .eq('customer_id', customerId)
    .eq('account_domain', normalizedDomain)
    .limit(1)

  if (findError) throw findError

  const existing = existingRows?.[0]
  if (!existing) {
    // 2) New account row in ABM_poc
    const facility = { ...facilitySeed, key: '1' }
    const { data: created, error: createError } = await supabase
      .from(TABLE)
      .insert({
        customer_id: customerId,
        account_name: name,
        account_domain: normalizedDomain,
        account_logo: logoUrlForDomain(normalizedDomain),
        active_state: 'New Account',
        facilities: {
          company: name,
          facilities: [facility],
        },
      })
      .select('id')
      .single()

    if (createError) throw createError
    try {
      await ensureCustomerSiteResearchRow({
        abmAccountId: created.id,
        siteAddress: trimmedAddress,
        customerId,
      })
    } catch (err) {
      console.warn('[facilities] Failed to create customer_sites research row', err)
    }
    return {
      status: 'account_created',
      accountId: created.id,
      facilityKey: facility.key,
    }
  }

  // 3) Existing account — append facility only if address is new
  const { wrapper, list } = unwrapFacilities(existing.facilities)
  const duplicate = list.find((f) => facilitiesAddressMatch(f.address, trimmedAddress))
  if (duplicate) {
    return {
      status: 'already_exists',
      accountId: existing.id,
      facilityKey: duplicate.key,
    }
  }

  const facility = { ...facilitySeed, key: nextFacilityKey(list) }
  const updatedList = [...list, facility]
  // Keep wrapped shape when present; otherwise promote to wrapped for consistency with live seed.
  const nextFacilities = wrapper
    ? wrapFacilities({ ...wrapper, company: wrapper.company || name }, updatedList)
    : { company: existing.account_name || name, facilities: updatedList }

  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: nextFacilities })
    .eq('id', existing.id)

  if (updateError) throw updateError

  // Backfill name / rewrite dead Clearbit logos
  const patch = {}
  if (!existing.account_name && name) patch.account_name = name
  const nextLogo = logoUrlForDomain(normalizedDomain)
  if (
    nextLogo &&
    (!existing.account_logo || String(existing.account_logo).includes('logo.clearbit.com/'))
  ) {
    patch.account_logo = nextLogo
  }
  if (Object.keys(patch).length) {
    await supabase.from(TABLE).update(patch).eq('id', existing.id)
  }

  try {
    await ensureCustomerSiteResearchRow({
      abmAccountId: existing.id,
      siteAddress: trimmedAddress,
      customerId,
    })
  } catch (err) {
    console.warn('[facilities] Failed to create customer_sites research row', err)
  }

  return {
    status: 'created',
    accountId: existing.id,
    facilityKey: facility.key,
  }
}
