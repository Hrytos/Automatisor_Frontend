import {
  fetchFacilitiesDirectory,
  startDirectoryBackgroundJobs,
} from '../facilityResearch.js'

/**
 * Start account/site signals, insights, and fitment for the team portfolio.
 * Fire-and-forget — same batch as Facilities/Accounts pages. Safe to call more than once.
 */
export async function kickPortfolioResearchPipeline() {
  const rows = await fetchFacilitiesDirectory()
  startDirectoryBackgroundJobs(rows)
}

/** Non-blocking wrapper for wizard proceed handlers. */
export function kickPortfolioResearchPipelineInBackground() {
  void kickPortfolioResearchPipeline().catch((err) =>
    console.error('[onboarding] Portfolio research pipeline kick failed', err),
  )
}
