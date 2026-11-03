/**
 * Portfolio table cell state — pure logic tests.
 * Run: node scripts/test-portfolio-cell-state.mjs
 */

import {
  CELL_STATE,
  buildAccountProcessingFlags,
  formatAccountFacilitiesLabel,
  resolvePortfolioCellState,
  siteNeedsFitmentBackfill,
  summarizeAccountSiteActivity,
} from '../frontend/src/lib/portfolioCellState.js'
import { resolvePreAssessmentStatus } from '../frontend/src/lib/facilityResearchState.js'

let passed = 0
let failed = 0

function ok(label, condition) {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${label}`)
  } else {
    failed += 1
    console.log(`  ✗ ${label}`)
  }
}

console.log('portfolioCellState')

ok(
  'account signals processing when context exists but no signals',
  buildAccountProcessingFlags({
    accountResearchRow: { account_level_context: { summary: 'x' }, account_level_signals: {} },
    accountSignals: [],
    facilitiesCount: 0,
    solutionFitCounts: {},
    icpFitCounts: {},
    siteActivity: {},
    hasIcpSegments: true,
    planQueued: false,
  }).accountSignalsProcessing === true,
)

ok(
  'solution fit stays empty while research is still in the ETA window',
  (() => {
    const flags = buildAccountProcessingFlags({
      accountResearchRow: { account_level_context: { summary: 'x' } },
      accountSignals: ['Signal A'],
      facilitiesCount: 3,
      solutionFitCounts: {},
      icpFitCounts: {},
      siteActivity: { running: 1, pendingFit: 0, pendingIcp: 0, icpProcessing: 0, done: 0, queued: 2, total: 3 },
      hasIcpSegments: true,
      planQueued: false,
    })
    return (
      flags.solutionFitProcessing === false &&
      flags.icpFitProcessing === false &&
      flags.researchWindowOnly === true &&
      resolvePortfolioCellState({
        kind: 'solutionFit',
        row: { facilitiesCount: 3, portfolioFacilitiesCount: 3, solutionFitCounts: {} },
        processing: flags,
      }) === CELL_STATE.EMPTY &&
      resolvePortfolioCellState({
        kind: 'icpFit',
        row: { facilitiesCount: 3, portfolioFacilitiesCount: 3, icpFitCounts: {} },
        processing: flags,
        hasIcpSegments: true,
      }) === CELL_STATE.EMPTY
    )
  })(),
)

ok(
  'plan queued overrides to queued cell state',
  resolvePortfolioCellState({
    kind: 'solutionFit',
    row: { facilitiesCount: 2, solutionFitCounts: {} },
    processing: { solutionFitProcessing: true },
    planQueued: true,
  }) === CELL_STATE.QUEUED,
)

ok(
  'solution fit ready when counts exist',
  resolvePortfolioCellState({
    kind: 'solutionFit',
    row: { facilitiesCount: 2, solutionFitCounts: { Yes: 1, Maybe: 0, No: 0 } },
    processing: {},
  }) === CELL_STATE.READY,
)

ok(
  'solution fit empty when no facilities',
  resolvePortfolioCellState({
    kind: 'solutionFit',
    row: { facilitiesCount: 0, solutionFitCounts: {} },
    processing: { accountSignalsProcessing: false },
  }) === CELL_STATE.EMPTY,
)

ok(
  'facility solution fit processing while running',
  resolvePortfolioCellState({
    kind: 'facilitySolutionFit',
    row: { preAssessmentStatus: 'running', researchReady: false, fitment: null },
  }) === CELL_STATE.PROCESSING,
)

ok(
  'facility icp processing when icpProcessing flag set',
  resolvePortfolioCellState({
    kind: 'facilityIcpFit',
    row: {
      icpProcessing: true,
      researchReady: true,
      preAssessmentStatus: 'done',
      icpScoredAt: null,
      icpFitCounts: {},
    },
    hasIcpSegments: true,
  }) === CELL_STATE.PROCESSING,
)

ok(
  'facility icp queued overrides stale icpProcessing flag',
  resolvePortfolioCellState({
    kind: 'facilityIcpFit',
    row: {
      planQueued: true,
      icpProcessing: true,
      researchReady: true,
      preAssessmentStatus: 'done',
      icpScoredAt: null,
      icpFitCounts: {},
    },
    hasIcpSegments: true,
  }) === CELL_STATE.QUEUED,
)

ok(
  'summarizeAccountSiteActivity counts running sites',
  summarizeAccountSiteActivity(
    ['site-1'],
    new Map([['site-1', { preAssessmentStatus: 'running' }]]),
    [],
  ).running === 1,
)

ok(
  'platform done + merged site/account context resolves to done (not running)',
  resolvePreAssessmentStatus('done', {
    site_id: 'site-1',
    site_level_context: { summary: 'site ready' },
    account_level_context: { summary: 'account ready' },
  }) === 'done',
)

ok(
  'running site with saved site and account research resolves to done',
  resolvePreAssessmentStatus('running', {
    site_id: 'site-1',
    site_level_context: { summary: 'site ready' },
    account_level_context: { summary: 'account ready' },
  }) === 'done' &&
    resolvePreAssessmentStatus('running', {
      site_id: 'site-1',
      site_report: { operations: 'picking' },
      account_report: { overview: 'account' },
    }) === 'done',
)

ok(
  'running site without research stays running',
  resolvePreAssessmentStatus('running', {
    site_id: 'site-1',
    site_level_context: {},
    account_level_context: {},
  }) === 'running',
)

ok(
  'summarizeAccountSiteActivity counts done when platform metadata done and research merged',
  summarizeAccountSiteActivity(
    ['site-1'],
    new Map([['site-1', { preAssessmentStatus: 'done', fitment: 'Yes' }]]),
    [
      {
        site_id: 'site-1',
        site_level_context: { summary: 'site ready' },
        account_level_context: { summary: 'account ready' },
        solution_fit: { fitment: 'Yes' },
      },
    ],
    { solutionReady: true },
  ).done === 1 && summarizeAccountSiteActivity(
    ['site-1'],
    new Map([['site-1', { preAssessmentStatus: 'done', fitment: 'Yes' }]]),
    [
      {
        site_id: 'site-1',
        site_level_context: { summary: 'site ready' },
        account_level_context: { summary: 'account ready' },
        solution_fit: { fitment: 'Yes' },
      },
    ],
    { solutionReady: true },
  ).running === 0,
)

ok(
  'summarizeAccountSiteActivity ignores platform fitment when solution not ready',
  summarizeAccountSiteActivity(
    ['site-1'],
    new Map([['site-1', { preAssessmentStatus: 'done', fitment: 'No' }]]),
    [
      {
        site_id: 'site-1',
        site_level_context: { summary: 'site ready' },
        account_level_context: { summary: 'account ready' },
        solution_fit: {},
      },
    ],
    { solutionReady: false },
  ).pendingFit === 1,
)

ok(
  'siteNeedsFitmentBackfill when done + researchReady + no verdict',
  siteNeedsFitmentBackfill({
    preAssessmentStatus: 'done',
    researchReady: true,
    fitment: null,
  }) === true,
)

ok(
  'siteNeedsFitmentBackfill false when fitment verdict exists',
  siteNeedsFitmentBackfill({
    preAssessmentStatus: 'done',
    researchReady: true,
    fitment: 'Yes',
  }) === false,
)

ok(
  'formatAccountFacilitiesLabel shows processed from catalog total',
  formatAccountFacilitiesLabel({
    facilitiesCount: 47,
    siteActivity: { done: 3 },
  }) === '3/47',
)

ok(
  'formatAccountFacilitiesLabel zero total',
  formatAccountFacilitiesLabel({ facilitiesCount: 0, siteActivity: { done: 0 } }) === '0',
)

ok(
  'queued site with saved research does not count as a processed facility',
  (() => {
    const summary = summarizeAccountSiteActivity(
      ['site-1', 'site-2'],
      new Map([
        ['site-1', { preAssessmentStatus: 'done' }],
        ['site-2', { preAssessmentStatus: 'done' }],
      ]),
      [
        {
          site_id: 'site-1',
          site_level_context: { summary: 'site ready' },
          account_level_context: { summary: 'account ready' },
          solution_fit: {},
        },
        {
          site_id: 'site-2',
          site_level_context: { summary: 'site ready' },
          account_level_context: { summary: 'account ready' },
          solution_fit: { fitment: 'Yes' },
        },
      ],
      { solutionReady: true, queuedSiteIds: new Set(['site-1']) },
    )
    return summary.done === 1 && summary.queued === 1 && summary.pendingFit === 0
  })(),
)

ok(
  'account solution fit stays queued when every site is waiting on a slot',
  buildAccountProcessingFlags({
    accountResearchRow: { account_level_context: { summary: 'x' }, account_level_signals: { a: 1 } },
    accountSignals: ['Signal A'],
    facilitiesCount: 2,
    solutionFitCounts: {},
    icpFitCounts: {},
    siteActivity: { running: 0, pendingFit: 0, pendingIcp: 0, icpProcessing: 0, done: 1, queued: 2, queuedDone: 1, total: 2 },
    hasIcpSegments: true,
    planQueued: false,
  }).solutionFitProcessing === false &&
    buildAccountProcessingFlags({
      accountResearchRow: { account_level_context: { summary: 'x' }, account_level_signals: { a: 1 } },
      accountSignals: ['Signal A'],
      facilitiesCount: 2,
      solutionFitCounts: {},
      icpFitCounts: {},
      siteActivity: { running: 0, pendingFit: 0, pendingIcp: 0, icpProcessing: 0, done: 1, queued: 2, queuedDone: 1, total: 2 },
      hasIcpSegments: true,
      planQueued: false,
    }).sitesBlockedByQueue === true,
)

ok(
  'solution fit cell is empty when sites are outside the plan slot',
  resolvePortfolioCellState({
    kind: 'solutionFit',
    row: { facilitiesCount: 2, portfolioFacilitiesCount: 2, solutionFitCounts: { Yes: 1, Maybe: 0, No: 0 } },
    processing: { solutionFitProcessing: false, accountSignalsProcessing: false, sitesBlockedByQueue: true },
    planQueued: false,
  }) === CELL_STATE.EMPTY,
)

ok(
  'ifp cell is empty when sites are outside the plan slot',
  resolvePortfolioCellState({
    kind: 'icpFit',
    row: { facilitiesCount: 2, portfolioFacilitiesCount: 2, icpFitCounts: { High: 1, Medium: 0, Low: 2 } },
    processing: {
      accountSignalsProcessing: false,
      icpFitProcessing: false,
      solutionFitProcessing: false,
      sitesBlockedByQueue: true,
    },
    hasIcpSegments: true,
    planQueued: false,
  }) === CELL_STATE.EMPTY,
)

ok(
  'queued facility hides an existing solution fit verdict',
  resolvePortfolioCellState({
    kind: 'facilitySolutionFit',
    row: { planQueued: true, preAssessmentStatus: 'done', fitment: 'Yes', researchReady: true },
  }) === CELL_STATE.QUEUED,
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
