import { createElement } from 'react'
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons'
import { brandOrange } from '../tagStyles.js'

function SortArrow({ direction, onClick, marginLeft = 6 }) {
  const Icon = direction === 'asc' ? ArrowUpOutlined : ArrowDownOutlined
  return (
    <Icon
      style={{
        cursor: onClick ? 'pointer' : undefined,
        marginLeft,
        color: direction ? brandOrange : undefined,
      }}
      onClick={
        onClick
          ? (event) => {
              event.stopPropagation()
              onClick()
            }
          : undefined
      }
    />
  )
}

/** Header sort control used on Facilities (Research, Solution Fit, IFP Fitment). */
export default function SortToggleIcon({ direction, onClick }) {
  return <SortArrow direction={direction} onClick={onClick} />
}

/** Ant Design column `sortIcon`, same arrow as the Facilities headers. */
export function columnSortIcon({ sortOrder }) {
  const direction = sortOrder === 'ascend' ? 'asc' : sortOrder === 'descend' ? 'desc' : null
  return createElement(SortArrow, { direction, marginLeft: 0 })
}
