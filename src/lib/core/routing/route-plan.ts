/**
 * 天地图路径规划（驾车 / 公交）模块。
 *
 * - 驾车：GET {drive}?tk=...&type=search&postStr=...，postStr 为
 *   { orig: "lng,lat", dest: "lng,lat", style }；返回 XML，含 distance（米）、
 *   duration（秒）、routelatlon（整线坐标串）与 simple>item（strguide /
 *   streetDistance / streetLatLon）。
 * - 公交：GET {transit}?tk=...&type=busplan&postStr=...，postStr 为
 *   { startposition, endposition, linetype }；返回 JSON，results[].lines[] 为
 *   候选方案，segments[] 含 segmentType（1 步行）、stationStart/End、
 *   segmentLine[]（linePoint / lineName / segmentTime / segmentDistance）。
 *
 * 坐标契约：天地图路径规划接口全程 WGS-84（经度在前），与 GeoJSON 一致，
 * 无需坐标转换。key 无效或配额超限时服务端可能返回非 JSON/错误文本，
 * 统一按失败抛错。
 */
import { fetchBoundedText } from '../../utils/request';
import { searchPlaceChain, type PlaceSearchOptions } from '../geocoding/place-search';

/** 路径规划的配置：天地图 key、端点（可指向宿主代理）与超时。 */
export interface RoutePlanOptions {
  /**
   * 天地图直连 key。未提供且端点是官方默认地址时无法发起请求；
   * 宿主也可把端点指向自建代理（由代理服务端持有 key）。
   */
  tiandituKey?: string;
  /**
   * 驾车规划端点。模板中的 {key} 会被替换为 tiandituKey。
   * @default 'https://api.tianditu.gov.cn/drive'
   */
  tiandituDriveUrl?: string;
  /**
   * 公交规划端点。模板中的 {key} 会被替换为 tiandituKey。
   * @default 'https://api.tianditu.gov.cn/transit'
   */
  tiandituTransitUrl?: string;
  /** 单次请求超时（毫秒）。@default 15_000 */
  timeoutMs?: number;
}

/** 默认天地图驾车规划端点。 */
export const TIANDITU_DRIVE_URL = 'https://api.tianditu.gov.cn/drive';
/** 默认天地图公交规划端点。 */
export const TIANDITU_TRANSIT_URL = 'https://api.tianditu.gov.cn/transit';

/** 已解析的起终点坐标（WGS-84，经度在前）。 */
export interface RoutePoint {
  lon: number;
  lat: number;
  /** 解析来源：坐标直填或地名命中（附地名便于回显）。 */
  name?: string;
}

/** 驾车/公交共用的一个路线步骤。 */
export interface RouteStep {
  /** 引导文本（驾车：转向指引；公交：段描述）。 */
  text: string;
  /** 分段距离（米）。 */
  distanceM?: number;
  /** 分段耗时（秒）。 */
  durationSec?: number;
}

/** 路径规划的整体结果（含可直接渲染的 GeoJSON）。 */
export interface RoutePlanResult {
  mode: 'drive' | 'transit';
  /** 起终点（解析后坐标与地名）。 */
  origin: RoutePoint;
  destination: RoutePoint;
  /** 总距离（公里）。 */
  distanceKm: number;
  /** 预计耗时文本（如 "23分钟" / "1小时5分钟"）。 */
  durationText: string;
  /** 引导步骤列表。 */
  steps: RouteStep[];
  /** 路线 GeoJSON（LineString 主线 + 起终点/换乘站 Point），可直接渲染。 */
  geojson: GeoJSON.FeatureCollection;
  /** 公交场景的候选方案摘要（首方案已绘制，其余供 agent 口头补充）。 */
  alternatives?: string[];
}

/** 单个起终点引用：坐标直填或地名（经 search_place 同款三级回退解析）。 */
export interface PlaceRef {
  lat?: number;
  lon?: number;
  /** 地名/地址；lat+lon 缺省时必填。 */
  query?: string;
}

/** 把 URL 模板里的 {key} 占位符替换为真实 key（encodeURIComponent）。 */
function resolveTemplate(url: string, key: string): string {
  return url.split('{key}').join(encodeURIComponent(key));
}

/** 组装天地图请求 URL：代理端点不追加 tk，直连端点需要 key。 */
function buildRequestUrl(
  endpoint: string,
  postStr: string,
  type: string,
  options: RoutePlanOptions,
): string {
  const key = options.tiandituKey ?? '';
  const base = resolveTemplate(endpoint, key);
  const params = new URLSearchParams({ postStr, type });
  if (!options.tiandituKey) {
    // 无 key：端点必须由宿主指向自建代理（由代理服务端补 tk）。
    if (/^https:\/\/api\.tianditu\.gov\.cn/.test(base)) {
      throw new Error(
        'Tianditu route planning needs a key: set routePlan.tiandituKey, or point tiandituDriveUrl/tiandituTransitUrl at a same-origin proxy that supplies the server key.',
      );
    }
  } else {
    params.set('tk', key);
  }
  return base + (base.includes('?') ? '&' : '?') + params.toString();
}

/** 解析 "lat,lon" / "lon,lat" 数字串：按经纬度值域自动判别顺序。 */
export function parseCoordinateText(text: string): { lon: number; lat: number } | null {
  const parts = text.trim().split(/[,，;；]/).map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) return null;
  const [a, b] = parts;
  // 纬度取值 ±90：无法判定顺序时按"经度在前"的天地图约定。
  if (Math.abs(a) <= 90 && Math.abs(b) > 90) return { lon: b, lat: a };
  return { lon: a, lat: b };
}

/**
 * 解析单个起终点引用：坐标直填优先，否则走 search_place 同款三级回退。
 * @returns 坐标 + 命中地名；两级 geocoder 都未命中且无坐标时抛错。
 */
export async function resolvePlaceRef(
  ref: PlaceRef,
  placeOptions: PlaceSearchOptions | undefined,
  bounds?: { west: number; south: number; east: number; north: number },
): Promise<RoutePoint> {
  const lat = Number(ref.lat);
  const lon = Number(ref.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return { lat, lon };
  }
  const query = (ref.query ?? '').trim();
  if (!query) {
    throw new Error('origin/destination needs either lat+lon or a place name query.');
  }
  const result = await searchPlaceChain(query, placeOptions ?? {}, bounds);
  const first = result.candidates[0];
  if (!first) {
    throw new Error(
      'Could not resolve place "' + query + '". ' + (result.message ?? 'Ask the user for coordinates.'),
    );
  }
  return { lon: first.lon, lat: first.lat, name: first.name };
}

/** "lng,lat;lng,lat;..." 坐标串 → [lon, lat][]。 */
function parseLatLonStrip(strip: string): [number, number][] {
  return strip
    .split(/[;；]/)
    .map((pair) => pair.split(',').map(Number))
    .filter((c) => c.length >= 2 && c.every((n) => Number.isFinite(n)))
    .map((c) => [c[0], c[1]] as [number, number]);
}

/** 秒 → "X小时Y分钟" / "Y分钟"。 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + '分钟';
  const hours = Math.floor(minutes / 60);
  return hours + '小时' + (minutes - hours * 60) + '分钟';
}

/** 米 → 公里（保留两位）。 */
function metersToKm(meters: number): number {
  return Math.round((meters / 1000) * 100) / 100;
}

/** 驾车规划解析结果。 */
export interface DriveRouteParsed {
  distanceM: number;
  durationSec: number;
  /** 整线坐标 [lon, lat][]。 */
  routeCoords: [number, number][];
  steps: RouteStep[];
}

/** 用 DOMParser 解析天地图驾车规划 XML（type=search 响应）。 */
export function parseDriveRouteXml(xml: string): DriveRouteParsed {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Tianditu drive service returned invalid XML.');
  }
  const pick = (tag: string): string => doc.getElementsByTagName(tag)[0]?.textContent?.trim() ?? '';
  const distanceM = Number(pick('distance')) || 0;
  const durationSec = Number(pick('duration')) || 0;
  const routeCoords = parseLatLonStrip(pick('routelatlon'));
  const steps: RouteStep[] = [];
  // 分段在 <simple> 下逐个 <item>：strguide 引导 + streetDistance + streetLatLon。
  for (const item of Array.from(doc.getElementsByTagName('item'))) {
    const text = item.getElementsByTagName('strguide')[0]?.textContent?.trim() ?? '';
    const distance = Number(item.getElementsByTagName('streetDistance')[0]?.textContent ?? '0');
    const strip = item.getElementsByTagName('streetLatLon')[0]?.textContent?.trim() ?? '';
    if (!text && !strip) continue;
    steps.push({
      text: text || '继续行驶',
      ...(Number.isFinite(distance) && distance > 0 ? { distanceM: distance } : {}),
    });
  }
  return { distanceM, durationSec, routeCoords, steps };
}

/** 公交方案里的一个分段（归一化后）。 */
export interface TransitSegmentParsed {
  /** 'walk' 步行 / 'bus' 公交（地铁按公交处理）。 */
  type: 'walk' | 'bus';
  /** 段描述（线路名 / 步行）。 */
  text: string;
  /** 上车站点名。 */
  stationStart?: string;
  /** 下车站点名。 */
  stationEnd?: string;
  distanceM?: number;
  durationSec?: number;
  /** 该段线路坐标 [lon, lat][]。 */
  coords: [number, number][];
}

/** 公交规划解析结果（单个候选方案）。 */
export interface TransitLineParsed {
  lineName: string;
  distanceM: number;
  durationSec: number;
  segments: TransitSegmentParsed[];
}

/** 防御性取对象字段。 */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** 防御性取数组字段。 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 站点 { name?, lonlat? } → 名称与坐标。 */
function parseStation(station: unknown): { name: string; coord: [number, number] | null } {
  const record = asRecord(station);
  const name = typeof record['name'] === 'string' ? record['name'] : '';
  const lonlat = typeof record['lonlat'] === 'string' ? parseLatLonStrip(record['lonlat'])[0] : undefined;
  return { name, coord: lonlat ?? null };
}

/**
 * 归一化天地图公交响应：摊平 results[].lines[] 为候选方案列表；
 * 单条 line 的 segments 逐段归一化（步行 / 公交），聚合整线坐标。
 */
export function parseTransitResponse(data: unknown): TransitLineParsed[] {
  const record = asRecord(data);
  const results = asArray(record['results']);
  const linesRaw = results.flatMap((r) => asArray(asRecord(r)['lines']));
  const lines: TransitLineParsed[] = [];
  let index = 0;
  for (const raw of linesRaw) {
    const lineRecord = asRecord(raw);
    index += 1;
    let distanceM = 0;
    let durationSec = 0;
    const segments: TransitSegmentParsed[] = [];
    for (const segRaw of asArray(lineRecord['segments'])) {
      const seg = asRecord(segRaw);
      const isWalk = seg['segmentType'] === 1 || seg['segmentType'] === '1';
      const start = parseStation(seg['stationStart']);
      const end = parseStation(seg['stationEnd']);
      const segLines = asArray(seg['segmentLine']).map((l) => asRecord(l));
      // 与天地图参考实现对齐：一条公交分段只取首条 segmentLine 的指标与坐标
      //（列表中的其余条目是同段可选线路，不参与里程/时长累计）。
      const firstLine = segLines[0] ?? {};
      const coords: [number, number][] = [];
      const strip = typeof firstLine['linePoint'] === 'string' ? firstLine['linePoint'] : '';
      coords.push(...parseLatLonStrip(strip));
      const segDistance = Number(firstLine['segmentDistance']);
      const segDuration = Number(firstLine['segmentTime']);
      const lineName = typeof firstLine['lineName'] === 'string' ? firstLine['lineName'] : '';
      const text = isWalk
        ? '步行至' + (end.name || '目的地')
        : '乘坐' + (lineName || '公交') + '：' + (start.name || '起点') + ' → ' + (end.name || '终点');
      distanceM += Number.isFinite(segDistance) ? segDistance : 0;
      durationSec += Number.isFinite(segDuration) ? segDuration : 0;
      segments.push({
        type: isWalk ? 'walk' : 'bus',
        text,
        ...(start.name ? { stationStart: start.name } : {}),
        ...(end.name ? { stationEnd: end.name } : {}),
        ...(Number.isFinite(segDistance) && segDistance > 0 ? { distanceM: segDistance } : {}),
        ...(Number.isFinite(segDuration) && segDuration > 0 ? { durationSec: segDuration } : {}),
        coords,
      });
    }
    if (segments.length === 0) continue;
    const fallbackName = '方案' + index;
    lines.push({
      lineName: typeof lineRecord['lineName'] === 'string' && lineRecord['lineName'] ? lineRecord['lineName'] : fallbackName,
      distanceM,
      durationSec,
      segments,
    });
  }
  return lines;
}

/** 由起终点与分段坐标构建可渲染的 GeoJSON（主线 + 起终点/换乘站 点位）。 */
export function buildRouteGeoJson(input: {
  mode: 'drive' | 'transit';
  origin: RoutePoint;
  destination: RoutePoint;
  segments: Array<{ coords: [number, number][]; text?: string; lineName?: string }>;
  routeCoords?: [number, number][];
}): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  // 主线：drive 用整线 routelatlon；transit 逐段 LineString（便于分段着色）。
  if (input.routeCoords && input.routeCoords.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { kind: 'route', mode: input.mode },
      geometry: { type: 'LineString', coordinates: input.routeCoords },
    });
  } else {
    input.segments.forEach((segment, i) => {
      if (segment.coords.length < 2) return;
      features.push({
        type: 'Feature',
        properties: {
          kind: 'route-segment',
          mode: input.mode,
          segment: i + 1,
          ...(segment.lineName ? { lineName: segment.lineName } : {}),
        },
        geometry: { type: 'LineString', coordinates: segment.coords },
      });
    });
  }
  // 起终点点位。
  features.push({
    type: 'Feature',
    properties: { kind: 'stop', role: 'origin', name: input.origin.name ?? '起点' },
    geometry: { type: 'Point', coordinates: [input.origin.lon, input.origin.lat] },
  });
  features.push({
    type: 'Feature',
    properties: { kind: 'stop', role: 'destination', name: input.destination.name ?? '终点' },
    geometry: { type: 'Point', coordinates: [input.destination.lon, input.destination.lat] },
  });
  if (input.mode === 'transit') {
    let lastCoord: [number, number] | null = null;
    for (const segment of input.segments) {
      const startCoord = segment.coords[0];
      // 换乘站（上一段终点 != 下一段起点）补一个站点标注。
      if (startCoord && lastCoord && (startCoord[0] !== lastCoord[0] || startCoord[1] !== lastCoord[1])) {
        features.push({
          type: 'Feature',
          properties: { kind: 'transfer' },
          geometry: { type: 'Point', coordinates: startCoord },
        });
      }
      if (segment.coords.length > 0) lastCoord = segment.coords[segment.coords.length - 1];
    }
  }
  return { type: 'FeatureCollection', features };
}

/** 驾车规划：请求天地图 drive 服务并解析。 */
export async function planDriveRoute(
  origin: RoutePoint,
  destination: RoutePoint,
  options: RoutePlanOptions,
  style = 0,
): Promise<DriveRouteParsed> {
  const postStr = JSON.stringify({
    orig: origin.lon + ',' + origin.lat,
    dest: destination.lon + ',' + destination.lat,
    style,
  });
  const url = buildRequestUrl(options.tiandituDriveUrl ?? TIANDITU_DRIVE_URL, postStr, 'search', options);
  const text = await fetchBoundedText(url, {
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: 2 * 1024 * 1024,
    label: 'Tianditu drive route',
  });
  return parseDriveRouteXml(text);
}

/** 公交规划：请求天地图 transit 服务并解析（返回全部候选方案）。 */
export async function planTransitRoutes(
  origin: RoutePoint,
  destination: RoutePoint,
  options: RoutePlanOptions,
  linetype = 1,
): Promise<TransitLineParsed[]> {
  const postStr = JSON.stringify({
    startposition: origin.lon + ',' + origin.lat,
    endposition: destination.lon + ',' + destination.lat,
    linetype,
  });
  const url = buildRequestUrl(options.tiandituTransitUrl ?? TIANDITU_TRANSIT_URL, postStr, 'busplan', options);
  const text = await fetchBoundedText(url, {
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: 1024 * 1024,
    label: 'Tianditu transit route',
  });
  return parseTransitResponse(JSON.parse(text));
}

/** 由解析结果组装 RoutePlanResult（含 GeoJSON）。 */
export function buildRoutePlanResult(
  mode: 'drive' | 'transit',
  origin: RoutePoint,
  destination: RoutePoint,
  parsed: {
    distanceM: number;
    durationSec: number;
    steps: RouteStep[];
    segments: Array<{ coords: [number, number][]; text?: string; lineName?: string }>;
    routeCoords?: [number, number][];
    alternatives?: string[];
  },
): RoutePlanResult {
  return {
    mode,
    origin,
    destination,
    distanceKm: metersToKm(parsed.distanceM),
    durationText: formatDuration(parsed.durationSec) || '未知',
    steps: parsed.steps,
    geojson: buildRouteGeoJson({ mode, origin, destination, segments: parsed.segments, routeCoords: parsed.routeCoords }),
    ...(parsed.alternatives && parsed.alternatives.length ? { alternatives: parsed.alternatives } : {}),
  };
}