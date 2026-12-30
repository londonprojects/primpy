// node --test worker/test/preview-noindex.test.mjs
// Private salon previews (/preview/:id?token=…) are never indexed, never in the sitemap, and never leak their URL as a Referer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve: (specifier, context, next) => next(/^\.{1,2}\/([^/]+\/)*[^/.]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});
const { seoFetch, sitemapXml, isPrivatePath } = await import('../seo.js');

// HTMLRewriter stand-in that records what each handler appends to <head>.
let appended = [];
class RecordingRewriter {
  on(selector, handler) {
    if (selector === 'head') handler.element({ append: (html) => appended.push(html) });
    return this;
  }
  transform(res) { return res; }
}
const env = {
  ASSETS: {
    async fetch() {
      return new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  },
};
const realFetch = globalThis.fetch;
before(() => {
  globalThis.HTMLRewriter = RecordingRewriter;
  globalThis.fetch = async () => Response.json({ movedTo: null });
});
after(() => {
  globalThis.fetch = realFetch;
  delete globalThis.HTMLRewriter;
});

const get = async (path) => {
  appended = [];
  return seoFetch(new Request(`https://primpy.app${path}`), env);
};

test('preview pages: noindex header + meta, no-referrer, no canonical, not cached', async () => {
  for (const path of ['/preview/op_0123456789abcdef01234567?token=abc', '/preview/AbC123?token=x', '/Preview/op_x/']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive', path);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', path);
    assert.ok(appended.some((h) => h.includes('name="robots" content="noindex')), path);
    assert.ok(!appended.some((h) => h.includes('rel="canonical"')), path);
  }
});

test('public pages are unaffected', async () => {
  const res = await get('/for-business');
  assert.equal(res.headers.get('x-robots-tag'), null);
  assert.ok(appended.some((h) => h.includes('rel="canonical"')));
});

test('previews are never in the sitemap', () => {
  assert.ok(!/\/preview\//.test(sitemapXml()));
  assert.equal(isPrivatePath('/preview/x'), true);
  assert.equal(isPrivatePath('/venue/x'), false);
});
