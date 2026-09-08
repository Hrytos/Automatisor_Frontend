/**
 * Minimal HTML handling — no dependencies.
 *
 * Vendor marketing sites are server-rendered WordPress/HubSpot/Webflow in the
 * overwhelming majority of cases, so regex-level extraction is enough. If a site
 * turns out to be client-rendered, `htmlToText` returns almost nothing and the
 * caller reports it as a crawl failure rather than silently producing junk.
 */

const BLOCK_TAGS = 'p|div|section|article|header|footer|li|tr|h[1-6]|br|hr'

function stripNoise(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
}

export function decodeEntities(text) {
  return String(text || '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, code) => {
      if (code[0] === '#') {
        const num = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
        return Number.isFinite(num) ? String.fromCodePoint(num) : match
      }
      const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', mdash: '—', ndash: '–', hellip: '…', trade: '™', reg: '®', copy: '©' }
      return named[code.toLowerCase()] ?? match
    })
}

/** Readable text, with block-level tags becoming newlines so lists survive as lines. */
export function htmlToText(html) {
  const text = stripNoise(html)
    .replace(new RegExp(`<(${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n')
    .replace(new RegExp(`</(${BLOCK_TAGS})>`, 'gi'), '\n')
    .replace(/<[^>]+>/g, ' ')

  return decodeEntities(text)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function extractTitle(html) {
  const match = stripNoise(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match ? decodeEntities(match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : ''
}

export function extractMetaDescription(html) {
  const clean = stripNoise(html)
  const patterns = [
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i,
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i,
  ]
  for (const pattern of patterns) {
    const match = clean.match(pattern)
    if (match?.[1]?.trim()) return decodeEntities(match[1]).replace(/\s+/g, ' ').trim()
  }
  return ''
}

export function extractHeadings(html, limit = 12) {
  const clean = stripNoise(html)
  const out = []
  for (const match of clean.matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const text = decodeEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    if (text && text.length <= 120 && !out.includes(text)) out.push(text)
    if (out.length >= limit) break
  }
  return out
}

/**
 * Links inside <nav>/<header>, which is where vendors put their curated product
 * taxonomy. Far more reliable than guessing product pages from URL path shape.
 */
export function extractNavLinks(html) {
  const clean = stripNoise(html)
  const blocks = clean.match(/<nav\b[\s\S]*?<\/nav>|<header\b[\s\S]*?<\/header>/gi) || []
  return collectLinks(blocks.join('\n'))
}

export function extractAllLinks(html) {
  return collectLinks(stripNoise(html))
}

function collectLinks(html) {
  const out = []
  const seen = new Set()
  for (const match of String(html).matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1].trim()
    const label = decodeEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    const key = `${href}|${label}`
    if (!href || seen.has(key)) continue
    if (label.length > 80) continue
    seen.add(key)
    out.push({ href, label })
  }
  return out
}

/** <loc> entries from a sitemap or sitemap index. */
export function extractSitemapLocs(xml) {
  return [...String(xml || '').matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)]
    .map((match) => decodeEntities(match[1]).trim())
    .filter(Boolean)
}
