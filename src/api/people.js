import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'
import { resolveAccountLogo } from '../utils/logo.js'

const TABLE = 'ABM_poc'

/**
 * DB may store people as either:
 *   - a flat array: [{ key, name, ... }, ...]
 *   - a wrapped object: { company, people: [...] }
 */
function unwrapPeople(raw) {
  if (Array.isArray(raw)) return { wrapper: null, list: raw }
  if (raw && typeof raw === 'object' && Array.isArray(raw.people)) {
    return { wrapper: raw, list: raw.people }
  }
  return { wrapper: null, list: [] }
}

/**
 * Flatten every person under accounts for this customer_id into directory rows
 * for the People landing page.
 */
export async function listPeopleDirectory(customerId = getCustomerId()) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('id, account_name, account_domain, account_logo, customer_id, people')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })
  if (error) throw error

  const rows = []
  for (const account of data || []) {
    const list = unwrapPeople(account.people).list
    const logo = resolveAccountLogo(account.account_logo, account.account_domain)
    for (const person of list) {
      rows.push({
        key: `${account.id}:${person.key}`,
        personKey: String(person.key),
        accountId: account.id,
        name: person.name || '',
        linkedinUrl: person.linkedinUrl || '',
        designation: person.designation || '',
        location: person.location || '',
        cohorts: Number.isFinite(Number(person.cohorts)) ? Number(person.cohorts) : 0,
        department: person.department || 'Others',
        seniority: person.seniority || 'Execution',
        isTarget: !!person.isTarget,
        account: {
          name: account.account_name,
          logo,
        },
      })
    }
  }
  return rows
}

function wrapPeople(wrapper, list) {
  if (wrapper) return { ...wrapper, people: list }
  return list
}

function nextKey(list) {
  const max = list.reduce((acc, p) => {
    const n = Number(p.key)
    return Number.isFinite(n) ? Math.max(acc, n) : acc
  }, 0)
  return String(max + 1)
}

export async function listPeople(accountId) {
  const { data, error } = await supabase.from(TABLE).select('people').eq('id', accountId).single()
  if (error) throw error
  return unwrapPeople(data.people).list
}

export async function updatePerson(accountId, personKey, patch) {
  const { data, error } = await supabase.from(TABLE).select('people').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapPeople(data.people)
  const key = String(personKey)
  const updated = list.map((p) => (String(p.key) === key ? { ...p, ...patch } : p))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ people: wrapPeople(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

/**
 * Append people to an account's people JSONB.
 * rows: [{ name, designation, location, linkedinUrl, department, seniority }]
 */
export async function addPeople(accountId, rows) {
  const { data, error } = await supabase.from(TABLE).select('people').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapPeople(data.people)

  let key = Number(nextKey(list))
  const additions = rows
    .filter((r) => r.name?.trim())
    .map((r) => ({
      key: String(key++),
      name: r.name.trim(),
      designation: r.designation?.trim() || '',
      location: r.location?.trim() || '',
      linkedinUrl: r.linkedinUrl?.trim() || '',
      department: r.department || 'Others',
      seniority: r.seniority || 'Execution',
      isTarget: false,
    }))

  if (!additions.length) return list

  const updated = [...list, ...additions]
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ people: wrapPeople(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
  return additions
}
