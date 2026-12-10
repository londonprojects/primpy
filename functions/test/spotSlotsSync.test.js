import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SPOTSLOTS_API_BASE,
  SpotSlotsApiError,
  buildExperiencePayload,
  parseExternalRef,
  serviceExternalRef,
  syncServiceToSpotSlots,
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
