// Hardcoded ICP segment roster for this POC — drives the Discover page.
export const icpSegments = [
  {
    key: '1',
    segment: 'Site leaders at F500 retail with acute peak picking pressure',
    fitment: 'High',
    accounts: 4,
    facilitiesActive: 5,
    facilitiesTotal: 29,
    peopleActive: 31,
    peopleTotal: 134,
    criteria:
      'Identify fortune 500 retail companies in the US with more than 40% peak pressure in picking operations over the last 3 years',
  },
  {
    key: '2',
    segment: 'Distribution directors at 3PLs expanding regional DC footprint',
    fitment: 'Medium',
    accounts: 3,
    facilitiesActive: 2,
    facilitiesTotal: 17,
    peopleActive: 12,
    peopleTotal: 58,
    criteria:
      'Identify 3PL companies in the US that have opened or announced new regional distribution centers within the last 2 years',
  },
  {
    key: '3',
    segment: 'Ops leaders at manufacturers with chronic warehouse turnover',
    fitment: 'Low',
    accounts: 2,
    facilitiesActive: 1,
    facilitiesTotal: 9,
    peopleActive: 6,
    peopleTotal: 22,
    criteria:
      'Identify manufacturing companies in the US with warehouse staff turnover above 30% annually over the last year',
  },
]
