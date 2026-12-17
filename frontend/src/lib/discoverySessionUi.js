/** Rebuild geo-discovery UI turns from persisted chat messages. */

function mapStoredSite(site) {
  if (!site) return site
  return {
    siteId: site.site_id ?? site.siteId ?? '',
    placeId: site.place_id ?? site.placeId,
    name: site.name,
    address: site.address,
    zip: site.zip,
    lat: site.lat,
    lng: site.lng,
    distanceMiles: site.distance_miles ?? site.distanceMiles,
    submarket: site.submarket,
    siteType: site.site_type ?? site.siteType,
    facilityTypes: site.facility_types ?? site.facilityTypes ?? [],
    website: site.website,
    mapsUri: site.maps_uri ?? site.mapsUri,
    reason: site.reason,
    addressDisputed: site.address_disputed ?? site.addressDisputed,
    claimedAddress: site.claimed_address ?? site.claimedAddress,
    verified: site.verified,
    sources: site.sources || [],
  }
}

function resultFromAssistantMessage(assistant) {
  const text = String(assistant?.content || '').trim()
  const md = assistant?.metadata
  if (!md?.kind) {
    return text ? { text, kind: 'message' } : null
  }

  if (md.kind === 'message') {
    return { text, kind: 'message', searchMore: md.search_more || null }
  }

  if (md.kind === 'choose') {
    return { text, kind: 'choose', locations: md.locations || [] }
  }

  if (md.kind === 'sites') {
    const sites = (md.sites || []).map(mapStoredSite)
    return {
      text,
      kind: 'sites',
      source: md.source || 'search',
      searchMore: md.search_more || null,
      resolvedAddress: md.resolved_address,
      zip: md.zip,
      radiusMiles: md.radius_miles,
      fallbackUsed: Boolean(md.fallback_used),
      fetched: md.fetched,
      checked: md.checked ?? sites.length,
      sites,
    }
  }

  if (md.kind === 'area') {
    const sites = (md.sites || []).map(mapStoredSite)
    return {
      text,
      kind: 'area',
      area: md.area,
      submarkets: md.submarkets || [],
      proposed: md.proposed,
      fetched: md.fetched,
      checked: md.verified_count ?? md.checked ?? sites.length,
      sites,
    }
  }

  return text ? { text, kind: 'message' } : null
}

export function turnsFromSessionMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const turns = []

  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i]
    if (msg?.role !== 'user') continue

    const query = String(msg.content || '').trim()
    const assistant = list[i + 1]?.role === 'assistant' ? list[i + 1] : null
    const result = assistant ? resultFromAssistantMessage(assistant) : null

    turns.push({
      id: `${msg.created_at || 'turn'}-${i}`,
      query,
      // A background "find more sites" search: shown without a question bubble.
      auto: Boolean(msg.metadata?.auto),
      status: 'done',
      progress: null,
      result,
    })

    if (assistant) i += 1
  }

  return turns
}
