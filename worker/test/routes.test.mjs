// node --test worker/test/routes.test.mjs
// With BASE_URL set (e.g. http://127.0.0.1:8787 from `wrangler dev`), also checks real HTTP statuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_ROUTES, isAppRoute } from '../routes.js';

const VALID = [
  ...APP_ROUTES.map((r) => r.replace(':category', 'hair').replace(':slug', 'london').replace(/:\w+/g, 'abc123')),
  '/c/hair/', '/city/Manchester', '/Search', '/business/',
];
const UNKNOWN = [
  '/nope', '/nope/', '/nope/deep/er', '/nope.js', '/wp-login.php', '/api/nope', '/c', '/c/nope', '/c/hair/nope',
  '/city/nope', '/venue', '/venue/abc123/nope', '/business/nope', '/account/nope', '/searching',
];

test('APP_ROUTES matches the routes in src/App.tsx', () => {
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8');
  const paths = [...app.matchAll(/<Route\b[^>]*?\bpath="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
  assert.deepEqual([...APP_ROUTES].sort(), paths.sort());
});

test('isAppRoute accepts app routes and rejects everything else', () => {
  for (const p of VALID) assert.equal(isAppRoute(p), true, p);
  for (const p of UNKNOWN) assert.equal(isAppRoute(p), false, p);
});

const base = process.env.BASE_URL?.replace(/\/+$/, '');
const get = (path, init) => fetch(base + path, { redirect: 'manual', ...init });

test('HTTP statuses', { skip: !base && 'BASE_URL not set' }, async (t) => {
  await t.test('app routes are 200 HTML', async () => {
    for (const p of [...VALID, '/search?q=nails&city=london']) {
      const res = await get(p);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type'), /text\/html/, p);
      assert.match(await res.text(), /<script type="module"/, p);
    }
  });
  await t.test('unknown URLs are 404 with the not-found page', async () => {
    for (const p of UNKNOWN) {
      const res = await get(p);
      const html = await res.text();
      assert.equal(res.status, 404, p);
      assert.match(html, /<title>Page not found/, p);
      assert.match(html, /<h1>[^<]*doesn’t exist<\/h1>/, p);
      assert.doesNotMatch(html, /rel="canonical"/, p);
      assert.equal((await get(p, { method: 'HEAD' })).status, 404, `HEAD ${p}`);
    }
  });
  await t.test('missing files that skip the Worker are 404', async () => {
    for (const p of ['/assets/nope.js', '/venues/nope.webp']) assert.equal((await get(p)).status, 404, p);
  });
  await t.test('static files, the sitemap and real assets still work', async () => {
    const asset = (await (await get('/')).text()).match(/\/assets\/[^"]+\.js/)[0];
    for (const p of ['/robots.txt', '/sitemap.xml', '/sw.js', '/manifest.webmanifest', '/favicon.svg', '/venues/bramble.webp', asset]) {
      const res = await get(p);
      assert.equal(res.status, 200, p);
      assert.doesNotMatch(res.headers.get('content-type'), /text\/html/, p);
    }
  });
});
