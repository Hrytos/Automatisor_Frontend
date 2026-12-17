/**
 * Which research button a site shows for this team. Every screen (Discover,
 * Facilities, the account panel) uses this, so they always agree.
 *
 *   'request'  not in the team, only saved, or nothing started yet → Research / Request
 *   'queued'   this team requested it, but the plan's research limit is full
 *   'running'  this team requested it and research is going → ETA countdown
 *   'done'     this team requested it and the research is ready → View
 *
 * Only this team's own request counts. Research another team asked for shows
 * here only after this team requests it too (it then opens at once, as View).
 */

export const RESEARCH_STATE = {
  REQUEST: 'request',
  QUEUED: 'queued',
  RUNNING: 'running',
  DONE: 'done',
}

/**
 * The team saved the site but never asked for research.
 * `requestedAt` is the team link's research_requested_at: null = only saved,
 * undefined = the column is not there yet (then every linked site counts as
 * requested, the old rule).
 */
export function isSavedOnly(requestedAt) {
  return requestedAt === null
}

/**
 * @param {object} site
 * @param {boolean} site.inTeam       the site is in this team's Facilities
 * @param {string|null|undefined} site.requestedAt  see isSavedOnly
 * @param {boolean} site.planQueued   over the plan limit (from processingSlots)
 * @param {string} site.status        '' | 'running' | 'done'
 */
export function siteResearchState({ inTeam, requestedAt, planQueued, status }) {
  if (!inTeam || isSavedOnly(requestedAt)) return RESEARCH_STATE.REQUEST
  if (planQueued) return RESEARCH_STATE.QUEUED
  if (status === 'done') return RESEARCH_STATE.DONE
  if (status === 'running') return RESEARCH_STATE.RUNNING
  return RESEARCH_STATE.REQUEST
}
