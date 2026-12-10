import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_BODY_BYTES,
  bodyExceedsLimit,
  buildListingPatch,
  evaluateRateLimit,
  isJsonContentType,
  mergeTreatments,
  nameKey,
  parseDurationMinutes,
  parsePriceAmount,
  validateListingInput,
  verifyApiKey,
  websiteDomain,
} from '../venueListingApi.js'

const BASE_PAYLOAD = {
  name: 'The Glow Bar',
  email: 'Hello@GlowBar.co.uk',
  addressLine1: '14 Redchurch Street',
  city: 'London',
  postcode: 'e2 7dd',
}

test('verifyApiKey checks keys in constant time and rejects empty or disabled secrets', () => {
  assert.equal(verifyApiKey('secret-123', 'secret-123'), true)
  assert.equal(verifyApiKey(' secret-123 ', 'secret-123'), true)
  assert.equal(verifyApiKey('secret-124', 'secret-123'), false)
  assert.equal(verifyApiKey('short', 'much-longer-secret'), false)
  assert.equal(verifyApiKey('', 'secret-123'), false)
  assert.equal(verifyApiKey('none', 'none'), false)
  assert.equal(verifyApiKey(undefined, 'secret-123'), false)
})

test('isJsonContentType accepts application/json with or without charset', () => {
  assert.equal(isJsonContentType('application/json'), true)
  assert.equal(isJsonContentType('Application/JSON; charset=utf-8'), true)
  assert.equal(isJsonContentType('text/plain'), false)
  assert.equal(isJsonContentType(undefined), false)
})

test('bodyExceedsLimit enforces 10 KB cap', () => {
  assert.equal(bodyExceedsLimit({ rawBody: Buffer.alloc(MAX_BODY_BYTES) }), false)
  assert.equal(bodyExceedsLimit({ rawBody: Buffer.alloc(MAX_BODY_BYTES + 1) }), true)
  assert.equal(bodyExceedsLimit({ headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }), true)
  assert.equal(bodyExceedsLimit({ body: { name: 'Small' } }), false)
})

test('nameKey normalises punctuation, accents, apostrophes and postcode spaces', () => {
  assert.equal(nameKey("O'Neill's Café & Spa!", 'SW1A  1AA'), 'oneills cafe spa|sw1a1aa')
  assert.equal(nameKey('The Glow Bar', 'e2 7dd'), nameKey('the glow bar', 'E27DD'))
  assert.equal(nameKey('', 'E2 7DD'), null)
  assert.equal(nameKey('Glow', ''), null)
})

test('websiteDomain strips www and ignores shared social or directory hosts', () => {
  assert.equal(websiteDomain('https://www.GlowBar.co.uk/book'), 'glowbar.co.uk')
  assert.equal(websiteDomain('http://salon.example.com'), 'salon.example.com')
  assert.equal(websiteDomain('https://www.instagram.com/glowbar'), null)
  assert.equal(websiteDomain('https://www.treatwell.co.uk/place/glowbar'), null)
  assert.equal(websiteDomain('https://fresha.com/a/glowbar'), null)
  assert.equal(websiteDomain('ftp://glowbar.co.uk'), null)
  assert.equal(websiteDomain('not a url'), null)
})

test('parseDurationMinutes and parsePriceAmount handle numbers and formatted strings', () => {
  assert.equal(parseDurationMinutes(45), 45)
  assert.equal(parseDurationMinutes('45 min'), 45)
  assert.equal(parseDurationMinutes('1 hr 30 min'), 90)
  assert.equal(parseDurationMinutes('1.5 hours'), 90)
  assert.equal(parseDurationMinutes(0), null)
  assert.equal(parseDurationMinutes(-10), null)
  assert.equal(parseDurationMinutes('abc'), null)

  assert.equal(parsePriceAmount(45), 45)
  assert.equal(parsePriceAmount('£45'), 45)
  assert.equal(parsePriceAmount('£45.50'), 45.5)
  assert.equal(parsePriceAmount(0), 0)
  assert.equal(parsePriceAmount(-5), null)
  assert.equal(parsePriceAmount('free'), null)
})

test('validateListingInput accepts valid minimal and full payloads', () => {
  const min = validateListingInput(BASE_PAYLOAD)
  assert.equal(min.ok, true)
  assert.equal(min.value.status, 'listed')
  assert.equal(min.value.email, 'hello@glowbar.co.uk')
  assert.equal(min.value.postcode, 'E2 7DD')
  assert.equal(min.value.nameKey, 'the glow bar|e27dd')

  const full = validateListingInput({
    ...BASE_PAYLOAD,
    phone: '+44 20 7946 0000',
    website: 'https://www.glowbar.co.uk',
    bio: 'Independent Shoreditch salon.',
    region: 'Greater London',
    area: 'Shoreditch',
    source: 'outreach-reply',
    depositPercent: 20,
    latitude: 51.5245,
    longitude: -0.0754,
    photos: ['https://glowbar.co.uk/p1.jpg', 'https://glowbar.co.uk/p2.jpg'],
    openingHours: {
      monday: 'closed',
      tuesday: '10:30-19:30',
      sunday: 'Closed',
    },
    treatments: [
      { name: 'Cut & Blow Dry', duration: '1 hr 30 min', price: '£65', category: 'hair', description: 'Wash, cut and finish' },
      { name: 'Gel Manicure', duration: 45, price: 38 },
    ],
  })
  assert.equal(full.ok, true)
  assert.equal(full.value.websiteDomain, 'glowbar.co.uk')
  assert.deepEqual(full.value.openingHours, { monday: 'closed', tuesday: '10:30-19:30', sunday: 'closed' })
  assert.deepEqual(full.value.treatments, [
    { name: 'Cut & Blow Dry', duration: 90, price: 65, category: 'hair', description: 'Wash, cut and finish' },
    { name: 'Gel Manicure', duration: 45, price: 38 },
  ])
})

test('validateListingInput returns per-field errors for invalid inputs', () => {
  const missing = validateListingInput({})
  assert.equal(missing.ok, false)
  assert.ok(missing.errors.name)
  assert.ok(missing.errors.email)
  assert.ok(missing.errors.addressLine1)
  assert.ok(missing.errors.city)
  assert.ok(missing.errors.postcode)

  const bad = validateListingInput({
    ...BASE_PAYLOAD,
    email: 'not-an-email',
    website: 'javascript:alert(1)',
    depositPercent: 150,
    latitude: 51.5, // missing longitude
    photos: Array.from({ length: 8 }, (_, i) => `https://glowbar.co.uk/${i}.jpg`),
    openingHours: { funday: '10:00-18:00', monday: '19:00-10:00' },
    treatments: [{ name: '', duration: 'nope', price: -1 }],
    status: 'draft',
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.email)
  assert.ok(bad.errors.website)
  assert.ok(bad.errors.depositPercent)
  assert.ok(bad.errors.coordinate)
  assert.ok(bad.errors.photos)
  assert.ok(bad.errors['openingHours.funday'])
  assert.ok(bad.errors['openingHours.monday'])
  assert.ok(bad.errors['treatments[0].name'])
  assert.ok(bad.errors['treatments[0].duration'])
  assert.ok(bad.errors['treatments[0].price'])
  assert.ok(bad.errors.status)
})

test('validateListingInput allows minimal matching fields when status is unlisted', () => {
  const byName = validateListingInput({ name: 'The Glow Bar', postcode: 'E2 7DD', status: 'unlisted' })
  assert.equal(byName.ok, true)
  assert.equal(byName.value.status, 'unlisted')

  const bySite = validateListingInput({ website: 'https://glowbar.co.uk', status: 'unlisted' })
  assert.equal(bySite.ok, true)

  const neither = validateListingInput({ status: 'unlisted' })
  assert.equal(neither.ok, false)
  assert.ok(neither.errors.name)
})

test('mergeTreatments unions by name, keeps existing IDs/fields, and assigns svc-N to new ones', () => {
  const existing = [
    { id: 'svc-0', name: 'Cut & Blow Dry', duration: 60, price: 55, description: 'Existing desc', category: 'hair' },
    { id: 'svc-3', name: 'Brow Tint', duration: 20, price: 15 },
  ]
  const merged = mergeTreatments(existing, [
    { name: 'cut & blow dry', duration: 75, price: 65 },
    { name: 'Gel Manicure', duration: 45, price: 38, category: 'nails' },
  ])
  assert.deepEqual(merged, [
    { id: 'svc-0', name: 'cut & blow dry', duration: 75, price: 65, description: 'Existing desc', category: 'hair' },
    { id: 'svc-3', name: 'Brow Tint', duration: 20, price: 15 },
    { id: 'svc-4', name: 'Gel Manicure', duration: 45, price: 38, category: 'nails' },
  ])
})

test('buildListingPatch creates Primpy-compatible venue doc and never blanks fields on update', () => {
  const now1 = '2026-12-10T10:00:00.000Z'
  const v1 = validateListingInput({
    ...BASE_PAYLOAD,
    phone: '020 7946 0000',
    website: 'https://glowbar.co.uk',
    bio: 'Original bio',
    region: 'London',
    depositPercent: 25,
    latitude: 51.5245,
    longitude: -0.0754,
    photos: ['https://glowbar.co.uk/1.jpg'],
    openingHours: { monday: '10:00-18:00', tuesday: '10:00-18:00' },
    treatments: [{ name: 'Haircut', duration: 45, price: 40 }],
    source: 'outreach-reply',
    spotSlotsCompanyId: 'cLBawK7OHAOMzM3L1O91NJ4gkMU2',
    spotSlotsTourId: 'tour_123',
  }).value

  const created = buildListingPatch(v1, null, now1)
  assert.equal(created.action, 'created')
  assert.equal(created.patch.role, 'barber')
  assert.equal(created.patch.spotSlotsCompanyId, 'cLBawK7OHAOMzM3L1O91NJ4gkMU2')
  assert.equal(created.patch.spotSlotsTourId, 'tour_123')
  assert.equal(created.patch.shopName, 'The Glow Bar')
  assert.equal(created.patch.displayName, 'The Glow Bar')
  assert.equal(created.patch.contactEmail, 'hello@glowbar.co.uk')
  assert.equal(created.patch.email, 'hello@glowbar.co.uk')
  assert.equal(created.patch.barberAddressLine1, '14 Redchurch Street')
  assert.equal(created.patch.barberAddressCity, 'London')
  assert.equal(created.patch.barberAddressRegion, 'London')
  assert.deepEqual(created.patch.coordinate, { latitude: 51.5245, longitude: -0.0754 })
  assert.equal(created.patch.barberLat, 51.5245)
  assert.equal(created.patch.barberLng, -0.0754)
  assert.deepEqual(created.patch.barberServices, [{ id: 'svc-0', name: 'Haircut', duration: 45, price: 40 }])

  // Update omits phone/bio/depositPercent/monday hours: none of those should be blanked.
  const now2 = '2026-12-10T11:00:00.000Z'
  const v2 = validateListingInput({
    ...BASE_PAYLOAD,
    photos: ['https://glowbar.co.uk/2.jpg'],
    openingHours: { wednesday: '11:00-20:00' },
    treatments: [{ name: 'Facial', duration: 60, price: 70 }],
  }).value

  const updated = buildListingPatch(v2, created.patch, now2)
  assert.equal(updated.action, 'updated')
  assert.equal('bio' in updated.patch, false)
  assert.equal('phone' in updated.patch, false)
  assert.equal('depositPercent' in updated.patch, false)
  assert.deepEqual(updated.patch.openingHours, {
    monday: '10:00-18:00',
    tuesday: '10:00-18:00',
    wednesday: '11:00-20:00',
  })
  assert.deepEqual(updated.patch.photos, ['https://glowbar.co.uk/1.jpg', 'https://glowbar.co.uk/2.jpg'])
  assert.deepEqual(updated.patch.barberServices, [
    { id: 'svc-0', name: 'Haircut', duration: 45, price: 40 },
    { id: 'svc-1', name: 'Facial', duration: 60, price: 70 },
  ])
  assert.ok(updated.changedFields.includes('openingHours'))
  assert.ok(updated.changedFields.includes('photos'))
  assert.ok(updated.changedFields.includes('barberServices'))
  assert.equal(updated.changedFields.includes('shopName'), false)

  // Unlist hides venue without touching admin role.
  const unlistInput = validateListingInput({ name: 'The Glow Bar', postcode: 'E2 7DD', status: 'unlisted' }).value
  const unlisted = buildListingPatch(unlistInput, created.patch, now2)
  assert.equal(unlisted.action, 'unlisted')
  assert.equal(unlisted.patch.listingStatus, 'unlisted')
  assert.equal(unlisted.patch.role, 'barber_unlisted')

  const adminUnlisted = buildListingPatch(unlistInput, { ...created.patch, role: 'admin' }, now2)
  assert.equal('role' in adminUnlisted.patch, false)
})

test('evaluateRateLimit allows up to 60 calls/hour and returns Retry-After when exceeded', () => {
  const t0 = 1_700_000_000_000
  const first = evaluateRateLimit(null, t0)
  assert.equal(first.allowed, true)
  assert.deepEqual(first.nextState, { windowStartMs: t0, count: 1 })

  const atLimit = evaluateRateLimit({ windowStartMs: t0, count: 60 }, t0 + 10_000)
  assert.equal(atLimit.allowed, false)
  assert.equal(atLimit.retryAfterSec, 3590)

  const afterWindow = evaluateRateLimit({ windowStartMs: t0, count: 60 }, t0 + 3_600_000)
  assert.equal(afterWindow.allowed, true)
  assert.deepEqual(afterWindow.nextState, { windowStartMs: t0 + 3_600_000, count: 1 })
})
