import { Modal } from 'antd'
import { formatResearchConfirm } from '../plans/index.js'

/**
 * Ask before Request / Research: says how many plan slots are used and what
 * this click will use. Resolves true to go ahead, false on Cancel.
 */
export function confirmResearch(planContext, count = 1) {
  const { title, body, okText } = formatResearchConfirm(planContext, count)
  return new Promise((resolve) => {
    Modal.confirm({
      title,
      content: body,
      okText,
      cancelText: 'Cancel',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    })
  })
}
