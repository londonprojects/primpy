import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { assertFetchableUrl, isBlockedAddress, makeGuardedLookup, safeFetchHtml } from '../safeFetch.js'

test('private, loopback, link-local, metadata and reserved addresses are blocked', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0',
    '100.64.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '2002:7f00:1::', 'ff02::1', 'not-an-ip',
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip)
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(ip), false, ip)
  }
})

test('only public http(s) URLs on standard ports', () => {
  assert.equal(assertFetchableUrl('https://glow.co.uk/').hostname, 'glow.co.uk')
  for (const bad of [
    'ftp://glow.co.uk', 'file:///etc/passwd', 'http://localhost/', 'http://127.0.0.1/', 'http://[::1]/',
    'http://169.254.169.254/latest/meta-data', 'http://metadata.google.internal/', 'http://glow.co.uk:8080/',
    'https://user:pw@glow.co.uk/', 'http://intranet/', 'javascript:alert(1)', 'http://10.0.0.1/',
  ]) {
    assert.throws(() => assertFetchableUrl(bad), undefined, bad)
  }
})

test('guarded lookup refuses a name that resolves to a private address (DNS rebinding)', async () => {
  const lookup = makeGuardedLookup({ resolve: (h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]) })
  const err = await new Promise((resolve) => lookup('evil.example', {}, (e) => resolve(e)))
  assert.equal(err?.code, 'blocked-address')
  const ok = makeGuardedLookup({ resolve: (h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]) })
  const addr = await new Promise((resolve) => ok('fine.example', {}, (e, a) => resolve(a)))
  assert.equal(addr, '93.184.216.34')
})

// End to end against a local server: `testing` lets the test reach 127.0.0.1 on a random port.
test('redirect limit, size cap and HTML-only responses', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/page') return res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>hello</h1>')
    if (req.url === '/big') return res.writeHead(200, { 'content-type': 'text/html' }).end('x'.repeat(5000))
    if (req.url === '/json') return res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    if (req.url === '/to-meta') return res.writeHead(302, { location: 'http://169.254.169.254/' }).end()
    const n = Number(req.url.replace('/r', ''))
    if (Number.isFinite(n)) return res.writeHead(302, { location: n > 0 ? `/r${n - 1}` : '/page' }).end()
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const port = server.address().port
  const testing = { isAllowed: () => true, allowedPorts: [port], resolve: (h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]) }
  const base = `http://salon.test:${port}`

  assert.equal((await safeFetchHtml(`${base}/page`, { testing })).html, '<h1>hello</h1>')
  assert.equal((await safeFetchHtml(`${base}/r2`, { testing })).html, '<h1>hello</h1>')
  await assert.rejects(safeFetchHtml(`${base}/r5`, { testing }), { code: 'too-many-redirects' })
  const big = await safeFetchHtml(`${base}/big`, { testing, maxBytes: 1000 })
  assert.equal(big.html.length, 1000)
  assert.equal(big.truncated, true)
  await assert.rejects(safeFetchHtml(`${base}/json`, { testing }), { code: 'not-html' })
  // A redirect to a blocked literal address is refused even when the first hop was allowed.
  const strict = { ...testing, isAllowed: (ip) => ip === '127.0.0.1' }
  await assert.rejects(safeFetchHtml(`${base}/to-meta`, { testing: strict }), { code: 'blocked-address' })
})
