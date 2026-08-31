import { readPrompt } from './env.js'
import { completeJson } from './openai.js'
import { renderClarifications } from './ambiguity.js'

const SYNTHESIZE_TEMPLATE = readPrompt('synthesize.md')

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}

/**
 * Fold the answers back into the criteria itself.
 *
 * Collisions are asked and settled before this runs. This step only writes the
 * agreed definition so every account ranking call sees the same sentence — it
 * does not pick a winner among answers.
 */
export async function synthesizeCriteria(criteria, answers) {
  const text = String(criteria || '').trim()
  if (!answers?.length) return { resolved: text, assumptions: [] }

  try {
    const raw = await completeJson(
      fill(SYNTHESIZE_TEMPLATE, { CRITERIA: text, QA: renderClarifications(answers) }),
    )
    const list = (value) =>
      (Array.isArray(value) ? value : []).map((x) => String(x).trim()).filter(Boolean)
    return {
      resolved: String(raw?.resolved || '').trim() || text,
      assumptions: list(raw?.assumptions),
    }
  } catch (err) {
    console.error(`[synthesize] falling back to the original criteria: ${err.message}`)
    return { resolved: text, assumptions: [], failed: true }
  }
}
