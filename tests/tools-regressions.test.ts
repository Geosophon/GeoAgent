import { afterEach, describe, expect, it, vi } from 'vitest';
import { MapLibreAgentTools } from '../src/lib/core/tools/maplibre-tools';
import type { GeoAgentMapEngine } from '../src/lib/core/tools/maplibre-tools';

/**
 * Regression tests for defects found in the library audit:
 * - add_vector_data swallowed fetch failures and reported success
 * - set_layer_visibility claimed success on markers without hiding them
 * - default marker names collided after a removal (overlays.size + 1)
 */

/** Minimal MapLibre-shaped map covering the members these commands reach. */
class MockMap {
  sources: Record<string, Record<string, unknown>> = {};
  layers: Array<Record<string, unknown> & { id: string; type: string }> = [];
  layoutWrites: Array<{ id: string; property: string; value: unknown }> = [];
  readonly loaded = vi.fn(() => true);
  readonly once = vi.fn((_event: string, callback: () => void) => callback());
  readonly fitBounds = vi.fn();
  readonly easeTo = vi.fn();
  readonly getZoom = vi.fn(() => 4);
  readonly queryRenderedFeatures = vi.fn(() => []);
  readonly getCanvas = vi.fn(() => ({
    clientWidth: 100,
    clientHeight: 100,
    width: 100,
    height: 100,
    toDataURL: () => 'data:image/png;base64,mock',
  }));

  getStyle() {
    return {
      version: 8,
      sources: this.sources,
      layers: this.layers,
    };
  }

  getSource(sourceId: string) {
    return this.sources[sourceId];
  }

  addSource(sourceId: string, source: Record<string, unknown>) {
    this.sources[sourceId] = { ...source };
  }

  removeSource(sourceId: string) {
    delete this.sources[sourceId];
  }

  getLayer(layerId: string) {
    return this.layers.find((layer) => layer.id === layerId);
  }

  addLayer(layer: Record<string, unknown> & { id: string; type: string }) {
    this.layers.push({ ...layer });
  }

  removeLayer(layerId: string) {
    this.layers = this.layers.filter((layer) => layer.id !== layerId);
  }

  setLayoutProperty(id: string, property: string, value: unknown) {
    this.layoutWrites.push({ id, property, value });
    const layer = this.layers.find((item) => item.id === id);
    if (layer) {
      const layout = {
        ...((layer.layout as Record<string, unknown>) ?? {}),
        [property]: value,
      };
      layer.layout = layout;
    }
  }
}

function markerNamespace() {
  const built: Array<{
    element: HTMLDivElement;
    lngLat?: unknown;
    removed?: boolean;
  }> = [];
  class FakeMarker {
    record: (typeof built)[number];
    constructor(_options?: unknown) {
      this.record = { element: document.createElement('div') };
      built.push(this.record);
    }
    setLngLat(lngLat: unknown) {
      this.record.lngLat = lngLat;
      return this;
    }
    addTo(_map: unknown) {
      return this;
    }
    setPopup(_popup: unknown) {
      return this;
    }
    getElement() {
      return this.record.element;
    }
    remove() {
      this.record.removed = true;
      return this;
    }
  }
  class FakePopup {
    setText(_text: string) {
      return this;
    }
  }
  const namespace = {
    Marker: FakeMarker,
    Popup: FakePopup,
  } as unknown as Record<string, unknown>;
  return { built, namespace };
}

function tools(map: unknown, namespace: Record<string, unknown>) {
  return new MapLibreAgentTools(map as never, {
    allowCodeExecution: () => true,
    allowDestructiveTools: () => true,
    mapEngine: { kind: 'maplibre', namespace } as GeoAgentMapEngine,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('add_vector_data fetch failures surface to the agent', () => {
  it('rejects with the fetch error instead of reporting success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('not found', { status: 404 }),
      ),
    );
    const { namespace } = markerNamespace();
    const agent = tools(new MockMap(), namespace);

    await expect(
      agent.runCommand('add_vector_data', {
        url: 'https://example.com/missing.geojson',
        name: 'broken',
      }),
    ).rejects.toThrow(/Could not fetch GeoJSON \(404\)/);
  });

  it('still succeeds when the URL fetches', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [0, 0] },
                properties: {},
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);

    const message = (await agent.runCommand('add_vector_data', {
      url: 'https://example.com/points.geojson',
      name: 'points',
    })) as string;
    expect(message).toContain('Added GeoJSON URL layer points');
    expect(map.getSource('points-source')).toBeTruthy();
  });
});

describe('set_layer_visibility on markers', () => {
  it('hides and shows the marker element', async () => {
    const map = new MockMap();
    const { built, namespace } = markerNamespace();
    const agent = tools(map, namespace);

    await agent.runCommand('add_marker', { name: 'pin', lon: 1, lat: 2 });
    const element = built[0].element;

    await agent.runCommand('set_layer_visibility', {
      name: 'pin',
      visible: false,
    });
    expect(element.style.display).toBe('none');

    await agent.runCommand('set_layer_visibility', { name: 'pin', visible: true });
    expect(element.style.display).toBe('');
  });
});

describe('default marker names', () => {
  it('never collide, even after removals', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);

    const first = (await agent.runCommand('add_marker', {
      lon: 0,
      lat: 0,
    })) as string;
    const second = (await agent.runCommand('add_marker', {
      lon: 1,
      lat: 1,
    })) as string;
    await agent.runCommand('remove_layer', {
      name: first.replace('Added marker ', '').replace('.', ''),
    });
    const third = (await agent.runCommand('add_marker', {
      lon: 2,
      lat: 2,
    })) as string;

    const listed = (await agent.runCommand('list_layers')) as Array<{
      id: string;
      type: string;
    }>;
    const markerIds = listed
      .filter((layer) => layer.type === 'marker')
      .map((layer) => layer.id);
    // second kept its name; the new marker must not have replaced it
    expect(markerIds).toHaveLength(2);
    expect(markerIds).toContain(second.replace('Added marker ', '').replace('.', ''));
    expect(markerIds).toContain(third.replace('Added marker ', '').replace('.', ''));
  });
});

describe('screenshot_map renders inside a frame', () => {
  it('captures in a render callback and keeps the data URL out of the model context', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const onStateDataChange = vi.fn();
    const agent = new MapLibreAgentTools(map as never, {
      allowCodeExecution: () => true,
      allowDestructiveTools: () => true,
      mapEngine: { kind: 'maplibre', namespace } as GeoAgentMapEngine,
      onStateDataChange,
    });

    const result = (await agent.runCommand('screenshot_map')) as string;
    // The mock fires once('render') immediately; the capture must come from
    // that callback, not a bare toDataURL on a cleared WebGL buffer.
    expect(map.once).toHaveBeenCalledWith('render', expect.any(Function));
    // The full base64 image must NOT be returned to the model — a
    // ~1MB tool result overflows provider input limits (observed live:
    // "Range of input length should be [1, 983616]"). The image goes to
    // the panel state instead.
    expect(result).toContain('Screenshot captured: 100x100');
    expect(result).not.toContain('data:image/png');
    expect(onStateDataChange).toHaveBeenCalledWith({
      screenshot: expect.objectContaining({
        data_url: expect.stringContaining('data:image/png'),
        width: 100,
        height: 100,
      }),
    });
  });
});

describe('query_rendered_features layer resolution', () => {
  it('rejects unknown layer names instead of scanning the whole map', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);

    await expect(
      agent.runCommand('query_rendered_features', { layers: ['no-such-layer'] }),
    ).rejects.toThrow(/Layer not found: no-such-layer/);
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('resolves overlay names to their style layers', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);
    await agent.runCommand('add_geojson_data', {
      name: 'pts',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [1, 2] },
            properties: {},
          },
        ],
      },
    });

    await agent.runCommand('query_rendered_features', { layers: ['pts'] });
    expect(map.queryRenderedFeatures).toHaveBeenCalledTimes(1);
    const options = map.queryRenderedFeatures.mock.calls[0][1] as {
      layers?: string[];
    };
    expect(options.layers).toContain('pts-point');
  });
});

describe('paint parameter hardening', () => {
  it('falls back to defaults for non-numeric style values instead of NaN', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);
    const data = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
          },
          properties: {},
        },
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [[0, 0], [1, 1]],
          },
          properties: {},
        },
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [1, 2] },
          properties: {},
        },
      ],
    };

    await agent.runCommand('add_geojson_data', {
      name: 'nan-style',
      data,
      style: { opacity: 'auto', 'line-width': 'thick' },
    });

    const fillLayer = map.getLayer('nan-style-fill') as {
      paint?: Record<string, unknown>;
    };
    expect(fillLayer?.paint?.['fill-opacity']).toBe(0.35);
    const lineLayer = map.getLayer('nan-style-line') as {
      paint?: Record<string, unknown>;
    };
    expect(lineLayer?.paint?.['line-width']).toBe(2);
    const pointLayer = map.getLayer('nan-style-point') as {
      paint?: Record<string, unknown>;
    };
    expect(pointLayer?.paint?.['circle-radius']).toBe(6);
  });

  it('rejects a non-finite zoom with the standard argument error', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);

    await expect(
      agent.runCommand('set_center', { lat: 0, lon: 0, zoom: 'high' }),
    ).rejects.toThrow(/Expected finite numeric argument: zoom/);
  });
});

describe('add_map_layer before_id validation', () => {
  it('rejects an unknown before_id with an actionable error', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);
    map.addSource('src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

    await expect(
      agent.runCommand('add_map_layer', {
        layer: { id: 'new-layer', type: 'circle', source: 'src' },
        before_id: 'ghost',
      }),
    ).rejects.toThrow(/before_id not found: ghost/);
    expect(map.getLayer('new-layer')).toBeUndefined();
  });
});

describe('list_layers reflects marker visibility', () => {
  it('reports hidden markers as not visible', async () => {
    const map = new MockMap();
    const { built, namespace } = markerNamespace();
    const agent = tools(map, namespace);
    await agent.runCommand('add_marker', { name: 'pin', lon: 1, lat: 2 });
    await agent.runCommand('set_layer_visibility', { name: 'pin', visible: false });

    const listed = (await agent.runCommand('list_layers')) as Array<{
      id: string;
      type: string;
      visible: boolean;
    }>;
    const marker = listed.find((layer) => layer.type === 'marker');
    expect(marker?.visible).toBe(false);
    expect(built[0].element.style.display).toBe('none');
  });
});


describe('audit command permissions and lifecycle', () => {
  it.each(['remove_layer', 'clear_layers'])('enforces permissions for direct %s calls', async (command) => {
    const map = new MockMap();
    const { namespace, built } = markerNamespace();
    const agent = new MapLibreAgentTools(map as never, {
      allowCodeExecution: () => false, allowDestructiveTools: () => false,
      mapEngine: { kind: 'maplibre', namespace } as GeoAgentMapEngine,
    });
    await agent.runCommand('add_marker', { name: 'pin', lat: 0, lon: 0 });
    await expect(agent.runCommand(command, { name: 'pin' })).rejects.toThrow(/disabled/);
    expect(built[0].removed).not.toBe(true);
    agent.destroy();
    expect(built[0].removed).toBe(true);
  });

  it('rejects queued commands and late fetch results after destroy', async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const map = new MockMap();
    const { namespace, built } = markerNamespace();
    const agent = tools(map, namespace);
    const first = agent.runCommand('add_vector_data', { name: 'late', url: 'https://example.com/data' });
    const firstCheck = expect(first).rejects.toThrow(/cancel|destroy|abort/i);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const queued = agent.runCommand('add_marker', { name: 'late-marker', lat: 0, lon: 0 });
    const queuedCheck = expect(queued).rejects.toThrow(/cancel|destroy|abort/i);
    agent.destroy();
    resolveFetch(new Response(JSON.stringify({ type: 'FeatureCollection', features: [] })));
    await Promise.all([firstCheck, queuedCheck]);
    expect(map.layers).toHaveLength(0);
    expect(Object.keys(map.sources)).toHaveLength(0);
    expect(built).toHaveLength(0);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});


describe('cancellation and permission boundaries', () => {
  it('blocks replacement of an existing marker when removal is disabled', async () => {
    const map = new MockMap();
    const { namespace, built } = markerNamespace();
    const agent = new MapLibreAgentTools(map as never, {
      allowCodeExecution: () => false, allowDestructiveTools: () => false,
      mapEngine: { kind: 'maplibre', namespace } as GeoAgentMapEngine,
    });
    await agent.runCommand('add_marker', { name: 'pin', lat: 0, lon: 0 });
    await expect(agent.runCommand('add_marker', { name: 'pin', lat: 1, lon: 1 })).rejects.toThrow(/disabled/);
    expect(built).toHaveLength(1);
    expect(built[0].removed).not.toBe(true);
    agent.destroy();
  });

  it('cancels a hung fetch and queued commands but accepts new commands', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const map = new MockMap();
    const { namespace, built } = markerNamespace();
    const agent = tools(map, namespace);
    const first = agent.runCommand('add_vector_data', { name: 'old', url: 'https://example.com/data' });
    const firstCheck = expect(first).rejects.toThrow(/abort/i);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const queued = agent.runCommand('add_marker', { name: 'old', lon: 0, lat: 0 });
    const queuedCheck = expect(queued).rejects.toThrow(/abort/i);
    agent.cancelPendingCommands();
    await agent.runCommand('add_marker', { name: 'new', lon: 1, lat: 1 });
    await Promise.all([firstCheck, queuedCheck]);
    expect(built).toHaveLength(1);
    expect(built[0].lngLat).toEqual([1, 1]);
    agent.destroy();
  });

  it.each(['idle', 'render'])('cleans the %s listener when cancelled', async (eventName) => {
    const map = new MockMap();
    map.loaded.mockReturnValue(eventName !== 'idle');
    map.once.mockImplementation(() => {});
    const off = vi.fn();
    Object.assign(map, { off });
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);
    const run = agent.runCommand(eventName === 'idle' ? 'add_marker' : 'screenshot_map', { lon: 0, lat: 0 });
    const check = expect(run).rejects.toThrow(/abort/i);
    await vi.waitFor(() => expect(map.once).toHaveBeenCalledWith(eventName, expect.any(Function)));
    agent.cancelPendingCommands();
    await check;
    expect(off).toHaveBeenCalledWith(eventName, expect.any(Function));
    agent.destroy();
  });
});

describe('transactional GeoJSON replacement', () => {
  it('preserves the original layer and removes partial resources when a later layer fails', async () => {
    const map = new MockMap();
    const { namespace } = markerNamespace();
    const agent = tools(map, namespace);
    await agent.runCommand('add_geojson_data', { name: 'data', data: {
      type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: {},
    }});
    const oldLayers = [...map.layers];
    const oldSources = { ...map.sources };
    const addLayer = map.addLayer.bind(map);
    let calls = 0;
    vi.spyOn(map, 'addLayer').mockImplementation((layer) => {
      if (++calls === 2) throw new Error('invalid paint');
      addLayer(layer);
    });
    await expect(agent.runCommand('add_geojson_data', { name: 'data', data: {
      type: 'GeometryCollection', geometries: [
        { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
        { type: 'Point', coordinates: [2, 3] },
      ],
    }})).rejects.toThrow('invalid paint');
    expect(map.layers).toEqual(oldLayers);
    expect(map.sources).toEqual(oldSources);
    await agent.runCommand('remove_layer', { name: 'data' });
    expect(map.layers).toHaveLength(0);
    expect(Object.keys(map.sources)).toHaveLength(0);
    agent.destroy();
  });
});

it('commits a replacement and cleans the old resources only after success', async () => {
  const map = new MockMap();
  const { namespace } = markerNamespace();
  const agent = tools(map, namespace);
  await agent.runCommand('add_geojson_data', { name: 'data', data: { type: 'Point', coordinates: [0, 0] } });
  const oldSource = Object.keys(map.sources)[0];
  await agent.runCommand('add_geojson_data', { name: 'data', data: { type: 'Point', coordinates: [1, 1] } });
  expect(map.getSource(oldSource)).toBeUndefined();
  expect(Object.keys(map.sources)).toHaveLength(1);
  expect(map.layers).toHaveLength(1);
  expect(Object.values(map.sources)[0].data).toEqual({ type: 'Point', coordinates: [1, 1] });
  agent.destroy();
  expect(Object.keys(map.sources)).toHaveLength(0);
});

it('preserves old data after invalid remote JSON and resumes the command queue', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{bad JSON')));
  const map = new MockMap();
  const { namespace } = markerNamespace();
  const agent = tools(map, namespace);
  await agent.runCommand('add_geojson_data', { name: 'data', data: { type: 'Point', coordinates: [0, 0] } });
  const before = [...map.layers];
  await expect(agent.runCommand('add_vector_data', { name: 'data', url: 'https://example.com' })).rejects.toThrow(/not valid JSON/);
  expect(map.layers).toEqual(before);
  await expect(agent.runCommand('remove_layer', { name: 'data' })).resolves.toContain('Removed');
  agent.destroy();
});

it('applies configurable GeoJSON limits before creating map resources', async () => {
  const map = new MockMap();
  const { namespace } = markerNamespace();
  const agent = new MapLibreAgentTools(map as never, {
    allowCodeExecution: () => false, allowDestructiveTools: () => true,
    mapEngine: { kind: 'maplibre', namespace } as GeoAgentMapEngine,
    geoJsonLimits: { maxCoordinates: 1 },
  });
  await expect(agent.runCommand('add_geojson_data', { name: 'large', data: {
    type: 'MultiPoint', coordinates: [[0, 0], [1, 1]],
  }})).rejects.toThrow(/coordinate limit/);
  expect(Object.keys(map.sources)).toHaveLength(0);
  agent.destroy();
});

it('rolls back when the engine rejects a layer without throwing', async () => {
  const map = new MockMap();
  const { namespace } = markerNamespace();
  const agent = tools(map, namespace);
  await agent.runCommand('add_geojson_data', { name: 'data', data: { type: 'Point', coordinates: [0, 0] } });
  const before = [...map.layers];
  vi.spyOn(map, 'addLayer').mockImplementation(() => {});
  await expect(agent.runCommand('add_geojson_data', { name: 'data', data: { type: 'Point', coordinates: [1, 1] } })).rejects.toThrow(/create layer/);
  expect(map.layers).toEqual(before);
  expect(Object.keys(map.sources)).toHaveLength(1);
  agent.destroy();
});

describe('transactional overlay replacement', () => {
  const cases = [
    ['raster', 'add_xyz_tile_layer', { name: 'data', url: 'https://example.com/{z}/{x}/{y}.png' }],
    ['cluster', 'add_cluster_layer', { name: 'data', data: { type: 'FeatureCollection', features: [] }, fit_bounds: false }],
    ['image', 'add_image_layer', { id: 'data', url: 'https://example.com/image.png', coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] }],
  ] as const;

  it.each(cases)('keeps the previous %s overlay on failure and permits a retry', async (_kind, command, args) => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    await agent.runCommand(command, args);
    const oldLayers = [...map.layers];
    const oldSources = { ...map.sources };
    const addLayer = map.addLayer.bind(map);
    // Simulate an engine which mutates its registry before throwing.
    const failure = vi.spyOn(map, 'addLayer').mockImplementation((layer) => {
      addLayer(layer);
      throw new Error('injected layer failure');
    });
    await expect(agent.runCommand(command, args)).rejects.toThrow('injected layer failure');
    expect(map.layers).toEqual(oldLayers);
    expect(map.sources).toEqual(oldSources);
    expect(map.layers[0]).toBe(oldLayers[0]);
    failure.mockRestore();
    await agent.runCommand(command, args);
    expect(map.layers).toHaveLength(oldLayers.length);
    expect(Object.keys(map.sources)).toHaveLength(Object.keys(oldSources).length);
    agent.destroy();
    expect(map.layers).toEqual([]);
    expect(map.sources).toEqual({});
  });

  it.each(cases)('rejects silent %s layer creation failures without leaking sources', async (_kind, command, args) => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    vi.spyOn(map, 'addLayer').mockImplementation(() => {});
    await expect(agent.runCommand(command, args)).rejects.toThrow(/create layer/);
    expect(map.sources).toEqual({});
    expect(map.layers).toEqual([]);
    agent.destroy();
  });

  it('cleans earlier native layers if the second layer fails', async () => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    const args = { name: 'data', data: { type: 'FeatureCollection', features: [] }, fit_bounds: false };
    await agent.runCommand('add_cluster_layer', args);
    const oldLayers = [...map.layers];
    const oldSources = { ...map.sources };
    const addLayer = map.addLayer.bind(map);
    let calls = 0;
    vi.spyOn(map, 'addLayer').mockImplementation((layer) => {
      if (++calls === 2) throw new Error('second layer failed');
      addLayer(layer);
    });
    await expect(agent.runCommand('add_cluster_layer', args)).rejects.toThrow('second layer failed');
    expect(map.layers).toEqual(oldLayers);
    expect(map.sources).toEqual(oldSources);
    agent.destroy();
  });

  it('never removes host resources on a native ID conflict', async () => {
    const map = new MockMap();
    map.addLayer({ id: 'data-cluster-count', type: 'background' });
    const hostLayer = map.layers[0];
    const agent = tools(map, markerNamespace().namespace);
    await expect(agent.runCommand('add_cluster_layer', {
      name: 'data', data: { type: 'FeatureCollection', features: [] }, fit_bounds: false,
    })).rejects.toThrow(/already exists/);
    expect(map.layers).toEqual([hostLayer]);
    expect(map.sources).toEqual({});
    agent.destroy();
    expect(map.layers).toEqual([hostLayer]);
  });
});

describe('overlay transaction edge cases', () => {
  it.each(['throw', 'silent'])('rolls back a source creation failure (%s)', async (mode) => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    const args = { name: 'data', url: 'https://example.com/{z}/{x}/{y}.png' };
    await agent.runCommand('add_xyz_tile_layer', args);
    const oldSources = { ...map.sources };
    const oldLayers = [...map.layers];
    const addSource = map.addSource.bind(map);
    vi.spyOn(map, 'addSource').mockImplementation((id, spec) => {
      if (mode === 'throw') {
        addSource(id, spec);
        throw new Error('injected source failure');
      }
    });
    await expect(agent.runCommand('add_xyz_tile_layer', args)).rejects.toThrow(/source/);
    expect(map.sources).toEqual(oldSources);
    expect(map.layers).toEqual(oldLayers);
    agent.destroy();
  });

  it('restores terrain on failure and keeps the new terrain after a successful retry', async () => {
    const map = new MockMap();
    let terrain: { source: string; exaggeration?: number } | null = null;
    const getStyle = map.getStyle.bind(map);
    map.getStyle = () => ({ ...getStyle(), terrain });
    const setTerrain = vi.fn((value: typeof terrain) => { terrain = value; });
    Object.assign(map, { setTerrain });
    const agent = tools(map, markerNamespace().namespace);
    const args = { source_id: 'dem', url: 'https://example.com/{z}/{x}/{y}.png', exaggeration: 1 };
    await agent.runCommand('add_terrain', args);
    const oldTerrain = terrain;
    const oldSources = { ...map.sources };
    setTerrain.mockImplementationOnce((value) => {
      terrain = value;
      throw new Error('terrain activation failed');
    });
    await expect(agent.runCommand('add_terrain', { ...args, exaggeration: 2 })).rejects.toThrow('terrain activation failed');
    expect(terrain).toEqual(oldTerrain);
    expect(map.sources).toEqual(oldSources);
    await agent.runCommand('add_terrain', { ...args, exaggeration: 2 });
    expect(terrain).toEqual({ source: 'dem-2', exaggeration: 2 });
    expect(map.getSource('dem')).toBeUndefined();
    expect(map.getSource('dem-2')).toBeDefined();
    agent.destroy();
    expect(terrain).toBeNull();
    expect(map.sources).toEqual({});
  });

  it('copies an old owned source reused by a replacement building layer', async () => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    await agent.runCommand('add_3d_buildings', { layer_id: 'buildings' });
    const oldSourceId = String(map.layers[0].source);
    await agent.runCommand('add_3d_buildings', { layer_id: 'buildings', source: oldSourceId });
    expect(map.layers).toHaveLength(1);
    expect(map.getSource(String(map.layers[0].source))).toBeDefined();
    expect(map.layers[0].source).not.toBe(oldSourceId);
    expect(map.getSource(oldSourceId)).toBeUndefined();
    agent.destroy();
    expect(map.sources).toEqual({});
  });

  it('rolls back resources when an engine event cancels the command during creation', async () => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    const args = { name: 'data', data: { type: 'FeatureCollection', features: [] }, fit_bounds: false };
    await agent.runCommand('add_cluster_layer', args);
    const oldLayers = [...map.layers];
    const oldSources = { ...map.sources };
    const addLayer = map.addLayer.bind(map);
    vi.spyOn(map, 'addLayer').mockImplementationOnce((layer) => {
      addLayer(layer);
      agent.cancelPendingCommands();
    });
    await expect(agent.runCommand('add_cluster_layer', args)).rejects.toThrow(/abort/i);
    expect(map.layers).toEqual(oldLayers);
    expect(map.sources).toEqual(oldSources);
    await agent.runCommand('add_cluster_layer', args);
    agent.destroy();
    expect(map.sources).toEqual({});
  });
});

describe('GeoJSON validation at every write boundary', () => {
  const point = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } };
  const invalidCases = [
    ['malformed geometry', { type: 'Point', coordinates: ['invalid', 0] }],
    ['too many coordinates', { type: 'MultiPoint', coordinates: [[0, 0], [1, 1], [2, 2]] }],
    ['too many features', { type: 'FeatureCollection', features: [point, point, point] }],
  ] as const;
  const commands = ['add_geojson_data', 'update_geojson_source', 'add_map_source', 'add_cluster_layer', 'add_choropleth_layer'];
  for (const command of commands) {
    it.each(invalidCases)(`${command} rejects %s without modifying existing resources`, async (_label, data) => {
      const map = new MockMap();
      const agent = new MapLibreAgentTools(map as never, {
        allowCodeExecution: () => false, allowDestructiveTools: () => true,
        mapEngine: { kind: 'maplibre', namespace: markerNamespace().namespace } as GeoAgentMapEngine,
        geoJsonLimits: { maxCoordinates: 2, maxFeatures: 2 },
      });
      if (command === 'add_map_source') {
        await agent.runCommand(command, { source_id: 'data-source', source: { type: 'geojson', data: point } });
      } else {
        await agent.runCommand('add_geojson_data', { name: 'data', data: point });
      }
      const sourceId = Object.keys(map.sources)[0];
      const setData = vi.fn();
      map.sources[sourceId].setData = setData;
      const oldSources = { ...map.sources };
      const oldLayers = [...map.layers];
      const addSource = vi.spyOn(map, 'addSource');
      const removeSource = vi.spyOn(map, 'removeSource');
      await expect(agent.runCommand(command, {
        name: 'data', source_id: sourceId, source: { type: 'geojson', data }, data,
        color_expression: ['get', 'color'], fit_bounds: false,
      })).rejects.toThrow(/Invalid GeoJSON/);
      expect(setData).not.toHaveBeenCalled();
      expect(addSource).not.toHaveBeenCalled();
      expect(removeSource).not.toHaveBeenCalled();
      expect(map.sources).toEqual(oldSources);
      expect(map.layers).toEqual(oldLayers);
      agent.destroy();
    });
  }

  it.each(['add_cluster_layer', 'add_choropleth_layer'])('%s rejects an incompatible feature geometry', async (command) => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    await expect(agent.runCommand(command, {
      name: 'wrong', data: { type: 'FeatureCollection', features: [{
        type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
      }] }, color_expression: ['get', 'color'], fit_bounds: false,
    })).rejects.toThrow(/GeoJSON/);
    expect(map.sources).toEqual({});
    agent.destroy();
  });

  it('fetches and validates URL-backed native GeoJSON sources before handing data to the engine', async () => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(point)));
    vi.stubGlobal('fetch', fetchMock);
    await agent.runCommand('add_map_source', { source_id: 'remote', source: { type: 'geojson', data: 'https://example.com/data.json' } });
    expect(fetchMock).toHaveBeenCalled();
    expect(map.sources.remote.data).toEqual(point);
    agent.destroy();
  });

  it('rejects invalid URL-backed source updates and accepts a subsequent valid update', async () => {
    const map = new MockMap();
    const agent = tools(map, markerNamespace().namespace);
    await agent.runCommand('add_geojson_data', { name: 'data', data: point });
    const setData = vi.fn();
    map.sources['data-source'].setData = setData;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{bad json')));
    await expect(agent.runCommand('update_geojson_source', {
      source_id: 'data-source', data: 'https://example.com/data.json',
    })).rejects.toThrow(/Invalid GeoJSON/);
    expect(setData).not.toHaveBeenCalled();
    await agent.runCommand('update_geojson_source', { source_id: 'data-source', data: point });
    expect(setData).toHaveBeenCalledWith(point);
    agent.destroy();
  });
});

it.each(['add_map_source', 'update_geojson_source'])('enforces download byte limits for %s URLs', async (command) => {
  const map = new MockMap();
  const agent = new MapLibreAgentTools(map as never, {
    allowCodeExecution: () => false, allowDestructiveTools: () => true,
    mapEngine: { kind: 'maplibre', namespace: markerNamespace().namespace } as GeoAgentMapEngine,
    geoJsonLimits: { maxBytes: 16 },
  });
  await agent.runCommand('add_map_source', { source_id: 'data', source: {
    type: 'geojson', data: { type: 'Point', coordinates: [0, 0] },
  } });
  const previous = map.sources.data;
  const setData = vi.fn();
  previous.setData = setData;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ type: 'Point', coordinates: [1, 1] }))));
  await expect(agent.runCommand(command, {
    source_id: 'data', source: { type: 'geojson', data: 'https://example.com/data.json' },
    data: 'https://example.com/data.json',
  })).rejects.toThrow(/exceeds 16 bytes/);
  expect(map.sources.data).toBe(previous);
  expect(setData).not.toHaveBeenCalled();
  agent.destroy();
});

it('accepts polygon and multipolygon features for choropleth layers', async () => {
  const map = new MockMap();
  const agent = tools(map, markerNamespace().namespace);
  const coordinates = [[[0, 0], [1, 0], [1, 1], [0, 0]]];
  const data = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates } },
    { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [coordinates] } },
  ] };
  await agent.runCommand('add_choropleth_layer', {
    name: 'polygons', data, color_expression: ['get', 'color'], fit_bounds: false,
  });
  expect(map.sources['polygons-source'].data).toEqual(data);
  expect(map.layers).toHaveLength(2);
  agent.destroy();
});

it('validates cluster source updates using the existing source options', async () => {
  const map = new MockMap();
  const agent = tools(map, markerNamespace().namespace);
  const data = { type: 'FeatureCollection', features: [] };
  await agent.runCommand('add_cluster_layer', { name: 'points', data, fit_bounds: false });
  const setData = vi.fn();
  map.sources['points-source'].setData = setData;
  await expect(agent.runCommand('update_geojson_source', { source_id: 'points-source', data: {
    type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: {
      type: 'LineString', coordinates: [[0, 0], [1, 1]],
    } }],
  } })).rejects.toThrow(/Cluster source/);
  expect(setData).not.toHaveBeenCalled();
  await agent.runCommand('update_geojson_source', { source_id: 'points-source', data: JSON.stringify(data) });
  expect(setData).toHaveBeenCalledWith(data);
  agent.destroy();
});
