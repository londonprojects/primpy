// primpy.app Worker. It runs first for every request except built files (assets.run_worker_first in wrangler.jsonc):
// /k7/* is the PostHog proxy, and pages go through seo.js (http -> https, canonical, crawler-visible content, sitemap).
import { posthogProxy, POSTHOG_PROXY_PATH } from './posthogProxy.js';
import { seoFetch } from './seo.js';

const SPOTSLOTS_WEBHOOK_PATH = '/api/webhooks/spotslots';
const DEFAULT_SPOTSLOTS_WEBHOOK_TARGET =
  'https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_spotSlotsWebhook';
const RESEND_WEBHOOK_PATH = '/api/webhooks/resend';
const DEFAULT_RESEND_WEBHOOK_TARGET =
  'https://europe-west2-currentlyremote-snip.cloudfunctions.net/primpy_resendWebhook';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(`${POSTHOG_PROXY_PATH}/`)) return posthogProxy(request);
    if (pathname === SPOTSLOTS_WEBHOOK_PATH) {
      if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method not allowed. Use POST.' }), {
          status: 405,
          headers: { Allow: 'POST', 'Content-Type': 'application/json' },
        });
      }
      const target = env.SPOTSLOTS_WEBHOOK_TARGET || DEFAULT_SPOTSLOTS_WEBHOOK_TARGET;
      const headers = new Headers();
      const sig = request.headers.get('spot-signature');
      if (sig) headers.set('spot-signature', sig);
      headers.set('content-type', request.headers.get('content-type') || 'application/json');
      return fetch(target, { method: 'POST', headers, body: request.body });
    }
    if (pathname === RESEND_WEBHOOK_PATH) {
      if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method not allowed. Use POST.' }), {
          status: 405,
          headers: { Allow: 'POST', 'Content-Type': 'application/json' },
        });
      }
      const target = env.RESEND_WEBHOOK_TARGET || DEFAULT_RESEND_WEBHOOK_TARGET;
      const headers = new Headers();
      for (const h of ['svix-id', 'svix-timestamp', 'svix-signature']) {
        const val = request.headers.get(h);
        if (val) headers.set(h, val);
      }
      headers.set('content-type', request.headers.get('content-type') || 'application/json');
      return fetch(target, { method: 'POST', headers, body: request.body });
    }
    return seoFetch(request, env);
  },
};
