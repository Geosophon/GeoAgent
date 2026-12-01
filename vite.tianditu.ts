import type { Plugin } from 'vite';
import { TIANDITU_SEARCH_URL } from './src/lib/core/geocoding/place-search';
import { TIANDITU_DRIVE_URL, TIANDITU_TRANSIT_URL } from './src/lib/core/routing/route-plan';

/** 代理路径 → [上游端点, type 参数]；search/drive/transit 共用同一个 server key。 */
const PROXY_ROUTES: Array<{ path: string; upstream: string; type: string }> = [
  { path: '/api/tianditu/search', upstream: TIANDITU_SEARCH_URL, type: 'query' },
  { path: '/api/tianditu/drive', upstream: TIANDITU_DRIVE_URL, type: 'search' },
  { path: '/api/tianditu/transit', upstream: TIANDITU_TRANSIT_URL, type: 'busplan' },
];

export function tiandituSearchProxy(serverKey: string | undefined): Plugin {
  return {
    name: 'demo-tianditu-search',
    configureServer(server) {
      for (const route of PROXY_ROUTES) {
        server.middlewares.use(route.path, async (request, response) => {
        const send = (result: object) => {
          response.setHeader('Content-Type', 'application/json; charset=utf-8');
          response.setHeader('Cache-Control', 'no-store');
          response.end(JSON.stringify(result));
        };
        if (request.method !== 'GET') {
          response.statusCode = 405;
          return send({ error: 'Only GET is supported.' });
        }
        if (!serverKey || serverKey === 'your-tianditu-server-key') {
          return send({ error: 'TIANDITU_SERVER_KEY is not configured on the server.' });
        }

        const postStr = new URL(request.url ?? '/', 'http://localhost').searchParams.get('postStr');
        if (!postStr || postStr.length > 4096) {
          response.statusCode = 400;
          return send({ error: 'Invalid tianditu request parameters.' });
        }

        try {
          const url = new URL(route.upstream);
          url.search = new URLSearchParams({ postStr, type: route.type, tk: serverKey }).toString();
          const upstream = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
          // drive 返回 XML、search/transit 返回 JSON：按上游 content-type 透传。
          const upstreamType = upstream.headers.get('content-type') ?? '';
          const body = await upstream.text();
          if (!upstream.ok) {
            response.statusCode = upstream.status;
            response.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return response.end('Tianditu returned HTTP ' + upstream.status + '.');
          }
          if (upstreamType.includes('xml')) {
            response.setHeader('Content-Type', 'text/xml; charset=utf-8');
            return response.end(body);
          }
          let data: Record<string, unknown> = {};
          try { data = JSON.parse(body) as Record<string, unknown>; } catch { /* 非 JSON 视为错误文本 */ }
          if (typeof data['error'] === 'string' && data['error']) {
            return send({ error: data['error'] });
          }
          response.setHeader('Content-Type', 'application/json; charset=utf-8');
          return response.end(body);
        } catch {
          return send({ error: 'Tianditu request failed.' });
        }
      });
      }
    },
  };
}
