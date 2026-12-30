#!/usr/bin/env node
/**
 * Create private, unpublished outreach previews from a CSV of salons, one per salon, each with its
 * own claim link (token hashed in Firestore, 30-day expiry). Same code as the admin page
 * (/admin/outreach -> primpy_importOutreachPreviews): functions/outreachPreviews.js.
 *
 * CSV: salon name, website, area, email (header row optional; with a header, any order).
 * Output CSV: name,email,preview_link,status. Links appear ONLY in this file, so keep it private.
 *
 * Re-running is safe: salons already listed (or already previewed, or removed by the salon) are
 * skipped, nothing existing is updated, and no token is rotated.
 *
 * Usage (from the repo root, after `cd functions && npm ci`):
 *   node scripts/outreach-previews.mjs salons.csv              # dry run: checks + website prefill, writes nothing
 *   node scripts/outreach-previews.mjs salons.csv --apply      # creates the previews
 * Options:
 *   --apply            write to Firestore (default is a dry run)
 *   --no-prefill       don't read the salons' websites
 *   --out FILE         output CSV (default outreach-previews-<time>.csv)
 *   --site URL         link base (default PRIMPY_SITE_URL or https://primpy.app)
 *   --project ID       Firebase project (default currentlyremote-snip)
 * Credentials: Application Default Credentials (`gcloud auth application-default login`) or
 * GOOGLE_APPLICATION_CREDENTIALS, for an account allowed to read/write Firestore.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  fetchWebsitePrefill,
  firestoreOutreachStore,
  readOutreachCsv,
  runOutreachImport,
  toOutputCsv,
} from '../functions/outreachPreviews.js'

const argv = process.argv.slice(2)
const flags = { apply: false, prefill: true }
const files = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--apply') flags.apply = true
  else if (a === '--no-prefill') flags.prefill = false
  else if (a === '--help' || a === '-h') flags.help = true
  else if (a === '--out' || a === '--site' || a === '--project') flags[a.slice(2)] = argv[++i]
  else if (a.startsWith('--')) {
    console.error(`Unknown option ${a}`)
    process.exit(2)
  } else files.push(a)
}
if (flags.help || files.length !== 1) {
  console.log('Usage: node scripts/outreach-previews.mjs <salons.csv> [--apply] [--no-prefill] [--out FILE] [--site URL] [--project ID]')
  process.exit(flags.help ? 0 : 2)
}

const rows = readOutreachCsv(readFileSync(files[0], 'utf8'))
if (!rows.length) {
  console.error('No salons in that CSV.')
  process.exit(2)
}

// firebase-admin lives in functions/node_modules.
const require = createRequire(new URL('../functions/package.json', import.meta.url))
const { initializeApp, applicationDefault } = require('firebase-admin/app')
const { getFirestore } = require('firebase-admin/firestore')
const projectId = flags.project || process.env.GCLOUD_PROJECT || 'currentlyremote-snip'
initializeApp({ credential: applicationDefault(), projectId })
const db = getFirestore()

const siteUrl = flags.site || process.env.PRIMPY_SITE_URL || 'https://primpy.app'
const batchId = `script-${new Date().toISOString().replace(/[:.]/g, '-')}`
console.log(`${flags.apply ? 'APPLY' : 'DRY RUN'}: ${rows.length} salon(s), project ${projectId}${flags.prefill ? '' : ', no website prefill'}`)

const { results, counts } = await runOutreachImport(rows, {
  store: firestoreOutreachStore(db),
  prefill: flags.prefill ? fetchWebsitePrefill : null,
  apply: flags.apply,
  siteUrl,
  createdBy: 'script',
  batchId,
})

const out = flags.out || `outreach-previews-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`
writeFileSync(out, toOutputCsv(results), { mode: 0o600 })
for (const r of results) console.log(`${r.status.padEnd(28).slice(0, 60)}  ${r.name}`)
console.log(`\n${JSON.stringify(counts)}\nWrote ${out}${flags.apply ? ' (contains claim links: keep it private)' : ' (dry run: no links)'}`)
process.exit(0)
