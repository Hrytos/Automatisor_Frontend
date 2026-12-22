/**
 * Company-level warehouse / DC / fulfillment check (backend web search).
 * Every account add runs the check on the server and persists yes|no|unknown.
 */
import { apiPost } from '../lib/apiClient.js'

const answers = new Map()

export function clearWarehousingCompanyCache(domain, accountId) {
  const dom = String(domain || '').toLowerCase()
  if (dom) answers.delete(dom)
  if (accountId) answers.delete(String(accountId))
}

/**
 * `{ warehousingCompany: 'yes' | 'no' | 'unknown', reason, searched }`.
 * Prefer relying on `addAccounts` response; this is for CSV resume and legacy calls.
 */
export async function checkWarehousingCompany(name, domain, { accountId, refresh = false } = {}) {
  const key = accountId || String(domain || '').toLowerCase()
  if (!key) return { warehousingCompany: 'unknown', reason: '', searched: false }
  if (!refresh && answers.has(key)) return answers.get(key)
  const job = apiPost('/account-checks/warehousing-company', { name, domain, accountId }).catch((err) => {
    console.warn('[accounts] warehousing company check', key, err)
    return { warehousingCompany: 'unknown', reason: '', searched: true }
  })
  answers.set(key, job)
  return job
}

/** @deprecated addAccounts now persists on the server; kept for one-off retries. */
export async function saveWarehousingCompany(accountId, { warehousingCompany, reason }) {
  if (!accountId || !warehousingCompany) return
  await apiPost('/account-checks/save-warehousing-company', {
    accountId,
    warehousingCompany,
    reason: reason || '',
  })
}

export const NOT_WAREHOUSING_LINE =
  'Automatisor is for companies that run warehouses, distribution, fulfillment, or similar operations.'

/** Site discovery, research, and campaigns only when the company is confirmed warehouse-related. */
export function isWarehousingUsable(warehousingCompany) {
  return warehousingCompany === 'yes'
}

export function isWarehousingUsableRow(row) {
  return isWarehousingUsable(row?.warehousingCompany)
}

export function warehousingLimitedLabel(row) {
  const status = row?.warehousingCompany
  if (status === 'no') return 'Outside warehouse ICP'
  if (status === 'unknown') return 'Unverified'
  if (!status) return 'Check pending'
  return 'Outside warehouse ICP'
}

export function warehousingLimitedTooltip(row) {
  const status = row?.warehousingCompany
  const reason = String(row?.warehousingCompanyReason || row?.reason || '').trim()
  if (reason) return reason
  if (status === 'no') {
    return 'This company does not appear to operate warehouse or distribution facilities. You can keep it in your portfolio for reference.'
  }
  if (status === 'unknown') {
    return 'Could not confirm warehouse operations from public sources. This account is view-only until re-checked.'
  }
  if (!status) {
    return 'Warehouse classification has not been saved for this account yet.'
  }
  return NOT_WAREHOUSING_LINE
}

export function notWarehousingMessage(domain) {
  return `${domain} does not appear to operate warehouse or distribution facilities. ${NOT_WAREHOUSING_LINE}`
}
