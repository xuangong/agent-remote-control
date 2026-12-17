import { isPreviewDomain, isStaticSiteFile, controllerContentSecurityPolicy, FILE_FRAME_PATH, fileFrameDocument, fileFrameHeaders, staticFileCacheControl } from '@orchardworks/agent-relay-core';
import type { RelayEnvironment } from './relay-object.js';
export { RelayObject } from './relay-object.js';
import { callRelay } from './relay-call.js';

export default {
  async fetch(request: Request, env: RelayEnvironment): Promise<Response> {
    const url = new URL(request.url);
    const controlOrigin = new URL(env.AGENT_REMOTE_RELAY_URL).origin;
    const policy = controllerContentSecurityPolicy(controlOrigin, env.AGENT_REMOTE_PREVIEW_DOMAIN);
    const previewOrigin = new URL(env.AGENT_REMOTE_PREVIEW_URL || controlOrigin).origin;
    if (url.origin !== controlOrigin) {
      if (url.origin === previewOrigin || isPreviewDomain(url.origin, env.AGENT_REMOTE_PREVIEW_DOMAIN, controlOrigin)) return callRelay(env, request);
      return new Response(null, { status: 403 });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && !request.headers.has('upgrade')) {
      if (url.pathname === FILE_FRAME_PATH) return new Response(request.method === 'HEAD' ? null : fileFrameDocument, { headers: fileFrameHeaders });
      if ((url.pathname === '/' || url.pathname === '/index.html') && !url.searchParams.has('preview')) {
        url.pathname = '/index.html';
        const asset = await env.ASSETS.fetch(new Request(url, { method: 'GET' }));
        if (!asset.ok) return new Response('Controller assets are unavailable.', { status: 503 });
        const index = (await asset.text()).replace(/<head(?:\s[^>]*)?>/i, '$&<meta name="agent-remote-auth" content="gateway">');
        if (!index.includes('<meta name="agent-remote-auth" content="gateway">')) return new Response('Controller assets are invalid.', { status: 503 });
        return new Response(request.method === 'HEAD' ? null : index, { headers: {
          'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy,
          'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        } });
      }
      if (isStaticSiteFile(url.pathname)) {
        const asset = await env.ASSETS.fetch(request);
        // Static asset fallback must never expose the ordinary unauthenticated workbench index.
        if (asset.headers.get('content-type')?.includes('text/html')) return new Response(null, { status: 404 });
        const cacheControl = staticFileCacheControl(url.pathname);
        if (!cacheControl || !asset.ok) return asset;
        const served = new Response(asset.body, asset);
        served.headers.set('cache-control', cacheControl);
        return served;
      }
    }
    return callRelay(env, request);
  },
} satisfies ExportedHandler<RelayEnvironment>;
