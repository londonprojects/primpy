#!/usr/bin/env node
/**
 * Bulk-import venues into Primpy through the listing API (`primpy_upsertVenueListing`,
 * functions/venueListingApi.js). Each CSV row is validated locally with the SAME validator the
 * API uses, then POSTed one at a time, staying under the API's 60 calls/hour limit.
 * Re-running is safe: the API matches existing venues by name+postcode (then website domain)
 * and updates them instead of creating duplicates.
 *
 * CSV columns (header row required, any order, extra columns ignored):
 *   name, address, postcode, city, phone, website, category, treatments
 *   optional: email, area, bio, status (listed | preview)
 *   treatments = "Name|minutes|price;Name|minutes|price"  e.g. "Gel manicure|45|32;Pedicure|50|38"
 *
 * The API requires a contact email (booking alerts go there until the owner claims the venue).
 * Rows without `email` use --default-email if given, otherwise they fail validation.
 *
 * Usage:
 *   node scripts/import-venues.mjs venues.csv --dry-run
 *   PRIMPY_LISTING_API_URL=https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_upsertVenueListing \
 *   PRIMPY_LISTING_API_KEY=… node scripts/import-venues.mjs venues.csv [options]
 *
 * Options:
 *   --dry-run               validate and print the report; send nothing
 *   --status listed|preview default status for rows without one (default: listed)
 *   --default-email EMAIL   contact email for rows without one
 *   --source NAME           listingSource recorded on each venue (default: csv-import)
 *   --per-hour N            max requests per hour (default 55; the API allows 60)
 *   --limit N               only process the first N valid rows
 *   --out FILE              write results as JSON (default: import-results-<time>.json)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { validateListingInput } from '../functions/venueListingApi.js'

// ---------- args ----------
const argv = process.argv.slice(2)
const flags = {}
const files = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--dry-run') flags.dryRun = true
  else if (a === '--help' || a === '-h') flags.help = true
  else if (a.startsWith('--')) flags[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i]
  else files.push(a)
}
if (flags.help || files.length !== 1) {
  console.log('Usage: node scripts/import-venues.mjs <file.csv> [--dry-run] [--status listed|preview] [--default-email EMAIL] [--source NAME] [--per-hour N] [--limit N] [--out FILE]')
  process.exit(flags.help ? 0 : 2)
}
const perHour = Math.min(60, Math.max(1, Number(flags.perHour ?? 55) || 55))
const defaultStatus = flags.status ?? 'listed'
if (!['listed', 'preview'].includes(defaultStatus)) {
  console.error('--status must be listed or preview')
  process.exit(2)
}

// ---------- CSV ----------
/** RFC 4180-ish: quoted fields, "" escapes, commas/newlines inside quotes. */
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let q = false
  const s = text.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') q = false
      else field += c
    } else if (c === '"') q = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some((f) => f.trim() !== '')) rows.push(row)
      row = []
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f.trim() !== '')) rows.push(row)
  return rows
}

/** "Gel manicure|45|32;Pedicure|50|£38" → [{ name, duration, price, category }] (raw; the validator checks them). */
export function parseTreatments(cell, category) {
  if (!cell || !cell.trim()) return { list: [], errors: [] }
  const list = []
  const errors = []
  cell.split(';').map((t) => t.trim()).filter(Boolean).forEach((t, i) => {
    const parts = t.split('|').map((p) => p.trim())
    if (parts.length !== 3 || !parts[0]) {
      errors.push(`treatment ${i + 1} "${t}" should be Name|minutes|price`)
      return
    }
    const [name, mins, price] = parts
    list.push({ name, duration: /^\d+$/.test(mins) ? Number(mins) : mins, price, ...(category ? { category } : {}) })
  })
  return { list, errors }
}

function rowToBody(rec) {
  const { list, errors } = parseTreatments(rec.treatments, rec.category?.trim())
  const body = {
    status: rec.status?.trim() || defaultStatus,
    name: rec.name,
    addressLine1: rec.address,
    postcode: rec.postcode,
    city: rec.city,
    email: rec.email?.trim() || flags.defaultEmail || '',
    phone: rec.phone,
    website: rec.website && !/^https?:\/\//i.test(rec.website.trim()) && rec.website.trim() ? `https://${rec.website.trim()}` : rec.website,
    area: rec.area,
    bio: rec.bio,
    source: flags.source || 'csv-import',
    ...(list.length ? { treatments: list } : {}),
  }
  for (const k of Object.keys(body)) if (typeof body[k] === 'string') body[k] = body[k].trim()
  return { body, errors }
}

const text = readFileSync(files[0], 'utf8')
const [header, ...data] = parseCsv(text)
if (!header) {
  console.error('Empty CSV.')
  process.exit(1)
}
const cols = header.map((h) => h.trim().toLowerCase())
for (const need of ['name', 'address', 'postcode', 'city']) {
  if (!cols.includes(need)) {
    console.error(`Missing required column "${need}". Columns found: ${cols.join(', ')}`)
    process.exit(1)
  }
}

// ---------- validate ----------
const results = []
const valid = []
const seen = new Map()
data.forEach((cells, i) => {
  const line = i + 2
  const rec = Object.fromEntries(cols.map((c, j) => [c, cells[j] ?? '']))
  const { body, errors } = rowToBody(rec)
  const v = validateListingInput(body)
  const problems = [...errors, ...(v.ok ? [] : Object.entries(v.errors).map(([k, m]) => `${k}: ${m}`))]
  if (!body.treatments) problems.push('warning: no treatments (venue will not be bookable)')
  const key = v.ok ? v.value.nameKey : null
  if (key && seen.has(key)) problems.push(`duplicate of line ${seen.get(key)} (same name + postcode)`)
  if (key) seen.set(key, line)
  const fatal = problems.filter((p) => !p.startsWith('warning'))
  results.push({ line, name: body.name, ok: fatal.length === 0, problems })
  if (fatal.length === 0) valid.push({ line, body })
})

const bad = results.filter((r) => !r.ok)
const warned = results.filter((r) => r.ok && r.problems.length)
console.log(`\nValidation: ${results.length} rows, ${valid.length} valid, ${bad.length} invalid, ${warned.length} with warnings.`)
for (const r of [...bad, ...warned]) {
  console.log(`  line ${r.line} ${r.ok ? 'WARN' : 'FAIL'} ${r.name || '(no name)'}`)
  r.problems.forEach((p) => console.log(`      - ${p}`))
}

const todo = flags.limit ? valid.slice(0, Number(flags.limit)) : valid
const spacingMs = Math.ceil(3_600_000 / perHour)
if (flags.dryRun) {
  const mins = Math.ceil(((todo.length - 1) * spacingMs) / 60000)
  console.log(`\nDry run: would send ${todo.length} request(s) at ≤${perHour}/hour (about ${Math.max(0, mins)} min). Nothing sent.`)
  process.exit(bad.length ? 1 : 0)
}

// ---------- send ----------
const url = process.env.PRIMPY_LISTING_API_URL
const key = process.env.PRIMPY_LISTING_API_KEY
if (!url || !key) {
  console.error('Set PRIMPY_LISTING_API_URL and PRIMPY_LISTING_API_KEY (or use --dry-run).')
  process.exit(2)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = flags.out || `import-results-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
const sent = []
let last = 0
for (const [n, { line, body }] of todo.entries()) {
  for (let attempt = 1; ; attempt++) {
    const wait = last + spacingMs - Date.now()
    if (last && wait > 0) await sleep(wait)
    last = Date.now()
    let res, json
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body) })
      json = await res.json().catch(() => ({}))
    } catch (e) {
      if (attempt < 3) { console.log(`  line ${line}: network error (${e.message}); retrying`); await sleep(5000 * attempt); continue }
      sent.push({ line, name: body.name, ok: false, error: e.message })
      break
    }
    if (res.status === 429 && attempt < 5) {
      const retry = Number(res.headers.get('retry-after')) || 600
      console.log(`  rate limited; waiting ${retry}s (the API allows 60 calls/hour)`)
      await sleep(retry * 1000)
      continue
    }
    if (res.status >= 500 && attempt < 3) { await sleep(10_000 * attempt); continue }
    const ok = res.status === 200 || res.status === 201
    sent.push({ line, name: body.name, ok, status: res.status, ...json })
    console.log(`  [${n + 1}/${todo.length}] line ${line} ${ok ? (json.created ? 'created' : 'updated') : `FAILED ${res.status}`} ${body.name}${ok ? ` → ${json.url}` : ` ${JSON.stringify(json.errors || json.error || '')}`}`)
    if (res.status === 401) { console.error('Unauthorized: check PRIMPY_LISTING_API_KEY. Stopping.'); writeFileSync(out, JSON.stringify(sent, null, 2)); process.exit(1) }
    break
  }
  writeFileSync(out, JSON.stringify(sent, null, 2))
}
const okCount = sent.filter((s) => s.ok).length
console.log(`\nDone: ${okCount}/${todo.length} succeeded. Results (ids, urls, preview links) in ${out}`)
process.exit(okCount === todo.length && !bad.length ? 0 : 1)
