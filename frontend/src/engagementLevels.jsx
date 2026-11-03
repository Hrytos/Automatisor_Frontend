export const engagementLevelColors = { high: '#52c41a', medium: '#faad14', low: '#f5222d' }

export function EngagementLevelSquare({ level, count }) {
  return (
    <div
      style={{
        width: 24,
        height: 24,
        borderRadius: 4,
        background: engagementLevelColors[level],
        color: '#fff',
        fontSize: 12,
        fontWeight: 'bold',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {count}
    </div>
  )
}
