import { LockOutlined } from '@ant-design/icons'
import { Button } from 'antd'
import { signOut } from './api/auth.js'
import { brandNavy } from './tagStyles.js'

/** Shown in-app when onboarding is done but access_enabled is still false. */
function AccessPendingBanner({ email }) {
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
        marginBottom: 16,
        padding: '12px 16px',
        borderRadius: 8,
        border: '1px solid #d9d9d9',
        background: '#fafafa',
        color: brandNavy,
        fontSize: 14,
        lineHeight: 1.5,
      }}
    >
      <LockOutlined style={{ fontSize: 16, flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 200 }}>
        <strong>Access pending approval.</strong> You can explore the app, but actions stay disabled until
        Automatisor enables your account
        {email ? ` (${email})` : ''}.
      </span>
      <Button
        size="small"
        onClick={() => signOut().catch((err) => console.error('Failed to log out', err))}
      >
        Sign out
      </Button>
    </div>
  )
}

export default AccessPendingBanner
