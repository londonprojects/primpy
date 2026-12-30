/**
 * SEO for pages (runs before static assets, see wrangler.jsonc run_worker_first).
 * - 301s http:// (and www.) to https://primpy.app, so only one version of each page exists
 * - every HTML page gets a self-referencing https canonical (no query string, no trailing slash)
 * - the public pages in PAGE_SEO (src/config/siteContent.ts) also get their own <title> and meta
 *   description, and their H1, intro and links inside #root, so crawlers that don't run JavaScript
 *   (Ahrefs, AI crawlers) see real content and links. React's createRoot replaces that markup on load.
 * - 301s old /venue/ links to a listing its owner has claimed to the owner's venue page
 * - generates /sitemap.xml from PAGE_SEO
 * - URLs that are neither a file nor an app route (routes.js) get the not-found page with a real 404 status
 */
import { ORIGIN, SITE_NAME, PAGE_SEO, NOT_FOUND, INDEXABLE_PATHS, HOME_HERO, BUSINESS_SIGNUP, FOR_BUSINESS } from '../src/config/siteContent.ts';
import { categories } from '../src/config/categories.ts';
import { cities } from '../src/config/cities.ts';
import { FOR_BUSINESS_STEPS, FOR_BUSINESS_FAQ } from '../src/config/forBusiness.ts';
import { claimedVenueRedirect } from './venueRedirect.js';
import { isAppRoute } from './routes.js';

const CANONICAL_HOST = new URL(ORIGIN).hostname;
const OUR_HOSTS = new Set([CANONICAL_HOST, `www.${CANONICAL_HOST}`]);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "/c/hair/" -> "/c/hair"; "/" stays "/". */
export const normalizePath = (p) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/** The https://primpy.app URL to send this request to, or null if it's already there (or not one of our hosts). */
export function redirectTarget(request) {
  const url = new URL(request.url);
  if (!OUR_HOSTS.has(url.hostname)) return null; // workers.dev, previews, localhost
  if (url.protocol === 'https:' && url.hostname === CANONICAL_HOST) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  url.protocol = 'https:';
  url.hostname = CANONICAL_HOST;
  url.port = '';
  return url.toString();
}

// ---------- Server-rendered shell (replaced by React on load) ----------
const SHELL_CSS = `<style>
.ssr{max-width:1100px;margin:0 auto;padding:24px;line-height:1.55}
.ssr header{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center}
.ssr header>a{font-size:28px;font-weight:800;margin-right:auto}
.ssr nav{display:flex;flex-wrap:wrap;gap:6px 16px}
.ssr h1{font-size:clamp(36px,6vw,64px);line-height:1;margin:48px 0 16px}
.ssr h2{font-size:22px;margin:32px 0 8px}
.ssr ul{padding-left:20px}
.ssr footer{margin-top:48px;padding-top:16px;border-top:1px solid #e5e5e5;font-size:15px}
</style>`;

const link = (path, label) => `<a href="${esc(path)}">${esc(label)}</a>`;

const categoryList = (skip) =>
  `<ul>${categories
    .filter((c) => `/c/${c.id}` !== skip)
    .map((c) => `<li>${link(`/c/${c.id}`, c.name)}: ${esc(c.blurb)}</li>`)
    .join('')}</ul>`;

// SUPPLY: city landings and /for-business.
const cityList = (skip) =>
  `<ul>${cities.filter((c) => `/city/${c.slug}` !== skip).map((c) => `<li>${link(`/city/${c.slug}`, c.name)}</li>`).join('')}</ul>`;

function supplyBody(path) {
  const city = cities.find((c) => `/city/${c.slug}` === path);
  if (city) {
    return `<h2>Treatments in ${esc(city.name)}</h2>${categoryList()}`
      + `<h2>Areas</h2><p>${esc(city.areas.join(', '))}</p>`
      + `<h2>Other cities</h2>${cityList(path)}`
      + `<p>Own a salon in ${esc(city.name)}? ${link('/for-business', 'List it on Primpy')}</p>`;
  }
  if (path === '/for-business') {
    return `<h2>How it works</h2><ol>${FOR_BUSINESS_STEPS.map((s) => `<li><strong>${esc(s.title)}</strong> ${esc(s.text)}</li>`).join('')}</ol>`
      + `<h2>Pricing</h2><p>${esc(FOR_BUSINESS.intro)}</p>`
      + `<h2>Questions</h2>${FOR_BUSINESS_FAQ.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}`
      + `<p>${link('/business/signup', 'Create a business account')}</p>`;
  }
  return null;
}

function mainBody(path) {
  const supply = supplyBody(path);
  if (supply !== null) return supply;
  if (path === '/') {
    return `<h2>Browse by treatment</h2>${categoryList()}`
      + `<h2>${esc(BUSINESS_SIGNUP.h1)}</h2><p>${esc(BUSINESS_SIGNUP.intro)} ${link('/business/signup', 'For business')}</p>`;
  }
  const cat = categories.find((c) => `/c/${c.id}` === path);
  if (cat) {
    return `<p>Find ${esc(cat.name.toLowerCase())} venues in London, see real availability and book in two taps.</p>`
      + `<h2>More treatments</h2>${categoryList(path)}`;
  }
  if (path === '/business/signup') {
    return `<p>${esc(HOME_HERO.intro)}</p><h2>Treatments on ${SITE_NAME}</h2>${categoryList()}`;
  }
  return '';
}

export function shellHtml(path, seo) {
  const nav = categories.map((c) => link(`/c/${c.id}`, c.name)).join('') + link('/for-business', 'For business');
  return `${SHELL_CSS}<div class="ssr">
<header>${link('/', SITE_NAME)}<nav aria-label="Main">${nav}</nav></header>
<main><h1>${esc(seo.h1)}</h1><p>${esc(seo.intro)}</p>${mainBody(path)}</main>
<footer><p>${link('/', SITE_NAME)}: ${esc(HOME_HERO.intro)}</p><p>Cities: ${cities.map((c) => link(`/city/${c.slug}`, c.name)).join(' · ')} · ${link('/business/signup', 'Business sign-up')}</p></footer>
</div>`;
}

export function sitemapXml() {
  const items = INDEXABLE_PATHS.map((p) => `  <url><loc>${ORIGIN}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>\n`;
}

// ---------- HTMLRewriter handlers ----------
class AttrSetter {
  constructor(attr, value) { this.attr = attr; this.value = value; }
  element(el) { el.setAttribute(this.attr, this.value); }
}
class Remover { element(el) { el.remove(); } }
class TextSetter {
  constructor(value) { this.value = value; }
  element(el) { el.setInnerContent(this.value); }
}
class HeadAppender {
  constructor(html) { this.html = html; }
  element(el) { el.append(this.html, { html: true }); }
}
class InnerHtml {
  constructor(html) { this.html = html; }
  element(el) { el.setInnerContent(this.html, { html: true }); }
}

/** Pages that must never be indexed: private salon previews (they carry a claim token in the URL). */
export const isPrivatePath = (path) => /^\/preview\//i.test(path);
const PRIVATE_HEAD = '<meta name="robots" content="noindex, nofollow, noarchive" /><meta name="referrer" content="no-referrer" />';

/** Pages, the sitemap and 404s. Other files (assets, robots.txt) come from ASSETS as they are. */
export async function seoFetch(request, env) {
  const target = redirectTarget(request);
  if (target) return Response.redirect(target, 301);

  const url = new URL(request.url);
  if (url.pathname === '/sitemap.xml') {
    return new Response(request.method === 'HEAD' ? null : sitemapXml(), {
      headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
    });
  }

  const moved = await claimedVenueRedirect(request, env, CANONICAL_HOST);
  if (moved) return moved;

  // App routes are all index.html, which ASSETS serves at "/".
  let res = await env.ASSETS.fetch(isAppRoute(url.pathname) ? new Request(new URL('/', url), request) : request);
  const notFound = res.status === 404;
  if (notFound) {
    // React shows its NotFoundPage here. No request headers: a conditional one could turn the 404 into a 304.
    res = await env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method }));
  }
  if (!(res.headers.get('content-type') || '').includes('text/html')) return res;

  const path = normalizePath(url.pathname);
  const seo = notFound ? NOT_FOUND : PAGE_SEO[path];
  let rw = new HTMLRewriter().on('link[rel="canonical"]', new Remover());
  if (seo) {
    rw = rw
      .on('title', new TextSetter(seo.title))
      .on('div#root', new InnerHtml(shellHtml(path, seo)));
    if (seo.description) rw = rw.on('meta[name="description"]', new AttrSetter('content', seo.description));
  }
  // Private previews (/preview/:id?token=…): never indexed, no canonical, and the tokened URL is never sent as a Referer.
  const privatePage = !notFound && isPrivatePath(path);
  if (privatePage) rw = rw.on('head', new HeadAppender(PRIVATE_HEAD));
  else if (!notFound) rw = rw.on('head', new HeadAppender(`<link rel="canonical" href="${esc(ORIGIN + path)}" />`));
  const out = rw.transform(res);
  // The same index.html becomes different pages here, so don't let its ETag answer for them.
  const headers = new Headers(out.headers);
  headers.delete('etag');
  if (privatePage) {
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('Cache-Control', 'private, no-store');
  }
  if (notFound) return new Response(out.body, { status: 404, headers });
  return new Response(out.body, { status: out.status, statusText: out.statusText, headers });
}
