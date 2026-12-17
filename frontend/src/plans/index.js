export { mergeEntitlements, isWithinLimit, canAddMore } from './mergeEntitlements.js'
export { PlanLimitError, assertCanSaveSolutionCount } from './assertPlan.js'
export { getTrialStatus, isTrialExpired } from './trialExpiry.js'
export {
  getPeopleDepartmentFilter,
  filterPeopleByDepartment,
  filterPeopleForPlan,
  isAccountPeopleVisible,
} from './peopleFilter.js'
export { getSeedPortfolioIdSets, isSeedAccount, isSeedSite } from './seedPortfolio.js'
export { getTeamPlanUsage } from './usage.js'
export {
  getTeamPlanContext,
  refreshTeamPlanContext,
  hasIntegration,
  hasFeature,
} from './resolveTeamPlan.js'
export {
  getTeamProcessingEligibility,
  isAccountProcessingEligible,
  isSiteProcessingEligible,
  canRequestSiteResearch,
  siteCatalogRequestGate,
  canProcessSiteResearch,
  loadCanProcessSiteResearch,
  loadProcessingEligibility,
  clearProcessingEligibilityCache,
} from './processingEligibility.js'
export {
  buildProcessingEligibilityFromLinks,
  computeEligibleIds,
  sortLinksByFifo,
  countQueued,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
  isFacilityProcessingEligible,
  isFacilityPlanQueued,
  isAccountPlanQueued,
  normalizeFacilitySiteId,
  processingGateFromPlanContext,
} from './processingSlots.js'
export { loadTeamPortfolioLinks } from './portfolioLinks.js'
export { backfillQueuedPortfolioProcessing } from './backfillProcessing.js'
export {
  planLimitsActive,
  getResourceCapacity,
  formatCapacityHint,
  formatAddAccountSuccess,
  formatAddFacilitiesSuccess,
  formatAddFacilitySuccess,
  formatRequestSiteSuccess,
  formatResearchConfirm,
  formatResearchQueuedMessage,
  formatResearchSlotUsage,
  isResourceEligible,
} from './planUserMessages.js'
