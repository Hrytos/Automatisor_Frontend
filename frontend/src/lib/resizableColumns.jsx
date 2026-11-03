import { useMemo, useState } from 'react'

function ResizableTitle({ width, onResize, children, ...rest }) {
  if (!width) return <th {...rest}>{children}</th>

  return (
    <th {...rest} style={{ ...rest.style, position: 'relative', width }}>
      {children}
      <span
        className="table-col-resize"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const startX = e.clientX
          const startWidth = width
          const onMove = (ev) => onResize(Math.max(64, startWidth + ev.clientX - startX))
          const onUp = () => {
            document.removeEventListener('mousemove', onMove)
            document.removeEventListener('mouseup', onUp)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
          }
          document.body.style.cursor = 'col-resize'
          document.body.style.userSelect = 'none'
          document.addEventListener('mousemove', onMove)
          document.addEventListener('mouseup', onUp)
        }}
      />
    </th>
  )
}

export function useResizableColumns(baseColumns) {
  const [widths, setWidths] = useState({})

  return useMemo(
    () =>
      baseColumns.map((col) => {
        const width = widths[col.key] ?? col.width
        if (!width) return col
        return {
          ...col,
          width,
          onHeaderCell: () => ({
            width,
            onResize: (next) => setWidths((prev) => ({ ...prev, [col.key]: next })),
          }),
        }
      }),
    [baseColumns, widths],
  )
}

export const resizableTableComponents = {
  header: { cell: ResizableTitle },
}
