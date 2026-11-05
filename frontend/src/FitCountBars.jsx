const FIT_GOLD = '#d48806'

export const ICP_FIT_BANDS = [
  { key: 'High', color: '#389e0d' },
  { key: 'Medium', color: FIT_GOLD },
  { key: 'Low', color: '#cf1322' },
]

export const SOLUTION_FIT_BANDS = [
  { key: 'Yes', color: '#389e0d' },
  { key: 'Maybe', color: FIT_GOLD },
  { key: 'No', color: '#cf1322' },
]

export const SOLUTION_FIT_COLOR = {
  Yes: '#389e0d',
  Maybe: FIT_GOLD,
  No: '#cf1322',
}

export const SOLUTION_FIT_TAG = { Yes: 'green', Maybe: 'gold', No: 'red' }
export const ICP_FIT_TAG = { High: 'green', Medium: 'gold', Low: 'red' }

export const SOLUTION_FIT_FILTERS = [
  { text: 'Yes', value: 'Yes' },
  { text: 'Maybe', value: 'Maybe' },
  { text: 'No', value: 'No' },
]

export const ICP_FIT_FILTERS = [
  { text: 'High', value: 'High' },
  { text: 'Medium', value: 'Medium' },
  { text: 'Low', value: 'Low' },
]

const BAR_WIDTH = 28
const BAR_MAX_HEIGHT = 22
const LABEL_HEIGHT = 14
const MIN_INNER_LABEL_HEIGHT = 16

export function hasFitCounts(counts, bands) {
  return bands.some(({ key }) => (counts?.[key] || 0) > 0)
}

function FitBarLabel({ count, color, inside }) {
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        lineHeight: `${LABEL_HEIGHT}px`,
        fontVariantNumeric: 'tabular-nums',
        color: inside ? '#fff' : color,
      }}
    >
      {count}
    </span>
  )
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
        gap: 6,
        height: BAR_MAX_HEIGHT + LABEL_HEIGHT,
      }}
    >
      {bands.map(({ key, color }, i) => {
        const count = values[i]
        const height = max > 0 && count > 0 ? Math.max(6, Math.round((count / max) * BAR_MAX_HEIGHT)) : 3
        const inside = count > 0 && height >= MIN_INNER_LABEL_HEIGHT
        const labelColor = count > 0 ? color : 'rgba(0,0,0,0.45)'
        return (
          <div
            key={key}
            style={{
              width: BAR_WIDTH,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'flex-end',
            }}
          >
            {!inside && <FitBarLabel count={count} color={labelColor} />}
            <span
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '100%',
                height,
                borderRadius: 2,
                background: count > 0 ? color : '#d9d9d9',
              }}
            >
              {inside && <FitBarLabel count={count} color={labelColor} inside />}
            </span>
          </div>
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
