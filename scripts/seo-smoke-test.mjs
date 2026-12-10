#!/usr/bin/env node
/**
 * SEO smoke test.
 *
 * Crawls a locally served build the way Ahrefs Site Audit does: raw HTML, no
 * JavaScript, starting at "/" plus every sitemap URL and following only
 * <a href> links, skipping paths robots.txt disallows for AhrefsSiteAudit
 * (its own group, else "*"). Fails on the regressions that showed up as Site Audit
 * errors: orphan pages, sitemap URLs that aren't 200 or are noindex, broken
 * internal links, pages with no links, and missing or bad title, meta
 * description, H1 and canonical tags.
 *
 * Usage (serve the build first, e.g. `npx wrangler dev --port 8787`):
 *   node scripts/seo-smoke-test.mjs --base http://127.0.0.1:8787 [options]
 *
 * Options:
 *   --base URL          where the build is served (required)
 *   --origin URL        production origin, e.g. https://example.com
 *                       (default: the origin of the sitemap's first <loc>)
 *   --wait SECONDS      wait up to this long for --base to answer (default 0)
 *   --max-pages N       stop after crawling N URLs (default 1000)
 *   --skip REGEX        don't crawl paths matching REGEX (repeatable)
 *   --ignore-robots     crawl paths robots.txt disallows too
 *   --allow RULE=REGEX  don't report RULE for paths matching REGEX (repeatable)
 *   --title-max N       longest allowed <title>, in characters (default 70)
 *   --desc-min N        shortest allowed meta description (default 100)
 *   --desc-max N        longest allowed meta description (default 160)
 *   --strict            treat warnings as failures too
 *
 * Fails (exit 1) on what Ahrefs reports as errors, plus missing or repeated
 * title, meta description, H1 and canonical tags. Lengths and duplicates
 * across pages are warnings, as in Ahrefs (they don't lower Health score).
 * In GitHub Actions each finding is also shown on the PR as an annotation.
 * No dependencies; needs Node 18+.
 * The same file is copied into each site repo; update every copy when changing it.
 */

const USER_AGENT = 'Mozilla/5.0 (compatible; AhrefsSiteAudit/6.1; +http://ahrefs.com/robot/site-audit) seo-smoke-test'
const CONCURRENCY = 8
const TIMEOUT_MS = 20000

// ---------- options ----------
function parseArgs(argv) {
  const o = { skip: [], allow: [], wait: 0, maxPages: 1000, titleMax: 70, descMin: 100, descMax: 160, strict: false, ignoreRobots: false }
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2)
    const val = () => (inline !== undefined ? inline : argv[++i])
    switch (flag) {
      case '--base': o.base = val(); break
      case '--origin': o.origin = val(); break
      case '--wait': o.wait = Number(val()); break
      case '--max-pages': o.maxPages = Number(val()); break
      case '--skip': o.skip.push(new RegExp(val())); break
      case '--allow': {
        const [rule, re] = val().split(/=(.*)/s, 2)
        o.allow.push({ rule, re: new RegExp(re ?? '.*') })
        break
      }
      case '--title-max': o.titleMax = Number(val()); break
      case '--desc-min': o.descMin = Number(val()); break
      case '--desc-max': o.descMax = Number(val()); break
      case '--strict': o.strict = true; break
      case '--ignore-robots': o.ignoreRobots = true; break
      case '-h': case '--help':
        console.log('Usage: node seo-smoke-test.mjs --base http://127.0.0.1:8787 [--origin https://example.com] [--wait 60] [--skip REGEX] [--allow RULE=REGEX] [--ignore-robots]')
        process.exit(0)
        break
      default:
        console.error(`Unknown option: ${argv[i]}`)
        process.exit(2)
    }
  }
  if (!o.base) { console.error('--base is required'); process.exit(2) }
  o.base = o.base.replace(/\/+$/, '')
  return o
}

// ---------- HTML helpers (regex-based; enough for server-rendered markup) ----------
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', middot: '·', bull: '•', pound: '£', euro: '€',
  copy: '©', reg: '®', trade: '™', times: '×', rarr: '→', larr: '←',
}
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    try { return String.fromCodePoint(n) } catch { return m }
  }
  return NAMED[e.toLowerCase()] ?? m
})
const text = (s) => decode(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
const len = (s) => [...s].length

const tagRe = (name) => new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi')
function attrs(tag) {
  const out = {}
  const body = tag.replace(/^<\s*[\w:-]+/, '').replace(/\/?\s*>$/, '')
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  while ((m = re.exec(body))) {
    const k = m[1].toLowerCase()
    if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? '')
  }
  return out
}
const tags = (html, name) => (html.match(tagRe(name)) || []).map(attrs)

function parseHtml(raw) {
  // Crawlers ignore script/style bodies and comments.
  const html = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi)].map((m) => text(m[1]))
  const metas = tags(html, 'meta')
  const named = (n) => metas.filter((m) => (m.name || '').toLowerCase() === n).map((m) => m.content ?? '')
  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map((m) => text(m[1]))
  const canonicals = tags(html, 'link')
    .filter((l) => (l.rel || '').toLowerCase().split(/\s+/).includes('canonical'))
    .map((l) => l.href ?? '')
  const hrefs = tags(html, 'a').map((a) => a.href).filter((h) => h !== undefined)
  const robots = [...named('robots'), ...named('googlebot')].join(',').toLowerCase()
  return { titles, descriptions: named('description'), h1s, canonicals, hrefs, robots }
}

// ---------- fetching ----------
async function get(url) {
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const type = res.headers.get('content-type') || ''
    const body = /text\/|xml|json/.test(type) ? await res.text() : (await res.arrayBuffer(), '')
    return { status: res.status, type, body, location: res.headers.get('location'), xRobots: (res.headers.get('x-robots-tag') || '').toLowerCase() }
  } catch (err) {
    return { status: 0, type: '', body: '', error: err.cause?.code || err.name || String(err) }
  }
}

async function waitFor(base, seconds) {
  const until = Date.now() + seconds * 1000
  for (;;) {
    try { await fetch(`${base}/`, { redirect: 'manual', signal: AbortSignal.timeout(3000) }); return true } catch {}
    if (Date.now() > until) return false
    await new Promise((r) => setTimeout(r, 1000))
  }
}

async function pool(items, fn) {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift())
  }))
}

// ---------- main ----------
const opts = parseArgs(process.argv.slice(2))
const findings = []
const report = (level, rule, path, detail) => {
  if (opts.allow.some((a) => (a.rule === rule || a.rule === '*') && a.re.test(path))) return
  findings.push({ level, rule, path, detail })
}
const fail = (...a) => report('FAIL', ...a)
const warn = (...a) => report('WARN', ...a)

if (opts.wait > 0 && !(await waitFor(opts.base, opts.wait))) {
  console.error(`Nothing answered at ${opts.base} within ${opts.wait}s`)
  process.exit(2)
}

const baseUrl = new URL(opts.base)
const ASSET_EXT = /\.(js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|pdf|zip|json|txt|xml)$/i

// robots.txt
const robots = await get(`${opts.base}/robots.txt`)
let sitemapRefs = []
if (robots.status !== 200) fail('robots-txt', '/robots.txt', `returned ${robots.status || robots.error}`)
else if (!/^text\/plain/i.test(robots.type)) fail('robots-txt', '/robots.txt', `served as "${robots.type}", not text/plain`)
else {
  sitemapRefs = [...robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1])
  if (blocksEverything(robots.body)) warn('robots-txt', '/robots.txt', 'User-agent: * is disallowed from the whole site')
}
const robotsRules = robots.status === 200 && !opts.ignoreRobots ? rulesFor(robots.body, ['ahrefssiteaudit', '*']) : []
const robotsAllows = (path) => {
  // RFC 9309: the longest matching rule wins; Allow wins a tie.
  let best = null
  for (const r of robotsRules) {
    if (!r.re.test(path)) continue
    if (!best || r.len > best.len || (r.len === best.len && r.allow)) best = r
  }
  return !best || best.allow
}
function rulesFor(txt, tokens) {
  // Rules of the first group (in token order) whose User-agent matches; groups
  // naming the same agent are merged. Patterns support * and a trailing $.
  const groups = []
  let cur = null
  let inRules = false
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/)
    if (!m) continue
    const [k, v] = [m[1].toLowerCase(), m[2]]
    if (k === 'user-agent') {
      if (!cur || inRules) { cur = { agents: [], rules: [] }; groups.push(cur); inRules = false }
      cur.agents.push(v.toLowerCase())
      continue
    }
    if (k === 'sitemap' || !cur) continue
    inRules = true
    if ((k === 'allow' || k === 'disallow') && v) {
      const src = v.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$(?!$)/g, '\\$')
      cur.rules.push({ allow: k === 'allow', len: v.length, re: new RegExp(`^${src}`) })
    }
  }
  for (const t of tokens) {
    const hit = groups.filter((g) => g.agents.includes(t))
    if (hit.length) return hit.flatMap((g) => g.rules)
  }
  return []
}
function blocksEverything(txt) {
  // True when the "*" group has "Disallow: /" and no Allow lines.
  let agents = []
  let inRules = false
  const star = { disallowAll: false, allows: 0 }
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/)
    if (!m) continue
    const [k, v] = [m[1].toLowerCase(), m[2]]
    if (k === 'user-agent') {
      if (inRules) { agents = []; inRules = false }
      agents.push(v)
      continue
    }
    if (k === 'sitemap') continue
    inRules = true
    if (!agents.includes('*')) continue
    if (k === 'disallow' && v === '/') star.disallowAll = true
    if (k === 'allow' && v) star.allows++
  }
  return star.disallowAll && star.allows === 0
}

// sitemap(s)
const sitemapPaths = []
const sitemapOrigins = new Set()
const toPathAnyHost = (u) => { const x = new URL(u, opts.base); return x.pathname + x.search }
async function readSitemap(path, depth = 0) {
  const sm = await get(`${opts.base}${path}`)
  if (sm.status !== 200) return fail('sitemap', path, `returned ${sm.status || sm.error}${sm.location ? ` → ${sm.location}` : ''}`)
  if (!/xml/i.test(sm.type)) return fail('sitemap', path, `served as "${sm.type}", not XML`)
  const locs = [...sm.body.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((m) => decode(m[1]))
  if (/<sitemapindex\b/i.test(sm.body)) {
    if (depth < 2) for (const loc of locs) await readSitemap(toPathAnyHost(loc), depth + 1)
    return
  }
  if (!locs.length) return fail('sitemap', path, 'has no <loc> URLs')
  for (const loc of locs) {
    try { const u = new URL(loc); sitemapOrigins.add(u.origin); sitemapPaths.push(u.pathname + u.search) } catch { fail('sitemap', path, `bad URL: ${loc}`) }
  }
}
const sitemapSources = sitemapRefs.length ? sitemapRefs.map(toPathAnyHost) : ['/sitemap.xml']
for (const p of new Set(sitemapSources)) await readSitemap(p)

const origin = (opts.origin || [...sitemapOrigins][0] || '').replace(/\/+$/, '')
if (!origin) {
  fail('origin', '/', 'no --origin given and no sitemap URL to take it from')
} else {
  for (const o of sitemapOrigins) if (o !== origin) fail('sitemap', '/sitemap.xml', `lists URLs on ${o}, expected ${origin}`)
  for (const ref of sitemapRefs) {
    try { if (new URL(ref).origin !== origin) fail('robots-txt', '/robots.txt', `Sitemap: line points at ${ref}, expected ${origin}`) } catch { fail('robots-txt', '/robots.txt', `bad Sitemap: URL ${ref}`) }
  }
}

// Hosts that count as "this site" when resolving links.
const siteHosts = new Set([baseUrl.host])
if (origin) {
  const h = new URL(origin).host
  siteHosts.add(h)
  siteHosts.add(h.startsWith('www.') ? h.slice(4) : `www.${h}`)
}
const pageUrl = (path) => new URL(path, origin || opts.base)
function internalPath(href, fromPath) {
  if (!href || /^(mailto|tel|sms|javascript|data):/i.test(href.trim())) return null
  let u
  try { u = new URL(href.trim(), pageUrl(fromPath)) } catch { return null }
  if (!/^https?:$/.test(u.protocol) || !siteHosts.has(u.host)) return null
  return u.pathname + u.search
}

// crawl
const pages = new Map() // path -> record
const inSitemap = new Set(sitemapPaths)
const seen = new Set(['/', ...sitemapPaths])
let frontier = [...seen]
let crawled = 0
let capped = false
const robotsBlocked = new Set()
for (const p of new Set(sitemapPaths)) {
  if (!robotsAllows(p)) warn('sitemap-url', p, 'in the sitemap but disallowed by robots.txt, so crawlers skip it')
}
while (frontier.length) {
  const batch = frontier.filter((p) => {
    if (opts.skip.some((re) => re.test(p))) return false
    if (!robotsAllows(p)) { robotsBlocked.add(p); return false }
    return true
  })
  frontier = []
  const room = opts.maxPages - crawled
  if (batch.length > room) { capped = true; batch.length = Math.max(room, 0) }
  crawled += batch.length
  await pool(batch, async (path) => {
    const r = await get(`${opts.base}${path}`)
    const rec = { path, status: r.status, type: r.type, error: r.error, links: [], outgoing: 0 }
    pages.set(path, rec)
    if (r.status >= 300 && r.status < 400 && r.location) {
      rec.redirect = internalPath(r.location, path) ?? r.location
      if (rec.redirect.startsWith('/') && !seen.has(rec.redirect)) { seen.add(rec.redirect); frontier.push(rec.redirect) }
      return
    }
    if (r.status !== 200 || !/text\/html/i.test(r.type)) return
    const h = parseHtml(r.body)
    Object.assign(rec, h, { noindex: /noindex/.test(h.robots) || /noindex/.test(r.xRobots) })
    for (const href of h.hrefs) {
      if (/^\s*(#|$)/.test(href) || /^(mailto|tel|sms|javascript|data):/i.test(href.trim())) continue
      rec.outgoing++
      const target = internalPath(href, path)
      if (target === null) continue
      rec.links.push(target)
      if (!seen.has(target) && !ASSET_EXT.test(new URL(target, 'http://x').pathname)) { seen.add(target); frontier.push(target) }
    }
  })
}
if (capped) warn('max-pages', '/', `stopped after ${opts.maxPages} URLs; raise --max-pages to crawl everything`)

// incoming links (self-links don't count)
const incoming = new Map()
for (const rec of pages.values()) {
  for (const t of new Set(rec.links)) {
    if (t === rec.path) continue
    if (!incoming.has(t)) incoming.set(t, new Set())
    incoming.get(t).add(rec.path)
  }
}

// per-page checks
const isHtml200 = (rec) => rec && rec.status === 200 && /text\/html/i.test(rec.type)
const canonicalOf = (rec) => {
  if (!rec.canonicals?.length) return null
  try { return new URL(rec.canonicals[0], pageUrl(rec.path)) } catch { return null }
}
const isSelfCanonical = (rec, c) => c && c.origin === origin && c.pathname + c.search === rec.path
const indexable = []

for (const rec of pages.values()) {
  const p = rec.path
  if (inSitemap.has(p)) {
    if (rec.status !== 200) {
      fail('sitemap-url', p, `in the sitemap but returned ${rec.status || rec.error}${rec.redirect ? ` → ${rec.redirect}` : ''}`)
      continue
    }
    if (rec.noindex) fail('sitemap-url', p, 'in the sitemap but marked noindex')
  }
  if (!isHtml200(rec) || rec.noindex) continue

  // canonical
  const c = canonicalOf(rec)
  if (rec.canonicals.length === 0) fail('canonical', p, 'no <link rel="canonical">')
  else if (rec.canonicals.length > 1) fail('canonical', p, `${rec.canonicals.length} canonical tags`)
  if (c && origin && c.origin !== origin) fail('canonical', p, `canonical is on ${c.origin}, expected ${origin}`)
  else if (c && !isSelfCanonical(rec, c)) {
    // Canonicalised to another URL: not indexable, so Ahrefs skips its on-page checks.
    if (inSitemap.has(p)) fail('sitemap-url', p, `in the sitemap but canonicalised to ${c.href}`)
    continue
  }
  indexable.push(rec)

  // title
  if (rec.titles.length === 0 || !rec.titles[0]) fail('title', p, 'missing or empty <title>')
  else {
    if (rec.titles.length > 1) fail('title', p, `${rec.titles.length} <title> tags`)
    if (len(rec.titles[0]) > opts.titleMax) warn('title-length', p, `${len(rec.titles[0])} characters (max ${opts.titleMax}): "${rec.titles[0]}"`)
  }

  // meta description
  const d = (rec.descriptions[0] || '').trim()
  if (rec.descriptions.length === 0 || !d) fail('description', p, 'missing or empty meta description')
  else {
    if (rec.descriptions.length > 1) fail('description', p, `${rec.descriptions.length} meta description tags`)
    if (len(d) < opts.descMin) warn('description-length', p, `${len(d)} characters (min ${opts.descMin})`)
    if (len(d) > opts.descMax) warn('description-length', p, `${len(d)} characters (max ${opts.descMax})`)
  }

  // H1
  if (rec.h1s.length === 0) fail('h1', p, 'no <h1>')
  else if (rec.h1s.length > 1) warn('multiple-h1', p, `${rec.h1s.length} <h1> tags: ${rec.h1s.map((h) => `"${h}"`).join(', ')}`)
  else if (!rec.h1s[0]) fail('h1', p, 'empty <h1>')
  if (rec.h1s.length > 1 && rec.h1s.every((h) => !h)) fail('h1', p, 'every <h1> is empty')

  // links
  if (rec.outgoing === 0) fail('no-outgoing-links', p, 'no <a href> links in the HTML')
  const broken = [...new Set(rec.links)].filter((t) => { const r = pages.get(t); return r && (r.status >= 400 || r.status === 0) })
  for (const t of broken) fail('broken-link', p, `links to ${t} (${pages.get(t).status || pages.get(t).error})`)

  // orphan: in the sitemap (or reachable only from it) with no incoming link
  if (p !== '/' && !incoming.has(p)) {
    fail('orphan', p, inSitemap.has(p) ? 'in the sitemap, but no crawled page links to it' : 'no crawled page links to it')
  } else if (!inSitemap.has(p) && sitemapPaths.length) {
    warn('not-in-sitemap', p, 'indexable page found by following links, but missing from the sitemap')
  }
}

// duplicates across indexable pages
function dupes(key, rule, label, level) {
  const groups = new Map()
  for (const rec of indexable) {
    const k = key(rec)
    if (!k) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(rec.path)
  }
  for (const [k, paths] of groups) {
    if (paths.length < 2) continue
    for (const p of paths) report(level, rule, p, `same ${label} as ${paths.filter((x) => x !== p).join(', ')}: "${k}"`)
  }
}
dupes((r) => r.titles[0], 'duplicate-title', 'title', 'WARN')
dupes((r) => (r.descriptions[0] || '').trim(), 'duplicate-description', 'meta description', 'WARN')

// ---------- output ----------
if (opts.strict) for (const f of findings) f.level = 'FAIL'
const fails = findings.filter((f) => f.level === 'FAIL')
const warns = findings.filter((f) => f.level === 'WARN')
console.log(`SEO smoke test: ${opts.base} as ${origin || '(unknown origin)'}`)
console.log(`Crawled ${pages.size} URLs: ${sitemapPaths.length} from the sitemap, ${indexable.length} indexable pages checked${robotsBlocked.size ? `; ${robotsBlocked.size} skipped (disallowed by robots.txt)` : ''}\n`)
if (findings.length) {
  const w = (k) => Math.max(...findings.map((f) => f[k].length))
  const [rw, pw] = [w('rule'), Math.min(w('path'), 48)]
  for (const f of [...fails, ...warns]) console.log(`${f.level}  ${f.rule.padEnd(rw)}  ${f.path.padEnd(pw)}  ${f.detail}`)
  console.log('')
  if (process.env.GITHUB_ACTIONS) {
    const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    for (const f of [...fails, ...warns]) {
      console.log(`::${f.level === 'FAIL' ? 'error' : 'warning'} title=${esc(`SEO ${f.rule}: ${f.path}`).replace(/[,:]/g, (c) => (c === ',' ? '%2C' : '%3A'))}::${esc(f.detail)}`)
    }
  }
}
console.log(`${fails.length} failure${fails.length === 1 ? '' : 's'}, ${warns.length} warning${warns.length === 1 ? '' : 's'}`)
if (fails.length) {
  console.log('\nFix the page, or allow a deliberate exception with --allow RULE=PATH_REGEX in the workflow.')
  // exitCode, not process.exit(): exiting at once can cut off long output still
  // being written to a pipe (as in CI).
  process.exitCode = 1
}
