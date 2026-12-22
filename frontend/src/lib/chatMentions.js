/**
 * @mentions in the Ask Automatisor composer (invite/share only — does not call Automatisor).
 * A mention is "@" at the start of a token. Matching uses the same teammate
 * list as Share chat (name and email).
 */

function normalize(value) {
  return String(value || '').trim().toLowerCase()
}

function nameParts(name) {
  return normalize(name).split(/\s+/).filter(Boolean)
}

export function teammateMatches(person, query) {
  const q = normalize(query)
  if (!q) return true
  const name = normalize(person?.name)
  const email = normalize(person?.email)
  const local = email.split('@')[0] || ''
  if (name.startsWith(q) || email.startsWith(q) || local.startsWith(q)) return true
  return nameParts(person?.name).some((part) => part.startsWith(q))
}

/** True when the text contains an @ mention token (invite/share), not an email address. */
export function messageUsesMentionInvite(text) {
  const source = String(text || '')
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '@' && (i === 0 || !/[\w.]/.test(source[i - 1]))) return true
  }
  return false
}

/** The @token the caret is inside, or null. */
export function mentionQueryAt(text, cursor) {
  const value = String(text || '')
  const pos = Math.max(0, Math.min(Number.isFinite(cursor) ? cursor : value.length, value.length))
  const before = value.slice(0, pos)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && /[\w.]/.test(before[at - 1])) return null
  const query = before.slice(at + 1)
  if (/\s/.test(query) || query.length > 40) return null
  return { start: at, end: pos, query }
}

export function matchingTeammates(people, query, limit = 8) {
  return (people || []).filter((person) => person?.email && teammateMatches(person, query)).slice(0, limit)
}

function boundaryAfter(rest, length) {
  const after = rest[length]
  return !after || /[\s.,!?;:]/.test(after)
}

/**
 * People named in the text. A full name wins. A single word shares only when
 * exactly one teammate matches, so "@r" does not pick the wrong person.
 */
export function resolveMentionedPeople(text, people) {
  const list = (people || []).filter((person) => person?.email)
  const found = []
  const seen = new Set()
  const source = String(text || '')
  const byName = [...list].filter((person) => person.name).sort((a, b) => b.name.length - a.name.length)
  let i = 0
  while (i < source.length) {
    if (source[i] !== '@' || (i > 0 && /[\w.]/.test(source[i - 1]))) {
      i += 1
      continue
    }
    const rest = source.slice(i + 1)
    let matched = null
    let consumed = 0
    for (const person of byName) {
      const name = person.name
      if (
        rest.length >= name.length &&
        rest.slice(0, name.length).toLowerCase() === name.toLowerCase() &&
        boundaryAfter(rest, name.length)
      ) {
        matched = person
        consumed = name.length
        break
      }
    }
    if (!matched) {
      const word = rest.match(/^[^\s@,;]+/)
      if (word) {
        consumed = word[0].length
        const hits = list.filter((person) => teammateMatches(person, word[0]))
        if (hits.length === 1) matched = hits[0]
      }
    }
    if (matched && !seen.has(matched.email)) {
      seen.add(matched.email)
      found.push(matched)
    }
    i += 1 + (consumed || 1)
  }
  return found
}

/** Split a message into plain text and @mentions of known people. */
export function splitMentionParts(text, people) {
  const list = (people || []).filter((person) => person?.name && person.name !== 'Teammate')
  const byName = [...list].sort((a, b) => b.name.length - a.name.length)
  const source = String(text || '')
  const parts = []
  let plainStart = 0
  let i = 0
  const pushPlain = (end) => {
    if (end > plainStart) parts.push({ mention: false, text: source.slice(plainStart, end) })
  }
  while (i < source.length) {
    if (source[i] !== '@' || (i > 0 && /[\w.]/.test(source[i - 1]))) {
      i += 1
      continue
    }
    const rest = source.slice(i + 1)
    let consumed = 0
    for (const person of byName) {
      const name = person.name
      if (
        rest.length >= name.length &&
        rest.slice(0, name.length).toLowerCase() === name.toLowerCase() &&
        boundaryAfter(rest, name.length)
      ) {
        consumed = name.length
        break
      }
    }
    if (!consumed) {
      const word = rest.match(/^[^\s@,;]+/)
      if (word) {
        const hits = list.filter((person) => teammateMatches(person, word[0]))
        if (hits.length === 1) consumed = word[0].length
      }
    }
    if (consumed) {
      pushPlain(i)
      parts.push({ mention: true, text: source.slice(i, i + 1 + consumed) })
      i += 1 + consumed
      plainStart = i
      continue
    }
    i += 1
  }
  pushPlain(source.length)
  return parts.length ? parts : [{ mention: false, text: source }]
}
