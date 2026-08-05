// Hardcoded accounts roster for this POC — drives the Accounts page.
export const accountsDirectory = [
  {
    key: '1',
    name: 'Target',
    logo: 'https://logo.clearbit.com/target.com',
    facilitiesState: 'find',
    accountLevelSignals: [
      'Corporate level budget allocated',
      'C-level leadership change',
      'New initiative announced',
      'Modernization program funded',
    ],
    icpFit: 72,
    people: 134,
  },
  {
    key: '2',
    name: 'G&B Fulfillment',
    logo: null,
    facilitiesState: 'finding',
    accountLevelSignals: ['Chronic warehouse turnover', 'Rising overtime costs'],
    icpFit: 48,
    people: 61,
  },
  {
    key: '3',
    name: 'RBW Logistics',
    logo: null,
    facilitiesState: 'found',
    facilitiesCount: 3,
    accountLevelSignals: [],
    icpFit: 30,
    people: 22,
  },
]
