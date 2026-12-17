export const brandNavy = '#030149'
export const brandOrange = '#F25C19'
export const navPanelTint = '#FFC857'
export const accentTint = '#FFFFFF'
export const chatBubbleTint = '#C7CEEA'
export const accentTintBorder = '#AEB8DE'
export const borderGray = '#D0D0D0'
export const cardShadow = '0 4px 12px rgba(0, 0, 0, 0.14), 0 1px 4px rgba(0, 0, 0, 0.10)'

export const pillTagStyle = {
  background: '#EDEEF2',
  color: 'rgba(0, 0, 0, 0.85)',
  border: '1px solid #D5D7DD',
  borderRadius: 999,
  padding: '2px 12px',
}

export const primaryTagStyle = {
  background: '#D7DCEF',
  color: 'rgba(0, 0, 0, 0.85)',
  border: 'none',
  borderRadius: 999,
  padding: '2px 12px',
}

export const syncedIcpTagStyle = {
  background: brandOrange,
  color: '#fff',
  border: 'none',
  borderRadius: 999,
  padding: '0 10px',
  marginInlineEnd: 0,
  lineHeight: '20px',
  fontSize: 12,
}

export const replyGreen = '#15803D'

/** "Reply received" status, used everywhere a reply is shown (outline green). */
export const replyReceivedTagStyle = {
  margin: 0,
  flexShrink: 0,
  background: 'rgba(22, 163, 74, 0.1)',
  color: replyGreen,
  border: '1px solid rgba(22, 163, 74, 0.3)',
  borderRadius: 999,
  padding: '4px 12px',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
}

/** Sequence stopped for a reason other than a reply (outline orange). */
export const sequenceStoppedTagStyle = {
  margin: 0,
  flexShrink: 0,
  background: 'rgba(242, 92, 25, 0.1)',
  color: brandOrange,
  border: '1px solid rgba(242, 92, 25, 0.28)',
  borderRadius: 999,
  padding: '4px 12px',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
}

/** "Coming soon" marker for features that are visible but not available yet. */
export const comingSoonTagStyle = {
  margin: 0,
  flexShrink: 0,
  background: 'rgba(242, 92, 25, 0.1)',
  color: brandOrange,
  border: '1px solid rgba(242, 92, 25, 0.28)',
  borderRadius: 999,
  padding: '2px 10px',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
}

export const avatarMaxStyle = {
  backgroundColor: '#fff',
  color: '#000',
  border: '1px solid #000',
}

export const circleTagStyle = {
  ...primaryTagStyle,
  borderRadius: '50%',
  padding: 0,
  width: 24,
  height: 24,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 11,
}
