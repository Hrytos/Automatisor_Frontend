/** Map a timeline email node key to launch send_step.step_index (emails only, in order). */
export function emailStepIndexInSequence(sequence, nodeKey) {
  let index = 0
  for (const node of sequence || []) {
    if (node?.key === nodeKey) {
      return node.type === 'email' ? index : -1
    }
    if (node?.type === 'email') index += 1
  }
  return -1
}
