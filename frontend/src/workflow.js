/** Session-only account workflow stages (reset on page refresh). */

export const STAGE = {
  NEW_ACCOUNT: 'New Account',
  DISCOVERING_FACILITIES: 'Discovering Facilities',
  FACILITIES_READY: 'Facilities Discovered',
  DISCOVERING_ACCOUNT_SIGNALS: 'Discovering Account Signals',
  ACCOUNT_SIGNALS_READY: 'Account Signals Ready',
  DISCOVERING_FACILITY_SIGNALS: 'Discovering Facility Signals',
  FACILITY_SIGNALS_READY: 'Facility Signals Ready',
  DISCOVERING_PEOPLE: 'Discovering People',
  PEOPLE_READY: 'People Discovered',
  CREATING_CAMPAIGN: 'Creating Campaign',
  LAUNCH_CAMPAIGN: 'Launch Campaign',
  CAMPAIGN_IN_PROGRESS: 'Campaign in Progress',
}

export const DISCOVER_FACILITIES_DELAY_MS = 2200
export const ACCOUNT_SIGNALS_DELAY_MS = 1600
export const FACILITY_SIGNALS_DELAY_MS = 1600
export const DISCOVER_PEOPLE_DELAY_MS = 1600

const ORDER = [
  STAGE.NEW_ACCOUNT,
  STAGE.DISCOVERING_FACILITIES,
  STAGE.FACILITIES_READY,
  STAGE.DISCOVERING_ACCOUNT_SIGNALS,
  STAGE.ACCOUNT_SIGNALS_READY,
  STAGE.DISCOVERING_FACILITY_SIGNALS,
  STAGE.FACILITY_SIGNALS_READY,
  STAGE.DISCOVERING_PEOPLE,
  STAGE.PEOPLE_READY,
  STAGE.CREATING_CAMPAIGN,
  STAGE.LAUNCH_CAMPAIGN,
  STAGE.CAMPAIGN_IN_PROGRESS,
]

export function stageIndex(stage) {
  const i = ORDER.indexOf(stage)
  return i === -1 ? 0 : i
}

export function hasReached(stage, required) {
  return stageIndex(stage) >= stageIndex(required)
}

export function canShowFacilities(stage) {
  return hasReached(stage, STAGE.FACILITIES_READY)
}

export function canShowAccountSignals(stage) {
  return hasReached(stage, STAGE.ACCOUNT_SIGNALS_READY)
}

export function canShowFacilitySignals(stage) {
  return hasReached(stage, STAGE.FACILITY_SIGNALS_READY)
}

export function canShowPeople(stage) {
  return hasReached(stage, STAGE.PEOPLE_READY)
}

/** Campaign Create / Edit available once people are ready (and later stages). */
export function canOpenCampaignBuilder(stage) {
  return hasReached(stage, STAGE.PEOPLE_READY)
}

export function canStartPostSelectionDiscovery(stage) {
  return stage === STAGE.FACILITIES_READY
}

export function canShowCampaignCreate(stage) {
  return stage === STAGE.PEOPLE_READY
}

export function isCreatingCampaign(stage) {
  return stage === STAGE.CREATING_CAMPAIGN
}

export function canShowCampaignLaunch(stage) {
  return stage === STAGE.LAUNCH_CAMPAIGN
}

export function canShowCampaignProgress(stage) {
  return stage === STAGE.CAMPAIGN_IN_PROGRESS
}

export function isDiscoveringFacilities(stage) {
  return stage === STAGE.DISCOVERING_FACILITIES
}

export function isDiscoveringAccountSignals(stage) {
  return stage === STAGE.DISCOVERING_ACCOUNT_SIGNALS
}

export function isDiscoveringFacilitySignals(stage) {
  return stage === STAGE.DISCOVERING_FACILITY_SIGNALS
}

export function isDiscoveringPeople(stage) {
  return stage === STAGE.DISCOVERING_PEOPLE
}

/** EditPanel funnel steps (session-only; persisted on AccountsTable while app is open). */
export const EDIT_STEP = {
  GOALS: 'goals',
  PEOPLE: 'people',
  MESSAGING: 'messaging',
  CAMPAIGN: 'campaign',
  LAUNCHED: 'launched',
}

/** status: idle | formulating | creating | ready_messaging | ready_campaign | launched */
export function defaultCampaignPanelState() {
  return {
    editStep: EDIT_STEP.GOALS,
    activeTab: 'goals',
    goalAtFormulate: null,
    sequenceSelection: { min: 3, max: 5 },
    status: 'idle',
  }
}

/** Resolve funnel step from saved panel state + table campaign stage. */
export function resolveCampaignPanelState(saved, tableStage) {
  const sequenceSelection = saved?.sequenceSelection ?? { min: 3, max: 5 }
  if (tableStage === STAGE.CAMPAIGN_IN_PROGRESS) {
    return {
      editStep: EDIT_STEP.LAUNCHED,
      activeTab: saved?.activeTab || 'campaign',
      goalAtFormulate: saved?.goalAtFormulate ?? null,
      sequenceSelection,
      status: 'launched',
    }
  }
  if (tableStage === STAGE.LAUNCH_CAMPAIGN) {
    return {
      editStep: EDIT_STEP.CAMPAIGN,
      activeTab: saved?.activeTab || 'campaign',
      goalAtFormulate: saved?.goalAtFormulate ?? null,
      sequenceSelection,
      status: saved?.status || 'ready_campaign',
    }
  }
  if (saved?.editStep) {
    return {
      editStep: saved.editStep,
      activeTab: saved.activeTab || saved.editStep,
      goalAtFormulate: saved.goalAtFormulate ?? null,
      sequenceSelection,
      status: saved.status || 'idle',
    }
  }
  return defaultCampaignPanelState()
}
