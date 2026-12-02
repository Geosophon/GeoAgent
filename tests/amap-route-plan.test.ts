import { describe, expect, it } from 'vitest';
import {
  gcj02ToWgs84,
  parseAmapDriveResponse,
  parseAmapTransitResponse,
  wgs84ToGcj02,
} from '../src/lib/core/routing/amap-route-plan';

describe('gcj02 <-> wgs84 conversion', () => {
  it('round-trips a Wuhan coordinate within ~1e-5 degrees', () => {
    const wgs: [number, number] = [114.324051, 30.580203];
    const gcj = wgs84ToGcj02(wgs[0], wgs[1]);
    // 武汉的偏移量在几十米量级：确认确实发生了偏移。
    expect(gcj[0]).not.toBe(wgs[0]);
    expect(Math.abs(gcj[0] - wgs[0])).toBeLessThan(0.01);
    const back = gcj02ToWgs84(gcj[0], gcj[1]);
    expect(Math.abs(back[0] - wgs[0])).toBeLessThan(1e-5);
    expect(Math.abs(back[1] - wgs[1])).toBeLessThan(1e-5);
  });

  it('leaves out-of-china coordinates untouched', () => {
    expect(wgs84ToGcj02(-122.4, 37.8)).toEqual([-122.4, 37.8]);
    expect(gcj02ToWgs84(-122.4, 37.8)).toEqual([-122.4, 37.8]);
  });
});

describe('parseAmapDriveResponse', () => {
  it('parses status/steps/polyline and converts coords back to wgs84', () => {
    const gcj = wgs84ToGcj02(114.32, 30.51);
    const data = {
      status: '1',
      info: 'OK',
      route: {
        paths: [
          {
            distance: '10200',
            duration: '720',
            steps: [
              {
                instruction: '沿<b>友谊大道</b>行驶',
                polyline: gcj[0] + ',' + gcj[1] + ';' + (gcj[0] + 0.01) + ',' + gcj[1],
                distance: '1100',
                duration: '90',
              },
              {
                instruction: '右转',
                polyline: (gcj[0] + 0.01) + ',' + gcj[1] + ';' + (gcj[0] + 0.02) + ',' + gcj[1],
                distance: '1800',
                duration: '120',
              },
            ],
          },
        ],
      },
    };
    const parsed = parseAmapDriveResponse(data);
    expect(parsed.distanceM).toBe(10200);
    expect(parsed.durationSec).toBe(720);
    expect(parsed.steps[0].text).toBe('沿友谊大道行驶');
    expect(parsed.steps[0].distanceM).toBe(1100);
    // 整线 3 点（相邻 step 端点去重），且已转回 WGS-84（≈原值）。
    expect(parsed.routeCoords).toHaveLength(3);
    expect(Math.abs(parsed.routeCoords[0][0] - 114.32)).toBeLessThan(1e-5);
    // 转向点 = 分段首点。
    expect(parsed.steps[1].point).toEqual(parsed.routeCoords[1]);
  });

  it('throws on business error status', () => {
    expect(() => parseAmapDriveResponse({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' }))
      .toThrow(/INVALID_USER_KEY/);
  });
});

describe('parseAmapTransitResponse', () => {
  it('flattens walking+bus segments into the tianditu-compatible shape', () => {
    const g1 = wgs84ToGcj02(114.324, 30.58);
    const g2 = wgs84ToGcj02(114.35, 30.575);
    const g3 = wgs84ToGcj02(114.38, 30.57);
    const data = {
      status: '1',
      info: 'OK',
      route: {
        transits: [
          {
            duration: '2400',
            distance: '9800',
            segments: [
              {
                walking: {
                  distance: '205',
                  steps: [{ polyline: g1[0] + ',' + g1[1] + ';' + g2[0] + ',' + g2[1], distance: '205' }],
                },
                bus: {},
              },
              {
                walking: {},
                bus: {
                  buslines: [
                    {
                      type: '地铁',
                      name: '地铁7号线',
                      departure_stop: { name: '湖北大学站' },
                      arrival_stop: { name: '螃蟹岬站' },
                      polyline: g2[0] + ',' + g2[1] + ';' + g3[0] + ',' + g3[1],
                      distance: '3200',
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    };
    const lines = parseAmapTransitResponse(data);
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line.durationSec).toBe(2400);
    expect(line.segments).toHaveLength(2);
    expect(line.segments[0].type).toBe('walk');
    expect(line.segments[0].distanceM).toBe(205);
    expect(line.segments[1].type).toBe('bus');
    expect(line.segments[1].stationStart).toBe('湖北大学站');
    expect(line.segments[1].stationEnd).toBe('螃蟹岬站');
    // 站点徽标锚点已转回 WGS-84。
    expect(Math.abs(line.segments[1].coords[0][0] - 114.35)).toBeLessThan(1e-5);
  });

  it('returns empty list when no transits', () => {
    expect(parseAmapTransitResponse({ status: '1', route: { transits: [] } })).toEqual([]);
  });
});
