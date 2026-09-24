export function fillPrompt(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values || {})) {
    out = out.replaceAll(`{{${key}}}`, String(value ?? ''))
  }
  return out
}
