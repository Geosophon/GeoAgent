import type { Plugin } from 'vite';
import { AMAP_DRIVE_URL, AMAP_TRANSIT_URL } from './src/lib/core/routing/amap-route-plan';

/**
 * 高德路径规划 dev 代理：浏览器侧 restapi.amap.com 不允许跨域，
 * 由 dev server（服务端持有 AMAP_SERVER_KEY）代发请求并回传 JSON。
 * 客户端带来的 key 参数会被剥掉，统一以服务端 key 为准。
 */
const PROXY_ROUTES: Array<{ path: string; upstream: string }> = [
  { path: '/api/amap/drive', upstream: AMAP_DRIVE_URL },
  { path: '/api/amap/transit', upstream: AMAP_TRANSIT_URL },
];

export function amapProxy(serverKey: string | undefined): Plugin {
  return {
    name: 'demo-amap-proxy',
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
          if (!serverKey) {
            return send({ error: 'AMAP_SERVER_KEY is not configured on the server.' });
          }
          try {
            const incoming = new URL(request.url ?? '/', 'http://localhost');
            const url = new URL(route.upstream);
            url.search = incoming.searchParams.toString();
            // 统一以服务端 key 覆盖，客户端伪造的 key 参数直接丢弃。
            url.searchParams.set('key', serverKey);
            const upstream = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
            const body = await upstream.text();
            if (!upstream.ok) {
              response.statusCode = upstream.status;
              response.setHeader('Content-Type', 'text/plain; charset=utf-8');
              return response.end('AMap returned HTTP ' + upstream.status + '.');
            }
            let data: Record<string, unknown> = {};
            try { data = JSON.parse(body) as Record<string, unknown>; } catch { /* 非 JSON 视为错误文本 */ }
            if (typeof data['info'] === 'string' && String(data['status'] ?? '') !== '1') {
              // 高德的业务错误（key 无效、配额超限等）仍是 200，透传给解析层抛错。
              response.setHeader('Content-Type', 'application/json; charset=utf-8');
              return response.end(body);
            }
            response.setHeader('Content-Type', 'application/json; charset=utf-8');
            return response.end(body);
          } catch {
            return send({ error: 'AMap request failed.' });
          }
        });
      }
    },
  };
}
