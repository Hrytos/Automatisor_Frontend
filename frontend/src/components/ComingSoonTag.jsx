import { Tag } from 'antd'
import { comingSoonTagStyle } from '../tagStyles.js'

/** Shared "Coming soon" tag. Use it anywhere a feature is shown but cannot be used yet. */
export default function ComingSoonTag({ label = 'Coming soon', style }) {
  return <Tag style={{ ...comingSoonTagStyle, ...style }}>{label}</Tag>
}
