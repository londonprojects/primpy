// primpy.app Worker. Only /k7/* runs it (assets.run_worker_first); every page and asset is served straight from ./dist,
// with the single-page-app fallback, without running this code.
import { posthogProxy, POSTHOG_PROXY_PATH } from './posthogProxy.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(`${POSTHOG_PROXY_PATH}/`)) return posthogProxy(request);
    return env.ASSETS.fetch(request);
  },
};
