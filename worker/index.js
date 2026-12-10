// primpy.app Worker. It runs first for every request except built files (assets.run_worker_first in wrangler.jsonc):
// /k7/* is the PostHog proxy, and pages go through seo.js (http -> https, canonical, crawler-visible content, sitemap).
import { posthogProxy, POSTHOG_PROXY_PATH } from './posthogProxy.js';
import { seoFetch } from './seo.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(`${POSTHOG_PROXY_PATH}/`)) return posthogProxy(request);
    return seoFetch(request, env);
  },
};
