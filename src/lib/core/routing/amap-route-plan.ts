/**
 * 高德地图路径规划（驾车 / 公交）模块，Web 服务 REST API。
 *
 * - 驾车：GET {drive}?key=...&origin=lng,lat&destination=lng,lat&extensions=all
 *   （v3/direction/driving），返回 JSON，route.paths[] 为候选路径，
 *   steps[].instruction / polyline（"lng,lat;lng,lat"）/ distance / duration。
 * - 公交：GET {transit}?key=...&origin=...&destination=...&city=城市&extensions=all
 *   （v3/direction/transit/integrated），route.transits[] 为候选方案，
 *   segments[] 分 walking / bus 两类子段。
 *
 * 坐标契约：高德全程 GCJ-02（火星坐标）。GeoAgent 的地点解析链（天地图）
 * 产出 WGS-84 坐标，因此请求前 WGS-84 → GCJ-02、渲染前 GCJ-02 → WGS-84，
 * 对外仍保持「经度在前 WGS-84」的统一契约。
 *
 * CORS：restapi.amap.com 不允许浏览器跨域调用，直连仅适合 Node/代理侧；
 * 浏览器宿主应把端点指向同源代理（由代理服务端持有 key）。
 */
import {
  formatDuration,
  type DriveRouteParsed,
  type RoutePlanOptions,
  type RoutePoint,
  type RouteStep,
  type TransitLineParsed,
  type TransitSegmentParsed,
} from './route-plan';
import { fetchBoundedText } from '../../utils/request';

/** 默认高德驾车规划端点（Web 服务 v3）。 */
export const AMAP_DRIVE_URL = 'https://restapi.amap.com/v3/direction/driving';
/** 默认高德公交（综合）规划端点（Web 服务 v3）。 */
export const AMAP_TRANSIT_URL = 'https://restapi.amap.com/v3/direction/transit/integrated';

/* ------------------------------------------------------------------ */
/* GCJ-02 ↔ WGS-84 坐标转换（标准近似算法，误差 ~1-2m）。               */
/* ------------------------------------------------------------------ */

const PI = Math.PI;
const GCJ_A = 6378245;
// 偏心率平方：Number 只能精确表示 17 位有效数字，末位截断不影响 GCJ-02 精度。
const GCJ_EE = 0.00669342162296594;

function outOfChina(lon: number, lat: number): boolean {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  ret += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  ret += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  ret += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  ret += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return ret;
}

/** 单点 WGS-84 → GCJ-02（境外点原样返回）。 */
export function wgs84ToGcj02(lon: number, lat: number): [number, number] {
  if (outOfChina(lon, lat)) return [lon, lat];
  let dLat = transformLat(lon - 105, lat - 35);
  let dLon = transformLon(lon - 105, lat - 35);
  const radLat = lat / 180 * PI;
  let magic = Math.sin(radLat);
  magic = 1 - GCJ_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / ((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic) * PI);
  dLon = (dLon * 180) / (GCJ_A / sqrtMagic * Math.cos(radLat) * PI);
  return [lon + dLon, lat + dLat];
}

/** 单点 GCJ-02 → WGS-84（两次迭代近似逆变换，误差 ~1m）。 */
export function gcj02ToWgs84(lon: number, lat: number): [number, number] {
  if (outOfChina(lon, lat)) return [lon, lat];
  let wgsLon = lon;
  let wgsLat = lat;
  for (let i = 0; i < 2; i += 1) {
    const [gLon, gLat] = wgs84ToGcj02(wgsLon, wgsLat);
    wgsLon += lon - gLon;
    wgsLat += lat - gLat;
  }
  return [wgsLon, wgsLat];
}

/** 坐标数组批量转换。 */
function mapCoords(coords: [number, number][], to: (lon: number, lat: number) => [number, number]): [number, number][] {
  return coords.map(([lon, lat]) => to(lon, lat));
}

/* ------------------------------------------------------------------ */
/* 请求与解析                                                           */
/* ------------------------------------------------------------------ */

/** "lng,lat;lng,lat;..." 坐标串 → [lon, lat][]（GCJ-02，原样）。 */
function parseLngLatStrip(strip: string): [number, number][] {
  return strip
    .split(';')
    .map((pair) => pair.split(',').map(Number))
    .filter((c) => c.length >= 2 && c.every((n) => Number.isFinite(n)))
    .map((c) => [c[0], c[1]] as [number, number]);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 组装高德请求 URL：代理端点不追加 key，直连端点必须带 amapKey。 */
function buildAmapUrl(
  endpoint: string,
  params: Record<string, string>,
  options: RoutePlanOptions,
): string {
  // 同源代理端点常是相对路径（如 '/api/amap/drive'），不能用 new URL() 构造，
  // 直接字符串拼接 query；相对端点由浏览器按当前 origin 发起请求。
  const query = new URLSearchParams(params);
  if (options.amapKey) query.set('key', options.amapKey);
  else if (/^https:\/\/restapi\.amap\.com/.test(endpoint)) {
    throw new Error(
      'AMap route planning needs a key: set routePlan.amapKey, or point amapDriveUrl/amapTransitUrl at a same-origin proxy that supplies the server key.',
    );
  }
  return endpoint + (endpoint.includes('?') ? '&' : '?') + query.toString();
}

/** 高德响应的 status/infocode0 校验：非成功状态抛出可读错误。 */
function assertAmapOk(data: Record<string, unknown>, label: string): void {
  if (String(data['status'] ?? '') !== '1') {
    const info = String(data['info'] ?? 'unknown error');
    const code = String(data['infocode'] ?? '');
    throw new Error(label + ' failed: ' + info + (code ? ' (infocode ' + code + ')' : ''));
  }
}

/** 剥掉高德 instruction 里的 <b/> 等 HTML 标签。 */
function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, '').trim();
}

/** 驾车规划：请求高德 drive 服务并解析（WGS-84 进出）。 */
export async function planAmapDriveRoute(
  origin: RoutePoint,
  destination: RoutePoint,
  options: RoutePlanOptions,
  strategy = 0,
): Promise<DriveRouteParsed> {
  const [oLon, oLat] = wgs84ToGcj02(origin.lon, origin.lat);
  const [dLon, dLat] = wgs84ToGcj02(destination.lon, destination.lat);
  const url = buildAmapUrl(options.amapDriveUrl ?? AMAP_DRIVE_URL, {
    origin: oLon + ',' + oLat,
    destination: dLon + ',' + dLat,
    extensions: 'all',
    strategy: String(strategy),
  }, options);
  const text = await fetchBoundedText(url, {
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: 2 * 1024 * 1024,
    label: 'AMap drive route',
  });
  return parseAmapDriveResponse(JSON.parse(text));
}

/** 解析高德驾车响应 JSON（GCJ-02 → WGS-84 输出）。 */
export function parseAmapDriveResponse(data: unknown): DriveRouteParsed {
  const root = asRecord(data);
  assertAmapOk(root, 'AMap drive route');
  const route = asRecord(root['route']);
  const path = asArray(route['paths'])[0] ?? {};
  const p = asRecord(path);
  const stepsRaw = asArray(p['steps']);
  const steps: RouteStep[] = [];
  const routeCoords: [number, number][] = [];
  let distanceM = 0;
  let durationSec = 0;
  for (const raw of stepsRaw) {
    const step = asRecord(raw);
    const strip = typeof step['polyline'] === 'string' ? step['polyline'] : '';
    const coords = mapCoords(parseLngLatStrip(strip), gcj02ToWgs84);
    if (coords.length < 1 && !step['instruction']) continue;
    // 相邻 step 共享端点：合并整线时去重，保证折线连续。
    for (const coord of coords) {
      const last = routeCoords[routeCoords.length - 1];
      if (!last || last[0] !== coord[0] || last[1] !== coord[1]) routeCoords.push(coord);
    }
    const stepDistance = Number(step['distance']);
    const stepDuration = Number(step['duration']);
    if (Number.isFinite(stepDistance)) distanceM += stepDistance;
    if (Number.isFinite(stepDuration)) durationSec += stepDuration;
    steps.push({
      text: stripHtml(typeof step['instruction'] === 'string' ? step['instruction'] : '') || '继续行驶',
      ...(Number.isFinite(stepDistance) && stepDistance > 0 ? { distanceM: stepDistance } : {}),
      ...(Number.isFinite(stepDuration) && stepDuration > 0 ? { durationSec: stepDuration } : {}),
      ...(coords.length ? { point: coords[0] } : {}),
    });
  }
  if (routeCoords.length < 2) {
    throw new Error('AMap drive service returned no usable path for this origin/destination.');
  }
  // 总里程/总时长优先用 path 级汇总，step 求和仅兜底。
  distanceM = Number(p['distance']) || distanceM;
  durationSec = Number(p['duration']) || durationSec;
  return { distanceM, durationSec, routeCoords, steps };
}

/** 公交规划：请求高德 transit/integrated 服务并解析（WGS-84 进出）。 */
export async function planAmapTransitRoutes(
  origin: RoutePoint,
  destination: RoutePoint,
  options: RoutePlanOptions,
): Promise<TransitLineParsed[]> {
  if (!options.amapCity) {
    throw new Error(
      'AMap transit planning requires routePlan.amapCity (the origin city, e.g. 武汉); the Web service rejects city-less requests.',
    );
  }
  const [oLon, oLat] = wgs84ToGcj02(origin.lon, origin.lat);
  const [dLon, dLat] = wgs84ToGcj02(destination.lon, destination.lat);
  const url = buildAmapUrl(options.amapTransitUrl ?? AMAP_TRANSIT_URL, {
    origin: oLon + ',' + oLat,
    destination: dLon + ',' + dLat,
    city: options.amapCity,
    extensions: 'all',
  }, options);
  const text = await fetchBoundedText(url, {
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: 1024 * 1024,
    label: 'AMap transit route',
  });
  return parseAmapTransitResponse(JSON.parse(text));
}

/** 解析高德公交响应 JSON（GCJ-02 → WGS-84 输出，形状对齐天地图解析结果）。 */
export function parseAmapTransitResponse(data: unknown): TransitLineParsed[] {
  const root = asRecord(data);
  assertAmapOk(root, 'AMap transit route');
  const route = asRecord(root['route']);
  const transits = asArray(route['transits']);
  const lines: TransitLineParsed[] = [];
  let index = 0;
  for (const raw of transits) {
    index += 1;
    const transit = asRecord(raw);
    const durationSec = Number(transit['duration']) || 0;
    let distanceM = Number(transit['distance']) || 0;
    const segments: TransitSegmentParsed[] = [];
    for (const segRaw of asArray(transit['segments'])) {
      const seg = asRecord(segRaw);
      // 步行子段：walking.steps[].polyline 串接；distance 为整段步行距离。
      const walking = asRecord(seg['walking']);
      const walkSteps = asArray(walking['steps']);
      const walkCoords: [number, number][] = [];
      let walkDistance = 0;
      for (const ws of walkSteps) {
        const step = asRecord(ws);
        const strip = typeof step['polyline'] === 'string' ? step['polyline'] : '';
        for (const coord of mapCoords(parseLngLatStrip(strip), gcj02ToWgs84)) {
          const last = walkCoords[walkCoords.length - 1];
          if (!last || last[0] !== coord[0] || last[1] !== coord[1]) walkCoords.push(coord);
        }
        const d = Number(step['distance']);
        if (Number.isFinite(d)) walkDistance += d;
      }
      if (walkCoords.length >= 2) {
        segments.push({
          type: 'walk',
          text: '步行约 ' + Math.round(walkDistance || Number(walking['distance']) || 0) + ' 米',
          ...(Number.isFinite(walkDistance) && walkDistance > 0 ? { distanceM: walkDistance } : {}),
          coords: walkCoords,
        });
      }
      // 公交子段：与天地图对齐只取首条 busline。
      const bus = asRecord(seg['bus']);
      const busline = asArray(bus['buslines'])[0] ?? {};
      const line = asRecord(busline);
      const lineCoords = mapCoords(
        parseLngLatStrip(typeof line['polyline'] === 'string' ? String(line['polyline']) : ''),
        gcj02ToWgs84,
      );
      if (lineCoords.length >= 2) {
        const lineName = typeof line['name'] === 'string' ? line['name'] : '';
        const startName = asRecord(line['departure_stop'])['name'];
        const endName = asRecord(line['arrival_stop'])['name'];
        const lineDistance = Number(line['distance']);
        segments.push({
          type: 'bus',
          text: '乘坐' + (lineName || '公交') + '：' +
            (typeof startName === 'string' ? startName : '起点') + ' → ' +
            (typeof endName === 'string' ? endName : '终点'),
          ...(typeof startName === 'string' && startName ? { stationStart: startName } : {}),
          ...(typeof endName === 'string' && endName ? { stationEnd: endName } : {}),
          ...(Number.isFinite(lineDistance) && lineDistance > 0 ? { distanceM: lineDistance } : {}),
          coords: lineCoords,
        });
      }
    }
    if (segments.length === 0) continue;
    // transit 级 distance 缺失时用分段求和兜底；duration 用 transit 级值。
    if (!distanceM) {
      distanceM = segments.reduce((sum, s) => sum + (s.distanceM ?? 0), 0);
    }
    lines.push({
      lineName: '方案' + index,
      distanceM,
      durationSec,
      segments,
    });
  }
  return lines;
}

/** 高德耗时字段：秒级整数；formatDuration 复用天地图的秒→文本转换。 */
export function amapDurationText(seconds: number): string {
  return formatDuration(seconds) || '未知';
}
