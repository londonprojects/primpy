// Old /venue/ links to listings their owner has claimed (see functions/venueClaims.js).
const DEFAULT_VENUE_REDIRECT_URL = 'https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_venueRedirect';
const VENUE_PATH = /^\/venue\/([A-Za-z0-9_-]{1,128})(\/.*)?$/;
const VENUE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * A 301 to the owner's page for an old link to a listing its owner has claimed, or null. Asks the
 * primpy_venueRedirect function; if that is slow or fails, the page loads and the app moves the visitor.
 * Local and preview builds only ask when VENUE_REDIRECT_URL is set.
 */
export async function claimedVenueRedirect(request, env, liveHost) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  const lookup = env.VENUE_REDIRECT_URL || (url.hostname === liveHost ? DEFAULT_VENUE_REDIRECT_URL : null);
  const [, id, rest = ''] = url.pathname.match(VENUE_PATH) || [];
  if (!lookup || !id || id.startsWith('example-')) return null;
  try {
    const res = await fetch(`${lookup}?id=${id}`, {
      signal: AbortSignal.timeout(1500),
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 300, '300-599': 0 } },
    });
    if (!res.ok) return null;
    const { movedTo } = await res.json();
    if (typeof movedTo !== 'string' || !VENUE_ID.test(movedTo) || movedTo === id) return null;
    url.pathname = `/venue/${movedTo}${rest}`;
    return new Response(null, { status: 301, headers: { location: url.toString(), 'cache-control': 'public, max-age=3600' } });
  } catch {
    return null;
  }
}
