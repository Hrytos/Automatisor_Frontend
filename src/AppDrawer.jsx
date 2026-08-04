import { Drawer } from 'antd'

// Every side panel in the app should default to 70% width unless a caller
// explicitly sets size/width (or styles.wrapper.width), which always wins.
// Ant Design 6 deprecated `width` — map it to `size` and never forward `width`.
function AppDrawer({ size, width, styles, ...props }) {
  const resolvedSize =
    size !== undefined
      ? size
      : width !== undefined
        ? width
        : styles?.wrapper?.width !== undefined
          ? undefined
          : '70%'

  return <Drawer {...props} styles={styles} {...(resolvedSize !== undefined ? { size: resolvedSize } : {})} />
}

export default AppDrawer
