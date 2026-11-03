/** Matches Accounts table — bold processed count, regular /total. */
export default function FacilitiesCountLabel({ processed = 0, total = 0 }) {
  if (total <= 0) return '0'
  return (
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
      <span style={{ fontSize: '1.15em', fontWeight: 600, lineHeight: 1 }}>{processed}</span>
      <span style={{ fontWeight: 500 }}>/{total}</span>
    </span>
  )
}
