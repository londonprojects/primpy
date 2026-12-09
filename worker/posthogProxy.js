// PostHog reverse proxy: the site's analytics go to /k7/… on our own domain and the Worker passes them on to
// PostHog EU. Ad blockers block requests to posthog.com, so without this about a third of visitors aren't counted.
// /k7/static/… is the PostHog script and its extensions (cached); everything else is the event API.
export const POSTHOG_PROXY_PATH = '/k7'
const API_HOST = 'eu.i.posthog.com'
const ASSET_HOST = 'eu-assets.i.posthog.com'

export async function posthogProxy(request) {
  const url = new URL(request.url)
  const path = url.pathname.slice(POSTHOG_PROXY_PATH.length) || '/'
  const isAsset = path.startsWith('/static/')
  const target = `https://${isAsset ? ASSET_HOST : API_HOST}${path}${url.search}`

  const headers = new Headers(request.headers)
  headers.delete('cookie') // our own site's cookies (staff sign-in etc.) never go to PostHog
  headers.delete('host')
  // Cookieless mode counts unique visitors with a daily hash that includes the visitor's IP, so pass the real one on
  const ip = request.headers.get('cf-connecting-ip')
  if (ip) headers.set('x-forwarded-for', ip)

  const hasBody = !['GET', 'HEAD'].includes(request.method)
  const res = await fetch(target, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
    ...(isAsset ? { cf: { cacheEverything: true, cacheTtl: 3600 } } : {}),
  })
  const out = new Response(res.body, res)
  out.headers.delete('set-cookie')
  return out
}
