import { Tooltip } from 'antd'
import { brandOrange } from './tagStyles.js'

export const ICP_FIT_BANDS = [
  { key: 'High', color: '#389e0d' },
  { key: 'Medium', color: brandOrange },
  { key: 'Low', color: '#cf1322' },
]

export const SOLUTION_FIT_BANDS = [
  { key: 'Yes', color: '#389e0d' },
  { key: 'Maybe', color: brandOrange },
  { key: 'No', color: '#cf1322' },
]

export const SOLUTION_FIT_COLOR = {
  Yes: '#389e0d',
  Maybe: brandOrange,
  No: '#cf1322',
}

export const SOLUTION_FIT_TAG = { Yes: 'green', Maybe: 'gold', No: 'red' }

export const SOLUTION_FIT_FILTERS = [
  { text: 'Yes', value: 'Yes' },
  { text: 'Maybe', value: 'Maybe' },
  { text: 'No', value: 'No' },
]

const FIT_BAR_HEIGHT = 22

export function hasFitCounts(counts, bands) {
  return bands.some(({ key }) => (counts?.[key] || 0) > 0)
}

export function FitCountBars({ counts, bands }) {
  const values = bands.map(({ key }) => counts?.[key] || 0)
  const max = Math.max(0, ...values)
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        gap: 4,
        height: FIT_BAR_HEIGHT,
      }}
    >
      {bands.map(({ key, color }, i) => {
        const count = values[i]
        const height = max > 0 && count > 0 ? Math.max(6, Math.round((count / max) * FIT_BAR_HEIGHT)) : 3
        return (
          <Tooltip key={key} title={`${key}: ${count}`}>
            <span
              style={{
                display: 'block',
                width: 8,
                height,
                borderRadius: 1,
                background: count > 0 ? color : '#d9d9d9',
              }}
            />
          </Tooltip>
        )
      })}
    </div>
  )
}

export function FitCell({ children, onClick }) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        width: '100%',
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      {children}
    </div>
  )
}
