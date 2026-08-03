// Hardcoded facility research findings for this POC — drives the Facility Research page.
export const facilityResearchFields = [
  // Account Identity
  {
    group: 'Account Identity',
    field: 'Corporate automation investment posture',
    value: 'Actively evaluating warehouse automation vendors company-wide.',
    description:
      "Public earnings calls and investor updates reference a multi-year initiative to modernize distribution infrastructure, with automation and robotics called out as a strategic priority across the account's network.",
    scope: 'Account',
    confidence: 'Medium',
  },
  {
    group: 'Account Identity',
    field: 'Financial health of parent account',
    value: 'Stable revenue growth with continued capital expenditure on logistics.',
    description:
      'Recent filings show consistent double-digit growth in the logistics and supply chain segment, with capital expenditure guidance reaffirmed for the upcoming fiscal year, supporting continued investment capacity.',
    scope: 'Account',
    confidence: 'High',
  },
  {
    group: 'Account Identity',
    field: 'Recent M&A or divestiture activity',
    value: 'No divestitures reported; one small logistics-tech acquisition in the past year.',
    description:
      'Press releases and trade publications reference the acquisition of a small last-mile routing software provider, intended to complement existing distribution operations rather than signal broader portfolio change.',
    scope: 'Account',
    confidence: 'Medium',
  },
  // Facility Profile
  {
    group: 'Facility Profile',
    field: 'Primary warehouse operation type(s)',
    value: 'Regional distribution center focused on replenishment; fulfillment operations discontinued.',
    description:
      'The facility at 7551 W. Morris St. in Indianapolis operates primarily as a regional distribution center focused on replenishment, while fulfillment operations have been discontinued. The site has been identified as a distribution center in various reports, and it previously included fulfillment tasks, which are now being closed. The regional replenishment operation remains fully operational, as confirmed by multiple sources, including WARN notices and local news articles.',
    scope: 'Site',
    confidence: 'High',
  },
  {
    group: 'Facility Profile',
    field: 'Headcount trend (last 12 months)',
    value: 'Net reduction of roughly 40 roles following the fulfillment wind-down.',
    description:
      'WARN filings and local job postings indicate a phased reduction in fulfillment-related headcount over the past year, while replenishment and distribution roles have remained stable or grown slightly to absorb volume shifts.',
    scope: 'Site',
    confidence: 'High',
  },
  {
    group: 'Facility Profile',
    field: 'Facility size and dock door count',
    value: 'Approximately 620,000 sq ft with 58 dock doors.',
    description:
      'County property records and commercial real estate listings place the facility at roughly 620,000 square feet, with dock door counts consistent with a regional distribution operation of this scale.',
    scope: 'Site',
    confidence: 'Medium',
  },
  {
    group: 'Facility Profile',
    field: 'Shift structure and hours of operation',
    value: 'Two fixed shifts, Monday through Saturday, with seasonal third-shift additions.',
    description:
      'Job postings and local staffing agency listings consistently reference a two-shift schedule, with a temporary third shift added during peak replenishment periods in Q4.',
    scope: 'Site',
    confidence: 'Medium',
  },
  // Labor & Workforce
  {
    group: 'Labor & Workforce',
    field: 'Open requisitions for warehouse roles',
    value: '12 active postings for material handlers and forklift operators.',
    description:
      'Job boards show a sustained volume of open requisitions for material handling and equipment operation roles, consistent with ongoing turnover rather than a one-time hiring event.',
    scope: 'Site',
    confidence: 'High',
  },
  {
    group: 'Labor & Workforce',
    field: 'Union representation status',
    value: 'No union representation identified at this site.',
    description:
      'No collective bargaining agreements, union filings, or organizing activity were found referencing this facility, based on available public labor relations records.',
    scope: 'Site',
    confidence: 'Medium',
  },
  {
    group: 'Labor & Workforce',
    field: 'Overtime reliance trend',
    value: 'Overtime hours up an estimated 18% year-over-year.',
    description:
      'Local reporting and staffing agency commentary point to increased overtime authorization to cover replenishment volume, correlating with the headcount reduction from the fulfillment wind-down.',
    scope: 'Site',
    confidence: 'Medium',
  },
  // Infrastructure & Technology
  {
    group: 'Infrastructure & Technology',
    field: 'WMS platform currently in use',
    value: 'Legacy on-premise warehouse management system, vendor unconfirmed.',
    description:
      'Job postings referencing "WMS experience required" and integration-related contractor listings suggest an older, on-premise warehouse management system still in active use at this site.',
    scope: 'Site',
    confidence: 'Low',
  },
  {
    group: 'Infrastructure & Technology',
    field: 'Automation equipment currently deployed',
    value: 'Conveyor and basic sortation only; no robotics identified.',
    description:
      'Facility photos, local news coverage, and job descriptions reference conveyor-based material flow and manual sortation, with no evidence of robotic picking or autonomous mobile robots on site.',
    scope: 'Site',
    confidence: 'Medium',
  },
  // Customer & Service Signals
  {
    group: 'Customer & Service Signals',
    field: 'On-time delivery performance trend',
    value: 'Slight decline in on-time replenishment performance over the past two quarters.',
    description:
      'Retail partner scorecards referenced in trade press and regional news suggest a modest dip in on-time replenishment delivery, occurring alongside the reported staffing reductions.',
    scope: 'Site',
    confidence: 'Low',
  },
  {
    group: 'Customer & Service Signals',
    field: 'Customer complaint themes tied to fulfillment',
    value: 'Order accuracy complaints elevated during the fulfillment transition period.',
    description:
      'Review of customer feedback channels shows a temporary rise in order accuracy and delay-related complaints during the transition away from on-site fulfillment, with volumes normalizing more recently.',
    scope: 'Site',
    confidence: 'Medium',
  },
]
