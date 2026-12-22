import { useEffect, useRef, useState } from 'react'
import { Input, Button, Typography, Space, Alert, Checkbox, message } from 'antd'
import GoogleAddressPicker from './GoogleAddressPicker.jsx'
import {
  addExistingSitesForCustomer,
  addFacilityForCustomer,
  listExistingSitesByDomain,
} from './api/facilities.js'
import { addAccounts } from './api/accounts.js'
import AddAccountProgress from './components/AddAccountProgress.jsx'
import { SITE_SEARCH_VERBS } from './components/siteSearchVerbs.js'
import { checkDomainReachable } from './services/accountSiteDiscovery.js'
import { checkUsPresence, notUsMessage } from './services/usPresence.js'
import {
  checkWarehousingCompany,
  clearWarehousingCompanyCache,
  isWarehousingUsable,
  warehousingLimitedTooltip,
} from './services/warehousingCompany.js'
import { checkSitesInBackground, findAccountSites } from './services/accountSiteJobs.jsx'
import { normalizeDomain, resolveAccountCompanyName } from './utils/domain.js'
import { capture } from './lib/analytics.js'
import { confirmResearch } from './components/confirmResearch.js'
import { isSeedSite } from './plans/seedPortfolio.js'
import {
  formatAddFacilitiesSuccess,
  formatAddFacilitySuccess,
  formatCapacityHint,
  getTeamPlanContext,
  refreshTeamPlanContext,
} from './plans/index.js'

const { Text } = Typography

const ACCOUNT_STEPS = [
  { key: 'domain', label: 'Verifying the domain' },
  { key: 'company', label: 'Verifying company' },
  { key: 'us', label: 'Checking for US facilities' },
  { key: 'sites', label: 'Discovering facilities', verbs: SITE_SEARCH_VERBS },
]

function companyStepNote(wh) {
  const reason = String(wh?.reason || '').trim()
  if (reason) return reason.slice(0, 80)
  if (wh?.warehousingCompany === 'yes') return 'Warehouse-related company'
  if (wh?.warehousingCompany === 'no') return 'Outside warehouse ICP'
  if (wh?.warehousingCompany === 'unknown') return 'Could not verify from public sources'
  return ''
}

/**
 * Shared add form for an account and a facility.
 * An account and a facility are both a domain only. Sites are found and shown on Discover.
 */
/** initialName / initialWebsite fill the form when it opens (Market Watch opens it for a company in the news). */
function AddAccountFacilityForm({
  open,
  mode = 'facility',
  showCapacity = true,
  onCompleted,
  initialName = '',
  initialWebsite = '',
}) {
  const [accountName, setAccountName] = useState('')
  const [website, setWebsite] = useState('')
  const [existingSites, setExistingSites] = useState([])
  const [sitesLoading, setSitesLoading] = useState(false)
  const [selectedSiteIds, setSelectedSiteIds] = useState([])
  const [addingOwnAddress, setAddingOwnAddress] = useState(false)
  const [resolved, setResolved] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [capacityHint, setCapacityHint] = useState(null)
  // Add account: the steps shown in place of the button while they run.
  const [steps, setSteps] = useState(null)
  const pickedDomainRef = useRef('')
  // False once the drawer is closed: a running add then finishes without opening the map.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reset = () => {
    setAccountName('')
    setWebsite('')
    setExistingSites([])
    setSitesLoading(false)
    setSelectedSiteIds([])
    setAddingOwnAddress(false)
    pickedDomainRef.current = ''
    setResolved(null)
    setSubmitting(false)
    setError(null)
    setSteps(null)
  }

  useEffect(() => {
    if (open) return undefined
    reset()
    return undefined
  }, [open])

  useEffect(() => {
    if (!open) return
    if (initialName) setAccountName(initialName)
    if (initialWebsite) setWebsite(initialWebsite)
  }, [open, initialName, initialWebsite])

  useEffect(() => {
    if (!open || !showCapacity) {
      setCapacityHint(null)
      return undefined
    }
    let cancelled = false
    getTeamPlanContext()
      .then((plan) => {
        if (!cancelled) setCapacityHint(formatCapacityHint(plan, 'facilities'))
      })
      .catch(() => {
        if (!cancelled) setCapacityHint(null)
      })
    return () => {
      cancelled = true
    }
  }, [open, showCapacity])

  useEffect(() => {
    if (!open || mode === 'account' || mode === 'facility') return undefined
    const domain = normalizeDomain(website)
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
      setExistingSites([])
      setSitesLoading(false)
      setSelectedSiteIds([])
      setAddingOwnAddress(false)
      setResolved(null)
      pickedDomainRef.current = ''
      return undefined
    }
    if (pickedDomainRef.current !== domain) {
      setSelectedSiteIds([])
      setExistingSites([])
      setAddingOwnAddress(false)
      setResolved(null)
      pickedDomainRef.current = domain
    }
    let cancelled = false
    setSitesLoading(true)
    const timer = setTimeout(() => {
      listExistingSitesByDomain(domain)
        .then((rows) => {
          if (cancelled) return
          setExistingSites(rows)
        })
        .catch((err) => {
          console.warn('[facilities] Failed to load existing sites', err)
          if (!cancelled) setExistingSites([])
        })
        .finally(() => {
          if (!cancelled) setSitesLoading(false)
        })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, website, mode])

  const accountOnly = mode === 'account' || mode === 'facility'
  const domainReady = /^[a-z0-9.-]+\.[a-z]{2,}$/.test(normalizeDomain(website))
  const showAddressInput =
    domainReady && !sitesLoading && (existingSites.length === 0 || addingOwnAddress)
  const selectedSites = existingSites.filter((site) => selectedSiteIds.includes(site.siteId))
  const allSitesSelected = existingSites.length > 0 && selectedSites.length === existingSites.length
  const newAddress = showAddressInput && resolved?.full_address ? resolved : null
  const addedCount = selectedSites.length + (newAddress ? 1 : 0)
  const canSubmit =
    domainReady &&
    !!resolveAccountCompanyName({ domain: website }) &&
    (accountOnly || addedCount > 0)

  const rememberAccountName = (site) => {
    if (!accountName.trim() && site?.accountName) setAccountName(site.accountName)
  }

  const toggleSite = (site, checked) => {
    setSelectedSiteIds((current) => (checked ? [...current, site.siteId] : current.filter((id) => id !== site.siteId)))
    if (checked) rememberAccountName(site)
  }

  const toggleAllSites = () => {
    if (allSitesSelected) {
      setSelectedSiteIds([])
      return
    }
    setSelectedSiteIds(existingSites.map((site) => site.siteId))
    rememberAccountName(existingSites[0])
  }

  const handleSubmit = async () => {
    if (!canSubmit || submitting) return
    if (accountOnly) {
      setSubmitting(true)
      setError(null)
      let current = ACCOUNT_STEPS.map((step) => ({ ...step, status: 'waiting' }))
      const mark = (key, patch) => {
        current = current.map((step) => (step.key === key ? { ...step, ...patch } : step))
        setSteps(current)
      }
      try {
        // The domain must lead somewhere before anything is saved.
        const domain = normalizeDomain(website)
        mark('domain', { status: 'running' })
        const reach = await checkDomainReachable(domain)
        if (!reach.ok) {
          setSteps(null)
          setError(`${domain} does not lead to a website. Check the domain and try again.`)
          setSubmitting(false)
          return
        }
        mark('domain', { status: 'done', note: domain })

        mark('company', { status: 'running' })
        const name = accountName.trim()
        const whPre = await checkWarehousingCompany(name, domain, { refresh: true })
        capture('account warehousing check', { result: whPre.warehousingCompany, searched: whPre.searched, phase: 'pre_add' })
        mark('company', { status: 'done', note: companyStepNote(whPre) })

        // The site search finds US facilities only: a company with none is not added.
        mark('us', { status: 'running' })
        const us = await checkUsPresence(name, domain)
        capture('account us check', { result: us.usSites, searched: us.searched })
        if (us.usSites === 'no') {
          setSteps(null)
          setError(notUsMessage(domain))
          setSubmitting(false)
          return
        }
        mark('us', { status: 'done', note: us.hqCountry && us.hqCountry !== 'United States' ? `Head office in ${us.hqCountry}` : '' })

        clearWarehousingCompanyCache(domain, null)
        const created = await addAccounts([{ name, domain: website.trim() }], {
          notify: false,
          startResearch: false,
        })
        const accountId = created[0]?.id
        if (!accountId) throw new Error('Failed to resolve account')
        const wh = {
          warehousingCompany: created[0]?.warehousingCompany || whPre.warehousingCompany || 'unknown',
          reason: created[0]?.warehousingCompanyReason || whPre.reason || '',
          searched: created[0]?.warehousingCompanySearched ?? whPre.searched,
        }
        const warehousingOk = isWarehousingUsable(wh.warehousingCompany)
        let found = null
        if (warehousingOk) {
          mark('sites', { status: 'running' })
          // Find the sites (skipped when the account got some within the day limit). The
          // warehouse checks run in the background after that.
          try {
            found = await findAccountSites(accountId)
          } catch (err) {
            message.warning(err.message || 'Could not finish the site search')
          }
          if (found?.siteCount) checkSitesInBackground(accountId)
        }
        mark('sites', { status: warehousingOk ? 'done' : 'skipped', note: warehousingOk ? '' : 'Outside warehouse ICP' })
        const searched = !!found?.searched

        const plan = await refreshTeamPlanContext()
        capture(mode === 'account' ? 'account added' : 'facility added', {
          source: 'manual',
          count: 1,
          site_search: searched ? 'ran' : 'skipped',
          warehousing_company: wh.warehousingCompany,
        })
        if (warehousingOk) {
          message.success('Account added.')
        } else {
          message.info(warehousingLimitedTooltip({ warehousingCompanyReason: wh.reason }))
        }
        // Closed while it ran: stay where the user is.
        await onCompleted?.(plan, {
          accountId,
          stayHere: !mountedRef.current || !warehousingOk,
          warehousingCompany: wh.warehousingCompany,
          warehousingCompanyReason: wh.reason,
        })
      } catch (err) {
        console.error('Failed to add account', err)
        setSteps(null)
        setError(err.message || 'Failed to add')
        setSubmitting(false)
      }
      return
    }
    // Adding a facility starts research, so say first how many plan slots it uses.
    // The default sites everyone has never use a slot, and nor does a site
    // this team already asked research for (it keeps its first request).
    let alreadyRequested = new Set()
    try {
      const { listTeamSavedSites } = await import('./api/discoveryPortfolio.js')
      const saved = await listTeamSavedSites()
      alreadyRequested = new Set([...saved].filter(([, link]) => link.requestedAt).map(([siteId]) => siteId))
    } catch {
      // Cannot tell: count every picked site.
    }
    const slotCount =
      selectedSites.filter((site) => !isSeedSite(site.siteId) && !alreadyRequested.has(site.siteId)).length +
      (newAddress ? 1 : 0)
    if (slotCount > 0) {
      const plan = await getTeamPlanContext().catch(() => null)
      if (!(await confirmResearch(plan, slotCount))) return
    }
    setSubmitting(true)
    setError(null)
    try {
      const domain = normalizeDomain(website)
      const reach = await checkDomainReachable(domain)
      if (!reach.ok) {
        setError(`${domain} does not lead to a website. Check the domain and try again.`)
        setSubmitting(false)
        return
      }
      const whPre = await checkWarehousingCompany(accountName.trim(), domain, { refresh: true })
      capture('account warehousing check', {
        result: whPre.warehousingCompany,
        searched: whPre.searched,
        phase: 'pre_add_facility',
      })
      let result = null
      // Every site this add touched, for the message (queued or started).
      const addedSiteIds = []
      if (selectedSites.length > 0) {
        result = await addExistingSitesForCustomer({
          accountName: accountName.trim(),
          domain: website.trim(),
          sites: selectedSites,
        })
        addedSiteIds.push(...(result?.siteIds || []))
      }
      if (newAddress) {
        result = await addFacilityForCustomer({
          accountName: accountName.trim(),
          domain: website.trim(),
          address: newAddress.full_address.trim(),
          placeId: newAddress.place_id || null,
          googleMapUrl: newAddress.google_map_url || null,
          addressParts: {
            street: newAddress.street,
            city: newAddress.city,
            state: newAddress.state,
            zip: newAddress.zip,
            country: newAddress.country,
          },
        })
        if (result?.facilityKey) addedSiteIds.push(result.facilityKey)
      }
      const plan = await refreshTeamPlanContext()
      const successMessage =
        addedCount > 1
          ? formatAddFacilitiesSuccess(plan, addedSiteIds)
          : formatAddFacilitySuccess(plan, {
              accountId: result?.accountId,
              siteId: result?.facilityKey,
              status: result?.status,
            })
      capture('facility added', {
        source: 'manual',
        count: addedCount,
      })
      message.success(successMessage, 8)
      if (!isWarehousingUsable(whPre.warehousingCompany)) {
        message.info(warehousingLimitedTooltip({ warehousingCompanyReason: whPre.reason }))
      }
      await onCompleted?.(plan, {
        ...result,
        warehousingCompany: whPre.warehousingCompany,
        warehousingCompanyReason: whPre.reason,
        stayHere: !isWarehousingUsable(whPre.warehousingCompany),
      })
    } catch (err) {
      console.error('Failed to add account facility', err)
      setError(err.message || 'Failed to add')
      setSubmitting(false)
    }
  }

  const submitLabel =
    mode === 'account' ? 'Add account' : addedCount > 1 ? 'Add facilities' : 'Add facility'

  return (
    <Space orientation="vertical" size={20} style={{ width: '100%' }}>
      <div>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Account domain
        </Text>
        <Input
          placeholder="e.g. www.target.com"
          value={website}
          disabled={Boolean(steps)}
          onChange={(e) => {
            setWebsite(e.target.value)
            if (error) setError(null)
          }}
        />
        {!accountOnly && sitesLoading && domainReady ? (
          <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            Checking existing sites…
          </Text>
        ) : null}
      </div>

      {!accountOnly && existingSites.length > 0 ? (
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 4,
            }}
          >
            <Text strong>Sites for this domain</Text>
            <Button type="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={toggleAllSites}>
              {allSitesSelected ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 12 }}>
            {selectedSites.length
              ? `${selectedSites.length} of ${existingSites.length} selected`
              : `${existingSites.length} saved ${existingSites.length === 1 ? 'site' : 'sites'}. Choose which to add.`}
          </Text>
          <div
            style={{
              border: '1px solid #E6E6EA',
              borderRadius: 8,
                maxHeight: 220,
              overflow: 'auto',
            }}
          >
            {existingSites.map((site, index) => {
              const checked = selectedSiteIds.includes(site.siteId)
              return (
                <div
                  key={site.siteId}
                  role="checkbox"
                  aria-checked={checked}
                  tabIndex={0}
                  onClick={() => toggleSite(site, !checked)}
                  onKeyDown={(event) => {
                    if (event.key === ' ' || event.key === 'Enter') {
                      event.preventDefault()
                      toggleSite(site, !checked)
                    }
                  }}
                  style={{
                    display: 'flex',
                    gap: 10,
                    alignItems: 'flex-start',
                    padding: '10px 12px',
                    cursor: 'pointer',
                    background: checked ? '#FFF6F1' : '#fff',
                    borderTop: index ? '1px solid #F0F0F2' : 'none',
                  }}
                >
                  <Checkbox checked={checked} tabIndex={-1} style={{ marginTop: 2, pointerEvents: 'none' }} />
                  <span style={{ lineHeight: 1.45 }}>{site.address}</span>
                </div>
              )
            })}
          </div>
          {addingOwnAddress ? null : (
            <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
              Didn&apos;t find your facility?{' '}
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto', fontSize: 12 }}
                onClick={() => setAddingOwnAddress(true)}
              >
                Click here to add yours
              </Button>
            </Text>
          )}
        </div>
      ) : null}

      <div>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Account name (optional)
        </Text>
        <Input
          placeholder="Derived from domain when left blank"
          value={accountName}
          disabled={Boolean(steps)}
          onChange={(e) => setAccountName(e.target.value)}
        />
      </div>

      {!accountOnly && showAddressInput ? (
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Facility Address
          </Text>
          {open ? <GoogleAddressPicker key={`${mode}-address`} onResolved={setResolved} /> : null}
          <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            Pick a suggestion (or drag the pin) so the address is saved cleanly.
          </Text>
        </div>
      ) : null}

      {capacityHint ? <Alert type="info" showIcon title={capacityHint} /> : null}
      {error ? <Alert type="error" showIcon title={error} /> : null}

      <div
        style={{
          position: 'sticky',
          bottom: 0,
          background: '#fff',
          paddingTop: 8,
          paddingBottom: 4,
        }}
      >
        {steps ? (
          <AddAccountProgress steps={steps} />
        ) : (
          <Button type="primary" onClick={handleSubmit} disabled={!canSubmit} loading={submitting}>
            {submitLabel}
          </Button>
        )}
      </div>
    </Space>
  )
}

export default AddAccountFacilityForm
