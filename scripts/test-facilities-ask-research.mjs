/**
 * Portfolio Ask research formatting.
 * Run: node scripts/test-facilities-ask-research.mjs
 */

import { formatFacilitiesResearch, selectFacilitiesResearch } from '../src/lib/facilitiesAskResearch.js'

let failed = 0

function ok(label, condition) {
  if (condition) {
    console.log(`ok  ${label}`)
    return
  }
  failed += 1
  console.error(`FAIL ${label}`)
}

const names = new Map([
  ['a1', 'GEODIS'],
  ['a2', 'Target'],
])

const company = {
  high: {
    sections: [
      {
        section_title: 'Network',
        items: [{ rows: [{ label: 'DCs', value: '40', description: '' }] }],
      },
    ],
  },
}

const site = {
  high: {
    sections: [
      {
        section_title: 'Building',
        items: [{ rows: [{ label: 'Docks', value: '47', description: '' }] }],
      },
    ],
  },
}

const text = formatFacilitiesResearch(
  [
    { site_id: 's2', account_id: 'a1', site_address: '1009 Hixson Blvd', account_level_context: company, site_level_context: site },
    { site_id: 's1', account_id: 'a1', site_address: '1000 Darrell Waltrip Dr', account_level_context: company, site_level_context: {} },
    { site_id: 's3', account_id: 'a2', site_address: '2050 E Beamer St', account_level_context: {}, site_level_context: {} },
    { site_id: null, account_id: 'a2', site_address: 'skip me' },
  ],
  names,
)

ok('drops rows without a site', !text.includes('skip me'))
ok('sorts company then address', text.indexOf('1000 Darrell') < text.indexOf('1009 Hixson'))
ok('target follows geodis', text.indexOf('GEODIS') < text.indexOf('Target'))
ok('company facts appear once', text.split('[Network] DCs: 40').length === 2)
ok('second site points at shared company research', text.includes('Same company research as the other GEODIS facilities'))
ok('unready site is marked', text.includes('Research for this facility is not ready'))
ok('ready site keeps its own docks', text.includes('[Building] Docks: 47'))
ok('empty portfolio', formatFacilitiesResearch([], names).includes('No facilities'))

const rows = [
  {
    site_id: 's2',
    account_id: 'a1',
    site_address: '1009 Hixson Blvd, Lebanon, TN',
    account_level_context: company,
    site_level_context: {
      high: site.high,
      all: {
        sections: [
          {
            section_title: 'Workforce',
            items: [{ rows: [{ label: 'Overtime', value: 'estimated', description: '' }] }],
          },
        ],
      },
    },
  },
  {
    site_id: 's1',
    account_id: 'a1',
    site_address: '1000 Darrell Waltrip Dr, Lebanon, TN',
    account_level_context: company,
    site_level_context: {
      high: {
        sections: [
          {
            section_title: 'Workforce',
            items: [{ rows: [{ label: 'Headcount', value: '200', description: '' }] }],
          },
        ],
      },
    },
  },
  {
    site_id: 's3',
    account_id: 'a2',
    site_address: '2050 E Beamer St, Woodland, CA',
    account_level_context: {},
    site_level_context: {
      high: {
        sections: [
          {
            section_title: 'Building',
            items: [{ rows: [{ label: 'Square feet', value: '500000', description: '' }] }],
          },
        ],
      },
    },
  },
]

const named = selectFacilitiesResearch(rows, names, 'How many docks does the Hixson site have?')
ok('named query expands Hixson', named.includes('[Building] Docks: 47'))
ok('named query leaves Woodland unexpanded', named.includes('2050 E Beamer') && named.includes('Not expanded for this question'))
ok('named query does not pull Woodland square feet into the answer packet', !named.includes('Square feet'))

const topic = selectFacilitiesResearch(rows, names, 'Where is labour pressure?')
ok('topic query keeps headcount', topic.includes('[Workforce] Headcount: 200'))
ok('topic query keeps the overtime synonym', topic.includes('[Workforce] Overtime: estimated'))
ok('topic query drops docks', !topic.includes('Docks: 47'))
ok('topic query drops square feet', !topic.includes('Square feet'))

const thin = selectFacilitiesResearch(rows, names, 'Which 3 facilities should I focus on?')
ok('portfolio query keeps a verified fact from each ready site', thin.includes('Headcount: 200') && thin.includes('Docks: 47') && thin.includes('Square feet'))
ok('portfolio query leaves estimates out', !thin.includes('Overtime: estimated'))

if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
