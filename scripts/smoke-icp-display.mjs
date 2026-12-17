import { normalizeCriteriaDisplay } from '../src/lib/icpCriteriaDisplayModel.js'

const fixture = {
  cards: [
    {
      id: 'shifts',
      label: 'Shifts',
      value: '2+ shifts',
      detail: '',
      rules: [
        { kind: 'evidence', text: 'Site-level or account-level' },
        { kind: 'exclude', text: 'One shift only' },
      ],
    },
  ],
}

const normalized = normalizeCriteriaDisplay(fixture)
if (!normalized?.cards?.length) {
  console.error('smoke-icp-display: normalize failed')
  process.exit(1)
}
if (normalized.cards[0].rules.length !== 2) {
  console.error('smoke-icp-display: rules not preserved')
  process.exit(1)
}

console.log('smoke-icp-display: ok')