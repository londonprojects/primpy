// node --test worker/test/seo.test.mjs
// What each kind of address answers once the claimed-venue redirect (venueRedirect.js) and the 404s (routes.js) run together.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// src/config imports its files without ".ts", which wrangler resolves and Node doesn't.
registerHooks({
  resolve: (specifier, context, next) => next(/^\.{1,2}\/([^/]+\/)*[^/.]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});
const { seoFetch } = await import('../seo.js');

// Stand-ins for the Workers runtime: HTMLRewriter passes the page through, and /robots.txt and "/" are the only files.
class PassThroughRewriter {
  on() { return this; }
  transform(res) { return res; }
}
const env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/') return new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
      if (pathname === '/robots.txt') return new Response('User-agent: *', { headers: { 'content-type': 'text/plain' } });
      return new Response(null, { status: 404 });
    },
  },
};

// primpy_venueRedirect: only `old1` was claimed. Unclaimed and unknown venues both answer null.
const realFetch = globalThis.fetch;
let asked = [];
let lookupDown = false;
before(() => {
  globalThis.HTMLRewriter = PassThroughRewriter;
  globalThis.fetch = async (url) => {
    const id = new URL(url).searchParams.get('id');
    asked.push(id);
    if (lookupDown) throw new Error('timeout');
    return Response.json({ movedTo: id === 'old1' ? 'owner1' : null });
  };
});
after(() => {
  globalThis.fetch = realFetch;
  delete globalThis.HTMLRewriter;
});

async function get(path, init) {
  asked = [];
  return seoFetch(new Request(`https://primpy.app${path}`, init), env);
}

test('an old link to a claimed venue redirects to the owner\'s page, never 404', async () => {
  for (const [from, to] of [['/venue/old1', '/venue/owner1'], ['/venue/old1?tab=reviews', '/venue/owner1?tab=reviews'], ['/venue/old1/book/t1', '/venue/owner1/book/t1']]) {
    for (const method of ['GET', 'HEAD']) {
      const res = await get(from, { method });
      assert.equal(res.status, 301, `${method} ${from}`);
      assert.equal(res.headers.get('location'), `https://primpy.app${to}`);
    }
  }
});

test('an unclaimed venue opens as a normal page', async () => {
  for (const path of ['/venue/unclaimed1', '/venue/unclaimed1/book', '/claim/unclaimed1', '/claim/old1?token=x']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/, path);
  }
});

test('an address with no page is a 404, including under /venue', async () => {
  for (const path of ['/nope', '/venue', '/venue/', '/venue/unclaimed1/nope', '/venue/a/b/c']) {
    assert.equal((await get(path)).status, 404, path);
  }
});

// Only Firestore knows which venue ids exist, and primpy_venueRedirect doesn't say. The app shows its not-found page.
test('a venue id that doesn\'t exist is not redirected; the Worker serves the app with a 200', async () => {
  const res = await get('/venue/unknown1');
  assert.equal(res.status, 200);
  assert.deepEqual(asked, ['unknown1']);
});

test('if the lookup fails, an old link still opens the app, which moves the visitor itself', async () => {
  lookupDown = true;
  try {
    assert.equal((await get('/venue/old1')).status, 200);
  } finally {
    lookupDown = false;
  }
});

test('files, the sitemap and other pages never wait for the lookup', async () => {
  for (const path of ['/robots.txt', '/sitemap.xml', '/', '/search', '/nope']) {
    await get(path);
    assert.deepEqual(asked, [], path);
  }
});
