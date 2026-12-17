/**
 * The 19 news feed categories: short labels, groups and how to show a stored value.
 * Tags come from automatisor_category_spec (SPEC_N maps each v2 spec_id to one of these 19).
 * Same rules as newsfeed-main-prod/ui/app.js.
 */

export const CATEGORY = {
  'New facility opening detector': { n: 1, label: 'New facility' },
  'Economic development job creation announcement detector': { n: 2, label: 'Job creation' },
  'Government incentive detector': { n: 3, label: 'Incentive' },
  'Investments more than $100k': { n: 4, label: 'Investment' },
  'Volume growth signal': { n: 5, label: 'Volume growth' },
  'New customer win detector': { n: 6, label: 'Customer win' },
  'Operations / supply chain leadership appointment': { n: 7, label: 'Leadership' },
  'Recent ownership change detector': { n: 8, label: 'Ownership change' },
  Acquisitions: { n: 9, label: 'Acquisition' },
  'Mentions about labor scarcity/challenges': { n: 10, label: 'Labor scarcity' },
  'Peak season hiring spike detector': { n: 11, label: 'Peak hiring' },
  'Legal cases/mentions with labor unions': { n: 12, label: 'Labor union' },
  'layoffs/downsizing': { n: 13, label: 'Layoffs' },
  'Automation deployment age/history': { n: 14, label: 'Automation' },
  'WMS age/upgrade history': { n: 15, label: 'Software' },
  'Facility expansion detector': { n: 16, label: 'Expansion' },
  'Site size detector': { n: 17, label: 'Site size' },
  'Warehouse operation type classifier': { n: 18, label: 'Operation type' },
  'Inventory type': { n: 19, label: 'Inventory' },
}

/**
 * v2 tags (automatisor_category_spec): spec_id → the feed category number above.
 * A v2 tag keeps the same label, order and value format as the v1 category it replaced.
 */
export const SPEC_N = {
  1: 7,
  3: 15,
  4: 14,
  6: 18,
  7: 17,
  10: 19,
  14: 1,
  15: 16,
  22: 11,
  27: 10,
  28: 12,
  34: 5,
  40: 6,
  41: 9,
  42: 8,
  44: 13,
  48: 3,
  49: 2,
  52: 4,
}

/** Sub types that need their own label instead of the category's. */
const SUB_LABEL = { merger: 'Merger', joint_venture: 'Joint venture' }

export function labelFor(n, subType) {
  if (SUB_LABEL[subType]) return SUB_LABEL[subType]
  return Object.values(CATEGORY).find((c) => c.n === n)?.label || word(subType)
}

/** One short name for a chip: the first name of a list, at most 26 characters. */
function shortName(value) {
  const first = String(value || '')
    .split(/;|,| and /)[0]
    .trim()
  return first.length > 26 ? `${first.slice(0, 25).trimEnd()}…` : first
}

/**
 * What a v2 tag shows after its label, kept as short as the old chips: a kind word, a number,
 * or one short name. The full value is in the evidence text (the chip's tooltip).
 */
export function v2ChipValue(specId, subType, value, dataType) {
  const num = Number(value)
  const has = value != null && value !== '' && !['other', 'unknown'].includes(value)
  switch (specId) {
    case 1: // Leadership: the kind of leader, not the long job title
    case 28: // Labor union: what happened, not the union name
      return word(subType)
    case 44: // Layoffs: closure or not, and the worker count
      return [subType === 'facility_closure' ? 'Closure' : '', has ? `${num.toLocaleString()} workers` : '']
        .filter(Boolean)
        .join(' · ')
    case 48: // Incentive: the amount, else its kind
      return has && Number.isFinite(num) ? money(num) : word(subType)
    case 41: // Deals
    case 42: // Ownership: the other firm, else the kind
    case 40: // Customer
      if (has) return shortName(value)
      return subType === 'ownership_change' || subType === 'acquisition' ? '' : word(subType)
    default:
      if (!has) return ''
      return dataType === 'text' ? shortName(value) : null // null: the usual value format
  }
}

/** Automation and software: v2 puts the kind in the sub type and the vendor in the value. */
export const KIND_IN_SUB_TYPE = new Set([3, 4])

/** The four signal groups. `question` is shown on hover over the group's filter on Market Watch. */
export const GROUPS = [
  { key: 'timing', label: 'Timing', question: 'Is something changing now that opens a buying window?' },
  { key: 'pain', label: 'Pain', question: 'Are labor or operations hurting?' },
  { key: 'readiness', label: 'Readiness', question: 'Is the technology already moving?' },
  { key: 'fit', label: 'Fit', question: 'Is this facility the right kind of building for automation?' },
]

export const STATUS = {
  planned: { label: 'Planned', tone: 'planned' },
  in_progress: { label: 'In progress', tone: 'progress' },
  present: { label: 'Live / done', tone: 'present' },
  cancelled: { label: 'Cancelled', tone: 'cancelled' },
  unknown: { label: 'Stage unknown', tone: 'unknown' },
}

const UPPER = new Set(['wifi_rf_network', 'asrs', 'amr', 'wms', 'tms', 'oms', 'lms', 'wcs', 'wes', 'erp', 'ftz', 'ipo'])

const SPECIAL = {
  asrs: 'AS/RS',
  autonomous_mobile_robot: 'AMR',
  automated_guided_vehicle: 'AGV',
  automated_sorter: 'Sortation',
  conveyor_system: 'Conveyor',
  goods_to_person: 'Goods to person',
  voice_or_light_picking: 'Voice picking',
  robotic_palletizer: 'Palletizing',
  robotic_trailer_unloader: 'Truck unloading',
  automated_packing: 'Packing',
  wifi_rf_network: 'Wi-Fi / RF network',
  c_suite_executive: 'C-suite',
  operations_leader: 'Operations',
  supply_chain_leader: 'Supply chain',
  union_organizing: 'Organizing',
  union_election: 'Election',
  union_strike: 'Strike',
  union_lawsuit: 'Lawsuit',
  union_contract: 'Contract',
  foreign_trade_zone: 'Foreign trade zone',
  government_loan: 'Loan',
  private_equity_backing: 'PE backed',
  private_equity_buyout: 'PE buyout',
  venture_capital_backing: 'VC backed',
  facility_closure: 'Closure',
  conveyor_sortation: 'Conveyor & sortation',
  jansan_packaging: 'Cleaning & packaging supplies',
  frozen_refrigerated_food: 'Frozen & refrigerated food',
  health_beauty: 'Health & beauty',
  apparel_footwear: 'Apparel & footwear',
  pharma_medical: 'Pharma & medical',
  furniture_bulky: 'Furniture & bulky',
  labor_board_case: 'Labor board case',
}

const VENDOR = {
  blue_yonder: 'Blue Yonder',
  sap: 'SAP',
  ukg: 'UKG',
  e2open: 'e2open',
  korber: 'Körber',
  alert_innovation: 'Alert Innovation',
  fox_robotics: 'Fox Robotics',
  hk_systems: 'HK Systems',
  ahs: 'AHS',
  droneup: 'DroneUp',
  tgw: 'TGW',
  otto: 'OTTO Motors',
  knapp: 'KNAPP',
  honeywell_intelligrated: 'Honeywell Intelligrated',
  wisetech: 'WiseTech (CargoWise)',
  vai: 'VAI',
  homegrown: 'In-house',
  autostore: 'AutoStore',
  leanlogistics: 'LeanLogistics',
  easy_metrics: 'Easy Metrics',
  deck_commerce: 'Deck Commerce',
  microsoft_dynamics: 'Microsoft Dynamics',
  netsuite: 'NetSuite',
  mercurygate: 'MercuryGate',
  prime_robotics: 'Prime Robotics',
  cartesian_kinetics: 'Cartesian Kinetics',
  grand_junction: 'Grand Junction',
  smart_software: 'Smart Software',
  amber_road: 'Amber Road',
  hoj_innovations: 'HOJ Innovations',
}

export function word(value) {
  const v = String(value ?? '')
  if (SPECIAL[v]) return SPECIAL[v]
  if (UPPER.has(v)) return v.toUpperCase()
  const s = v.replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function money(n) {
  if (n >= 1e9) return `$${+(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `$${+(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `$${+(n / 1e3).toFixed(0)}K`
  return `$${n}`
}

/** The stored category_value as a short phrase, or '' when it says nothing ("other", "unknown", empty). */
export function valueText(signal) {
  const { value, dataType, n, display } = signal
  if (display != null) return display
  if (value == null || value === '') return ''
  if (dataType === 'number') {
    const num = Number(value)
    if (!Number.isFinite(num)) return String(value)
    if (n === 4 || n === 3) return money(num)
    if (n === 13) return `${num.toLocaleString()} workers`
    if (n === 2) return `${num.toLocaleString()} jobs`
    if (n === 11) return `${num.toLocaleString()} hires`
    if (n === 16) return `+${num.toLocaleString()} sq ft`
    if (n === 17) return `${num.toLocaleString()} sq ft`
    return num.toLocaleString()
  }
  if (dataType === 'text') return String(value)
  if (value === 'other' || value === 'unknown') return ''
  return word(value)
}

export function vendorText(vendor) {
  if (!vendor || vendor === 'other' || vendor === 'unknown') return ''
  return VENDOR[vendor] || word(vendor)
}

export function statusInfo(status) {
  return STATUS[status] || STATUS.unknown
}
