import { Spin } from 'antd'

/** Centered page/panel spinner — same Ant Design Spin used across the app. */
function AppSpin({ tip } = {}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        width: '100%',
        minHeight: 160,
        padding: 48,
      }}
    >
      <Spin tip={tip} />
    </div>
  )
}

export default AppSpin
