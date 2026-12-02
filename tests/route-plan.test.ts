import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildRouteGeoJson,
  formatDuration,
  parseCoordinateText,
  parseDriveRouteXml,
  parseTransitResponse,
  planDriveRoute,
  planTransitRoutes,
  stationBadgeChar,
  type RoutePoint,
} from '../src/lib/core/routing/route-plan';
import { transitRouteLayerDefs } from '../src/lib/core/tools/geoagent-tools';

afterEach(() => {
  vi.unstubAllGlobals();
});

const DRIVE_XML = [
  '<response>',
  '  <distance>12345</distance>',
  '  <duration>1800</duration>',
  '  <routelatlon>114.30,30.50;114.32,30.51;114.35,30.52</routelatlon>',
  '  <simple>',
  '    <item><strguide>沿雄楚大道向东行驶</strguide><streetDistance>800</streetDistance><streetLatLon>114.30,30.50;114.31,30.50</streetLatLon></item>',
  '    <item><strguide>右转进入关山大道</strguide><streetDistance>1200</streetDistance><streetLatLon>114.31,30.50;114.32,30.51</streetLatLon></item>',
  '  </simple>',
  '</response>',
].join('\n');

const ORIGIN: RoutePoint = { lon: 114.30, lat: 30.50 };
const DEST: RoutePoint = { lon: 114.35, lat: 30.52 };

describe('parseCoordinateText', () => {
  it('parses lon,lat pairs following the tianditu convention', () => {
    expect(parseCoordinateText('114.30,30.50')).toEqual({ lon: 114.3, lat: 30.5 });
  });
  it('swaps when the first number can only be a latitude', () => {
    expect(parseCoordinateText('30.50,114.30')).toEqual({ lon: 114.3, lat: 30.5 });
  });
  it('returns null for garbage input', () => {
    expect(parseCoordinateText('武汉')).toBeNull();
    expect(parseCoordinateText('1,2,3')).toBeNull();
  });
});

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(1800)).toBe('30分钟');
    expect(formatDuration(3900)).toBe('1小时5分钟');
    expect(formatDuration(0)).toBe('');
  });
});

describe('parseDriveRouteXml', () => {
  it('extracts distance, duration, full route coords and guide steps', () => {
    const parsed = parseDriveRouteXml(DRIVE_XML);
    expect(parsed.distanceM).toBe(12345);
    expect(parsed.durationSec).toBe(1800);
    expect(parsed.routeCoords).toHaveLength(3);
    expect(parsed.routeCoords[0]).toEqual([114.3, 30.5]);
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.steps[0].text).toBe('沿雄楚大道向东行驶');
    expect(parsed.steps[0].distanceM).toBe(800);
  });
  it('takes the total distance/duration even when per-step tags appear first', () => {
    const xml = [
      '<response>',
      '  <simple><item><strguide>起步</strguide><streetDistance>20</streetDistance><streetLatLon>114.30,30.50</streetLatLon><distance>20</distance><duration>10</duration></item></simple>',
      '  <distance>12345</distance>',
      '  <duration>1800</duration>',
      '  <routelatlon>114.30,30.50;114.35,30.52</routelatlon>',
      '</response>',
    ].join('\n');
    const parsed = parseDriveRouteXml(xml);
    expect(parsed.distanceM).toBe(12345);
    expect(parsed.durationSec).toBe(1800);
  });

  it('throws on invalid XML', () => {
    expect(() => parseDriveRouteXml('<not-closed')).toThrow(/invalid XML/);
  });
});

describe('parseTransitResponse', () => {
  const transit = {
    results: [
      {
        lines: [
          {
            lineName: '方案A',
            segments: [
              {
                segmentType: 1,
                stationEnd: { name: '公交站', lonlat: '114.30,30.50' },
                segmentLine: [{ linePoint: '114.30,30.50;114.31,30.51', segmentDistance: 500, segmentTime: 360 }],
              },
              {
                segmentType: 2,
                stationStart: { name: '公交站', lonlat: '114.31,30.51' },
                stationEnd: { name: '终点', lonlat: '114.35,30.52' },
                segmentLine: [
                  { lineName: '地铁2号线', linePoint: '114.31,30.51;114.33,30.52', segmentDistance: 3000, segmentTime: 600 },
                  { lineName: '地铁2号线', linePoint: '114.33,30.52;114.35,30.52', segmentDistance: 1500, segmentTime: 300 },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  it('normalizes walk and transit segments with metrics and coords', () => {
    const [line] = parseTransitResponse(transit);
    expect(line.lineName).toBe('方案A');
    expect(line.segments).toHaveLength(2);
    expect(line.segments[0].type).toBe('walk');
    expect(line.segments[0].text).toBe('步行至公交站');
    expect(line.segments[1].type).toBe('bus');
    expect(line.segments[1].text).toContain('地铁2号线');
    // 指标取首条 segmentLine（参考实现语义）：公交段 3000m / 600s。
    expect(line.segments[1].coords).toHaveLength(2);
    expect(line.distanceM).toBe(3500);
    expect(line.durationSec).toBe(960);
  });
});

describe('planDriveRoute / planTransitRoutes', () => {
  it('sends the documented postStr and parses the XML response', async () => {
    let requested = '';
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      requested = String(input);
      return new Response(DRIVE_XML, { status: 200, headers: { 'content-type': 'text/xml' } });
    }));
    const parsed = await planDriveRoute(ORIGIN, DEST, { tiandituKey: 'tk-test' }, 1);
    expect(requested).toContain('https://api.tianditu.gov.cn/drive');
    expect(requested).toContain('type=search');
    expect(requested).toContain('tk=tk-test');
    expect(decodeURIComponent(requested)).toContain('"orig":"114.3,30.5"');
    expect(parsed.distanceM).toBe(12345);
  });

  it('throws a clear error when no key is configured for the official endpoint', async () => {
    await expect(planDriveRoute(ORIGIN, DEST, {})).rejects.toThrow(/needs a key/);
  });

  it('parses transit candidates from the JSON response', async () => {
    const transit = {
      results: [{ lines: [{ segments: [{ segmentType: 2, stationStart: { name: 'A', lonlat: '114.3,30.5' }, stationEnd: { name: 'B', lonlat: '114.4,30.6' }, segmentLine: [{ lineName: '公交1', linePoint: '114.3,30.5;114.4,30.6', segmentDistance: 4000, segmentTime: 1200 }] }] }] }],
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(transit), { status: 200, headers: { 'content-type': 'application/json' } })));
    const lines = await planTransitRoutes(ORIGIN, DEST, { tiandituKey: 'tk-test' });
    expect(lines).toHaveLength(1);
    expect(lines[0].segments[0].text).toContain('公交1');
  });
});

describe('buildRouteGeoJson', () => {
  it('builds a drive route with route line and stop points', () => {
    const fc = buildRouteGeoJson({
      mode: 'drive',
      origin: ORIGIN,
      destination: DEST,
      segments: [{ coords: [] }],
      routeCoords: [[114.3, 30.5], [114.35, 30.52]],
    });
    const kinds = fc.features.map((f) => f.properties && (f.properties as Record<string, unknown>)['kind']);
    expect(kinds).toContain('route');
    expect(kinds).toContain('stop');
    expect(fc.features).toHaveLength(3);
  });

  it('adds thinned turn markers prioritizing entrances/exits', () => {
    const mk = (lon: number, text: string) => ({ text, point: [lon, 30.5] as [number, number] });
    const fc = buildRouteGeoJson({
      mode: 'drive',
      origin: ORIGIN,
      destination: DEST,
      segments: [],
      routeCoords: [[114.3, 30.5], [114.35, 30.52]],
      turnPoints: [
        mk(114.30, '起点出发'), // 与起点重合 → 去除
        mk(114.31, '驶入三环线匝道'), // 关键词 → 必保留
        mk(114.3101, '继续直行'), // 距上一点 <300m → 稀释掉
        mk(114.33, '从珞喻东路出口驶离'), // 关键词 → 必保留
      ],
    });
    const turns = fc.features.filter(
      (f) => f.properties && (f.properties as Record<string, unknown>)['kind'] === 'turn',
    );
    expect(turns).toHaveLength(2);
    const guides = turns.map((f) => (f.properties as Record<string, unknown>)['guide']);
    expect(guides).toContain('驶入三环线匝道');
    expect(guides).toContain('从珞喻东路出口驶离');
    expect(guides).not.toContain('起点出发');
  });

  it('builds a single merged line and ordered station badges for transit', () => {
    const fc = buildRouteGeoJson({
      mode: 'transit',
      origin: ORIGIN,
      destination: DEST,
      segments: [
        { coords: [[114.3, 30.5], [114.31, 30.51]], lineName: '步行' },
        // 与上一段共享端点：合并后不得出现重复坐标。
        { coords: [[114.31, 30.51], [114.32, 30.52], [114.35, 30.52]], lineName: '地铁2号线' },
      ],
      stations: [
        { coord: [114.3, 30.5], name: '起点' },
        { coord: [114.31, 30.51], name: '换乘站' },
        { coord: [114.35, 30.52], name: '终点' },
      ],
    });
    const kinds = fc.features.map((f) => f.properties && (f.properties as Record<string, unknown>)['kind']);
    // 一条折线表达线路走向；不再输出逐段线/换乘点/起终点 stop。
    expect(kinds.filter((k) => k === 'route')).toHaveLength(1);
    expect(kinds).not.toContain('route-segment');
    expect(kinds).not.toContain('transfer');
    expect(kinds).not.toContain('stop');
    // 合并折线去掉共享端点：4 个唯一坐标。
    const line = fc.features.find(
      (f) => f.properties && (f.properties as Record<string, unknown>)['kind'] === 'route',
    );
    expect((line?.geometry as GeoJSON.LineString).coordinates).toHaveLength(4);
    // 站点锚点按行车顺序编号，seq 用圈码字符。
    const stations = fc.features.filter(
      (f) => f.properties && (f.properties as Record<string, unknown>)['kind'] === 'station',
    );
    expect(stations).toHaveLength(3);
    const seqs = stations.map((f) => (f.properties as Record<string, unknown>)['seq']);
    expect(seqs).toEqual(['①', '②', '③']);
    const coords = stations.map((f) => (f.geometry as GeoJSON.Point).coordinates);
    expect(coords).toEqual([[114.3, 30.5], [114.31, 30.51], [114.35, 30.52]]);
  });

  it('formats station badge chars with enclosed numbers, falling back past ⑳', () => {
    expect(stationBadgeChar(1)).toBe('①');
    expect(stationBadgeChar(4)).toBe('④');
    expect(stationBadgeChar(20)).toBe('⑳');
    expect(stationBadgeChar(21)).toBe('(21)');
    expect(stationBadgeChar(0)).toBe('(0)');
  });
});

describe('transitRouteLayerDefs', () => {
  const defs = transitRouteLayerDefs('bus-route');

  it('defines one line layer for the route and badge layers for stations', () => {
    // 白描边走向线 + 乘车段 + 步行段两条分段线 + 徽标圆点 + 圈码。
    expect(defs.map((d) => d.type)).toEqual(['line', 'line', 'line', 'circle', 'symbol']);
    const [line, ride, walk, circle, label] = defs;
    expect(line.id).toBe('bus-route-line');
    expect(line.filter).toEqual(['==', ['get', 'kind'], 'route']);
    // 走向线为白色描边；乘车段红色，步行段灰蓝虚线。
    expect(line.paint['line-color']).toBe('#ffffff');
    expect(ride.id).toBe('bus-route-line-ride');
    expect(ride.paint['line-color']).toBe('#ff0000');
    expect(walk.id).toBe('bus-route-line-walk');
    expect(walk.paint['line-color']).toBe('#64748b');
    expect(walk.paint['line-dasharray']).toEqual([2, 2.5]);
    expect(circle.id).toBe('bus-route-station-circle');
    expect(circle.paint).toEqual({
      'circle-radius': 6,
      'circle-color': '#1c4f9c',
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
    });
    expect(label.paint).toEqual({ 'text-color': '#ffffff' });
  });

  it('centers the enclosed-number label inside the badge', () => {
    const label = defs[4];
    expect(label.layout).toEqual({
      'symbol-placement': 'point',
      'text-field': ['get', 'seq'],
      'text-size': 9,
      'text-anchor': 'center',
      'text-offset': [0, 0],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    });
  });
});
