import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SPOTSLOTS_API_BASE,
  SpotSlotsApiError,
  VENUE_SHARE_PERCENT,
  buildExperiencePayload,
  buildPayeePayload,
  ensureVenuePayee,
  getVenuePayee,
  parseExternalRef,
  serviceExternalRef,
  startVenuePayeeOnboarding,
  syncServiceToSpotSlots,
  venuePayeeDashboard,
  venuePayeeRef,
  venuePayoutView,
} from '../spotSlotsSync.js'

const BUSINESS = {
  id: 'biz_42',
  name: 'The Glow Bar',
  address: '14 Redchurch Street, London, E2 7DD',
  openingHours: {
    monday: 'closed',
    tuesday: '10:00-12:00',
    wednesday: '10:00-12:00',
  },
}

const SERVICE = {
  id: 'svc-0',
  title: 'Cut & Blow Dry',
  description: 'Wash, precision cut and blow dry',
  durationMinutes: 60,
  priceCents: 6500,
  capacity: 1,
  staffId: 'stylist-amy',
  active: true,
}

test('serviceExternalRef is deterministic and round-trips through parseExternalRef', () => {
  const ref1 = serviceExternalRef('biz_42', 'svc-0')
  const ref2 = serviceExternalRef('biz_42', 'svc-0')
  assert.equal(ref1, 'primpy-biz_42-svc-0')
  assert.equal(ref1, ref2)
  assert.deepEqual(parseExternalRef(ref1), { businessId: 'biz_42', serviceId: 'svc-0' })
  assert.equal(parseExternalRef('other-format'), null)
})

test('serviceExternalRef fits Spot Slots 60-char rule for a real venue uid and Treatments-page id', () => {
  // Firebase uid (28 chars) + `svc-${Date.now()}` (17 chars): the old
  // `primpy-biz-…-svc-…` form came to 61 and Spot Slots refused every create.
  const ref = serviceExternalRef('OjsSIgGrGOU4Da9yu7TXeXqT7GD3', 'svc-1793058131822')
  assert.equal(ref, 'primpy-OjsSIgGrGOU4Da9yu7TXeXqT7GD3-svc-1793058131822')
  assert.ok(ref.length <= 60, `ref is ${ref.length} chars`)
  assert.match(ref, /^[A-Za-z0-9._-]{1,60}$/)
  assert.deepEqual(parseExternalRef(ref), {
    businessId: 'OjsSIgGrGOU4Da9yu7TXeXqT7GD3',
    serviceId: 'svc-1793058131822',
  })
})

test('parseExternalRef still reads the original primpy-biz-…-svc-… form', () => {
  assert.deepEqual(parseExternalRef('primpy-biz-biz42-svc-svc7'), { businessId: 'biz42', serviceId: 'svc7' })
})

test('serviceExternalRef throws INVALID_EXTERNAL_REF when the ref cannot fit Spot Slots rules', () => {
  const tooLong = () => serviceExternalRef('OjsSIgGrGOU4Da9yu7TXeXqT7GD3', 'svc-' + '9'.repeat(30))
  assert.throws(tooLong, (err) => err instanceof SpotSlotsApiError && err.code === 'INVALID_EXTERNAL_REF')
  const badChars = () => serviceExternalRef('biz_42', 'svc 1')
  assert.throws(badChars, (err) => err instanceof SpotSlotsApiError && err.code === 'INVALID_EXTERNAL_REF')
  const hyphenBiz = () => serviceExternalRef('biz-42', 'svc-1')
  assert.throws(hyphenBiz, (err) => err instanceof SpotSlotsApiError && err.code === 'INVALID_EXTERNAL_REF')
})

test('syncServiceToSpotSlots reports an unbuildable ref without calling Spot Slots', async () => {
  let called = false
  const fetchImpl = async () => {
    called = true
    throw new Error('should not be called')
  }
  await assert.rejects(
    () => syncServiceToSpotSlots(BUSINESS, { ...SERVICE, id: 'svc-' + '9'.repeat(60) }, { apiKey: 'spot_test_key', fetchImpl }),
    (err) => err instanceof SpotSlotsApiError && err.code === 'INVALID_EXTERNAL_REF',
  )
  assert.equal(called, false)
})

test('buildExperiencePayload produces expected Spot Slots experience shape', () => {
  const payload = buildExperiencePayload(BUSINESS, SERVICE)
  assert.equal(payload.externalRef, 'primpy-biz_42-svc-0')
  assert.equal(payload.title, 'The Glow Bar — Cut & Blow Dry')
  assert.equal(payload.summary, 'Wash, precision cut and blow dry')
  assert.equal(payload.meetingPoint, '14 Redchurch Street, London, E2 7DD')
  assert.equal(payload.durationMinutes, 60)
  assert.equal(payload.capacity, 1)
  assert.equal(payload.availability.resource, 'biz-biz_42-staff-stylist-amy')
  assert.equal(payload.availability.cutoffHours, 2)
  assert.deepEqual(payload.availability.rules, [
    { weekdays: [2, 3], times: ['10:00', '10:30', '11:00'], capacity: 1 },
  ])
  assert.deepEqual(payload.bookingSettings, {
    customerTypes: [{ label: 'Cut & Blow Dry', priceCents: 6500 }],
  })
})

test('syncServiceToSpotSlots POSTs experience and PATCHes bookingEnabled with Bearer auth', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) })
    if (init.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ id: 'exp_abc123' }) }
    }
    return { ok: true, status: 200, json: async () => ({ id: 'exp_abc123', bookingEnabled: true }) }
  }

  const res = await syncServiceToSpotSlots(BUSINESS, SERVICE, {
    apiKey: 'spot_test_key',
    fetchImpl,
  })

  assert.deepEqual(res, {
    spotExperienceId: 'exp_abc123',
    bookingEnabled: true,
    externalRef: 'primpy-biz_42-svc-0',
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, `${SPOTSLOTS_API_BASE}/v1/experiences`)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers.Authorization, 'Bearer spot_test_key')
  assert.equal(calls[1].url, `${SPOTSLOTS_API_BASE}/v1/experiences/exp_abc123`)
  assert.equal(calls[1].method, 'PATCH')
  assert.deepEqual(calls[1].body, { bookingEnabled: true })
})

test('syncServiceToSpotSlots surfaces clear PAYOUTS_NOT_ENABLED error while keeping spotExperienceId', async () => {
  const fetchImpl = async (_url, init) => {
    if (init.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ id: 'exp_draft_9' }) }
    }
    return {
      ok: false,
      status: 422,
      json: async () => ({ error: { code: 'PAYOUTS_REQUIRED', message: 'Connect Stripe payouts before enabling booking.' } }),
    }
  }

  await assert.rejects(
    () => syncServiceToSpotSlots(BUSINESS, SERVICE, { apiKey: 'spot_test_key', fetchImpl }),
    (err) => {
      assert.ok(err instanceof SpotSlotsApiError)
      assert.equal(err.code, 'PAYOUTS_NOT_ENABLED')
      assert.equal(err.spotExperienceId, 'exp_draft_9')
      assert.match(err.message, /payouts are not enabled/i)
      return true
    },
  )
})

/* ---------- Venue payouts: the venue as a Spot Slots payee ---------- */

const json = (status, body) => ({ ok: status < 400, status, json: async () => body })

test('venuePayeeRef is primpy-<uid>, fits Spot Slots refs, and never parses as a service ref', () => {
  const uid = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9v' // 28-char Firebase uid
  assert.equal(venuePayeeRef(uid), `primpy-${uid}`)
  assert.equal(parseExternalRef(venuePayeeRef(uid)), null)
  assert.throws(() => venuePayeeRef(''), (e) => e instanceof SpotSlotsApiError && e.code === 'INVALID_PAYEE_REF')
  assert.throws(() => venuePayeeRef('has-dash'), (e) => e.code === 'INVALID_PAYEE_REF')
  assert.throws(() => venuePayeeRef('x'.repeat(60)), (e) => e.code === 'INVALID_PAYEE_REF')
})

test('buildPayeePayload names the venue, gives it 85% and only a valid email', () => {
  assert.equal(VENUE_SHARE_PERCENT, 85)
  assert.deepEqual(buildPayeePayload({ shopName: ' The Glow Bar ' }, { email: 'Owner@GlowBar.co.uk' }), {
    name: 'The Glow Bar',
    sharePercent: 85,
    email: 'owner@glowbar.co.uk',
  })
  assert.deepEqual(buildPayeePayload({ name: 'Glow' }, { email: 'not-an-email' }), { name: 'Glow', sharePercent: 85 })
  assert.equal(buildPayeePayload({}).name, 'Primpy venue')
})

test('buildExperiencePayload carries the payeeRef only when given', () => {
  assert.equal(buildExperiencePayload(BUSINESS, SERVICE).payeeRef, undefined)
  assert.equal(buildExperiencePayload(BUSINESS, SERVICE, { payeeRef: 'primpy-biz_42' }).payeeRef, 'primpy-biz_42')
})

test('syncServiceToSpotSlots links the experience to the venue payee', async () => {
  const bodies = []
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    return json(init.method === 'POST' ? 201 : 200, { id: 'exp_1' })
  }
  await syncServiceToSpotSlots(BUSINESS, SERVICE, { apiKey: 'k', payeeRef: 'primpy-biz_42', fetchImpl })
  assert.equal(bodies[0].payeeRef, 'primpy-biz_42')
})

test('ensureVenuePayee PUTs the venue as a payee', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) })
    return json(201, { payee: { ref: 'primpy-biz42', sharePercent: 85 } })
  }
  const out = await ensureVenuePayee({ id: 'biz42', shopName: 'Glow' }, { apiKey: 'k', email: 'a@b.co', fetchImpl })
  assert.deepEqual(out, { ref: 'primpy-biz42', payee: { ref: 'primpy-biz42', sharePercent: 85 } })
  assert.deepEqual(calls, [
    {
      url: `${SPOTSLOTS_API_BASE}/v1/payees/primpy-biz42`,
      method: 'PUT',
      auth: 'Bearer k',
      body: { name: 'Glow', sharePercent: 85, email: 'a@b.co' },
    },
  ])
})

test('payee errors keep Spot Slots’ own message (not the experience payout hint)', async () => {
  const fetchImpl = async () => json(422, { error: { code: 'unprocessable', message: 'This payee has no Stripe account yet: start onboarding first.' } })
  await assert.rejects(
    () => venuePayeeDashboard('biz42', { apiKey: 'k', fetchImpl }),
    (e) => e instanceof SpotSlotsApiError && e.status === 422 && e.code === 'unprocessable' && /no Stripe account yet/.test(e.message),
  )
})

test('getVenuePayee GETs without a body, and is null when the venue is not a payee yet', async () => {
  let init0
  const payee = { ref: 'primpy-biz42', ready: true }
  const ok = await getVenuePayee('biz42', {
    apiKey: 'k',
    fetchImpl: async (_url, init) => {
      init0 = init
      return json(200, { payee })
    },
  })
  assert.deepEqual(ok, payee)
  assert.equal(init0.method, 'GET')
  assert.equal('body' in init0, false)
  assert.equal(await getVenuePayee('biz42', { apiKey: 'k', fetchImpl: async () => json(404, { error: { code: 'not_found', message: 'No payee' } }) }), null)
  await assert.rejects(() => getVenuePayee('biz42', { apiKey: 'k', fetchImpl: async () => json(500, {}) }), SpotSlotsApiError)
  await assert.rejects(() => getVenuePayee('biz42', { apiKey: 'none' }), (e) => e.code === 'SPOTSLOTS_NOT_CONFIGURED')
})

test('startVenuePayeeOnboarding sends the return links and returns Stripe’s url', async () => {
  let call
  const out = await startVenuePayeeOnboarding(
    'biz42',
    { returnUrl: 'https://primpy.app/business/payouts?stripe=done', refreshUrl: 'https://primpy.app/business/payouts?stripe=expired' },
    {
      apiKey: 'k',
      fetchImpl: async (url, init) => {
        call = { url, method: init.method, body: JSON.parse(init.body) }
        return json(200, { url: 'https://connect.stripe.com/setup/e/acct_x/abc', testMode: false })
      },
    },
  )
  assert.deepEqual(out, { url: 'https://connect.stripe.com/setup/e/acct_x/abc', testMode: false })
  assert.equal(call.url, `${SPOTSLOTS_API_BASE}/v1/payees/primpy-biz42/onboarding`)
  assert.equal(call.method, 'POST')
  assert.deepEqual(call.body, { returnUrl: 'https://primpy.app/business/payouts?stripe=done', refreshUrl: 'https://primpy.app/business/payouts?stripe=expired' })
  await assert.rejects(
    () => startVenuePayeeOnboarding('biz42', { returnUrl: 'x', refreshUrl: 'y' }, { apiKey: 'k', fetchImpl: async () => json(200, {}) }),
    (e) => e.code === 'MISSING_ONBOARDING_URL',
  )
})

test('venuePayoutView shows status and amounts, never Stripe ids or email', () => {
  const v = venuePayoutView({
    ref: 'primpy-biz42',
    name: 'Glow',
    email: 'a@b.co',
    stripeAccountId: 'acct_secret',
    sharePercent: 85,
    testMode: false,
    connected: true,
    ready: true,
    detailsSubmitted: true,
    requirementsDue: 0,
    currency: 'GBP',
    readyCents: 7225,
    readyCount: 1,
    upcomingCents: 3000,
    upcomingCount: 2,
    paidCents: 10000,
    lastPaidAt: '2026-12-01T10:00:00.000Z',
  })
  assert.deepEqual(v, {
    testMode: false,
    connected: true,
    ready: true,
    detailsSubmitted: true,
    requirementsDue: 0,
    sharePercent: 85,
    currency: 'gbp',
    readyCents: 7225,
    readyCount: 1,
    upcomingCents: 3000,
    upcomingCount: 2,
    waitingCents: 10225,
    paidCents: 10000,
    lastPaidAt: '2026-12-01T10:00:00.000Z',
  })
  assert.equal(JSON.stringify(v).includes('acct_'), false)
  assert.equal(JSON.stringify(v).includes('@'), false)
  assert.equal(venuePayoutView(null), null)
})

