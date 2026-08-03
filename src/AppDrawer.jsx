import { Drawer } from 'antd'

// Every side panel in the app should default to 70% width unless a caller
// explicitly sets size/width (or styles.wrapper.width), which always wins.
function AppDrawer({ size, width, styles, ...props }) {
  const hasExplicitWidth = size !== undefined || width !== undefined || styles?.wrapper?.width !== undefined

  return <Drawer size={hasExplicitWidth ? size : '70%'} width={width} styles={styles} {...props} />
}

export default AppDrawer
