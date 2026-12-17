import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Input, Modal, Spin, Typography, message } from 'antd'
import { deepResearchDiscoverySite, saveDiscoverySite } from './api/discoveryPortfolio.js'
import DiscoveryMap from './features/discovery/DiscoveryMap.jsx'
import { formatResearchQueuedMessage, getTeamPlanContext, hasFeature, refreshTeamPlanContext } from './plans/index.js'
import { capture } from './lib/analytics.js'
import { resolveAccountCompanyName } from './utils/domain.js'
import { confirmResearch } from './components/confirmResearch.js'
import './GeoDiscoveryPage.css'

/**
 * Discover: the map, with its search bar and the list on the left
 * (features/discovery/DiscoveryMap.jsx). This page checks the plan, and owns
 * Save and Research for the map's cards, with the company-website popup.
 */

const { Text } = Typography

function siteKey(site) {
  return (
    String(site.placeId || site.place_id || '').trim() ||
    `${String(site.name || '').toLowerCase().trim()}|${String(site.address || '').toLowerCase().trim()}`
  )
}

function GeoDiscoveryPage({ isActive = true }) {
  const [searchParams] = useSearchParams()
  const accountId = searchParams.get('account') || ''
  const openSiteId = searchParams.get('site') || ''
  const openAddress = searchParams.get('address') || ''
  const openName = searchParams.get('name') || ''
  const [entitled, setEntitled] = useState(null)
  const [domainModal, setDomainModal] = useState(null)
  const [domainDraft, setDomainDraft] = useState('')
  const [addingSiteKey, setAddingSiteKey] = useState('')

  useEffect(() => {
    if (!isActive) return undefined
    let cancelled = false
    getTeamPlanContext()
      .then((ctx) => {
        if (!cancelled) setEntitled(hasFeature(ctx.entitlements, 'discover_geo'))
      })
      .catch(() => {
        if (!cancelled) setEntitled(true)
      })
    return () => {
      cancelled = true
    }
  }, [isActive])

  /**
   * + (save) and Research, for map cards.
   * Resolves to the saved ids, or null. When the site has no website, the
   * domain popup opens and the promise resolves once it is answered.
   */
  const runSiteAction = useCallback(async (site, action, domainOverride = '') => {
    // Research uses a plan slot: say so first. (Not again after the domain popup.)
    if (action === 'research' && !domainOverride) {
      const plan = await getTeamPlanContext().catch(() => null)
      if (!(await confirmResearch(plan))) return null
    }
    // A new place with no website on Google: confirm the company first. The
    // popup shows the domain the check found, the company and the address.
    const isNew = !(site?.siteId && site?.accountId)
    if (isNew && !domainOverride && !String(site?.website || '').trim()) {
      setDomainDraft(String(site?.suggestedDomain || ''))
      return new Promise((resolve) => setDomainModal({ site, action, resolve, confirm: true }))
    }
    const key = siteKey(site)
    setAddingSiteKey(key)
    try {
      const result =
        action === 'research'
          ? await deepResearchDiscoverySite(site, { domainOverride })
          : await saveDiscoverySite(site, { domainOverride })
      const plan = await refreshTeamPlanContext().catch(() => null)
      if (action === 'research' && result.queued) {
        message.warning(formatResearchQueuedMessage(plan), 8)
      } else {
        message.success(
          action === 'research'
            ? result.done
              ? 'Added to Records. Research is ready to view.'
              : result.started
                ? 'Added to Records. Research has started.'
                : 'Added to Records. Research is requested.'
            : 'Added to Records. Request research from here or the Facilities page.',
          6,
        )
      }
      capture(action === 'research' ? 'discovery site deep research' : 'discovery site saved')
      return result
    } catch (err) {
      if (!domainOverride && /website|domain/i.test(String(err.message || ''))) {
        setDomainDraft('')
        return new Promise((resolve) => setDomainModal({ site, action, resolve }))
      }
      message.error(err.message || 'Could not save this site.')
      return null
    } finally {
      setAddingSiteKey((current) => (current === key ? '' : current))
    }
  }, [])

  const saveSite = useCallback((site) => runSiteAction(site, 'save'), [runSiteAction])
  const deepResearchSite = useCallback((site) => runSiteAction(site, 'research'), [runSiteAction])

  const closeDomainModal = (result = null) => {
    domainModal?.resolve?.(result)
    setDomainModal(null)
    setDomainDraft('')
  }

  const submitDomain = async () => {
    if (!domainModal) return
    const result = await runSiteAction(domainModal.site, domainModal.action, domainDraft.trim())
    if (result) closeDomainModal(result)
  }

  if (entitled === false) {
    return (
      <Alert
        type="info"
        showIcon
        title="Discover is not on your plan"
        description="Find warehouse sites near a location is not enabled for this team."
      />
    )
  }

  if (entitled === null) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
        <Spin />
      </div>
    )
  }

  return (
    <div className="geo-discovery-root geo-discovery-root--map">
      <div className="geo-discovery-map-layout">
        <DiscoveryMap
          isActive={isActive}
          accountId={accountId}
          openSiteId={openSiteId}
          openAddress={openAddress}
          openName={openName}
          onSave={saveSite}
          onDeepResearch={deepResearchSite}
        />
      </div>
      <Modal
        title={domainModal?.confirm ? 'Check the company before saving' : 'Company website'}
        open={!!domainModal}
        onCancel={() => closeDomainModal(null)}
        footer={null}
      >
        {domainModal?.confirm ? (
          <>
            <Text style={{ display: 'block', marginBottom: 12 }}>
              {domainModal.site?.suggestedDomain
                ? 'Google has no company website for this place, so our check found the company below. This site will be saved to your Facilities and its company to Accounts.'
                : 'Google has no company website for this place, and our check could not find it either. Enter the company’s website so we know which company runs this site.'}
            </Text>
            <div className="geo-discovery-confirm">
              <span>Company</span>
              <strong>{resolveAccountCompanyName({ name: domainModal.site?.name, domain: domainDraft.trim() }) || '—'}</strong>
              <span>Domain</span>
              {domainModal.site?.suggestedDomain ? (
                <strong>{domainDraft}</strong>
              ) : (
                <Input
                  placeholder="example.com"
                  value={domainDraft}
                  onChange={(e) => setDomainDraft(e.target.value)}
                  autoFocus
                />
              )}
              <span>Address</span>
              <strong>{domainModal.site?.address || '—'}</strong>
              <span>Google name</span>
              <span>{domainModal.site?.name || '—'}</span>
            </div>
          </>
        ) : (
          <>
            <Text style={{ display: 'block', marginBottom: 12 }}>
              We need a domain to add <strong>{domainModal?.site?.name}</strong> to your portfolio.
            </Text>
            <Input
              placeholder="example.com"
              value={domainDraft}
              onChange={(e) => setDomainDraft(e.target.value)}
              style={{ marginBottom: 16 }}
            />
          </>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
          <Button onClick={() => closeDomainModal(null)}>Cancel</Button>
          <Button
            type="primary"
            loading={!!domainModal && addingSiteKey === siteKey(domainModal.site)}
            disabled={!domainDraft.trim()}
            onClick={submitDomain}
          >
            {domainModal?.action === 'research' ? 'Save and research' : 'Save'}
          </Button>
        </div>
      </Modal>
    </div>
  )
}

export default GeoDiscoveryPage
