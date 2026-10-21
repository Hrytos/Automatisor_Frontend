import assert from 'node:assert/strict'
import { validateEvidenceFields } from '../src/lib/signalEvidenceValidate.js'
import { extractAccountInsights } from '../src/services/insightExtraction.js'
import { legacySignalsWithoutEvidence } from '../src/lib/signalsPairState.js'

const context = {
  high: {
    sections: [
      {
        section_title: 'Labor',
        items: [
          {
            table_type: 'key_value',
            rows: [
              {
                label: 'Warehouse hiring volume',
                value: 'Seasonal surge',
                description: 'Multiple open warehouse roles',
              },
            ],
          },
        ],
      },
    ],
  },
}

const signals = [
  {
    signal: 'Labor pressure',
    description: 'Hiring indicates demand',
    costOfNotAutomating: 'Manual work continues',
    risk: 'High',
    confidence: 'High',
    evidenceFields: ['Warehouse hiring volume', 'Unknown label'],
  },
]

const validated = validateEvidenceFields(signals, { report: {}, context, scope: 'account' })
assert.equal(validated.length, 1, 'keeps signal when at least one evidence field resolves')
assert.deepEqual(validated[0].evidenceFields, ['Warehouse hiring volume'])

const insights = extractAccountInsights({
  signals: validated,
  accountReport: {},
  accountContext: context,
})
assert.equal(insights.length, 1)
assert.equal(insights[0].signal, 'Labor pressure')
assert.equal(insights[0].field, 'Warehouse hiring volume')

assert.equal(legacySignalsWithoutEvidence([{ signal: 'A', evidenceFields: ['x'] }]), false)
assert.equal(legacySignalsWithoutEvidence([{ signal: 'A' }]), true)

console.log('PASSED — signals/insights run')
