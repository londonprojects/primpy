/**
 * Fetch one HTML page from a salon's own website, server-side, without letting a CSV row point us
 * at our own infrastructure (SSRF). Used only by the outreach preview import (outreachPreviews.js).
 *
 * - http(s) only, default ports only (80/443), no credentials in the URL
 * - every hostname is resolved by OUR lookup and every resolved address is checked at connect time,
 *   so DNS rebinding between "check" and "connect" can't reach a private/internal address
 * - at most MAX_REDIRECTS redirects, each re-checked from scratch
 * - an overall timeout, and the body is cut off at maxBytes
 * - only text/html (or xhtml) responses are returned
 */
import http from 'node:http'
import https from 'node:https'
import { lookup as dnsLookup } from 'node:dns'
import { isIP } from 'node:net'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

export const FETCH_TIMEOUT_MS = 8000
export const MAX_HTML_BYTES = 1_500_000
export const MAX_REDIRECTS = 3
const USER_AGENT = 'PrimpyPreviewBot/1.0 (+https://primpy.app/for-business)'

export class SafeFetchError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]
}

const V4_BLOCKED = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (incl. cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
].map(([base, bits]) => ({ base: ipv4ToInt(base), mask: bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0 }))

/** Expand an IPv6 literal to 8 16-bit groups, or null. Handles "::" and an embedded IPv4 tail. */
function ipv6Groups(ip) {
  let s = ip.toLowerCase().split('%')[0]
  const v4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const n = ipv4ToInt(v4[2])
    if (n === null) return null
    s = `${v4[1]}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const parse = (part) => (part ? part.split(':').map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)) : [])
  let groups
  if (halves.length === 1) {
    groups = parse(halves[0])
  } else {
    const a = parse(halves[0])
    const b = parse(halves[1])
    const fill = 8 - a.length - b.length
    if (fill < 1) return null
    groups = [...a, ...new Array(fill).fill(0), ...b]
  }
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return null
  return groups
}

/** True when `ip` (v4 or v6 literal) is loopback, private, link-local, multicast, reserved or otherwise not public. */
export function isBlockedAddress(ip) {
  const kind = isIP(String(ip || '').split('%')[0])
  if (kind === 4) {
    const n = ipv4ToInt(ip)
    if (n === null) return true
    return V4_BLOCKED.some(({ base, mask }) => ((n & mask) >>> 0) === base)
  }
  if (kind === 6) {
    const g = ipv6Groups(ip)
    if (!g) return true
    if (g.every((x) => x === 0)) return true // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true // ::1
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judge the IPv4 address.
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
      return isBlockedAddress(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`)
    }
    if (g[0] === 0x64 && g[1] === 0xff9b) return true // NAT64
    if ((g[0] & 0xfe00) === 0xfc00) return true // unique local fc00::/7
    if ((g[0] & 0xffc0) === 0xfe80) return true // link-local fe80::/10
    if ((g[0] & 0xffc0) === 0xfec0) return true // site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return true // multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation
    if (g[0] === 0x2002) return true // 6to4 (can embed private v4)
    if (g[0] === 0x2001 && g[1] === 0) return true // Teredo
    return false
  }
  return true // not an IP at all
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet']

/**
 * Validate a URL we are about to request. Returns the parsed URL or throws SafeFetchError.
 * Literal IP hosts are checked here; names are checked again (every resolved address) at connect time.
 */
export function assertFetchableUrl(raw, { isAllowed = (ip) => !isBlockedAddress(ip), allowedPorts = null } = {}) {
  let u
  try {
    u = raw instanceof URL ? raw : new URL(String(raw).trim())
  } catch {
    throw new SafeFetchError('bad-url', 'Not a valid URL.')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SafeFetchError('bad-url', 'Only http(s) websites can be read.')
  if (u.username || u.password) throw new SafeFetchError('bad-url', 'URLs with credentials are not allowed.')
  if (u.port && !(allowedPorts ? allowedPorts.includes(Number(u.port)) : (u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443'))) {
    throw new SafeFetchError('bad-url', 'Only the standard web ports are allowed.')
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) throw new SafeFetchError('bad-url', 'URL has no host.')
  if (isIP(host)) {
    if (!isAllowed(host)) throw new SafeFetchError('blocked-address', 'That address is not a public website.')
  } else {
    if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.') || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
      throw new SafeFetchError('blocked-address', 'That host is not a public website.')
    }
  }
  return u
}

/**
 * A `lookup` for http(s).request that refuses any non-public resolved address. Checked at connect
 * time, so the address we connect to is the address we checked.
 */
export function makeGuardedLookup({ isAllowed = (ip) => !isBlockedAddress(ip), resolve = dnsLookup } = {}) {
  return function guardedLookup(hostname, options, callback) {
    const opts = typeof options === 'object' && options ? options : { family: options }
    resolve(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err)
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: opts.family || 4 }]
      if (!list.length) return callback(new SafeFetchError('dns', 'Host did not resolve.'))
      const bad = list.find((a) => !isAllowed(a.address))
      if (bad) return callback(new SafeFetchError('blocked-address', 'That host resolves to a non-public address.'))
      if (opts.all) return callback(null, list)
      callback(null, list[0].address, list[0].family)
    })
  }
}

function decoded(res) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim()
  if (enc === 'gzip' || enc === 'x-gzip') return res.pipe(createGunzip())
  if (enc === 'deflate') return res.pipe(createInflate())
  if (enc === 'br') return res.pipe(createBrotliDecompress())
  return res
}

function requestOnce(url, { lookup, deadline, maxBytes }) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return reject(new SafeFetchError('timeout', 'The website took too long to answer.'))
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(
      url,
      {
        method: 'GET',
        lookup,
        agent: false,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en-GB,en;q=0.8',
        },
        timeout: remaining,
      },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          return resolve({ status, location: String(res.headers.location) })
        }
        const type = String(res.headers['content-type'] || '').toLowerCase()
        if (status < 200 || status >= 300) {
          res.resume()
          return reject(new SafeFetchError('http-status', `The website answered HTTP ${status}.`))
        }
        if (type && !type.includes('text/html') && !type.includes('application/xhtml')) {
          res.resume()
          return reject(new SafeFetchError('not-html', 'The website did not return a web page.'))
        }
        const declared = Number(res.headers['content-length'])
        if (Number.isFinite(declared) && declared > maxBytes * 4) {
          res.destroy()
          return reject(new SafeFetchError('too-large', 'The page is too large.'))
        }
        const body = decoded(res)
        const chunks = []
        let size = 0
        let truncated = false
        body.on('data', (c) => {
          if (truncated) return
          size += c.length
          if (size > maxBytes) {
            truncated = true
            chunks.push(c.subarray(0, c.length - (size - maxBytes)))
            res.destroy()
            body.destroy?.()
            resolve({ status, html: Buffer.concat(chunks).toString('utf8'), truncated: true, finalUrl: url.toString() })
            return
          }
          chunks.push(c)
        })
        body.on('end', () => {
          if (!truncated) resolve({ status, html: Buffer.concat(chunks).toString('utf8'), truncated: false, finalUrl: url.toString() })
        })
        body.on('error', (e) => {
          if (!truncated) reject(new SafeFetchError('read', e?.message || 'Could not read the page.'))
        })
      },
    )
    req.on('timeout', () => req.destroy(new SafeFetchError('timeout', 'The website took too long to answer.')))
    req.on('error', (e) => reject(e instanceof SafeFetchError ? e : new SafeFetchError(e?.code === 'ENOTFOUND' ? 'dns' : 'network', e?.message || 'Network error.')))
    req.end()
  })
}

/**
 * GET an HTML page safely. Returns { html, finalUrl, truncated }. Throws SafeFetchError.
 * `testing` ({ isAllowed, resolve, allowedPorts }) exists only so tests can use a local server.
 */
export async function safeFetchHtml(rawUrl, { timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_HTML_BYTES, maxRedirects = MAX_REDIRECTS, testing = {} } = {}) {
  const deadline = Date.now() + timeoutMs
  const guard = { ...(testing.isAllowed ? { isAllowed: testing.isAllowed } : {}), ...(testing.allowedPorts ? { allowedPorts: testing.allowedPorts } : {}) }
  const lookup = makeGuardedLookup({ ...(testing.isAllowed ? { isAllowed: testing.isAllowed } : {}), ...(testing.resolve ? { resolve: testing.resolve } : {}) })
  let url = assertFetchableUrl(rawUrl, guard)
  for (let hop = 0; ; hop++) {
    const res = await requestOnce(url, { lookup, deadline, maxBytes })
    if (res.location === undefined) return res
    if (hop >= maxRedirects) throw new SafeFetchError('too-many-redirects', 'The website redirected too many times.')
    let next
    try {
      next = new URL(res.location, url)
    } catch {
      throw new SafeFetchError('bad-url', 'The website redirected to an invalid address.')
    }
    url = assertFetchableUrl(next, guard)
  }
}
