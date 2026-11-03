/** Plain stdout logs for the local harness (always on). */

function stamp() {
  return new Date().toISOString().slice(11, 19)
}

export function log(tag, message, extra) {
  const line = `[${stamp()}] [${tag}] ${message}`
  if (extra !== undefined) console.log(line, extra)
  else console.log(line)
}

export function logError(tag, message, err) {
  const detail = err?.message || err
  console.error(`[${stamp()}] [${tag}] ${message}${detail ? ` — ${detail}` : ''}`)
}
