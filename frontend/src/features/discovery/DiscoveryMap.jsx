/**
 * The Discover map.
 *
 * - US only: the map starts on the lower 48 and cannot be panned to other continents.
 * - Our sites (`account_sites` with a Maps link and coordinates) show as
 *   orange count bubbles per state, then per city, then as pins when zoomed in.
 * - Clicking one of our pins opens its card. If it was never checked, the
 *   warehouse check runs now and the result is saved on the site. A check that
 *   already ran in the background (after Add account) is shown at once.
 * - Picking a business from the search box opens its card the same way.
 * - Enter in the search box (or its "Find warehouses near …" row) runs a
 *   discovery search instead; its results are numbered pins and fill the list.
 * - The list on the left shows those results, or with no search, our sites in view.
 * - Clicking any other business on the map runs the same check. Obvious
 *   non-warehouses (a café, a school, a city label) are answered instantly.
 * - Sites found by a discovery search are drawn as numbered pins on top.
 *
 * The card has two actions: + saves the site to Facilities and its company to
 * Accounts; Research saves it and requests facility research.
 * Opened from Market Watch ("Add facility"), the card saves itself once its check allows saving, as + would.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AutoComplete, Button, Input, Segmented, Spin, Tag, Tooltip, message } from 'antd'
import {
  CheckOutlined,
  CloseOutlined,
  EnvironmentOutlined,
  FileSearchOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  MessageOutlined,
} from '@ant-design/icons'
import DiscoveryChatPanel from './DiscoveryChatPanel.jsx'
import { findZipSites } from '../../services/discovery/nearby.js'
import { knownSiteTest, zipOfAddress } from '../../services/discovery/askSites.js'
import { useDiscoverySearch } from './useDiscoverySearch.js'
import { loadGoogleMaps } from '../../lib/googleMaps.js'
import { autocompletePlaces, getPlaceDetails, haversineMiles, placePhotoUrl } from '../../services/discovery/places.js'
import { checkPlace } from '../../services/discovery/checkPlace.js'
import {
  finishedSiteCheck,
  needsSiteCheck,
  queueSiteCheck,
  runSiteCheck,
} from '../../services/discovery/siteCheckQueue.js'
import {
  addDiscoveredSite,
  loadDiscoveryMapSites,
  readableReason,
  saveSiteCheck,
  withoutSourceLinks,
} from '../../api/discoveryMapSites.js'
import { getCompanyDiscovery, prepareAccountMapSites } from '../../api/companyDiscovery.js'
import { PATH } from '../../appRoutes.js'
import { apiPost } from '../../lib/apiClient.js'
import { listTeamSavedSites } from '../../api/discoveryPortfolio.js'
import { recordDiscoveryClick } from '../../api/discoveryClicks.js'
import {
  getResourceCapacity,
  getTeamPlanContext,
  isFacilityPlanQueued,
  processingGateFromPlanContext,
  refreshTeamPlanContext,
} from '../../plans/index.js'
import { subscribePortfolioChanged } from '../../lib/portfolioEvents.js'
import { RESEARCH_STATE, siteResearchState } from '../../lib/researchState.js'
import {
  CITY_ZOOM,
  MAX_MERGE_ZOOM,
  PIN_ZOOM,
  UNKNOWN_STATE_KEY,
  bubbleRadius,
  groupSites,
  layerForZoom,
  mergeOverlappingPins,
  shadeScale,
} from './siteGroups.js'
import ProcessingTimeline from '../../components/ProcessingTimeline.jsx'
import AskButton from '../../AskButton.jsx'
import AskAutomatisorPanel from '../../AskAutomatisorPanel.jsx'
import {
  CHAT_TOPIC,
  MICRO_RESEARCH_STATE,
  RESEARCH_LEVEL,
  isMicroNoAnswer,
} from '../../services/askAutomatisorChat.js'
import { facilityAddressToScope } from '../../utils/contextSerialize.js'
import { capture } from '../../lib/analytics.js'
import { facilityPath } from '../../appRoutes.js'
import { parseFormattedUsAddress } from '../../utils/placeAddress.js'
import { brandNavy } from '../../tagStyles.js'
import './DiscoveryMap.css'

const US_CENTER = { lat: 39.5, lng: -98.35 }
const LOWER_48 = { north: 49.5, south: 24.3, west: -125, east: -66.9 }
/**
 * Where the map centre may go: the US incl. Alaska and Hawaii. This is not a
 * hard map restriction: Google locks sideways dragging whenever the screen is
 * wider than the restricted area, which it is at the starting zoom. Instead
 * the map drags freely and moves back if the centre leaves this box.
 */
const US_CENTER_BOX = { north: 66, south: 18, west: -165, east: -64 }

const ORANGE = '#f97316'
const ORANGE_DARK = '#c2410c'
/** Border of our pins (brand navy), so they stand apart from Google's orange restaurant icons. */
const NAVY = brandNavy
/** A map pin, 24 units tall with its tip at (12, 24). */
const PIN_PATH = 'M12 0C7.03 0 3 4.03 3 9c0 6.75 9 15 9 15s9-8.25 9-15c0-4.97-4.03-9-9-9z'

const FACILITY_TYPE_LABELS = {
  distribution_center: 'Distribution',
  fulfillment_center: 'Fulfillment',
  cold_storage: 'Cold storage',
  cross_dock: 'Cross-dock',
  third_party_logistics: '3PL',
  warehouse: 'Warehouse',
}
const FACILITY_TYPE_ORDER = Object.keys(FACILITY_TYPE_LABELS)

/** "Find more warehouses": at most this many new warehouses in the ZIP at the map centre. */
const FIND_MORE_LIMIT = 10
/** Zoomed in this far, the chat assumes the city at the map centre ("Parkway Street" is the one there). */
const VIEW_PLACE_ZOOM = 10
/** The chat gets at most this many sites in view as context. */
const MAX_VIEW_CONTEXT = 150

/** Option values in the search box that are not Google place ids. */
const DISCOVER_OPTION = '__discover__'
const RECENT_PREFIX = '__recent__:'

const GEOGRAPHIC_TYPES = new Set([
  'locality', 'political', 'administrative_area_level_1', 'administrative_area_level_2',
  'country', 'postal_code', 'neighborhood', 'sublocality', 'route', 'colloquial_area',
])

/** Sites at one spot (the same building, about 30 m): zooming never separates them. */
function atSameSpot(group) {
  const { north, south, east, west } = group.bounds
  return north - south < 0.0003 && east - west < 0.0003
}

function newSessionToken() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`
}

/** A stored check from the last 90 days that found no warehouse, as a card result, or null. */
function storedNoWarehouse(site) {
  if (site.hasEvidence || needsSiteCheck(site) || !site.lastCheck?.status) return null
  const sources = Array.isArray(site.lastCheck.sources) ? site.lastCheck.sources : []
  return { status: site.lastCheck.status, reason: readableReason(site.lastCheck.reason), facilityTypes: [], sources }
}

function pinIcon(google, { scale = 1, color = ORANGE } = {}) {
  return {
    path: PIN_PATH,
    fillColor: color,
    fillOpacity: 1,
    strokeColor: NAVY,
    strokeWeight: 2,
    scale,
    anchor: new google.maps.Point(12, 24),
    labelOrigin: new google.maps.Point(12, 9),
  }
}

/**
 * What the card shows about research on one of our sites, for this team.
 * The same rule as Facilities (lib/researchState.js): only this team's own
 * request counts. Research, Queued, ETA countdown or View.
 */
function siteResearch(site) {
  const state = siteResearchState({
    inTeam: Boolean(site.savedAt),
    requestedAt: site.requestedAt,
    planQueued: Boolean(site.planQueued),
    status: site.researchStatus,
  })
  if (state === RESEARCH_STATE.RUNNING) {
    return { status: 'running', startedAt: site.startedAt || site.requestedAt || site.savedAt }
  }
  return state === RESEARCH_STATE.REQUEST ? {} : { status: state }
}

/**
 * The team's plan slots, to tell queued sites apart. Null when it cannot load.
 * `fresh` skips the short plan cache (after a change).
 */
async function loadPlanGate({ fresh = false } = {}) {
  try {
    const { fetchTeamOnboardingComplete } = await import('../../lib/teamOnboarding.js')
    const [plan, onboardingComplete] = await Promise.all([
      fresh ? refreshTeamPlanContext() : getTeamPlanContext(),
      fetchTeamOnboardingComplete().catch(() => true),
    ])
    return processingGateFromPlanContext(plan, { onboardingComplete: Boolean(onboardingComplete) })
  } catch {
    return null
  }
}

/**
 * What the Ask chat needs for a card, or null when the card gets no Ask button.
 * Only a site that passed the warehouse check gets one (passing places are
 * saved to our sites by the check, so they have ids). The chat is the same one
 * as the facility report page (topic + account + site), with the same facility
 * prompt. Research level: full (the report) only when this team's research is
 * done ('View'); otherwise micro (the warehouse check alone).
 */
function askTargetFor(card) {
  if (!card || card.kind !== 'site' || card.checking) return null
  const check = card.check
  const site = card.site || {}
  if (check?.status !== 'warehouse' || !site.siteId || !site.accountId) return null
  const address = card.address || site.address || ''
  const researched = card.research?.status === 'done'
  return {
    siteId: site.siteId,
    accountId: site.accountId,
    address,
    // full = the team's report; micro = the warehouse check only.
    level: researched ? RESEARCH_LEVEL.FULL : RESEARCH_LEVEL.MICRO,
    evidence: {
      company: card.name || site.name || '',
      address,
      tags: check.facilityTypes || [],
      text: check.reason || '',
    },
  }
}

/**
 * True when a new research request would start now (a plan slot is free),
 * the same count as the slot pop-up. Null when the plan cannot load.
 */
async function loadSlotFree({ fresh = false } = {}) {
  try {
    const plan = await (fresh ? refreshTeamPlanContext() : getTeamPlanContext())
    const cap = getResourceCapacity(plan, 'facilities')
    return !cap || cap.limit - cap.processed > 0
  } catch {
    return null
  }
}

/** What the micro chat says when it cannot answer: Research, upgrade, or wait. */
function microResearchState(research = {}, slotFree) {
  if (research.status === 'running') return MICRO_RESEARCH_STATE.RUNNING
  if (research.status === 'queued') return MICRO_RESEARCH_STATE.QUEUED
  if (slotFree === false) return MICRO_RESEARCH_STATE.NO_SLOT
  return MICRO_RESEARCH_STATE.SLOT_FREE
}

/** Put this team's saved / requested / queued state on a site object. */
function applyTeamState(site, saved, gate) {
  const link = saved.get(site.siteId)
  site.savedAt = link?.savedAt || ''
  // null = this team saved it but never asked for research.
  site.requestedAt = link ? link.requestedAt : undefined
  // When research really started (later than the request when it was queued).
  site.startedAt = link?.startedAt || null
  // Requested, but over the plan's research limit: it waits in the queue.
  site.planQueued = Boolean(link && gate && isFacilityPlanQueued(site.accountId, site.siteId, gate))
}

/** Clicks for later analysis (discovery_click). Fire and forget. */
function recordSiteClick(site) {
  recordDiscoveryClick({
    address: site.address,
    parts: { city: site.city, state: site.state },
    lat: site.lat,
    lng: site.lng,
    placeId: site.placeId,
    name: site.name,
  })
}

function recordPlaceClick(place, placeId) {
  if (!place) return
  recordDiscoveryClick({
    address: place.address,
    lat: place.lat,
    lng: place.lng,
    placeId: place.placeId || placeId,
    name: place.name,
  })
}

function resultKey(site) {
  return (
    String(site.placeId || site.place_id || '').trim() ||
    `${String(site.name || '').toLowerCase().trim()}|${String(site.address || '').toLowerCase().trim()}`
  )
}

function CheckDetails({ card, onRetry }) {
  if (card.checking) {
    return (
      <div className="discovery-map-card-checking">
        <Spin size="small" />
        <span>Researching this facility from public pages… this can take up to a minute.</span>
      </div>
    )
  }
  const check = card.check
  if (!check) return null

  const types = FACILITY_TYPE_ORDER.filter((t) => (check.facilityTypes || []).includes(t))

  return (
    <div className="discovery-map-card-status">
      {check.status === 'not_warehouse' ? <div className="discovery-map-card-verdict">Not a warehouse</div> : null}
      {check.status === 'unconfirmed' ? <div className="discovery-map-card-verdict">Couldn't confirm</div> : null}
      {types.length ? (
        <div className="discovery-map-card-types">
          {types.map((t) => (
            <span key={t} className="geo-discovery-type">
              {FACILITY_TYPE_LABELS[t]}
            </span>
          ))}
        </div>
      ) : null}
      {cardReason(check.reason) ? <p className="discovery-map-card-reason">{cardReason(check.reason)}</p> : null}
      {check.failed ? (
        <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  )
}

/** The card's description without links or source names in brackets, ending on a whole word. */
const cardReason = (reason) => readableReason(withoutSourceLinks(reason))

/** The card's photo. Takes no space until it has loaded; stays hidden if it fails. */
function CardPhoto({ src }) {
  const [loaded, setLoaded] = useState(false)
  return (
    <img
      className="discovery-map-card-photo"
      src={src}
      alt=""
      style={loaded ? undefined : { display: 'none' }}
      onLoad={() => setLoaded(true)}
    />
  )
}

function CardActions({ card, busy, onSave, onResearch, onView }) {
  const research = card.research || {}
  // A Google place with no website: wait for the check, which finds the company's website.
  // One of our sites: wait for its check, which can say it is not a warehouse.
  const waitForCheck =
    (card.kind === 'place' && card.checking && !card.place?.website) || (card.kind === 'site' && card.checking)
  // The check says this is not a warehouse (or could not confirm one), even if
  // the site is in our database: nothing to save or research.
  const notWarehouse = Boolean(card.check && !card.check.failed && card.check.status !== 'warehouse')
  const blocked = Boolean(busy) || waitForCheck || notWarehouse
  const blockedTip = notWarehouse ? 'Only warehouses can be added or researched' : 'Wait for the check to finish'
  return (
    <div className="discovery-map-card-actions">
      <Tooltip
        title={
          card.saved
            ? 'Added to Records'
            : notWarehouse || waitForCheck
              ? blockedTip
              : 'Add to Records'
        }
      >
        <Button
          shape="circle"
          size="large"
          aria-label={card.saved ? 'Added to Records' : 'Add to Records'}
          icon={card.saved ? <CheckOutlined style={{ color: ORANGE }} /> : <PlusOutlined />}
          loading={busy === 'save'}
          disabled={blocked && busy !== 'save'}
          onClick={card.saved ? undefined : onSave}
        />
      </Tooltip>
      {research.status === 'running' ? (
        <ProcessingTimeline startedAt={research.startedAt} eta tooltip="Your facility is processing" />
      ) : research.status === 'done' ? (
        <Button type="primary" icon={<FileSearchOutlined />} onClick={onView}>
          View
        </Button>
      ) : research.status === 'queued' ? (
        <Tooltip title="Your plan's research limit is reached. Upgrade your plan to research more.">
          <Tag color="orange">Queued · upgrade plan</Tag>
        </Tooltip>
      ) : (
        <Tooltip title={notWarehouse || waitForCheck ? blockedTip : ''}>
          <Button
            icon={<FileSearchOutlined />}
            loading={busy === 'research'}
            disabled={blocked && busy !== 'research'}
            onClick={onResearch}
          >
            Research
          </Button>
        </Tooltip>
      )}
    </div>
  )
}

export default function DiscoveryMap({
  isActive = true,
  accountId = '',
  // Open this site on load (Market Watch "Add facility": /discover?site=…&address=…&name=…): its card, as
  // when its pin is clicked. The address (and the name) is the fallback when the site is not on the map.
  openSiteId = '',
  openAddress = '',
  openName = '',
  onSave,
  onDeepResearch,
}) {
  const navigate = useNavigate()
  const nodeRef = useRef(null)
  const mapRef = useRef(null)
  const googleRef = useRef(null)
  const sitesByPlaceIdRef = useRef(new Map())
  const resultMarkersRef = useRef([])
  const placeCacheRef = useRef(new Map())
  // Checks still running, by site id or place id. Closing the card does not
  // stop a check; its result is still kept, and reopening waits for it.
  const pendingChecksRef = useRef(new Map())
  const requestRef = useRef(0)
  const tokenRef = useRef(newSessionToken())
  const suggestTimerRef = useRef(null)

  const [ready, setReady] = useState(false)
  const [mapError, setMapError] = useState('')
  const [sitesState, setSitesState] = useState({ loading: true, error: '' })
  const [siteCount, setSiteCount] = useState(null)
  // 'all' = every site we have in the US; 'mine' = the team's Facilities.
  const [filter, setFilter] = useState('all')
  const filterRef = useRef('all')
  const accountIdRef = useRef(accountId || '')
  accountIdRef.current = accountId || ''
  const accountPollRef = useRef(0)
  const fittedCountRef = useRef(-1)
  const [accountNotice, setAccountNotice] = useState(null)
  const [accountName, setAccountName] = useState('')
  const onSiteAddedRef = useRef(null)
  const [card, setCard] = useState(null)
  const [busy, setBusy] = useState('')
  // The site the Ask chat is open for (kept while the card changes or closes).
  const [askTarget, setAskTarget] = useState(null)
  const [search, setSearch] = useState('')
  const [suggestions, setSuggestions] = useState([])
  // Discovery search (Enter in the search box) and the list on the left.
  // The chat knows our sites and the ones in view (read when a question is sent).
  const discovery = useDiscoverySearch({
    isActive,
    getContext: async () => ({ sites: sitesRef.current, viewSites: sitesInViewNow(), viewPlace: await viewPlaceNow() }),
  })
  // The chat panel on the left: closed until the chat button or a search opens it.
  const [chatOpen, setChatOpen] = useState(false)
  const chatOpenRef = useRef(false)
  chatOpenRef.current = chatOpen
  // "Find more warehouses": { status: 'running'|'done'|'error', zip, found, error }.
  const [findMore, setFindMore] = useState(null)
  // Sites "Find more" just added: their pins drop in.
  const freshSiteIdsRef = useRef(new Set())
  // Warehouses "Find more" found that could not be saved (no company website): pins of their own.
  const [foundPins, setFoundPins] = useState([])
  const foundMarkersRef = useRef([])

  // A facility picked in the chat: only its pin is on the map until the card closes.
  // { key: result key, siteId: our site id or '' }.
  const [focus, setFocus] = useState(null)
  const focusRef = useRef(null)
  focusRef.current = focus

  const closeCard = useCallback(() => {
    requestRef.current += 1
    setCard(null)
    setFocus(null)
  }, [])

  // The site a link opened (?site=…&address=…&name=…). Cleared when the user moves on, so the
  // same link opens the card again next time.
  const openedAddressRef = useRef('')
  /** Close the card and take the opened site out of the address bar (the account filter stays). */
  const dropOpenedSite = useCallback(() => {
    closeCard()
    openedAddressRef.current = ''
    const params = new URLSearchParams(window.location.search)
    const keys = ['site', 'address', 'name']
    if (!keys.some((key) => params.has(key))) return
    keys.forEach((key) => params.delete(key))
    const query = params.toString()
    navigate(`${PATH.discover}${query ? `?${query}` : ''}`, { replace: true })
  }, [closeCard, navigate])

  // Leaving Discover (Accounts, Facilities, …) closes the card: it is not open when the user comes back.
  // The address bar already shows the other page, so only the card and the remembered link are cleared.
  useEffect(() => {
    if (isActive) return
    closeCard()
    openedAddressRef.current = ''
  }, [isActive, closeCard])

  /** Change the open card only if it is still the one the user is looking at. */
  const patchCard = useCallback((key, patch) => {
    setCard((c) => (c && c.key === key ? { ...c, ...patch } : c))
  }, [])

  // ---- Map setup -------------------------------------------------------------

  useEffect(() => {
    if (!isActive || mapRef.current || !nodeRef.current) return undefined
    let cancelled = false
    ;(async () => {
      try {
        const google = await loadGoogleMaps()
        const { Map: MapCtor } = await google.maps.importLibrary('maps')
        if (cancelled || !nodeRef.current) return
        googleRef.current = google
        const map = new MapCtor(nodeRef.current, {
          center: US_CENTER,
          zoom: 4,
          minZoom: 3,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          clickableIcons: true,
          gestureHandling: 'greedy',
          zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_BOTTOM },
          // Bottom right with zoom: the list covers the left side.
          cameraControlOptions: { position: google.maps.ControlPosition.RIGHT_BOTTOM },
        })
        map.fitBounds(LOWER_48, 0)
        map.addListener('idle', () => {
          const c = map.getCenter()
          if (!c) return
          const lat = Math.min(US_CENTER_BOX.north, Math.max(US_CENTER_BOX.south, c.lat()))
          const lng = Math.min(US_CENTER_BOX.east, Math.max(US_CENTER_BOX.west, c.lng()))
          if (lat !== c.lat() || lng !== c.lng()) map.panTo({ lat, lng })
        })
        mapRef.current = map
        setReady(true)
      } catch (err) {
        if (!cancelled) setMapError(err.message || 'Could not load Google Maps.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isActive])

  // Hidden tabs measure 0×0; redraw when the page becomes visible again.
  useEffect(() => {
    if (!isActive || !ready) return
    googleRef.current?.maps.event.trigger(mapRef.current, 'resize')
  }, [isActive, ready])

  // ---- Card: our sites -------------------------------------------------------

  const openSite = useCallback(
    async (site, { force = false } = {}) => {
      const req = ++requestRef.current
      const key = site.siteId
      // A check that finished in the background (Add account) is used as it is, and so is
      // a recent stored check that found no warehouse (its reason is shown).
      if (!force && !site.check) site.check = finishedSiteCheck(key) || storedNoWarehouse(site)
      const needsCheck = force || !site.check
      setCard({
        kind: 'site',
        key,
        site,
        name: site.name,
        address: site.address,
        photoUrl: '',
        check: needsCheck ? null : site.check,
        checking: needsCheck,
        saved: Boolean(site.savedAt),
        research: siteResearch(site),
      })
      mapRef.current?.panTo({ lat: site.lat, lng: site.lng })
      capture('discovery map site opened', { checked: !needsCheck })

      let place = null
      if (site.placeId) {
        try {
          place = await getPlaceDetails(site.placeId)
        } catch {
          place = null
        }
      }
      if (req !== requestRef.current) return
      if (place?.photoName) patchCard(key, { photoUrl: placePhotoUrl(place.photoName) })
      if (!needsCheck) return

      // The check and its save run to the end even if the card is closed. A check
      // already running in the background for this site is joined, not repeated.
      const result = await runSiteCheck(site, { place, force })
      if (req !== requestRef.current) return
      patchCard(key, { checking: false, check: result })
    },
    [patchCard],
  )

  // ---- Card: any other business ---------------------------------------------

  const openPlace = useCallback(
    async (placeId, { force = false, fromClick = false } = {}) => {
      const ours = sitesByPlaceIdRef.current.get(placeId)
      if (ours) {
        if (fromClick) recordSiteClick(ours)
        openSite(ours, { force })
        return
      }

      const req = ++requestRef.current
      const cached = !force ? placeCacheRef.current.get(placeId) : null
      if (cached) {
        if (fromClick) recordPlaceClick(cached.place, placeId)
        setCard(cached)
        return
      }

      setCard({ kind: 'place', key: placeId, placeId, name: '', address: '', photoUrl: '', loading: true, checking: true })
      let place
      try {
        place = await getPlaceDetails(placeId)
      } catch (err) {
        if (req !== requestRef.current) return
        setCard({
          kind: 'place',
          key: placeId,
          placeId,
          name: 'This place',
          address: '',
          checking: false,
          check: { status: 'unknown', failed: true, reason: err.message || 'Could not load this place.' },
        })
        return
      }
      if (fromClick) recordPlaceClick(place, placeId)
      if (req !== requestRef.current) return

      const base = {
        kind: 'place',
        key: placeId,
        placeId,
        name: place.name,
        address: place.address,
        photoUrl: placePhotoUrl(place.photoName),
        place,
        loading: false,
        saved: false,
        research: {},
      }
      setCard({ ...base, checking: true })
      capture('discovery map place checked')

      // The check, and adding a passing place to our sites, run to the end
      // even if the card is closed. Reopening waits for the same run.
      let pending = pendingChecksRef.current.get(placeId)
      if (!pending) {
        pending = (async () => {
          let result
          try {
            result = await checkPlace(placeId, { place })
          } catch (err) {
            result = { status: 'unknown', failed: true, reason: err.message || 'The check did not finish.' }
          }
          if (!result.failed) placeCacheRef.current.set(placeId, { ...base, checking: false, check: result })
          // Saved while the check was running: store the result on that site now.
          const savedSite = sitesByPlaceIdRef.current.get(placeId)
          if (savedSite && !result.failed) {
            placeCacheRef.current.delete(placeId)
            if (result.status === 'warehouse') savedSite.check = result
            saveSiteCheck(savedSite.siteId, result).catch((err) => console.warn('[discovery] could not save check', err))
            return { result, added: Promise.resolve(null) }
          }
          // Passed the check: add it to accounts + account_sites, and to the map.
          const added =
            result.status === 'warehouse'
              ? addDiscoveredSite(place, result)
                  .catch((err) => {
                    console.warn('[discovery] could not add the site', err)
                    return null
                  })
                  .then((site) => {
                    if (site) {
                      placeCacheRef.current.delete(placeId)
                      onSiteAddedRef.current?.(site)
                    }
                    return site
                  })
              : Promise.resolve(null)
          return { result, added }
        })().finally(() => pendingChecksRef.current.delete(placeId))
        pendingChecksRef.current.set(placeId, pending)
      }
      const { result, added } = await pending
      if (req !== requestRef.current) return
      setCard({ ...base, checking: false, check: result })
      const site = await added
      if (!site || req !== requestRef.current) return
      setCard((c) =>
        c && c.key === placeId
          ? { ...c, kind: 'site', key: site.siteId, site, saved: false, research: {} }
          : c,
      )
    },
    [openSite],
  )

  // Clicks on Google's own business icons and on empty map.
  useEffect(() => {
    if (!ready) return undefined
    const listener = mapRef.current.addListener('click', (event) => {
      if (event.placeId) {
        event.stop()
        openPlace(event.placeId, { fromClick: true })
        return
      }
      closeCard()
    })
    return () => listener.remove()
  }, [ready, openPlace, closeCard])

  // ---- Our sites layer -------------------------------------------------------
  // Zoomed out: a count bubble per state. Mid zoom: per city. Zoomed in: pins.
  // Only what is on screen is drawn, and markers are reused, so moving the
  // map stays fast with thousands of sites.

  const groupsRef = useRef(null)
  const sitesLoadedRef = useRef(false)
  const sitesRef = useRef([])
  // The sites the filter lets through; groupsRef is built from these.
  const visibleSitesRef = useRef([])
  const poolRef = useRef(new Map())
  const shownRef = useRef(new Map())

  const markerFor = useCallback(
    (key, build) => {
      let marker = poolRef.current.get(key)
      if (!marker) {
        marker = build()
        poolRef.current.set(key, marker)
      }
      return marker
    },
    [],
  )

  const zoomInto = useCallback((group, minZoom) => {
    const map = mapRef.current
    const google = googleRef.current
    map.fitBounds(group.bounds, 48)
    google.maps.event.addListenerOnce(map, 'idle', () => {
      const zoom = map.getZoom()
      if (zoom < minZoom) map.setZoom(minZoom)
      else if (zoom > 15) map.setZoom(15)
    })
  }, [])

  /** Zoom into sites whose pins overlap, at least two levels, so they come apart. */
  const separate = useCallback((group) => {
    const map = mapRef.current
    const google = googleRef.current
    const before = map.getZoom()
    const { north, south, east, west } = group.bounds
    map.fitBounds(new google.maps.LatLngBounds({ lat: south, lng: west }, { lat: north, lng: east }), 64)
    google.maps.event.addListenerOnce(map, 'idle', () => {
      const zoom = map.getZoom()
      const wanted = Math.min(Math.max(zoom, before + 2), MAX_MERGE_ZOOM)
      if (wanted !== zoom) map.setZoom(wanted)
    })
  }, [])

  /** A list card for sites at the same spot: pick one to open it. */
  const openStack = useCallback((group) => {
    requestRef.current += 1
    const map = mapRef.current
    map?.panTo({ lat: group.lat, lng: group.lng })
    if (map && map.getZoom() < 17) map.setZoom(17)
    setCard({
      kind: 'stack',
      key: group.key,
      name: `${group.count} facilities at this address`,
      address: group.sites[0]?.address || '',
      sites: group.sites,
    })
  }, [])

  const drawSites = useCallback(() => {
    const map = mapRef.current
    const google = googleRef.current
    // Every redraw applies the account filter. An idle event must not put
    // other facilities back on the map.
    regroup()
    const groups = groupsRef.current
    if (!map || !google || !groups) return
    const bounds = map.getBounds()
    if (!bounds) {
      // The map is hidden or not measured yet. Drop the previous facilities
      // so an account filter cannot keep showing them.
      if (accountIdRef.current) {
        for (const marker of shownRef.current.values()) marker.setMap(null)
        shownRef.current = new Map()
      }
      return
    }

    // Draw a little past the edges so short pans do not show empty borders.
    const ne = bounds.getNorthEast()
    const sw = bounds.getSouthWest()
    const padLat = (ne.lat() - sw.lat()) * 0.25
    const padLng = (ne.lng() - sw.lng()) * 0.25
    const onScreen = (lat, lng) =>
      lat <= ne.lat() + padLat && lat >= sw.lat() - padLat && lng <= ne.lng() + padLng && lng >= sw.lng() - padLng

    const pinMarker = (site) =>
      markerFor(`p:${site.siteId}`, () => {
        const fresh = freshSiteIdsRef.current.has(site.siteId)
        const marker = new google.maps.Marker({
          position: { lat: site.lat, lng: site.lng },
          title: site.name,
          icon: pinIcon(google),
          optimized: true,
          // Just found by "Find more warehouses": it drops in.
          ...(fresh ? { animation: google.maps.Animation.DROP } : {}),
        })
        marker.addListener('click', () => {
          recordSiteClick(site)
          openSite(site)
        })
        return marker
      })

    const bubbleMarker = (group, minZoom, shadeOf) =>
      markerFor(`${group.key}|${group.count}|${shadeOf(group.count).fill}`, () => {
        const shade = shadeOf(group.count)
        const marker = new google.maps.Marker({
          position: { lat: group.lat, lng: group.lng },
          title: `${group.label}: ${group.count} sites`,
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: bubbleRadius(group.count),
            fillColor: shade.fill,
            fillOpacity: 0.85,
            strokeColor: '#ffffff',
            strokeWeight: 1.5,
          },
          label: { text: String(group.count), color: shade.text, fontSize: '11px', fontWeight: '700' },
          zIndex: group.count,
          optimized: true,
        })
        marker.addListener('click', () => zoomInto(group, minZoom))
        return marker
      })

    // A few sites so close their pins would overlap. Click zooms in until they separate.
    const overlapMarker = (group) =>
      markerFor(`${group.key}|${group.count}`, () => {
        const marker = new google.maps.Marker({
          position: { lat: group.lat, lng: group.lng },
          title: `${group.count} sites here: ${group.label}`,
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 11,
            fillColor: ORANGE,
            fillOpacity: 1,
            strokeColor: NAVY,
            strokeWeight: 2.5,
          },
          label: { text: String(group.count), color: '#ffffff', fontSize: '12px', fontWeight: '700' },
          zIndex: 1000 + group.count,
          optimized: true,
        })
        marker.addListener('click', () => (atSameSpot(group) ? openStack(group) : separate(group)))
        return marker
      })

    // For the counter: sites inside the visible area (no padding).
    const inViewSites = visibleSitesRef.current.filter((site) => bounds.contains({ lat: site.lat, lng: site.lng }))
    setSiteCount({ total: visibleSitesRef.current.length, inView: inViewSites.length })

    const wanted = new Map()
    // My facilities is a short list: always show each one as a pin.
    const layer = filterRef.current === 'mine' ? 'pins' : layerForZoom(map.getZoom())
    if (layer === 'states') {
      const shadeOf = shadeScale(groups.states.filter((g) => g.key !== UNKNOWN_STATE_KEY))
      for (const group of groups.states) {
        // Sites with no readable state have no state bubble; show them as pins.
        if (group.key === UNKNOWN_STATE_KEY) group.sites.forEach((site) => wanted.set(`p:${site.siteId}`, pinMarker(site)))
        else wanted.set(group.key, bubbleMarker(group, CITY_ZOOM, shadeOf))
      }
    } else if (layer === 'cities') {
      const shadeOf = shadeScale(groups.cities.filter((g) => g.count > 1))
      for (const group of groups.cities) {
        if (!onScreen(group.lat, group.lng)) continue
        if (group.count === 1) {
          const site = group.sites[0]
          wanted.set(`p:${site.siteId}`, pinMarker(site))
        } else {
          wanted.set(group.key, bubbleMarker(group, PIN_ZOOM, shadeOf))
        }
      }
    } else {
      // Pins that would cover each other become one small count bubble.
      const onScreenSites = visibleSitesRef.current.filter((site) => onScreen(site.lat, site.lng))
      for (const group of mergeOverlappingPins(onScreenSites, map.getZoom())) {
        if (group.count === 1) wanted.set(group.key, pinMarker(group.sites[0]))
        else wanted.set(`${group.key}|${group.count}`, overlapMarker(group))
      }
    }

    // Hide every marker that is not in this filtered draw. Reusing a state
    // bubble would keep the old count (the full catalog) on the map.
    const wantedMarkers = new Set(wanted.values())
    for (const marker of poolRef.current.values()) {
      if (!wantedMarkers.has(marker)) marker.setMap(null)
    }
    for (const marker of wanted.values()) marker.setMap(map)
    shownRef.current = wanted
  }, [markerFor, openSite, openStack, separate, zoomInto])

  /** Rebuild the groups from the sites the filter lets through. */
  const regroup = useCallback(() => {
    let visible = sitesRef.current
    const account = String(accountIdRef.current || '')
    // An account filter shows every site of that company (the same count as Accounts);
    // a site that is not a warehouse shows the reason when opened.
    if (account) visible = visible.filter((site) => String(site.accountId || '') === account)
    if (filterRef.current === 'mine') visible = visible.filter((site) => site.savedAt)
    // Focused on one facility from the chat: only that one (none, when it is not one of ours).
    const focused = focusRef.current
    if (focused) visible = focused.siteId ? visible.filter((site) => site.siteId === focused.siteId) : []
    visibleSitesRef.current = visible
    groupsRef.current = groupSites(visible)
  }, [])

  const fitVisibleSites = useCallback((sites) => {
    if (!sites?.length || !googleRef.current || !mapRef.current) return
    const bounds = new googleRef.current.maps.LatLngBounds()
    sites.forEach((site) => bounds.extend({ lat: site.lat, lng: site.lng }))
    mapRef.current.fitBounds(bounds, 64)
    if (sites.length === 1) mapRef.current.setZoom(14)
  }, [])

  /** Zoom to the sites the filter shows: all of an account's or the team's, or the whole US. */
  const showFilterSites = (value) => {
    if (!mapRef.current || !googleRef.current) return
    if (value === 'all' && !accountIdRef.current) {
      mapRef.current.fitBounds(LOWER_48, 0)
      return
    }
    fitVisibleSites(visibleSitesRef.current)
  }

  const changeFilter = (value) => {
    dropOpenedSite()
    filterRef.current = value
    setFilter(value)
    regroup()
    drawSites()
    capture('discovery map filter', { filter: value })
    showFilterSites(value)
  }

  // A click on the filter that is already chosen: Segmented sends no change, so zoom here.
  const onFilterClickCapture = (event) => {
    const item = event.target.closest?.('.ant-segmented-item')
    if (!item?.classList.contains('ant-segmented-item-selected')) return
    dropOpenedSite()
    showFilterSites(filterRef.current)
  }

  // A clicked place that passed the check is now one of our sites.
  onSiteAddedRef.current = (site) => {
    if (!sitesRef.current.some((s) => s.siteId === site.siteId)) sitesRef.current.push(site)
    if (site.placeId) sitesByPlaceIdRef.current.set(site.placeId, site)
    regroup()
    drawSites()
  }

  useEffect(() => {
    if (!ready || sitesLoadedRef.current) return undefined
    let cancelled = false
    Promise.all([
      loadDiscoveryMapSites(),
      listTeamSavedSites().catch(() => new Map()),
      loadPlanGate(),
    ])
      .then(([{ sites }, saved, gate]) => {
        if (cancelled) return
        for (const site of sites) {
          applyTeamState(site, saved, gate)
          if (site.placeId) sitesByPlaceIdRef.current.set(site.placeId, site)
        }
        const account = String(accountIdRef.current || '')
        const kept = account
          ? sitesRef.current.filter(
              (site) =>
                String(site.accountId || '') === account &&
                !sites.some((row) => row.siteId === site.siteId),
            )
          : []
        sitesRef.current = [...sites, ...kept]
        sitesLoadedRef.current = true
        regroup()
        setSitesState({ loading: false, error: '' })
        drawSites()
      })
      .catch((err) => {
        if (cancelled) return
        console.error('[discovery] map sites', err)
        setSitesState({ loading: false, error: err.message || 'Could not load sites.' })
      })
    return () => {
      cancelled = true
    }
  }, [ready, drawSites, regroup])

  // The page stays loaded in the background. When the team's sites change
  // (Save or Research here, on Facilities, Accounts, or a slot that opened)
  // and when the user comes back to Discover, read the team's saved /
  // requested sites and plan slots again, so Queued, ETA and Research are
  // current on the pins and on the open card.
  const lookedForRef = useRef(new Set())
  const refreshTeamState = useCallback(async () => {
    if (!groupsRef.current) return
    const [saved, gate, slotFree] = await Promise.all([
      listTeamSavedSites().catch(() => null),
      loadPlanGate({ fresh: true }),
      loadSlotFree(),
    ])
    if (!saved) return
    // A site added on Facilities or Accounts since the map loaded: load the
    // sites again and add the new ones (only sites with a map position come back).
    const known = new Set(sitesRef.current.map((site) => site.siteId))
    let added = false
    // Each missing site is looked for once: one with no map position stays missing.
    const missing = [...saved.keys()].filter((siteId) => !known.has(siteId) && !lookedForRef.current.has(siteId))
    missing.forEach((siteId) => lookedForRef.current.add(siteId))
    if (missing.length) {
      const fresh = await loadDiscoveryMapSites({ fresh: true }).catch(() => null)
      for (const site of fresh?.sites || []) {
        if (known.has(site.siteId)) continue
        sitesRef.current.push(site)
        if (site.placeId) sitesByPlaceIdRef.current.set(site.placeId, site)
        added = true
      }
    }
    for (const site of sitesRef.current) applyTeamState(site, saved, gate)
    setCard((c) =>
      c && c.kind === 'site' && c.site
        ? { ...c, saved: Boolean(c.site.savedAt), research: siteResearch(c.site) }
        : c,
    )
    // The open Ask chat's Research button, too.
    setAskTarget((t) => (t?.card?.site ? { ...t, research: siteResearch(t.card.site), slotFree } : t))
    if (added || filterRef.current === 'mine') {
      regroup()
      drawSites()
    }
  }, [drawSites, regroup])

  useEffect(() => subscribePortfolioChanged(() => void refreshTeamState()), [refreshTeamState])

  useEffect(() => {
    if (!accountId) {
      setAccountName('')
      return undefined
    }
    let cancelled = false
    apiPost('/accounts/company-name', { accountId })
      .then((name) => {
        if (!cancelled) setAccountName(String(name || '').trim())
      })
      .catch(() => {
        if (!cancelled) setAccountName('')
      })
    return () => {
      cancelled = true
    }
  }, [accountId])

  // After Add account: show only that company's sites, and keep looking until
  // company discovery finishes. Discovered rows are not on the team list, so
  // the portfolio refresh above never picks them up.
  useEffect(() => {
    if (!ready) return undefined
    fittedCountRef.current = -1
    regroup()
    drawSites()
    window.clearTimeout(accountPollRef.current)
    if (!accountId) {
      setAccountNotice(null)
      return undefined
    }
    let cancelled = false
    const run = async () => {
      setAccountNotice((current) => ({ ...(current || {}), loading: true, error: '' }))
      try {
        const [status, prepared] = await Promise.all([
          getCompanyDiscovery(accountId).catch((err) => ({
            status: 'failed',
            error: err.message || 'Could not check site search',
          })),
          prepareAccountMapSites(accountId).catch((err) => {
            console.warn('[discovery] account sites', err)
            return { sites: [], unplaced: 0 }
          }),
        ])
        if (cancelled) return
        const [saved, gate] = await Promise.all([
          listTeamSavedSites().catch(() => new Map()),
          loadPlanGate(),
        ])
        if (cancelled) return
        const known = new Map(sitesRef.current.map((site) => [site.siteId, site]))
        for (const site of prepared.sites || []) {
          const prev = known.get(site.siteId)
          const next = prev ? { ...prev, ...site } : site
          applyTeamState(next, saved, gate)
          if (prev) Object.assign(prev, next)
          else sitesRef.current.push(next)
          if (next.placeId) sitesByPlaceIdRef.current.set(next.placeId, next)
        }
        regroup()
        drawSites()
        const visible = visibleSitesRef.current
        if (visible.length && visible.length !== fittedCountRef.current) {
          fittedCountRef.current = visible.length
          fitVisibleSites(visible)
        }
        // Sites with no check yet (opened from Accounts, or a check that was cut off):
        // check them now, so their card has the answer when opened.
        for (const site of (prepared.sites || []).filter(needsSiteCheck)) {
          queueSiteCheck(sitesRef.current.find((row) => row.siteId === site.siteId) || site)
        }
        const searching = status.status === 'running' || status.status === 'queued'
        setAccountNotice({
          loading: searching,
          status: status.status || 'idle',
          error: status.error || '',
          unplaced: searching ? 0 : prepared.unplaced || 0,
        })
        if (searching) accountPollRef.current = window.setTimeout(run, 8000)
      } catch (err) {
        if (!cancelled) {
          setAccountNotice({
            loading: false,
            status: 'failed',
            error: err.message || 'Site search failed',
            unplaced: 0,
          })
        }
      }
    }
    run()
    return () => {
      cancelled = true
      window.clearTimeout(accountPollRef.current)
    }
  }, [accountId, ready, regroup, drawSites, fitVisibleSites])

  const wasActiveRef = useRef(isActive)
  useEffect(() => {
    if (isActive && !wasActiveRef.current) void refreshTeamState()
    wasActiveRef.current = isActive
  }, [isActive, refreshTeamState])

  useEffect(() => {
    if (!ready) return undefined
    const listener = mapRef.current.addListener('idle', drawSites)
    return () => listener.remove()
  }, [ready, drawSites])

  useEffect(
    () => () => {
      poolRef.current.forEach((m) => m.setMap(null))
      poolRef.current.clear()
      shownRef.current = new Map()
    },
    [],
  )

  // ---- Discovery search results layer ----------------------------------------

  const resultSites = discovery.sites
  const resultsFit = discovery.sitesFit
  // The chat's numbered pins show only while the chat is open: closing it brings back the plain
  // Discover map. Opening it again shows them again and fits the map to them.
  const resultPins = useMemo(
    () =>
      chatOpen ? (resultSites || []).filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number') : [],
    [resultSites, chatOpen],
  )

  const openResult = useCallback(
    (site) => {
      // One of our sites (an answer from the sites we have, or a search result we already had): its own card.
      const ours =
        (site.siteId && sitesRef.current.find((row) => row.siteId === site.siteId)) ||
        (site.placeId && sitesByPlaceIdRef.current.get(site.placeId))
      if (ours) {
        openSite(ours)
        return
      }
      requestRef.current += 1
      const key = resultKey(site)
      setCard({
        kind: 'result',
        key,
        site,
        name: site.name,
        address: site.address,
        photoUrl: site.photoName ? placePhotoUrl(site.photoName) : '',
        checking: false,
        saved: false,
        research: {},
        check: {
          status: 'warehouse',
          reason: site.reason || '',
          facilityTypes: site.facilityTypes || site.facility_types || [],
          sources: site.citations || site.sources || [],
        },
      })
    },
    [openSite],
  )

  // The pins last fitted: the map moves only when the list of pins changes, not when a
  // facility is focused or its card closes, so the user can zoom freely in between.
  const fittedPinsRef = useRef('')
  const openResultRef = useRef(openResult)
  openResultRef.current = openResult

  useEffect(() => {
    if (!ready) return
    const google = googleRef.current
    resultMarkersRef.current.forEach((m) => m.setMap(null))
    resultMarkersRef.current = []
    if (!resultPins.length) fittedPinsRef.current = ''
    // An account filter shows that company's sites only, not a previous search.
    if (accountId || !resultPins.length) return

    const bounds = new google.maps.LatLngBounds()
    const icon = pinIcon(google, { scale: 1.6, color: ORANGE_DARK })
    resultPins.forEach((site, i) => {
      // Focused on one facility: the other numbered pins step aside.
      if (focus && resultKey(site) !== focus.key && !(focus.siteId && site.siteId === focus.siteId)) return
      const marker = new google.maps.Marker({
        map: mapRef.current,
        position: { lat: site.lat, lng: site.lng },
        icon,
        label: { text: String(i + 1), color: '#fff', fontSize: '11px', fontWeight: '700' },
        title: site.name,
        zIndex: Number(google.maps.Marker.MAX_ZINDEX) + 10000,
      })
      marker.addListener('click', () => {
        recordDiscoveryClick({
          address: site.address,
          lat: site.lat,
          lng: site.lng,
          placeId: site.placeId || site.place_id,
          name: site.name,
        })
        openResultRef.current(site)
      })
      resultMarkersRef.current.push(marker)
      bounds.extend({ lat: site.lat, lng: site.lng })
    })
    // Focusing pans to the one pin itself; "Find more" sites are where the user already looks.
    const pinsKey = resultPins.map(resultKey).join('|')
    if (focus || !resultsFit || pinsKey === fittedPinsRef.current) return
    fittedPinsRef.current = pinsKey
    // Keep the pins clear of the chat on the left.
    mapRef.current.fitBounds(bounds, { top: 64, right: 64, bottom: 64, left: chatOpenRef.current ? 420 : 64 })
    if (resultPins.length === 1) mapRef.current.setZoom(14)
  }, [ready, accountId, resultPins, resultsFit, focus])

  // Each warehouse a search finds becomes one of our sites, as a clicked place that passes the check
  // does: its company in accounts (found by domain, else created), the place in account_sites. No team
  // link (that is the heart). One at a time, so two sites of one company cannot create two accounts.
  // A place with no domain (no Google website, and the check found none) is skipped: there is no
  // company to file it under (Save asks for one).
  const savedResultKeysRef = useRef(new Set())
  useEffect(() => {
    if (!resultSites?.length) return
    // Our own sites (an answer from the sites we have) are never saved again: that would rewrite their evidence.
    const isOurs = (site) => {
      if (site.siteId || site.site_id) return true
      const placeId = site.placeId || site.place_id
      return Boolean(placeId && sitesByPlaceIdRef.current.has(placeId))
    }
    const todo = resultSites.filter((site) => {
      const key = resultKey(site)
      if (savedResultKeysRef.current.has(key)) return false
      savedResultKeysRef.current.add(key)
      return !isOurs(site) && (site.website || site.companyWebsite) && site.address
    })
    if (!todo.length) return
    ;(async () => {
      let added = 0
      for (const site of todo) {
        const check = {
          status: 'warehouse',
          reason: site.reason || '',
          facilityTypes: site.facilityTypes || site.facility_types || [],
          sources: site.citations || site.sources || [],
          companyWebsite: site.companyWebsite || '',
        }
        try {
          const saved = await addDiscoveredSite(
            { ...site, placeId: site.placeId || site.place_id, mapsUri: site.mapsUri || site.maps_uri },
            check,
          )
          if (saved) {
            added += 1
            onSiteAddedRef.current?.(saved)
          }
        } catch (err) {
          // Not saved now; the next search that finds it tries again.
          savedResultKeysRef.current.delete(resultKey(site))
          console.warn('[discovery] could not add a search result', err)
        }
      }
      if (added) capture('discovery search sites added', { count: added })
    })()
  }, [resultSites])

  // Found warehouses that could not be saved: plain pins (they drop in), a click opens the card.
  useEffect(() => {
    if (!ready) return
    const google = googleRef.current
    const drawn = foundMarkersRef.current.length
    foundPins.slice(drawn).forEach((site) => {
      if (typeof site.lat !== 'number' || typeof site.lng !== 'number') return
      const marker = new google.maps.Marker({
        map: mapRef.current,
        position: { lat: site.lat, lng: site.lng },
        icon: pinIcon(google, { color: ORANGE_DARK }),
        title: site.name,
        animation: google.maps.Animation.DROP,
      })
      marker.addListener('click', () => openResult(site))
      foundMarkersRef.current.push(marker)
    })
  }, [ready, foundPins, openResult])

  // Focused on one facility: the found pins step aside too, and our sites layer is redrawn
  // with only that facility (regroup reads the focus). Closing the card brings everything back.
  useEffect(() => {
    if (!ready) return
    foundMarkersRef.current.forEach((marker) => marker.setVisible(!focus))
    drawSites()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focus])

  /** A result row in the chat: only its pin stays on the map, the map moves to it, its card opens. */
  const focusResult = useCallback(
    (site) => {
      const ours =
        (site.siteId && sitesRef.current.find((row) => row.siteId === site.siteId)) ||
        (site.placeId && sitesByPlaceIdRef.current.get(site.placeId))
      setFocus({ key: resultKey(site), siteId: ours?.siteId || site.siteId || '' })
      if (typeof site.lat === 'number' && typeof site.lng === 'number' && mapRef.current) {
        mapRef.current.panTo({ lat: site.lat, lng: site.lng })
        if (mapRef.current.getZoom() < 12) mapRef.current.setZoom(13)
      }
      openResult(site)
    },
    [openResult],
  )

  /** The result row's site when it is already one of ours (for the "My facility" tag). */
  const findOurSite = useCallback((site) => {
    if (site.siteId) {
      const ours = sitesRef.current.find((row) => row.siteId === site.siteId)
      if (ours) return ours
    }
    const placeId = site.placeId || site.place_id
    return placeId ? sitesByPlaceIdRef.current.get(placeId) || null : null
  }, [])

  /** Our sites inside the map view now (the filter applies), for the chat. */
  const sitesInViewNow = () => {
    const bounds = mapRef.current?.getBounds?.()
    if (!bounds) return []
    return visibleSitesRef.current
      .filter((site) => bounds.contains({ lat: site.lat, lng: site.lng }))
      .slice(0, MAX_VIEW_CONTEXT)
  }

  // ---- Save and Research ----------------------------------------------------

  /** What the save calls need: our ids when it is already in account_sites. */
  const siteForActions = (c) => {
    if (c.kind === 'site') return { ...c.site }
    if (c.savedIds) return { ...c.savedIds, name: c.name, address: c.address }
    const src = c.kind === 'result' ? c.site : c.place || {}
    const passed = c.check?.status === 'warehouse' ? c.check : null
    return {
      name: c.name,
      address: c.address,
      placeId: src.placeId || src.place_id || c.placeId || '',
      website: src.website || '',
      mapsUri: src.mapsUri || src.maps_uri || '',
      // Stored with the site, so it gets a pin and keeps its evidence.
      lat: src.lat,
      lng: src.lng,
      check: passed,
      // The company domain the check found, for the popup when Google has no website.
      suggestedDomain: c.check?.companyWebsite || '',
    }
  }

  /** A Google place just saved as a site: add its pin to the map. */
  const addSavedPlaceToMap = (c, ids, research) => {
    const place = c.place || {}
    if (!ids?.siteId || !Number.isFinite(place.lat) || !Number.isFinite(place.lng)) return
    const parts = parseFormattedUsAddress(c.address || '')
    onSiteAddedRef.current?.({
      siteId: ids.siteId,
      accountId: ids.accountId,
      name: c.name,
      address: c.address,
      city: parts.city || '',
      state: parts.state || '',
      lat: place.lat,
      lng: place.lng,
      placeId: c.placeId || '',
      mapsUri: place.mapsUri || '',
      website: place.website || '',
      roughType: '',
      check: c.check?.status === 'warehouse' ? c.check : null,
      researchStatus: research?.status === 'running' || research?.status === 'done' ? research.status : '',
      savedAt: ids.savedAt || new Date().toISOString(),
      requestedAt: research ? ids.requestedAt || null : null,
      startedAt: research ? ids.startedAt || null : null,
      planQueued: research?.status === 'queued',
    })
    placeCacheRef.current.delete(c.placeId)
  }

  /** Remember a save on the site object and the cached card, so reopening shows it. */
  const rememberSaved = (c, ids, research) => {
    if (c.kind === 'site') {
      c.site.savedAt = ids.savedAt
      if (research) {
        c.site.requestedAt = ids.requestedAt
        c.site.startedAt = ids.startedAt || null
        c.site.planQueued = research.status === 'queued'
        if (research.status === 'running' || research.status === 'done') c.site.researchStatus = research.status
      } else if (c.site.requestedAt === undefined) {
        c.site.requestedAt = null
      }
      if (filterRef.current === 'mine') {
        regroup()
        drawSites()
      }
    }
    const patch = {
      saved: true,
      savedIds: { siteId: ids.siteId, accountId: ids.accountId },
      ...(research ? { research } : {}),
    }
    if (c.kind === 'place') addSavedPlaceToMap(c, ids, research)
    patchCard(c.key, patch)
  }

  /** Not a warehouse by its check: Save and Research do nothing (the buttons are off too). */
  const isNotWarehouse = (c) => Boolean(c.check && !c.check.failed && c.check.status !== 'warehouse')

  const handleSave = async () => {
    if (!card || busy || (card.kind === 'site' && card.checking) || isNotWarehouse(card)) return
    const c = card
    setBusy('save')
    try {
      const ids = await onSave?.(siteForActions(c))
      if (ids) rememberSaved(c, ids)
    } finally {
      setBusy('')
    }
  }

  // Market Watch "Add facility": save the opened facility as soon as its card allows it (the check is done and
  // it is a warehouse), as the + button would. Once only; a non-warehouse is not saved.
  const handleSaveRef = useRef(handleSave)
  handleSaveRef.current = handleSave
  useEffect(() => {
    const want = autoSaveRef.current
    if (!want || !card || card.loading || card.checking || busy) return
    if (want.siteId && card.site?.siteId !== want.siteId) return
    if (want.placeId && card.placeId !== want.placeId && card.site?.placeId !== want.placeId) return
    autoSaveRef.current = null
    if (card.saved || isNotWarehouse(card)) return
    capture('discovery map auto saved from market watch', { kind: card.kind })
    handleSaveRef.current()
  }, [card, busy])

  /** Research from the card, or (with `from`) from the Ask chat for that card. */
  const handleResearch = async (from = null) => {
    const c = from || card
    if (!c || busy || (c.kind === 'site' && c.checking) || isNotWarehouse(c)) return
    setBusy('research')
    try {
      const run = await onDeepResearch?.(siteForActions(c))
      if (run) {
        const startedAt = run.startedAt || run.requestedAt
        const research = run.started
          ? { status: 'running', startedAt }
          : run.queued
            ? { status: 'queued' }
            : run.done
              ? { status: 'done' }
              : { status: 'running', startedAt }
        rememberSaved(c, run, research)
        // The chat shows the new state under its reply.
        setAskTarget((t) => (t && t.siteId === (c.site?.siteId || run.siteId) ? { ...t, research } : t))
        loadSlotFree({ fresh: true }).then((slotFree) => setAskTarget((t) => (t ? { ...t, slotFree } : t)))
      }
    } finally {
      setBusy('')
    }
  }

  /** Open the Ask chat for a card, with whether a plan slot is free. */
  const openAsk = (c) => {
    const target = askTargetFor(c)
    if (!target) return
    setAskTarget({ ...target, card: c, research: c.research || {}, slotFree: null })
    loadSlotFree({ fresh: true }).then((slotFree) =>
      setAskTarget((t) => (t && t.siteId === target.siteId ? { ...t, slotFree } : t)),
    )
  }

  /** Under the micro "needs a deep research" reply: Research, or where it stands. */
  const renderAskFooter = (msg, { isLast }) => {
    if (!askTarget || askTarget.level !== RESEARCH_LEVEL.MICRO) return null
    if (!isLast || !isMicroNoAnswer(msg.content)) return null
    const research = askTarget.research || {}
    if (research.status === 'running') {
      return <ProcessingTimeline startedAt={research.startedAt} eta tooltip="Your facility is processing" />
    }
    // Queued, or no slot free: the reply itself says to upgrade. No button.
    const state = microResearchState(research, askTarget.slotFree)
    if (state === MICRO_RESEARCH_STATE.QUEUED || state === MICRO_RESEARCH_STATE.NO_SLOT) return null
    if (research.status === 'done') {
      return (
        <Button type="primary" icon={<FileSearchOutlined />} onClick={() => navigate(facilityPath(askTarget.siteId))}>
          View
        </Button>
      )
    }
    return (
      <Button
        type="primary"
        icon={<FileSearchOutlined />}
        loading={busy === 'research'}
        disabled={Boolean(busy) && busy !== 'research'}
        onClick={() => handleResearch(askTarget.card)}
      >
        Research
      </Button>
    )
  }

  // Research is done for this team: open the site's research in Facilities.
  const handleView = () => {
    const siteId = card?.site?.siteId || card?.savedIds?.siteId
    if (!siteId) return
    capture('discovery site research viewed')
    navigate(facilityPath(siteId))
  }

  // ---- Find more warehouses ---------------------------------------------------

  /**
   * The place at the map centre: { zip, city, state, label }. Google's geocoder,
   * else the nearest of our sites within 5 miles. Kept per spot, so asking
   * twice in one view costs one lookup.
   */
  const centerPlaceCacheRef = useRef(new Map())
  const placeAtCenter = async () => {
    const center = mapRef.current.getCenter()
    const point = { lat: center.lat(), lng: center.lng() }
    const cacheKey = `${point.lat.toFixed(3)},${point.lng.toFixed(3)}`
    if (centerPlaceCacheRef.current.has(cacheKey)) return centerPlaceCacheRef.current.get(cacheKey)
    let place = null
    try {
      const { results } = await new googleRef.current.maps.Geocoder().geocode({ location: point })
      const part = (type) => {
        for (const result of results || []) {
          const c = (result.address_components || []).find((x) => x.types.includes(type))
          if (c) return c.short_name
        }
        return ''
      }
      const zip = part('postal_code')
      const city = part('locality') || part('postal_town') || part('sublocality')
      const state = part('administrative_area_level_1')
      if (zip || city) place = { zip: /^\d{5}$/.test(zip) ? zip : '', city, state }
    } catch (err) {
      console.warn('[discovery] geocoder', err)
    }
    if (!place?.zip) {
      let best = null
      for (const site of sitesRef.current) {
        const miles = haversineMiles(point, site)
        const zip = String(site.address || '').match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/)?.[1]
        if (zip && miles <= 5 && (!best || miles < best.miles)) best = { zip, miles, site }
      }
      if (best) {
        const parts = String(best.site.address || '').split(',').map((x) => x.trim())
        place = {
          zip: best.zip,
          city: place?.city || best.site.city || (parts.length >= 3 ? parts[parts.length - 2] : ''),
          state: place?.state || String(parts.at(-1) || '').split(' ')[0],
        }
      }
    }
    if (place) {
      place.label = [place.city, [place.state, place.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')
      centerPlaceCacheRef.current.set(cacheKey, place)
    }
    return place
  }

  /** The place the chat may assume ("Parkway Street" is the one here): only when zoomed in to a city. */
  const viewPlaceNow = async () => {
    if (!mapRef.current || !googleRef.current || mapRef.current.getZoom() < VIEW_PLACE_ZOOM) return null
    try {
      return await placeAtCenter()
    } catch {
      return null
    }
  }

  /**
   * Up to 10 new warehouses in the ZIP at the map centre. Runs in the background:
   * each warehouse is saved (accounts + account_sites, as a search result is) and
   * drops onto the map as soon as its check passes. Places we have are skipped.
   */
  /*
   * It is a chat conversation of its own ("Find more warehouses in 38116"),
   * opened in the chat: its sites are listed there as they are found, and it
   * goes on when the user leaves that chat or hides it.
   */
  const findMoreWarehouses = async () => {
    if (!ready || findMore?.status === 'running') return
    if (mapRef.current.getZoom() < PIN_ZOOM) {
      message.info('Zoom in to the area first, then find warehouses there.')
      return
    }
    setFindMore({ status: 'running', zip: '', found: 0 })
    const zip = (await placeAtCenter())?.zip || ''
    if (!zip) {
      setFindMore({ status: 'error', zip: '', found: 0, error: 'No ZIP code at the centre of the map. Move the map a little and try again.' })
      return
    }
    setFindMore({ status: 'running', zip, found: 0 })
    capture('discovery find more started', { zip })
    if (accountIdRef.current) navigate(PATH.discover)
    setChatOpen(true)
    const task = discovery.startTask(`Find warehouses in ${zip}`)
    task.progress(`Finding warehouses in ${zip}…`)
    // Ours by place id or by street address: many of our sites have no place id saved.
    const skip = knownSiteTest(sitesRef.current)
    const saving = []
    let found = 0
    try {
      await findZipSites(zip, {
        limit: FIND_MORE_LIMIT,
        skip,
        onSite: (site) => {
          found += 1
          setFindMore((f) => (f && f.zip === zip ? { ...f, found } : f))
          task.progress(`Finding warehouses in ${zip}… ${found} found`)
          saving.push(saveFoundSite(site).then((shown) => task.addSite(shown)))
        },
      })
      await Promise.all(saving)
      const oursInZip = sitesRef.current.filter((site) => zipOfAddress(site.address) === zip).length
      setFindMore((f) => (f && f.zip === zip ? { ...f, status: 'done', oursThere: oursInZip } : f))
      // "new" only when we already have some there: otherwise it reads as if we did.
      const oursThere = oursInZip
      await task.finish(
        found
          ? `Found ${found} new ${found === 1 ? 'warehouse' : 'warehouses'} in ${zip}.`
          : oursThere
            ? `No new warehouses found in ${zip}. We already have ${oursThere} ${oursThere === 1 ? 'site' : 'sites'} there.`
            : `No warehouses found in ${zip}, and we don't have any sites there yet.`,
      )
      capture('discovery find more finished', { zip, found })
    } catch (err) {
      console.error('[discovery] find more', err)
      const error = err.message || 'Could not search this area. Try again?'
      setFindMore({ status: 'error', zip, found: 0, error })
      task.fail(error)
    }
  }

  /**
   * A warehouse "Find more" found: saved as one of our sites, and its pin drops in.
   * One save at a time, so two sites of one company cannot create two accounts.
   * Resolves to the site as the chat lists it (with our site id once saved).
   */
  const saveChainRef = useRef(Promise.resolve())
  const saveFoundSite = (site) => {
    // The search-results saver must not save it a second time.
    savedResultKeysRef.current.add(resultKey(site))
    const next = saveChainRef.current.then(() => saveFoundSiteNow(site))
    saveChainRef.current = next.catch(() => {})
    return next
  }

  const saveFoundSiteNow = async (site) => {
    const check = {
      status: 'warehouse',
      reason: site.reason || '',
      facilityTypes: site.facilityTypes || [],
      sources: site.citations || [],
      companyWebsite: site.companyWebsite || '',
    }
    try {
      const saved = await addDiscoveredSite(site, check)
      if (saved) {
        freshSiteIdsRef.current.add(saved.siteId)
        onSiteAddedRef.current?.(saved)
        return { ...site, siteId: saved.siteId }
      }
    } catch (err) {
      console.warn('[discovery] could not save a found site', err)
    }
    // Not saved (no company website): still shown, as a pin of its own.
    setFoundPins((prev) => [...prev, site])
    return site
  }

  // Close the "found" note a while after it finishes.
  useEffect(() => {
    if (!findMore || findMore.status === 'running') return undefined
    const t = setTimeout(() => setFindMore(null), findMore.status === 'error' ? 8000 : 10000)
    return () => clearTimeout(t)
  }, [findMore])

  // ---- Search box ------------------------------------------------------------

  /** Run a discovery search: numbered pins on the map and results in the list. */
  const runDiscovery = (text, opts) => {
    const query = String(text || '').trim()
    if (!query) return
    clearTimeout(suggestTimerRef.current)
    setSuggestions([])
    // The list shows the query; the box is empty for the next new search.
    setSearch('')
    dropOpenedSite()
    setChatOpen(true)
    // Result pins are hidden under an account filter, so a search leaves it.
    if (accountIdRef.current) navigate(PATH.discover)
    discovery.run(query, opts)
  }

  const clearDiscovery = () => {
    discovery.clear()
    setSearch('')
    closeCard()
  }

  const onSearchSelect = (value) => {
    // The search bar is for new searches only; follow-ups go in the list's follow-up box.
    if (value === DISCOVER_OPTION) runDiscovery(search, { fresh: true })
    else if (value.startsWith(RECENT_PREFIX)) openRecent(value.slice(RECENT_PREFIX.length))
    else goToPlace(value)
  }

  /** A recent search: its saved results again, without searching again. */
  const openRecent = (sessionId) => {
    clearTimeout(suggestTimerRef.current)
    setSuggestions([])
    setSearch('')
    dropOpenedSite()
    setChatOpen(true)
    if (accountIdRef.current) navigate(PATH.discover)
    discovery.open(sessionId)
  }

  const discoverOption = (value, text) => ({
    value,
    label: (
      <div className="discovery-map-suggestion discovery-map-suggestion--discover">
        <SearchOutlined />
        <span>{text}</span>
      </div>
    ),
  })

  // Empty box: recent searches. Typing: the discovery search first (Enter runs it), then Google's places.
  const searchText = search.trim()
  const searchOptions = searchText
    ? [
        discoverOption(
          DISCOVER_OPTION,
          <>
            Discover warehouses: <strong>{searchText}</strong>
          </>,
        ),
        ...suggestions.map((s) => ({
          value: s.placeId,
          label: (
            <div className="discovery-map-suggestion">
              <EnvironmentOutlined />
              <span>
                <strong>{s.main}</strong>
                {s.secondary ? <span className="discovery-map-suggestion-sub"> {s.secondary}</span> : null}
              </span>
            </div>
          ),
        })),
      ]
    : discovery.recent.length
      ? [
          {
            label: <span className="discovery-map-suggestion-group">Recent searches</span>,
            options: discovery.recent.map((r) => ({
              value: `${RECENT_PREFIX}${r.id}`,
              label: (
                <div className="discovery-map-suggestion discovery-map-suggestion--recent">
                  {r.running ? <Spin size="small" /> : <HistoryOutlined />}
                  <span className="discovery-map-suggestion-text">{r.label}</span>
                  {r.followUps ? (
                    <span className="discovery-map-suggestion-sub">
                      +{r.followUps} follow-up{r.followUps === 1 ? '' : 's'}
                    </span>
                  ) : null}
                </div>
              ),
            })),
          },
        ]
      : []

  const onSearchChange = (value) => {
    setSearch(value)
    clearTimeout(suggestTimerRef.current)
    if (!value.trim()) {
      setSuggestions([])
      return
    }
    suggestTimerRef.current = setTimeout(() => {
      autocompletePlaces(value, { sessionToken: tokenRef.current })
        .then(setSuggestions)
        .catch(() => setSuggestions([]))
    }, 250)
  }

  const goToPlace = async (placeId) => {
    if (!placeId || !ready) return
    tokenRef.current = newSessionToken()
    setSuggestions([])
    let place
    try {
      place = await getPlaceDetails(placeId)
    } catch (err) {
      message.error(err.message || 'Could not find that place.')
      return
    }
    setSearch(place.name || place.address)
    capture('discovery map search')
    closeCard()
    if (place.viewport) {
      mapRef.current.fitBounds(place.viewport, 0)
    } else if (place.lat !== null) {
      mapRef.current.panTo({ lat: place.lat, lng: place.lng })
      mapRef.current.setZoom(15)
    }
    // A business or an address: zoom in close.
    const types = place.types || []
    if (!types.some((t) => GEOGRAPHIC_TYPES.has(t)) && place.lat !== null) {
      mapRef.current.setZoom(Math.max(mapRef.current.getZoom(), 15))
    }
    // A business (or one of our sites): open its card and run the check, as a click on its pin does.
    const isBusiness = types.includes('establishment') || types.includes('point_of_interest')
    if (isBusiness || sitesByPlaceIdRef.current.has(placeId)) openPlace(placeId, { fromClick: true })
  }

  // A site from the URL: open its card once the sites are loaded. Else an address from the URL: find it as
  // the search box would, the business first, then the address alone.
  const goToPlaceRef = useRef(goToPlace)
  goToPlaceRef.current = goToPlace
  const openSiteRef = useRef(openSite)
  openSiteRef.current = openSite
  // The facility Market Watch asked to add: saved when its card is ready (the effect below handleSave).
  const autoSaveRef = useRef(null)
  useEffect(() => {
    const siteId = String(openSiteId || '').trim()
    const address = String(openAddress || '').trim()
    const key = `${siteId}|${openName}|${address}`
    if (!ready || (!siteId && !address) || openedAddressRef.current === key) return undefined
    if (siteId && sitesState.loading) return undefined // wait for the sites
    openedAddressRef.current = key
    const site = siteId ? sitesRef.current.find((row) => row.siteId === siteId) : null
    if (site) {
      capture('discovery map opened from market watch', { by: 'site' })
      autoSaveRef.current = { siteId }
      mapRef.current?.setZoom(17)
      openSiteRef.current(site)
      return undefined
    }
    if (!address) return undefined
    let cancelled = false
    ;(async () => {
      const name = String(openName || '').trim()
      let found = name ? await autocompletePlaces(`${name}, ${address}`).catch(() => []) : []
      if (!found.length) found = await autocompletePlaces(address).catch(() => [])
      if (cancelled) return
      if (!found.length) {
        setSearch(address)
        message.warning('Could not find this address on the map. Search for it above.')
        return
      }
      capture('discovery map opened from market watch', { by: 'address' })
      autoSaveRef.current = { placeId: found[0].placeId }
      goToPlaceRef.current(found[0].placeId)
    })()
    return () => {
      cancelled = true
    }
  }, [ready, sitesState.loading, openSiteId, openAddress, openName])

  // ---- Render ----------------------------------------------------------------

  const showActions =
    card && !card.loading && (card.kind === 'site' || (!card.checking && card.check?.status === 'warehouse'))

  return (
    <div className="discovery-map">
      <div ref={nodeRef} className="discovery-map-canvas" />

      {mapError ? <div className="discovery-map-error">{mapError}</div> : null}

      <div className="discovery-map-left">
        <div className="discovery-map-search-row">
        {/* Starting a new search: the chat and any open card or focused pin step aside. */}
        <div
          className="discovery-map-search"
          onMouseDown={() => {
            setChatOpen(false)
            closeCard()
          }}
        >
          <AutoComplete
            value={search}
            options={searchOptions}
            onSearch={onSearchChange}
            onSelect={onSearchSelect}
            onChange={(value) => {
              if (!value) onSearchChange('')
            }}
            defaultActiveFirstOption
            style={{ width: '100%' }}
          >
            <Input
              size="large"
              allowClear
              prefix={<SearchOutlined />}
              placeholder="Find warehouses near an address, city or ZIP"
            />
          </AutoComplete>
        </div>
        <Tooltip title="Find warehouses in the area you're viewing">
          <Button
            type="primary"
            size="large"
            className="discovery-map-find-more"
            loading={findMore?.status === 'running'}
            onClick={findMoreWarehouses}
          >
            Find warehouses
          </Button>
        </Tooltip>
        </div>

        {/* The chat shows the same progress, so only when it is closed. */}
        {findMore && !chatOpen ? (
          <div className={`discovery-map-find-note${findMore.status === 'error' ? ' error' : ''}`} aria-live="polite">
            {findMore.status === 'running' ? <Spin size="small" /> : null}
            <span>
              {findMore.status === 'error'
                ? findMore.error
                : findMore.status === 'running'
                  ? findMore.zip
                    ? `Finding warehouses in ${findMore.zip}… ${findMore.found} found`
                    : 'Finding the ZIP code here…'
                  : findMore.found
                    ? `Found ${findMore.found} new ${findMore.found === 1 ? 'warehouse' : 'warehouses'} in ${findMore.zip}`
                    : `No ${findMore.oursThere ? 'new ' : ''}warehouses found in ${findMore.zip}`}
            </span>
          </div>
        ) : null}

        <div className="discovery-map-filter" onClickCapture={onFilterClickCapture}>
          <Segmented
            value={filter}
            onChange={changeFilter}
            options={[
              { label: 'All facilities', value: 'all' },
              { label: 'My facilities', value: 'mine' },
            ]}
          />
        </div>

        {accountId ? (
          <div className="discovery-map-account">
            {accountNotice?.loading ? <Spin size="small" /> : null}
            <span className="discovery-map-account-name">{accountName || 'This account'}</span>
            <Tooltip title="Show all accounts">
              <button type="button" aria-label="Clear the account filter" onClick={() => navigate(PATH.discover)}>
                <CloseOutlined />
              </button>
            </Tooltip>
          </div>
        ) : null}

        {chatOpen ? (
          <DiscoveryChatPanel
            search={discovery}
            activeKey={card?.key || ''}
            keyOf={resultKey}
            findOurSite={findOurSite}
            onOpenResult={focusResult}
            onBackgroundClick={closeCard}
            // A new question in the chat closes the open card and brings all the pins back.
            onPickLocation={(loc) => {
              closeCard()
              discovery.run(loc, { address: loc })
            }}
            onRetry={discovery.retry}
            onAsk={(text) => {
              closeCard()
              discovery.run(text)
            }}
            onSearchMore={(query) => {
              closeCard()
              discovery.run(`Search for new warehouses: ${query}`, { forceSearch: true })
            }}
            onOpenRecent={openRecent}
            onNewChat={clearDiscovery}
            onHide={() => {
              setChatOpen(false)
              closeCard()
            }}
          />
        ) : (
          <Tooltip title="Discover chat: ask about warehouses and the sites on the map" placement="right">
            <button
              type="button"
              className="discovery-map-list-toggle"
              aria-label="Open the Discover chat"
              onClick={() => setChatOpen(true)}
            >
              <MessageOutlined /> Chat
            </button>
          </Tooltip>
        )}
      </div>

      {/* Under the chat when it is open, so only when it is closed. */}
      {siteCount && !sitesState.loading && !chatOpen ? (
        <div className="discovery-map-count" aria-live="polite">
          {siteCount.inView === siteCount.total
            ? `${siteCount.total.toLocaleString()} ${siteCount.total === 1 ? 'facility' : 'facilities'}`
            : `${siteCount.inView.toLocaleString()} of ${siteCount.total.toLocaleString()} facilities in view`}
        </div>
      ) : null}

      {sitesState.loading || sitesState.error ? (
        <div className="discovery-map-loading">
          {sitesState.error ? (
            <span className="discovery-map-loading-error">{sitesState.error}</span>
          ) : (
            <>
              <Spin size="small" /> Loading facilities…
            </>
          )}
        </div>
      ) : null}

      {card ? (
        <div className="discovery-map-card" role="dialog" aria-label={card.name || 'Place details'}>
          <button type="button" className="discovery-map-card-close" aria-label="Close" onClick={closeCard}>
            <CloseOutlined />
          </button>
          {card.photoUrl ? <CardPhoto key={card.photoUrl} src={card.photoUrl} /> : null}
          <div className="discovery-map-card-body">
            {card.loading ? (
              <Spin size="small" />
            ) : (
              <>
                <div className="discovery-map-card-name">{card.name}</div>
                {card.address ? <div className="discovery-map-card-addr">{card.address}</div> : null}
              </>
            )}
            {showActions ? (
              <CardActions
                card={card}
                busy={busy}
                onSave={handleSave}
                onResearch={() => handleResearch()}
                onView={handleView}
              />
            ) : null}
            {card.kind === 'stack' ? (
              <ul className="discovery-map-stack">
                {card.sites.map((site) => (
                  <li key={site.siteId}>
                    <button
                      type="button"
                      onClick={() => {
                        recordSiteClick(site)
                        openSite(site)
                      }}
                    >
                      <span className="discovery-map-stack-name">{site.name}</span>
                      {site.savedAt ? <Tag color="orange">My facility</Tag> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <CheckDetails
              card={card}
              onRetry={() =>
                card.kind === 'site' ? openSite(card.site, { force: true }) : openPlace(card.placeId, { force: true })
              }
            />
            {askTargetFor(card) ? (
              <div className="discovery-map-card-ask">
                <AskButton
                  trackEvent="discovery ask clicked"
                  onClick={() => openAsk(card)}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* The same facility chat as the report page, with history and sharing. */}
      <AskAutomatisorPanel
        key={askTarget ? `${askTarget.siteId}:${askTarget.level}` : 'none'}
        open={Boolean(askTarget)}
        onClose={() => setAskTarget(null)}
        titleSuffix={askTarget?.address}
        accountId={askTarget?.accountId}
        contextScope={askTarget ? facilityAddressToScope(askTarget.address) || askTarget.address : ''}
        topic={CHAT_TOPIC.FACILITY_REPORT}
        siteRef={askTarget?.siteId || ''}
        signalMeta={
          askTarget
            ? {
                signal: 'Facility research report',
                description: askTarget.address,
                facilityAddress: askTarget.address,
                researchLevel: askTarget.level,
                levelEvidence: askTarget.evidence,
                researchState: microResearchState(askTarget.research, askTarget.slotFree),
              }
            : undefined
        }
        showChatControls
        renderAssistantFooter={renderAskFooter}
      />
    </div>
  )
}
