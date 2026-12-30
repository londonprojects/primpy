/**
 * Pure: pull a salon's name, address, phone, opening hours and treatments (with prices) out of the
 * HTML of its own website, for the outreach preview (outreachPreviews.js).
 *
 * Only what the page actually states, in machine-readable form, is used:
 *   1. schema.org JSON-LD (LocalBusiness / BeautySalon / HairSalon / NailSalon / DaySpa / ...)
 *   2. schema.org microdata (itemprop=...) inside a business itemscope, and a UK postcode inside
 *      an <address> element when there is exactly one.
 * Nothing is guessed: a field that isn't found is left out, a price that isn't an exact GBP amount
 * ("from £30", "£30–£45", a different currency) is left blank, opening hours we can't represent
 * exactly (split shifts, seasonal rules) are left blank, and a duration is only kept when stated.
 *
 * No network and no Firebase here, so it is unit-tested with fixture HTML.
 */

export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

const BUSINESS_TYPES = new Set(
  [
    'LocalBusiness',
    'HealthAndBeautyBusiness',
    'BeautySalon',
    'HairSalon',
    'NailSalon',
    'DaySpa',
    'TattooParlor',
    'BarberShop',
    'HealthClub',
    'MedicalSpa',
    'Spa',
  ].map((t) => t.toLowerCase()),
)

const UK_POSTCODE_RE = /\b(GIR ?0AA|[A-PR-UWYZ][A-HK-Y]?[0-9][0-9A-HJKMNPR-Y]? ?[0-9][ABD-HJLNP-UW-Z]{2})\b/gi
const MAX_TREATMENTS = 100

const clean = (v, max = 200) => {
  if (typeof v !== 'string' && typeof v !== 'number') return ''
  const s = decodeEntities(String(v)).replace(/\s+/g, ' ').trim()
  return s && s.length <= max ? s : ''
}

/** Decode the handful of HTML entities that show up in names and addresses. */
export function decodeEntities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => safeChar(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&pound;/g, '£')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
function safeChar(code) {
  return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
}

const typesOf = (node) => {
  const t = node?.['@type']
  const list = Array.isArray(t) ? t : [t]
  return list
    .filter((x) => typeof x === 'string')
    .map((x) => x.replace(/^https?:\/\/schema\.org\//i, '').toLowerCase())
}
const isBusiness = (node) => typesOf(node).some((t) => BUSINESS_TYPES.has(t))

/** Every JSON-LD block on the page, parsed (blocks that aren't valid JSON are skipped). */
export function jsonLdBlocks(html) {
  const out = []
  const re = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi
  let m
  while ((m = re.exec(String(html || '')))) {
    const raw = m[1].replace(/^\s*<!--/, '').replace(/-->\s*$/, '').replace(/^\s*\/\/\s*<!\[CDATA\[/, '').replace(/\/\/\s*\]\]>\s*$/, '').trim()
    if (!raw) continue
    try {
      out.push(JSON.parse(raw))
    } catch {
      /* malformed JSON-LD: ignore, never guess */
    }
  }
  return out
}

/** Flatten JSON-LD values (arrays, @graph) into a list of object nodes, top level only. */
function topNodes(blocks) {
  const out = []
  const visit = (v, depth) => {
    if (depth > 4 || !v) return
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1))
    if (typeof v !== 'object') return
    if (Array.isArray(v['@graph'])) v['@graph'].forEach((x) => visit(x, depth + 1))
    if (v['@type']) out.push(v)
  }
  blocks.forEach((b) => visit(b, 0))
  return out
}

function fieldCount(node) {
  return ['name', 'address', 'telephone', 'openingHoursSpecification', 'openingHours', 'makesOffer', 'hasOfferCatalog'].filter(
    (k) => node[k] !== undefined && node[k] !== null && node[k] !== '',
  ).length
}

const pad = (n) => String(n).padStart(2, '0')

/** "09:00", "9:00", "09:00:00", "0900" -> minutes, or null. */
function timeToMin(v) {
  if (typeof v !== 'string') return null
  const m = v.trim().match(/^([01]?\d|2[0-4]):?([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h === 24 && min !== 0) return null
  return h * 60 + min
}
const minToTime = (n) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`

function dayName(v) {
  if (typeof v !== 'string') return null
  const s = v.trim().replace(/^https?:\/\/schema\.org\//i, '').toLowerCase()
  return DAYS.includes(s) ? s : null
}

const SHORT_DAYS = { mo: 'monday', tu: 'tuesday', we: 'wednesday', th: 'thursday', fr: 'friday', sa: 'saturday', su: 'sunday' }

/** Set day -> range, but if a day is given two different values the day becomes unknown (blank). */
function putDay(hours, conflicts, day, value) {
  if (conflicts.has(day)) return
  if (hours[day] !== undefined && hours[day] !== value) {
    delete hours[day]
    conflicts.add(day)
    return
  }
  hours[day] = value
}

function rangeValue(opens, closes) {
  const o = timeToMin(opens)
  const c = timeToMin(closes)
  if (o === null || c === null) return null
  if (o === 0 && c === 0) return 'closed' // schema.org convention for "closed all day"
  const end = c === 0 ? 24 * 60 - 1 : c === 24 * 60 ? 24 * 60 - 1 : c // closes at midnight
  if (end <= o) return null // overnight hours can't be represented: leave blank
  return `${minToTime(o)}-${minToTime(end)}`
}

/** schema.org openingHoursSpecification -> { monday: 'HH:MM-HH:MM' | 'closed', ... } (only days stated). */
export function hoursFromSpecification(spec) {
  const hours = {}
  const conflicts = new Set()
  const list = Array.isArray(spec) ? spec : spec ? [spec] : []
  for (const s of list) {
    if (!s || typeof s !== 'object') continue
    // Seasonal / dated rules (holidays, summer hours) aren't the regular week: skip them.
    if (s.validFrom || s.validThrough) continue
    const days = (Array.isArray(s.dayOfWeek) ? s.dayOfWeek : [s.dayOfWeek]).map(dayName).filter(Boolean)
    if (!days.length) continue
    const value = rangeValue(s.opens, s.closes)
    if (!value) {
      days.forEach((d) => conflicts.add(d) && delete hours[d])
      continue
    }
    days.forEach((d) => putDay(hours, conflicts, d, value))
  }
  return hours
}

/** schema.org openingHours text ("Mo-Fr 09:00-18:00", "Sa 10:00-16:00", "Mo,We 09:00-17:00") -> hours. */
export function hoursFromText(value) {
  const hours = {}
  const conflicts = new Set()
  const items = (Array.isArray(value) ? value : [value]).flatMap((v) => (typeof v === 'string' ? v.split(/\s*[;\n]\s*/) : []))
  const keys = Object.keys(SHORT_DAYS)
  for (const item of items) {
    const m = item.trim().match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/i)
    if (!m) continue
    const days = []
    for (const part of m[1].split(/\s*,\s*/)) {
      const [a, b] = part.split(/\s*-\s*/).map((x) => x.toLowerCase())
      const ia = keys.indexOf(a)
      const ib = b ? keys.indexOf(b) : ia
      if (ia < 0 || ib < 0 || ib < ia) {
        days.length = 0
        break
      }
      for (let i = ia; i <= ib; i++) days.push(SHORT_DAYS[keys[i]])
    }
    const v = rangeValue(m[2], m[3])
    if (!days.length || !v) continue
    days.forEach((d) => putDay(hours, conflicts, d, v))
  }
  return hours
}

/** Exact GBP amount, or null. "45", 45, "45.00", "£45" are exact; "from £45", "45-60", "£45+" are not. */
export function exactPrice(value, currency) {
  if (currency !== undefined && currency !== null && currency !== '' && String(currency).trim().toUpperCase() !== 'GBP') return null
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 && value <= 100000 ? Math.round(value * 100) / 100 : null
  if (typeof value !== 'string') return null
  const s = decodeEntities(value).trim().replace(/^(?:£|GBP)\s*/i, '')
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return n > 0 ? n : null
}

/** ISO 8601 duration "PT45M" / "PT1H30M" -> minutes, or null. */
export function isoDurationMinutes(v) {
  if (typeof v !== 'string') return null
  const m = v.trim().toUpperCase().match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+)M)?$/)
  if (!m || (!m[1] && !m[2])) return null
  const total = Math.round(Number(m[1] || 0) * 60) + Number(m[2] || 0)
  return total > 0 && total <= 1440 ? total : null
}

function offerToTreatment(offer) {
  if (!offer || typeof offer !== 'object') return null
  const item = offer.itemOffered && typeof offer.itemOffered === 'object' && !Array.isArray(offer.itemOffered) ? offer.itemOffered : null
  const name = clean(item?.name, 120) || clean(offer.name, 120)
  if (!name) return null
  const spec = offer.priceSpecification && typeof offer.priceSpecification === 'object' && !Array.isArray(offer.priceSpecification) ? offer.priceSpecification : null
  // A price range (minPrice/maxPrice) is not a price: leave it blank.
  const rawPrice = offer.price !== undefined ? offer.price : spec?.price
  const currency = offer.priceCurrency ?? spec?.priceCurrency
  const price = exactPrice(rawPrice, currency)
  const duration = isoDurationMinutes(item?.timeRequired) ?? isoDurationMinutes(item?.duration) ?? isoDurationMinutes(offer.duration)
  const description = clean(item?.description, 500) || clean(offer.description, 500)
  return { name, price, duration, ...(description ? { description } : {}) }
}

/** Collect offers from makesOffer / hasOfferCatalog (OfferCatalog -> itemListElement -> Offer | OfferCatalog | ListItem). */
function collectOffers(node, out, depth = 0) {
  if (!node || depth > 5 || out.length >= MAX_TREATMENTS * 2) return
  if (Array.isArray(node)) return node.forEach((n) => collectOffers(n, out, depth + 1))
  if (typeof node !== 'object') return
  const types = typesOf(node)
  if (types.includes('listitem') && node.item) return collectOffers(node.item, out, depth + 1)
  if (types.includes('offercatalog') || node.itemListElement) {
    return collectOffers(node.itemListElement, out, depth + 1)
  }
  if (types.includes('offer') || node.itemOffered || node.price !== undefined || node.priceSpecification) {
    const t = offerToTreatment(node)
    if (t) out.push(t)
    return
  }
  if (types.includes('service') || types.includes('product')) {
    // A bare Service with its own offers.
    if (node.offers) {
      const offers = Array.isArray(node.offers) ? node.offers : [node.offers]
      for (const o of offers) {
        const t = offerToTreatment({ ...o, itemOffered: { name: node.name, description: node.description, timeRequired: node.timeRequired } })
        if (t) out.push(t)
      }
    } else if (clean(node.name, 120)) {
      out.push({ name: clean(node.name, 120), price: null, duration: isoDurationMinutes(node.timeRequired) })
    }
  }
}

function dedupeTreatments(list) {
  const seen = new Map()
  for (const t of list) {
    const key = t.name.toLowerCase()
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, t)
    } else if (prev.price !== t.price || prev.duration !== t.duration) {
      // Same treatment listed twice with different prices/durations: we can't tell which is right.
      seen.set(key, { ...prev, price: prev.price === t.price ? prev.price : null, duration: prev.duration === t.duration ? prev.duration : null })
    }
  }
  return [...seen.values()].slice(0, MAX_TREATMENTS)
}

function addressFields(addr) {
  const out = {}
  if (!addr) return out
  const a = Array.isArray(addr) ? (addr.length === 1 ? addr[0] : null) : addr // several addresses: don't pick one
  if (!a) return out
  if (typeof a === 'string') {
    const line = clean(a, 200)
    if (line) out.addressLine1 = line
    const pcs = postcodesIn(a)
    if (pcs.length === 1) out.postcode = pcs[0]
    return out
  }
  if (typeof a !== 'object') return out
  const street = clean(Array.isArray(a.streetAddress) ? a.streetAddress.join(', ') : a.streetAddress, 200)
  if (street) out.addressLine1 = street
  const city = clean(a.addressLocality, 100)
  if (city) out.city = city
  const region = clean(a.addressRegion, 100)
  if (region) out.region = region
  const pcs = postcodesIn(typeof a.postalCode === 'string' ? a.postalCode : '')
  if (pcs.length === 1) out.postcode = pcs[0]
  return out
}

/** Distinct UK postcodes in a piece of text, normalised to "AB1 2CD". */
export function postcodesIn(text) {
  const set = new Set()
  for (const m of String(text || '').matchAll(UK_POSTCODE_RE)) {
    const compact = m[1].toUpperCase().replace(/\s+/g, '')
    set.add(`${compact.slice(0, -3)} ${compact.slice(-3)}`)
  }
  return [...set]
}

const stripTags = (s) => decodeEntities(String(s).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

/** First value of a microdata itemprop (content= attribute, or element text). */
function itemprop(html, prop) {
  const re = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bitemprop\\s*=\\s*["']?${prop}["']?[^>]*>`, 'i')
  const m = re.exec(html)
  if (!m) return ''
  const tag = m[0]
  const content = tag.match(/\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i)
  if (content) return clean(content[1] ?? content[2])
  const rest = html.slice(m.index + tag.length)
  const end = rest.search(new RegExp(`</${m[1]}\\s*>`, 'i'))
  return end >= 0 ? clean(stripTags(rest.slice(0, end))) : ''
}

/** Microdata fallback: only inside a page that declares a schema.org business itemtype. */
function fromMicrodata(html) {
  const out = {}
  const scope = String(html).match(/\bitemtype\s*=\s*["']https?:\/\/schema\.org\/([A-Za-z]+)["']/gi) || []
  const isBiz = scope.some((s) => BUSINESS_TYPES.has(s.replace(/.*schema\.org\//i, '').replace(/["']/g, '').toLowerCase()))
  if (!isBiz) return out
  const name = itemprop(html, 'name')
  if (name) out.name = name
  const street = itemprop(html, 'streetAddress')
  if (street) out.addressLine1 = street
  const city = itemprop(html, 'addressLocality')
  if (city) out.city = city
  const pcs = postcodesIn(itemprop(html, 'postalCode'))
  if (pcs.length === 1) out.postcode = pcs[0]
  const phone = itemprop(html, 'telephone')
  if (phone && /^[+()\d\s-]{6,25}$/.test(phone)) out.phone = phone
  const oh = []
  const re = /<[a-z0-9]+\b[^>]*\bitemprop\s*=\s*["']?openingHours["']?[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*>/gi
  let m
  while ((m = re.exec(html))) oh.push(m[1])
  const hours = hoursFromText(oh)
  if (Object.keys(hours).length) out.openingHours = hours
  return out
}

/**
 * Extract what the page states about the venue. Returns
 * { name?, addressLine1?, city?, region?, postcode?, phone?, openingHours?, treatments?, found: string[], sources: {field: 'json-ld'|'microdata'|'address-tag'} }
 */
export function extractVenueFromHtml(html) {
  const page = String(html || '')
  const result = { found: [], sources: {} }
  const set = (field, value, source) => {
    if (value === undefined || value === null || value === '') return
    if (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) return
    if (Array.isArray(value) && !value.length) return
    if (result[field] !== undefined) return
    result[field] = value
    result.sources[field] = source
    result.found.push(field)
  }

  const nodes = topNodes(jsonLdBlocks(page))
  const businesses = nodes.filter(isBusiness).sort((a, b) => fieldCount(b) - fieldCount(a))
  const biz = businesses[0]
  if (biz) {
    set('name', clean(biz.name, 200), 'json-ld')
    const addr = addressFields(biz.address)
    set('addressLine1', addr.addressLine1, 'json-ld')
    set('city', addr.city, 'json-ld')
    set('region', addr.region, 'json-ld')
    set('postcode', addr.postcode, 'json-ld')
    const phone = clean(Array.isArray(biz.telephone) ? biz.telephone[0] : biz.telephone, 40)
    if (phone && /^[+()\d\s-]{6,25}$/.test(phone)) set('phone', phone, 'json-ld')
    const fromSpec = hoursFromSpecification(biz.openingHoursSpecification)
    const hours = Object.keys(fromSpec).length ? fromSpec : hoursFromText(biz.openingHours)
    set('openingHours', hours, 'json-ld')
    const offers = []
    collectOffers(biz.makesOffer, offers)
    collectOffers(biz.hasOfferCatalog, offers)
    // A top-level OfferCatalog on the same page (common with some site builders).
    nodes.filter((n) => typesOf(n).includes('offercatalog')).forEach((n) => collectOffers(n, offers))
    set('treatments', dedupeTreatments(offers), 'json-ld')
  }

  const micro = fromMicrodata(page)
  for (const [k, v] of Object.entries(micro)) set(k, v, 'microdata')

  if (result.postcode === undefined) {
    const addrTags = [...page.matchAll(/<address\b[^>]*>([\s\S]*?)<\/address\s*>/gi)].map((m) => stripTags(m[1]))
    const pcs = postcodesIn(addrTags.join(' \n '))
    if (pcs.length === 1) set('postcode', pcs[0], 'address-tag')
  }
  return result
}
