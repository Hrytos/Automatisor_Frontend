import intentPrompt from '../../prompts/discovery/intent.md?raw'
import areaPrompt from '../../prompts/discovery/area.md?raw'

const PROMPTS = {
  intent: intentPrompt,
  area: areaPrompt,
}

export function loadPrompt(name) {
  const text = PROMPTS[name]
  if (!text) throw new Error(`Unknown discovery prompt: ${name}`)
  return text
}
