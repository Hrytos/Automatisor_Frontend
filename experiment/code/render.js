/** Terminal rendering - ANSI only, no dependencies. */

const ESC = String.fromCharCode(27)
const useColor = process.stdout.isTTY && !process.env.NO_COLOR

const wrap = (code) => (text) => (useColor ? `${ESC}[${code}m${text}${ESC}[0m` : String(text))

export const bold = wrap('1')
export const dim = wrap('2')
export const green = wrap('32')
export const yellow = wrap('33')
export const red = wrap('31')
export const cyan = wrap('36')
export const magenta = wrap('35')

const BAND_COLORS = { High: green, Medium: yellow, Low: red, Unranked: dim }

/**
 * Indexing a plain object by band crashed the whole run when 'Unranked' was
 * introduced - and it crashed *before* the report was written, so a run that had
 * already completed its ranking lost everything. Unknown bands now degrade to dim
 * text rather than taking the process down.
 */
export const BAND_COLOR = new Proxy(BAND_COLORS, {
  get: (target, key) => target[key] || dim,
})

export function heading(text) {
  return `\n${bold(text)}\n${dim('-'.repeat(Math.max(text.length, 44)))}`
}

const ANSI_RE = new RegExp(`${ESC}\\[[0-9;]*m`, 'g')

function visibleLength(text) {
  return String(text).replace(ANSI_RE, '').length
}

function pad(text, width) {
  const gap = width - visibleLength(text)
  return gap > 0 ? text + ' '.repeat(gap) : text
}

/** columns: [{ header, key, width, align, render }] */
export function table(rows, columns) {
  const widths = columns.map((column) => {
    const cells = rows.map((row) =>
      visibleLength(column.render ? column.render(row) : row[column.key] ?? ''),
    )
    return Math.min(column.width || 60, Math.max(column.header.length, ...cells, 0))
  })

  const line = (cells) =>
    cells
      .map((cell, i) => {
        const text =
          visibleLength(cell) > widths[i] ? `${String(cell).slice(0, widths[i] - 1)}~` : cell
        return columns[i].align === 'right'
          ? ' '.repeat(Math.max(0, widths[i] - visibleLength(text))) + text
          : pad(text, widths[i])
      })
      .join('  ')

  const out = [dim(line(columns.map((c) => c.header)))]
  out.push(dim(widths.map((w) => '-'.repeat(w)).join('  ')))
  for (const row of rows) {
    out.push(line(columns.map((c) => String(c.render ? c.render(row) : row[c.key] ?? ''))))
  }
  return out.join('\n')
}

export function bar(pct, width = 10) {
  const filled = Math.round((Math.max(0, Math.min(100, pct)) / 100) * width)
  return `${'#'.repeat(filled)}${dim('.'.repeat(width - filled))}`
}

const VERDICT_MARK = {
  match: () => green('YES'),
  partial: () => yellow('~~'),
  no_match: () => red('NO'),
  unknown: () => dim('--'),
}

export function verdictMark(verdict) {
  return (VERDICT_MARK[verdict] || VERDICT_MARK.unknown)()
}
