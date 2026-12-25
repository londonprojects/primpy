// node --test worker/venueRedirect.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { claimedVenueRedirect } from './venueRedirect.js'

/** Runs fn with fetch answering `reply` (or throwing it), and returns the URLs it was asked for. */
async function withLookup(reply, fn) {
  const asked = []
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    if (reply instanceof Error) throw reply
    return reply instanceof Response ? reply.clone() : Response.json(reply)
  }
  try { await fn() } finally { globalThis.fetch = real }
  return asked
}
const req = (path, init) => new Request(`https://primpy.app${path}`, init)
const go = (request, env = {}) => claimedVenueRedirect(request, env, 'primpy.app')
const target = async (request) => (await go(request))?.headers.get('location') ?? null

test('an old venue link gets a 301 to the owner\'s page, keeping the rest of the address', async () => {
  const asked = await withLookup({ movedTo: 'owner1' }, async () => {
    const res = await go(req('/venue/old1?tab=reviews'))
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), 'https://primpy.app/venue/owner1?tab=reviews')
    assert.equal(await target(req('/venue/old1/book?t=svc-1')), 'https://primpy.app/venue/owner1/book?t=svc-1')
    assert.equal(await target(req('/venue/old1/', { method: 'HEAD' })), 'https://primpy.app/venue/owner1/')
  })
  assert.match(asked[0], /\/primpy_venueRedirect\?id=old1$/)
})

test('no redirect when the venue has not moved, or the lookup fails or answers nonsense', async () => {
  const replies = [
    { movedTo: null }, { movedTo: 'old1' }, { movedTo: '//evil.example' }, { movedTo: '../admin' }, { movedTo: 5 }, {},
    new Response('Not found', { status: 404 }), new Response('<html>', { status: 200 }), new Error('timeout'),
  ]
  for (const r of replies) {
    await withLookup(r, async () => assert.equal(await target(req('/venue/old1')), null))
  }
})

test('other pages, claim links, examples and local builds are never looked up', async () => {
  const asked = await withLookup({ movedTo: 'owner1' }, async () => {
    for (const p of ['/', '/venue', '/venue/', '/claim/old1?token=x', '/preview/old1?token=x', '/venue/example-1', '/venue/a%2Fb']) {
      assert.equal(await target(req(p)), null, p)
    }
    assert.equal(await target(req('/venue/old1', { method: 'POST' })), null)
    assert.equal(await target(new Request('http://127.0.0.1:8787/venue/old1')), null)
  })
  assert.deepEqual(asked, [])
})
