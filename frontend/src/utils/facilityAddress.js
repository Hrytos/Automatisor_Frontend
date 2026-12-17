import { normalizeAddress } from './addresses.js'
import { stripUsCountrySuffix } from './placeAddress.js'

/** True when two facility addresses refer to the same site. */
export function facilitiesAddressMatch(a, b) {
  const na = normalizeAddress(a)
  const nb = normalizeAddress(b)
  if (!na || !nb) return false
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

const STREET_WORDS = {
  street: 'st',
  str: 'st',
  avenue: 'ave',
  av: 'ave',
  road: 'rd',
  boulevard: 'blvd',
  drive: 'dr',
  lane: 'ln',
  court: 'ct',
  place: 'pl',
  parkway: 'pkwy',
  pky: 'pkwy',
  highway: 'hwy',
  terrace: 'ter',
  circle: 'cir',
  suite: 'ste',
  apartment: 'apt',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northeast: 'ne',
  northwest: 'nw',
  southeast: 'se',
  southwest: 'sw',
  saint: 'st',
}
const STREET_SUFFIXES = new Set(Object.values(STREET_WORDS))
const STATE_NAMES = {
  alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca',
  colorado: 'co', connecticut: 'ct', delaware: 'de', florida: 'fl', georgia: 'ga',
  hawaii: 'hi', idaho: 'id', illinois: 'il', indiana: 'in', iowa: 'ia',
  kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md',
  massachusetts: 'ma', michigan: 'mi', minnesota: 'mn', mississippi: 'ms', missouri: 'mo',
  montana: 'mt', nebraska: 'ne', nevada: 'nv', newhampshire: 'nh', newjersey: 'nj',
  newmexico: 'nm', newyork: 'ny', northcarolina: 'nc', northdakota: 'nd', ohio: 'oh',
  oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa', rhodeisland: 'ri', southcarolina: 'sc',
  southdakota: 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt',
  virginia: 'va', washington: 'wa', westvirginia: 'wv', wisconsin: 'wi', wyoming: 'wy',
  districtofcolumbia: 'dc',
}
const STATE_ABBR = new Set(Object.values(STATE_NAMES))

function addressTokens(value) {
  const text = stripUsCountrySuffix(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[#.,/]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
  const tokens = text
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => {
      const word = STREET_WORDS[raw] || raw
      return STATE_NAMES[word] || word
    })
  const folded = []
  let index = 0
  while (index < tokens.length) {
    const pair = tokens.slice(index, index + 2).join('')
    const triple = tokens.slice(index, index + 3).join('')
    if (STATE_NAMES[triple]) {
      folded.push(STATE_NAMES[triple])
      index += 3
    } else if (STATE_NAMES[pair]) {
      folded.push(STATE_NAMES[pair])
      index += 2
    } else {
      folded.push(tokens[index])
      index += 1
    }
  }
  return folded
}

function zip5(tokens) {
  return tokens.find((token) => /^\d{5}$/.test(token)) || ''
}

function streetSignature(tokens) {
  const number = tokens.find((token) => /^\d+[a-z]?$/.test(token)) || ''
  if (!number) return []
  const rest = tokens.slice(tokens.indexOf(number))
  const signature = [rest[0]]
  for (let index = 1; index < rest.length; index += 1) {
    const token = rest[index]
    if (/^\d{5}$/.test(token)) break
    if (STATE_ABBR.has(token) && rest.slice(index + 1, index + 3).some((item) => /^\d{5}$/.test(item))) break
    signature.push(token)
    if (STREET_SUFFIXES.has(token) && index > 1) break
  }
  return signature
}

function sameList(left, right) {
  return left.length === right.length && left.every((token, index) => token === right[index])
}

/** Same street number, street, and ZIP. St and Street are the same. A missing ZIP does not merge. */
export function sameFacilityAddress(a, b) {
  const left = addressTokens(a)
  const right = addressTokens(b)
  if (!left.length || !right.length) return false
  if (sameList(left, right)) return true
  const leftStreet = streetSignature(left)
  const rightStreet = streetSignature(right)
  if (!leftStreet.length || !sameList(leftStreet, rightStreet)) return false
  const leftZip = zip5(left)
  const rightZip = zip5(right)
  if (leftZip && rightZip) return leftZip === rightZip
  return false
}
