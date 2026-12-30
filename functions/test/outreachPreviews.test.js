import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_IMPORT_ROWS,
  OUTREACH_TTL_MS,
  buildOutreachClaimPatch,
  buildPublishPatch,
  csvCell,
  firestoreOutreachStore,
  isOutreachPreviewId,
  nudgeDue,
  outreachNudgeEmail,
  outreachPreviewId,
  outreachPreviewState,
  outreachRemoveState,
  publicOutreachPreview,
  publishChecklist,
  readOutreachCsv,
  runOutreachImport,
  toOutputCsv,
  validateOutreachRow,
} from '../outreachPreviews.js'
import { hashPreviewToken } from '../previewClaim.js'

const NOW = Date.UTC(2026, 11, 30, 10, 0, 0)
const SITE = 'https://primpy.app'

/** In-memory stand-in for the Firestore store: `users` listings + `outreach_previews`. */
function memoryStore(users = []) {
  const previews = new Map()
  const match = (doc, where) => Object.entries(where).every(([k, v]) => v && doc[k] === v)
  return {
    previews,
    users,
    async getPreview(id) {
      return previews.get(id) ?? null
    },
    async findPreview(where) {
      for (const [id, d] of previews) if (match(d, where)) return { id, ...d }
      return null
    },
    async findListing(where) {
      return users.find((u) => match(u, where)) ?? null
    },
    async createPreview(id, doc) {
      if (previews.has(id)) return false
      previews.set(id, structuredClone(doc))
      return true
    },
  }
}

const CSV = `Salon name,Website,Area,Email
Glow & Co,https://www.glowandco.co.uk/,Islington,Owner@GlowAndCo.co.uk
Nail Bar,,Hackney,hello@nailbar.example
"Cutters, The",https://cutters.example/,Shoreditch,cutters@example.org
Already Here,https://alreadyhere.example,Soho,a@alreadyhere.example
Bad Row,https://x.example,Soho,not-an-email
`

let tokenN = 0
const newToken = () => `tok-${++tokenN}-${'x'.repeat(30)}`
const prefill = async (url) =>
  url.includes('glowandco')
    ? { name: 'Glow & Co', postcode: 'N1 0PQ', addressLine1: '12 Upper St', treatments: [{ name: 'Gel manicure', price: 32, duration: null }], found: ['name', 'postcode', 'addressLine1', 'treatments'] }
    : { found: [] }

test('CSV is read with or without a header, quoted fields and BOM', () => {
  const rows = readOutreachCsv(`\uFEFF${CSV}`)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[2], { line: 4, name: 'Cutters, The', website: 'https://cutters.example/', area: 'Shoreditch', email: 'cutters@example.org' })
  const bare = readOutreachCsv('Glow,glow.example,Islington,a@glow.example\n')
  assert.deepEqual(bare[0], { line: 1, name: 'Glow', website: 'glow.example', area: 'Islington', email: 'a@glow.example' })
})

test('import creates one preview per salon, skips listed ones, and outputs name,email,preview_link,status', async () => {
  const store = memoryStore([{ id: 'u1', role: 'barber', websiteDomain: 'alreadyhere.example' }])
  const { results } = await runOutreachImport(readOutreachCsv(CSV), { store, prefill, apply: true, siteUrl: SITE, nowMs: NOW, newToken })
  assert.deepEqual(results.map((r) => r.status.split(' (')[0]), ['created', 'created', 'created', 'skipped: already listed', 'error: invalid email'])
  assert.equal(store.previews.size, 3)
  const glow = results[0]
  assert.equal(glow.email, 'owner@glowandco.co.uk')
  assert.match(glow.preview_link, /^https:\/\/primpy\.app\/preview\/op_[0-9a-f]{24}\?token=tok-/)
  const doc = store.previews.get(glow.id)
  // Only the hash is stored, never the raw token; 30-day expiry; nothing public about it.
  const token = new URL(glow.preview_link).searchParams.get('token')
  assert.equal(doc.claimTokenHash, hashPreviewToken(token))
  assert.ok(!JSON.stringify(doc).includes(token))
  assert.equal(doc.claimExpiresAt, new Date(NOW + OUTREACH_TTL_MS).toISOString())
  assert.equal(doc.status, 'preview')
  assert.equal(doc.outreachEmail, 'owner@glowandco.co.uk')
  // Prefill only what was found; unknown duration stays null, never a default.
  assert.deepEqual(doc.barberServices, [{ id: 'svc-0', name: 'Gel manicure', price: 32, duration: null }])
  assert.equal(doc.openingHours, undefined)
  assert.equal(doc.nameKey, 'glow co|n10pq')

  const csv = toOutputCsv(results)
  assert.equal(csv.split('\n')[0], 'name,email,preview_link,status')
  assert.match(csv, /"Cutters, The",cutters@example.org,https:\/\/primpy\.app\/preview\//)
})

test('rerunning the same CSV creates no duplicates and never rotates a token', async () => {
  const store = memoryStore()
  const first = await runOutreachImport(readOutreachCsv(CSV), { store, prefill, apply: true, siteUrl: SITE, nowMs: NOW, newToken })
  const before = structuredClone([...store.previews.entries()])
  const second = await runOutreachImport(readOutreachCsv(CSV), { store, prefill, apply: true, siteUrl: SITE, nowMs: NOW + 1000, newToken })
  assert.equal(store.previews.size, before.length)
  assert.deepEqual([...store.previews.entries()], before) // untouched: same token hashes, same expiry
  assert.equal(first.results.filter((r) => r.preview_link).length, 4)
  assert.equal(second.results.filter((r) => r.preview_link).length, 0)
  for (const r of second.results.slice(0, 4)) assert.match(r.status, /^skipped: already listed/)
})

test('duplicates inside one CSV, and existing listings by name+postcode from the website, are skipped', async () => {
  const store = memoryStore([{ id: 'v9', role: 'barber_preview', nameKey: 'glow co|n10pq' }])
  const csv = 'name,website,area,email\nNail Bar,,Hackney,a@b.example\nnail  bar,,HACKNEY,c@d.example\nGlow & Co,https://glowandco.co.uk,Islington,o@glowandco.co.uk\n'
  const { results } = await runOutreachImport(readOutreachCsv(csv), { store, prefill, apply: true, siteUrl: SITE, nowMs: NOW, newToken })
  assert.deepEqual(results.map((r) => r.status.split(' (')[0]), ['created', 'skipped: duplicate row in this CSV', 'skipped: already listed'])
})

test('a concurrent create of the same salon loses cleanly (create-only)', async () => {
  const store = memoryStore()
  const rows = readOutreachCsv('name,website,area,email\nGlow,https://glow.example,Islington,a@glow.example\n')
  // Another import creates it between our checks and our write.
  const realGet = store.getPreview
  store.getPreview = async () => null
  await runOutreachImport(rows, { store, apply: true, siteUrl: SITE, nowMs: NOW, newToken })
  const hash = [...store.previews.values()][0].claimTokenHash
  const { results } = await runOutreachImport(rows, { store: { ...store, findPreview: async () => null }, apply: true, siteUrl: SITE, nowMs: NOW, newToken })
  store.getPreview = realGet
  assert.equal(results[0].status, 'skipped: already listed (preview exists)')
  assert.equal(results[0].preview_link, '')
  assert.equal([...store.previews.values()][0].claimTokenHash, hash)
})

test('dry run writes nothing and shows no links', async () => {
  const store = memoryStore()
  const { results } = await runOutreachImport(readOutreachCsv(CSV), { store, prefill, apply: false, siteUrl: SITE, nowMs: NOW, newToken })
  assert.equal(store.previews.size, 0)
  assert.ok(results.slice(0, 4).every((r) => r.preview_link === '' && r.status.startsWith('would create')))
})

test('the import is capped', async () => {
  const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ({ name: `S${i}`, email: `s${i}@x.example` }))
  await assert.rejects(runOutreachImport(rows, { store: memoryStore(), siteUrl: SITE }))
})

test('preview ids are stable and depend on the salon, not the email', () => {
  const a = validateOutreachRow({ name: 'Glow', website: 'glow.example', email: 'a@glow.example' }).value
  const b = validateOutreachRow({ name: 'Glow Salon', website: 'https://www.glow.example/book', email: 'b@glow.example' }).value
  assert.equal(a.id, b.id)
  assert.ok(isOutreachPreviewId(a.id))
  // Shared platforms (Instagram, Fresha...) don't identify a salon: fall back to name + area.
  const c = validateOutreachRow({ name: 'Glow', website: 'https://instagram.com/glow', area: 'Soho', email: 'a@glow.example' }).value
  assert.equal(c.websiteDomain, null)
  assert.equal(c.id, outreachPreviewId({ websiteDomain: null, nameAreaKey: 'glow|soho' }))
})

/* ---------- claim ---------- */

const TOKEN = 'raw-token-abcdefghijklmnopqrstuvwxyz'
const preview = {
  status: 'preview',
  shopName: 'Glow & Co',
  barberAddressLine1: '12 Upper St',
  postcode: 'N1 0PQ',
  websiteDomain: 'glowandco.co.uk',
  nameKey: 'glow co|n10pq',
  barberServices: [{ id: 'svc-0', name: 'Gel manicure', price: 32, duration: null }],
  outreachEmail: 'owner@glowandco.co.uk',
  claimTokenHash: hashPreviewToken(TOKEN),
  claimExpiresAt: new Date(NOW + OUTREACH_TTL_MS).toISOString(),
  claimedBy: null,
}

test('claim: the email the link was sent to, signed in, can claim (case-insensitive)', () => {
  assert.equal(outreachPreviewState(preview, TOKEN, NOW, { claimantEmail: 'Owner@GlowAndCo.co.uk', claimantUid: 'u1' }).ok, true)
})

test('claim: a wrong email cannot claim, even with the right link', () => {
  const s = outreachPreviewState(preview, TOKEN, NOW, { claimantEmail: 'someone@gmail.com', claimantUid: 'u2' })
  assert.equal(s.ok, false)
  assert.equal(s.reason, 'wrong-email')
  assert.equal(s.emailHint, 'o•••@glowandco.co.uk')
  assert.equal(outreachPreviewState(preview, TOKEN, NOW, { claimantEmail: '', claimantUid: 'u2' }).reason, 'wrong-email')
  assert.equal(outreachPreviewState({ ...preview, outreachEmail: '' }, TOKEN, NOW, { claimantEmail: '' }).reason, 'wrong-email')
})

test('claim and view: an expired token fails; a wrong token fails', () => {
  const later = NOW + OUTREACH_TTL_MS + 1
  assert.equal(outreachPreviewState(preview, TOKEN, later).reason, 'expired')
  assert.equal(outreachPreviewState(preview, TOKEN, later, { claimantEmail: 'owner@glowandco.co.uk' }).reason, 'expired')
  assert.equal(outreachPreviewState(preview, 'nope', NOW, { claimantEmail: 'owner@glowandco.co.uk' }).reason, 'invalid-token')
  assert.equal(outreachPreviewState({ ...preview, claimExpiresAt: null }, TOKEN, NOW).reason, 'expired')
})

test('claim: claimed and removed previews', () => {
  const claimed = { ...preview, status: 'claimed', claimedBy: 'u1', claimTokenHash: null }
  assert.equal(outreachPreviewState(claimed, TOKEN, NOW, { claimantEmail: 'owner@glowandco.co.uk', claimantUid: 'u1' }).reason, 'already-yours')
  assert.equal(outreachPreviewState(claimed, TOKEN, NOW, { claimantEmail: 'owner@glowandco.co.uk', claimantUid: 'u3' }).reason, 'already-claimed')
  assert.equal(outreachPreviewState({ ...preview, status: 'removed' }, TOKEN, NOW).reason, 'not-found')
})

test('remove: needs the token, works after expiry, not after a claim', () => {
  assert.equal(outreachRemoveState(preview, TOKEN).ok, true)
  assert.equal(outreachRemoveState(preview, 'nope').ok, false)
  assert.equal(outreachRemoveState({ ...preview, claimExpiresAt: '2020-01-01T00:00:00Z' }, TOKEN).ok, true)
  assert.equal(outreachRemoveState({ ...preview, status: 'claimed', claimedBy: 'u1' }, TOKEN).reason, 'already-claimed')
  assert.equal(outreachRemoveState({ ...preview, status: 'removed' }, 'anything').already, true)
})

test('the token holder sees venue fields only: no email, token hash or ops fields', () => {
  const v = publicOutreachPreview({ ...preview, createdBy: 'admin1', batchId: 'b1' })
  const json = JSON.stringify(v)
  assert.ok(!json.includes('owner@glowandco'))
  assert.ok(!json.includes(preview.claimTokenHash))
  assert.ok(!('createdBy' in v) && !('outreachEmail' in v) && !('claimTokenHash' in v))
  assert.deepEqual(v.treatments, [{ id: 'svc-0', name: 'Gel manicure', price: 32, duration: null }])
})

test('a claim makes an unpublished venue: listingStatus unlisted + draft, checklist reset', () => {
  const patch = buildOutreachClaimPatch(preview, 'op_x', { role: 'customer', displayName: 'Sam' }, '2026-12-30T10:00:00.000Z', 'Owner@GlowAndCo.co.uk')
  assert.equal(patch.role, 'barber')
  assert.equal(patch.listingStatus, 'unlisted')
  assert.equal(patch.publishState, 'draft')
  assert.equal(patch.displayName, undefined) // keeps the owner's own
  assert.equal(patch.contactEmail, 'owner@glowandco.co.uk')
  assert.equal(patch.claimedFromOutreachPreviewId, 'op_x')
  assert.equal(patch.detailsConfirmedAt, null)
  assert.ok(!('outreachEmail' in patch) && !('claimTokenHash' in patch))
  // An admin keeps the admin role; owner data already on the doc is not overwritten.
  const admin = buildOutreachClaimPatch(preview, 'op_x', { role: 'admin', shopName: 'Mine' })
  assert.equal(admin.role, 'admin')
  assert.equal(admin.shopName, undefined)
})

test('publish checklist: details, photo, prices; then publish', () => {
  const owner = { ...buildOutreachClaimPatch(preview, 'op_x', {}, '2026-12-30T10:00:00.000Z') }
  let c = publishChecklist(owner)
  assert.equal(c.published, false)
  assert.deepEqual(c.missing, ['details', 'photo', 'prices'])
  owner.detailsConfirmedAt = 'x'
  owner.barberLogoDataUrl = 'data:image/jpeg;base64,xx'
  owner.pricesConfirmedAt = 'x'
  c = publishChecklist(owner)
  assert.deepEqual(c.missing, ['prices']) // the gel manicure has no duration yet
  owner.barberServices = [{ id: 'svc-0', name: 'Gel manicure', price: 32, duration: 45 }]
  c = publishChecklist(owner)
  assert.equal(c.canPublish, true)
  const live = { ...owner, ...buildPublishPatch('2026-12-31T00:00:00.000Z') }
  assert.equal(publishChecklist(live).published, true)
  assert.equal(live.listingStatus, 'listed')
})

test('nudge: once, 2 days after the claim, only while unpublished', () => {
  const claimed = { status: 'claimed', claimedBy: 'u1', claimedAt: new Date(NOW).toISOString(), nudgeSentAt: null }
  const draft = buildOutreachClaimPatch(preview, 'op_x', {})
  assert.equal(nudgeDue(claimed, draft, NOW + 47 * 3600_000), false)
  assert.equal(nudgeDue(claimed, draft, NOW + 48 * 3600_000), true)
  assert.equal(nudgeDue({ ...claimed, nudgeSentAt: 'already' }, draft, NOW + 72 * 3600_000), false)
  assert.equal(nudgeDue(claimed, { ...draft, ...buildPublishPatch() }, NOW + 72 * 3600_000), false)
  assert.equal(nudgeDue({ ...claimed, status: 'preview' }, draft, NOW + 72 * 3600_000), false)
  const mail = outreachNudgeEmail({ shopName: 'Glow <&> Co', siteUrl: SITE, checklist: publishChecklist(draft) })
  assert.match(mail.subject, /isn’t live on Primpy yet/)
  assert.match(mail.text, /Check your details\n- Add a photo\n- Confirm your prices\n- Publish/)
  assert.ok(mail.html.includes('Glow &lt;&amp;&gt; Co'))
})

test('CSV output cells cannot become spreadsheet formulas', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`)
  assert.equal(csvCell('+44 20'), "'+44 20")
  assert.equal(csvCell('plain'), 'plain')
})

test('firestoreOutreachStore.createPreview is create-only', async () => {
  const docs = new Map()
  const db = {
    collection: () => ({
      doc: (id) => ({
        create: async (d) => {
          if (docs.has(id)) throw Object.assign(new Error('6 ALREADY_EXISTS: Document already exists'), { code: 6 })
          docs.set(id, d)
        },
      }),
    }),
  }
  const store = firestoreOutreachStore(db)
  assert.equal(await store.createPreview('op_1', { a: 1 }), true)
  assert.equal(await store.createPreview('op_1', { a: 2 }), false)
  assert.deepEqual(docs.get('op_1'), { a: 1 })
})
