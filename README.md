# web-geoagent

**[English](README.md) | [简体中文](README.zh-CN.md)**

A browser-only GeoAgent for web maps. The vanilla control implements
MapLibre's `IControl` interface and embeds a Strands TypeScript agent that can
inspect and operate on the live map through dedicated browser tools; the same
core also attaches to Leaflet, OpenLayers, and ArcGIS Maps SDK maps (MapView / SceneView) via compatibility shims.

[![npm version](https://img.shields.io/npm/v/web-geoagent.svg)](https://www.npmjs.com/package/web-geoagent)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Architecture

![web-geoagent architecture](docs/architecture.png)

![agent_maplibregl](docs/agent_maplibregl.png)

## Features

- Collapsible MapLibre control with a floating chat panel
- Browser provider UI with OpenAI-compatible and Anthropic-compatible custom endpoints (self-hosted servers, private deployments, and gateways)
- API keys are saved on commit (Enter or blur) with an inline confirmation; provider errors are shown when a prompt is sent
- Provider, key, and model settings live in one collapsible section that folds away once configured; built-in providers default to their latest configured model, and the model can still be edited manually
- Map tools for camera movement, projection, basemaps, markers, GeoJSON, XYZ tiles, layer visibility, opacity, feature queries, screenshots, and layer cleanup
- Route planning (via the `routePlan` option, dual provider): Tianditu or AMap, with `plan_drive` for driving routes (with turn hints) and `plan_transit` for bus/metro routes; transit routes render in layers — a white-cased alignment line, solid red ride segments, dashed gray-blue walk segments, and numbered station badges (①②③…) — with origin/destination given as place names or "lat,lon" coordinates, drawn as ordinary removable layers
  - AMap (`provider: 'amap'`, or auto-enabled when only AMap endpoints are set): WGS-84 ↔ GCJ-02 coordinates are converted automatically; transit needs `amapCity` (origin city); browsers cannot call restapi.amap.com directly (CORS), so point `amapDriveUrl`/`amapTransitUrl` at a same-origin proxy (the demo dev server ships `/api/amap/drive` and `/api/amap/transit`, holding `AMAP_SERVER_KEY` server-side; set `VITE_AMAP_ROUTE_PROVIDER=1` and `VITE_AMAP_CITY` in `.env` to switch)
- Optional Google Earth Engine tools for catalog search, OAuth initialization, dataset tile layers, normalized difference indexes, visualization updates, snippets, and bounded statistics
- Optional MapLibre JavaScript execution tool, disabled by default
- Destructive layer removal tools gated behind a separate toggle
- Copy the visible conversation log as Markdown
- Built-in buffer analysis (`buffer_layer`): buffer a user-added GeoJSON layer by a radius and get the result layer plus its area, on every map engine (@turf/buffer loaded lazily)
- Multi-step task plans: the agent can create a step-by-step plan (`create_plan`) and update each step's status (`update_plan_step`); the panel renders live progress
- Optional conversation persistence (`persistConversation`): chat entries survive page reloads via localStorage (no credentials are stored)
- Optional agent session memory (`persistAgentSession`): the Strands agent's messages/state are persisted through the SDK snapshot mechanism (`takeSnapshot`/`loadSnapshot`) into sessionStorage, so the model's conversation context survives page reloads and agent rebuilds on config changes
- "Load models" button fetches the model list from the configured OpenAI/Anthropic-compatible endpoint (`/models` or `/v1/models`), with a dropdown in the React panel and combobox suggestions in the vanilla control
- Headless `GeoAgentCore`, a shadcn/ui-styled React `GeoAgentPanel`, plus the classic React wrapper and state hook
- Engine-specific tool classes: a shared `GeoAgentTools` base with `MapLibreAgentTools`, `LeafletAgentTools`, `OpenLayersAgentTools`, and `ArcGISTools` subclasses — each exposes only the Strands tools its engine can actually run, and `createGeoAgentTools` picks the right subclass from `mapEngine`

## Installation

```bash
npm install web-geoagent maplibre-gl
```

`maplibre-gl` is an **optional** peer dependency: it is the default engine's
namespace, imported lazily on the first tool call. Leaflet and OpenLayers
hosts never load it at runtime and can install only what they use (e.g.
`npm install web-geoagent leaflet`). Note that most bundlers still statically
resolve the lazy `import("maplibre-gl")` at build time — if your bundler
reports it as missing, add it as a dev dependency or mark it external.

## Vanilla Usage

```typescript
import maplibregl from "maplibre-gl";
import { GeoAgentControl } from "web-geoagent";
import "maplibre-gl/dist/maplibre-gl.css";
import "web-geoagent/style.css";

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [-98.5795, 39.8283],
  zoom: 3,
  maxPitch: 85,
  canvasContextAttributes: { preserveDrawingBuffer: true },
});

map.on("load", () => {
  map.addControl(
    new GeoAgentControl({
      title: "GeoAgent",
      collapsed: false,
    }),
    "top-left",
  );
});
```

## React Usage

```tsx
import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map } from "maplibre-gl";
import {
  GeoAgentControlReact,
  useGeoAgentState,
} from "web-geoagent/react";
import "maplibre-gl/dist/maplibre-gl.css";
import "web-geoagent/style.css";

function App() {
  const mapContainer = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<Map | null>(null);
  const { state, setState } = useGeoAgentState({ collapsed: false });

  useEffect(() => {
    if (!mapContainer.current) return;

    const mapInstance = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [-98.5795, 39.8283],
      zoom: 3,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });

    mapInstance.on("load", () => setMap(mapInstance));
    return () => mapInstance.remove();
  }, []);

  return (
    <>
      <div ref={mapContainer} style={{ width: "100vw", height: "100vh" }} />
      {map && (
        <GeoAgentControlReact
          map={map}
          title="GeoAgent"
          collapsed={state.collapsed}
          position="top-left"
          onStateChange={setState}
        />
      )}
    </>
  );
}
```

## React Panel (shadcn/ui)

`GeoAgentPanel` renders the whole chat UI as React components styled with
shadcn/ui + Tailwind CSS 4 (provider select, collapsible settings, conversation
log, prompt form). It is the panel used by the project's demo site. Render it
anywhere — a sidebar, a docked column, or a portal — and hand it the map; the
headless core is created and disposed for you:

```tsx
import { GeoAgentPanel } from "web-geoagent/react";
import "web-geoagent/style.css";

<GeoAgentPanel map={map} collapsed={false} title="GeoAgent" showCollapseButton={false} />;
```

For Leaflet/OpenLayers hosts, pass the same `mapEngine` option as the vanilla
control; the panel attaches to the map on mount and re-attaches when the map
instance changes. To control the lifecycle yourself, construct a
`GeoAgentCore` (exported from the main entry), call `core.attach(map)`, and pass
it via the `core` prop — the panel then never disposes it:

```tsx
import { GeoAgentCore } from "web-geoagent";
import { GeoAgentPanel } from "web-geoagent/react";

const core = new GeoAgentCore({ title: "GeoAgent", locale: "en" });
<GeoAgentPanel core={core} map={map} showCollapseButton={false} />;
```

Notes:

- `GeoAgentPanel` does not include floating positioning or drag-to-resize; it
  fills its container (default width 390px, override with `width`). The vanilla
  `GeoAgentControl` still provides the floating, resizable panel.
- Panel buttons are Send / Cancel / Copy Markdown. `GeoAgentCore`
  still exposes `clearConversation()` for hosts that want a clear affordance.
- Styles ship inside the package's single `web-geoagent/style.css`
  export: Tailwind utilities compiled without preflight (no global resets leak
  into your page) and design tokens under `--geoagent-*` prefixed variables.
- **Breaking change vs earlier releases:** the vendor-direct providers
  (OpenAI Responses, OpenAI Chat, Anthropic, Google Gemini, Amazon Bedrock)
  were removed — `GeoAgentProviderId` is now
  `'openai-compatible' | 'anthropic-compatible'` and the default provider is
  `openai-compatible`. `GeoAgentState.bedrockRegion` was removed together with
  Amazon Bedrock, and the package was renamed from `maplibre-gl-geoagent` to
  `web-geoagent` — the default `storagePrefix` is now `web-geoagent`, so
  previously saved `geoagent.maplibre.*` sessionStorage keys are no longer read
  (users re-enter their API key once).

## Providers

Supported providers (both are custom endpoints — no vendor-direct credentials
are built in):

- OpenAI-Compatible (Custom)
- Anthropic-Compatible (Custom)

Select `OpenAI-Compatible (Custom)` or `Anthropic-Compatible (Custom)`, enter
the API base URL of the compatible endpoint (for example a local LLM server, a
private deployment, or a gateway), supply the API key, and enter a model ID.
OpenAI-compatible endpoints are called with the OpenAI Chat Completions API
shape (`https://host/v1`); the Anthropic-compatible provider speaks the
Anthropic Messages API (`https://host`). Vendor-direct providers (OpenAI
Responses/Chat, Anthropic, Google Gemini, Amazon Bedrock) were removed — point
the compatible providers at a gateway or proxy instead.

### Saving keys and models

The API key is written to `sessionStorage` only when you commit it (press Enter
or move focus out of the field), so a half-typed key never flips the status
badge to "Ready" or get written to storage.

Built-in providers use the latest model configured by the package:
`claude-opus-4-8` for Anthropic-Compatible. The "Use latest" button resets the
model field to that configured default without calling a provider model-list
endpoint. For `OpenAI-Compatible (Custom)`, there is no universal latest model,
so enter the model ID exposed by that endpoint.

### Deployment defaults (.env)

Host applications can prefill the panel from environment variables so a
configured deployment works without any panel setup. This repo's demo reads
three Vite variables from `.env` (exposed through the `LLM_` `envPrefix`):

```env
LLM_API_URL=https://llm.example.com/v1
LLM_API_KEY=sk-...
LLM_API_MODEL=your-model-id
```

They map to the `defaultBaseUrl` / `defaultApiKey` / `defaultModel` options of
`GeoAgentPanel` and `GeoAgentCore` (the demo reads them in `src/demo/env.ts` —
never baked into the published package). Precedence: panel-saved
`sessionStorage` values win over `apiKeys`, which win over these defaults; the
panel starts prefilled with them and any committed panel edit persists and
takes over.

### Language

Set the `locale` option to `'zh-CN'` to render every panel label, status badge,
button, and runtime message in Chinese; the default `'en'` keeps English. Brand
names and technical terms stay identical across locales. The examples homepage
provides a language dropdown that persists the choice in `localStorage`
(`geoagent.locale`), and every example page follows that choice — see
`src/demo/locale.ts`.

## Options

| Option                         | Type                                                           | Default               |
| ------------------------------ | -------------------------------------------------------------- | --------------------- |
| `collapsed`                    | `boolean`                                                      | `true`                |
| `position`                     | `'top-left' \| 'top-right' \| 'bottom-left' \| 'bottom-right'` | `'top-right'`         |
| `title`                        | `string`                                                       | `'GeoAgent'`          |
| `panelWidth`                   | `number`                                                       | `390`                 |
| `panelMinWidth`                | `number`                                                       | `320`                 |
| `panelMaxWidth`                | `number`                                                       | `720`                 |
| `fitPanelHeight`               | `boolean`                                                      | `false`               |
| `className`                    | `string`                                                       | `''`                  |
| `locale`                       | `'en' \| 'zh-CN'`                                              | `'en'`                |
| `defaultProvider`              | `GeoAgentProviderId`                                           | `'openai-responses'`  |
| `defaultModel`                 | `string \| Partial<Record<GeoAgentProviderId, string>>`        | provider default      |
| `storagePrefix`                | `string`  
| `persistConversation`          | `boolean`                                                      | `false`             |                                                     | `'web-geoagent'` |
| `persistAgentSession`          | `boolean`                                                      | `false`             |                                                     | `'web-geoagent'` |
| `apiKeys`                      | `Partial<Record<GeoAgentProviderId, string>>`                  | `undefined`           |
| `allowCodeExecutionDefault`    | `boolean`                                                      | `true`                |
| `allowDestructiveToolsDefault` | `boolean`                                                      | `true`                |
| `showPermissionToggles`        | `boolean`                                                      | `false`               |
| `basemaps`                     | `Record<string, string \| StyleSpecification>`                 | built-in basemaps     |
| `earthEngine`                  | `EarthEngineOptions`                                           |
| `routePlan`                     | `RoutePlanOptions`                                             | `undefined`           | `undefined`           |
| `mapEngine`                    | `GeoAgentMapEngine`                                            | maplibre-gl           |

### Running on Mapbox GL JS

Almost every tool stays on the Style Spec surface `maplibre-gl` and `mapbox-gl`
share. Four cannot, and naming the engine once is what keeps them honest:

- `add_marker` builds the engine's `Marker` and `Popup` (MapLibre's read
  `map._camera.transform` and throw on a mapbox-gl map),
- `set_projection` writes MapLibre `{ type: 'globe' }` and Mapbox `'globe'`,
- `get_map_state` reads `{ type }` or `{ name }`,
- `run_maplibre_script` hands user-authored code the engine's own namespace.

```javascript
import mapboxgl from 'mapbox-gl';

const agent = new GeoAgentControl({
  mapEngine: { kind: 'mapbox', namespace: mapboxgl },
});

map.addControl(agent);
```

`namespace` must be the real library namespace, not a subset: `run_maplibre_script`
passes the whole object to the script it runs. Omit `mapEngine` and the tools use
this package's own `maplibre-gl`, exactly as before.

One tool stays MapLibre-only either way: `set_sky` / `clear_sky` call
`map.setSky`, which mapbox-gl does not have (it draws sky through a style
layer). It reports that rather than failing silently.

### Running on Leaflet

The same tools also run on a plain [Leaflet](https://leafletjs.com/) map,
through `LeafletAgentTools` — a subclass of the shared `GeoAgentTools` base
that `createGeoAgentTools` picks from `mapEngine.kind`. Leaflet has no Style
Spec, so the subclass drives a compatibility engine (`leaflet-engine.ts`): a
shim that presents the MapLibre map API on top of a
real `L.Map` and materializes Style-Spec sources/layers as Leaflet layers
(GeoJSON/vector layers per Style-Spec layer, tile layers for raster sources,
per-layer panes for z-order and visibility, an expression evaluator for
`["get", ...]`/`["step", ...]`/`["match", ...]` filters and paint, and greedy
pixel-grid clustering for `cluster: true` sources).

```javascript
import L from 'leaflet';
import { GeoAgentControl, addGeoAgentToLeafletMap } from 'web-geoagent';
import 'web-geoagent/dist/web-geoagent.css';
import 'leaflet/dist/leaflet.css';

const map = L.map('map').setView([39.8283, -98.5795], 4);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map);

const agent = new GeoAgentControl({
  mapEngine: { kind: 'leaflet', namespace: L },
});

// Leaflet has no map.addControl slot for foreign controls, so mount it
// through the helper — it attaches to Leaflet's corner DOM and returns
// { remove() } for teardown.
addGeoAgentToLeafletMap(agent, map, { position: 'topleft' });
```

What works and what does not, by design:

- Camera (`set_center`, `fly_to`, `zoom_to_bounds`, `get_map_state`), all
  GeoJSON/raster/marker overlays, layer visibility/opacity, feature queries
  (`query_rendered_features` does pixel-accurate hit tests), basemap
  switching (named MapLibre styles resolve to raster tile URLs — vector
  styles cannot render in Leaflet), and `run_maplibre_script` (user code
  receives the real `L.Map` as `map` and the Leaflet namespace as `L`, and
  the tool description tells the model to write Leaflet code — scripts
  there are Leaflet scripts).
- Leaflet is 2D-only, and the agent knows it up front: the WebGL-only tools
  (`set_projection`, `add_terrain`/`clear_terrain`, `set_sky`/`remove_sky`,
  `add_3d_buildings`, `screenshot_map`) are removed from the tool list on
  this engine, and the system prompt states the 2D boundary. Calling them
  through `runCommand` directly still reports unsupported instead of
  failing silently.
- A Leaflet host never loads `maplibre-gl` at runtime: the package imports
  it lazily, only for the default MapLibre engine.
- Earth Engine tiles load as plain XYZ raster overlays.

### Running on OpenLayers

The same tools also run on a plain [OpenLayers](https://openlayers.org/) map,
through `OpenLayersAgentTools` — a subclass of the shared `GeoAgentTools`
base. The subclass drives a second compatibility engine
(`openlayers-engine.ts`): a
shim that presents the MapLibre map API on top of a real `ol/Map` and
materializes Style-Spec sources/layers as OpenLayers layers (one
`VectorLayer` per Style-Spec layer with a style function that evaluates
fill/line/circle/symbol paint and `["get", ...]`/`["step", ...]`/`["match", ...]`
filters, `TileLayer` + `XYZ` for raster sources, and greedy pixel-grid
clustering recomputed on `moveend` for `cluster: true` sources).

The library itself never imports `ol`, so the host assembles a small
namespace of ol classes once:

```javascript
import Map from 'ol/Map';
import View from 'ol/View';
import Feature from 'ol/Feature';
import Overlay from 'ol/Overlay';
import Point from 'ol/geom/Point';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import XYZ from 'ol/source/XYZ';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import { Style, Fill, Stroke, Circle as CircleStyle, Text } from 'ol/style';
import { fromLonLat, toLonLat, transformExtent } from 'ol/proj';
import { GeoAgentControl, addGeoAgentToOpenLayersMap } from 'web-geoagent';
import 'web-geoagent/dist/web-geoagent.css';
import 'ol/ol.css';

const map = new Map({
  target: 'map',
  layers: [
    new TileLayer({
      source: new XYZ({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' }),
    }),
  ],
  view: new View({ center: fromLonLat([-98.5795, 39.8283]), zoom: 4 }),
});

const agent = new GeoAgentControl({
  mapEngine: {
    kind: 'openlayers',
    namespace: {
      Feature, Point, Overlay, VectorLayer, TileLayer, VectorSource, XYZ,
      GeoJSON, Style, Fill, Stroke, CircleStyle, Text,
      fromLonLat, toLonLat, transformExtent,
    },
  },
});

// OpenLayers has no map.addControl slot for foreign controls, so mount it
// through the helper — it attaches to the map viewport and returns
// { remove() } for teardown.
addGeoAgentToOpenLayersMap(agent, map, { position: 'top-left' });
```

What works and what does not, by design:

- Camera (`set_center`, `fly_to`, `zoom_to_bounds`, `get_map_state`;
  bearing maps to the view rotation, pitch is always 0), all
  GeoJSON/raster/marker overlays (markers become `ol/Overlay` pins with
  click-to-open popups), layer visibility/opacity, feature queries
  (`query_rendered_features` does pixel-accurate hit tests, falling back to
  pure Web Mercator math before the first rendered frame), basemap
  switching (named MapLibre styles resolve to raster tile URLs), and
  `run_maplibre_script` (user code receives the real `ol/Map` as `map` and
  the namespace you supplied as `ol`, and the tool description tells the
  model to write OpenLayers code — scripts there are OpenLayers scripts).
- OpenLayers is 2D in this integration, and the agent knows it up front:
  the WebGL-only tools (`set_projection`, `add_terrain`/`clear_terrain`,
  `set_sky`/`remove_sky`, `add_3d_buildings`, `screenshot_map`) are removed
  from the tool list on this engine, and the system prompt states the 2D
  boundary. Calling them through `runCommand` directly — or asking for
  `fill-extrusion`/`heatmap` layers or vector tile sources — still reports
  unsupported instead of failing silently.
- An OpenLayers host never loads `maplibre-gl` at runtime: the package
  imports it lazily, only for the default MapLibre engine.
- Earth Engine tiles load as plain XYZ raster overlays.

### Running on the ArcGIS Maps SDK (including @arcgis/map-components)

The same tools also run on an [ArcGIS Maps SDK for JavaScript](https://developers.arcgis.com/javascript/)
`MapView` (flat 2D) **or** `SceneView` (3D globe) — including the
[`@arcgis/map-components`](https://developers.arcgis.com/javascript/latest/get-started/npm/#use-map-components)
web components `<arcgis-map>` / `<arcgis-scene>` — through `ArcGISTools`,
another subclass of the shared `GeoAgentTools` base. The subclass drives a
compatibility engine (`arcgis-engine.ts`): a shim that presents the MapLibre
map API on top of the real view and materializes Style-Spec sources/layers
as ArcGIS layers (raster XYZ as `WebTileLayer`, GeoJSON as client-side
`FeatureLayer`s whose graphics carry per-feature symbols evaluated with the
shared MapLibre-expression engine, and greedy pixel-grid clustering for
`cluster: true` sources). `change_basemap` with a known ArcGIS basemap name
(`satellite`, `topo`, `dark-gray`, …) swaps the map's own basemap. The
`mapEngine.viewKind` option declares which view the host passes: `"map"`
(the default, MapView) or `"scene"` (SceneView) — the shim adapts its camera
model per kind (on a scene, zoom goes through the view scale, bearing through
`camera.heading`, pitch through `camera.tilt`, and markers/feature queries
position through the view's exact `toScreen` projection), and the system
prompt describes the right geometry.

The library itself never imports `@arcgis/*`, so the host assembles a small
namespace of esri classes once:

```javascript
import WebTileLayer from '@arcgis/core/layers/WebTileLayer';
import FeatureLayer from '@arcgis/core/layers/FeatureLayer';
import Graphic from '@arcgis/core/Graphic';
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol';
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol';
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol';
import TextSymbol from '@arcgis/core/symbols/TextSymbol';
import PictureMarkerSymbol from '@arcgis/core/symbols/PictureMarkerSymbol';
import { GeoAgentControl, addGeoAgentToArcGISMap } from 'web-geoagent';
import 'web-geoagent/dist/web-geoagent.css';

const view = new MapView({
  container: 'viewDiv',
  map: new WebMap({ basemap: 'topo' }),
  center: [-98.5795, 39.8283],
  zoom: 4,
});

const agent = new GeoAgentControl({
  mapEngine: {
    kind: 'arcgis',
    // 'map' (MapView, default) or 'scene' (SceneView).
    viewKind: 'map',
    namespace: {
      WebTileLayer, FeatureLayer, Graphic,
      SimpleFillSymbol, SimpleLineSymbol, SimpleMarkerSymbol, TextSymbol,
      PictureMarkerSymbol,
    },
  },
});

// ArcGIS has no map.addControl slot for foreign controls, so mount it
// through the helper — it attaches to the view container and returns
// { remove() } for teardown.
addGeoAgentToArcGISMap(agent, view, { position: 'top-left' });
```

For `@arcgis/map-components`, wait for the element's view with
`waitForArcGISComponent` (the web components have no `when()` method — the
element inherits the native `EventTarget.prototype.when(type)`, which is
unrelated), then pass the element or its `.view`:

```javascript
import { waitForArcGISComponent } from 'web-geoagent';

const mapEl = document.querySelector('arcgis-map');
const view = await waitForArcGISComponent(mapEl);
addGeoAgentToArcGISMap(agent, mapEl, { position: 'top-left' });
```

What works and what does not, by design:

- Camera (`set_center`, `fly_to`, `zoom_to_bounds`, `get_map_state`), all
  GeoJSON/raster/marker overlays (markers become positioned DOM pins with
  click-to-open popups), layer visibility/opacity, feature queries
  (`query_rendered_features` does pixel-accurate hit tests), `fit_bounds` (as
  a best-effort extent fit — ArcGIS `goTo` has no padding/maxZoom contract),
  basemap switching, and `run_maplibre_script` (user code receives the real
  view as `map` and the namespace you supplied as `esri`).
- Per view kind: on a MapView, bearing maps to the view rotation, pitch is
  always 0, and `set_projection: "globe"` errors; on a SceneView, bearing
  follows `camera.heading`, pitch follows `camera.tilt`, `get_map_state`
  reports `projection: "globe"`, `set_projection: "globe"` is a no-op
  success, and terrain comes from the scene's ground elevation layers (the
  `raster-dem` tool format is not applicable). Both kinds must be Web
  Mercator or WGS84; other spatial references are rejected with an
  actionable error.
- One capability the other 2D shims lack works here: `screenshot_map` —
  the view composites itself client-side via `takeScreenshot()` (MapView and
  SceneView both).
- The 2D/3D boundary is declared up front: the WebGL-only MapLibre tools
  (`set_projection`, `add_terrain`/`clear_terrain`, `set_sky`/`remove_sky`,
  `add_3d_buildings`) are removed from the tool list and the system prompt
  states the engine's geometry; calling them through `runCommand` directly —
  or asking for `fill-extrusion`/`heatmap` layers or vector-tile sources —
  still reports unsupported instead of failing silently.
- An ArcGIS host never loads `maplibre-gl` at runtime: the package imports
  it lazily, only for the default MapLibre engine.
- Earth Engine tiles load as plain XYZ raster overlays.

### Earth Engine Options

```typescript
new GeoAgentControl({
  earthEngine: {
    oauthClientId: "YOUR_GOOGLE_OAUTH_CLIENT_ID",
    projectId: "your-earth-engine-project",
    includeCommunityCatalog: true,
  },
});
```

The Earth Engine integration uses browser OAuth through the official
`@google/earthengine` package. Service account private keys are intentionally
not supported in this browser-only package. Use a backend proxy if your
deployment needs service account access.

Host applications that already authenticate Earth Engine outside the browser
can provide a short-lived OAuth access token instead of launching browser
OAuth:

```typescript
new GeoAgentControl({
  earthEngine: {
    accessToken: "SHORT_LIVED_EARTH_ENGINE_ACCESS_TOKEN",
    tokenType: "Bearer",
    tokenExpiresIn: 3600,
    projectId: "your-earth-engine-project",
    includeCommunityCatalog: true,
  },
});
```

Access tokens are passed to the browser JavaScript runtime and should be
short-lived. Do not persist them in page source, notebooks, local storage, or
session storage. For untrusted users or production deployments, prefer a
backend proxy.

## Browser Credentials

This package runs model SDKs directly in the browser. API keys entered in the
panel are stored in `sessionStorage` under the configured `storagePrefix` and
are sent directly from the page to the selected model provider. Use this for
local development, trusted internal apps, or apps that intentionally expose a
browser-compatible credential path.

Host applications can prefill the panel with initial API keys:

```typescript
new GeoAgentControl({
  apiKeys: {
    "openai-compatible": "OPENAI_COMPATIBLE_KEY_VALUE",
    "anthropic-compatible": "ANTHROPIC_COMPATIBLE_KEY_VALUE",
  },
});
```

Saved `sessionStorage` values take precedence over `apiKeys`. Initial keys are
kept in browser memory and are not written to storage unless the user edits the
API key field.

The MapLibre JavaScript tool and layer removal tools are enabled by default.
Their checkboxes are hidden by default; pass `showPermissionToggles: true` at
initialization time to let users turn them on or off in the panel. Disable either
capability at startup with `allowCodeExecutionDefault: false` or
`allowDestructiveToolsDefault: false`.

## Prompt Examples

```text
Add a red marker for San Francisco and zoom to it.
```

```text
Change the basemap to dark, then get the current map state.
```

```text
Add the GeoJSON URL https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json as US counties.
```

```text
Search Google Earth Engine for SRTM elevation datasets, then add the SRTM image with a terrain palette.
```

```text
Load Sentinel-2 surface reflectance for Knoxville in June 2024 and calculate NDVI using B8 and B4.
```

```text
Hide the US counties layer, then show it again.
```

```text
What features are visible at the center of the current map?
```

```text
Locate Hubei University, then plan a driving route from Hubei University to the Wuhan University Information Campus.
```

```text
How do I get from Hubei University to the Wuhan University Information Campus by bus? Where is the transfer?
```

## API

- `GeoAgentControl` implements MapLibre `IControl`
- `GeoAgentControlReact` mounts and unmounts the control for React apps
- `useGeoAgentState` provides a small React state helper
- Types are exported for control options, state, providers, events, and React props

## Development

```bash
pnpm install
cp .env.example .env
pnpm dev
pnpm test
pnpm build
pnpm build:examples
```

This repository uses pnpm as its package manager (see the `packageManager`
field in `package.json`; CI and the Dockerfile install the pinned version).

The demo site (homepage + examples) is a Vite multi-page React app styled
with shadcn/ui and Tailwind CSS 4; its source lives in `src/demo/` and
`examples/`. The example pages: `basic`, `react`, `earth-engine`, `leaflet`,
`openlayers`, `arcgis-map` (`<arcgis-map>`, MapView 2D), and `arcgis-scene`
(`<arcgis-scene>`, SceneView 3D). The published library itself stays
framework-agnostic with its own stylesheet and is not affected by the demo
stack.

For the Earth Engine example, set `VITE_GEE_OAUTH_CLIENT_ID` in `.env`.
`VITE_GEE_PROJECT_ID` is optional; when it is omitted, users can enter their
own Earth Engine-enabled Google Cloud project ID in the GeoAgent panel.

### Request limits, snapshots, and tool outcomes

`geoJsonLimits` configures GeoJSON requests and validation. Defaults are
`{ timeoutMs: 30000, maxBytes: 10485760, maxFeatures: 100000, maxCoordinates: 1000000 }`.
The timeout includes body reads; the byte limit applies to the decoded response.
Feature and position limits apply to remote and inline GeoJSON. Invalid data is
rejected before modifying the map. Replacement creates the new source and layers
first; creation failure removes partial resources and preserves the original layer.
Earth Engine catalog requests use bounded reads too (30 seconds, 20 MiB per request);
cancellation does not trigger a fallback request.

`getConversation()` returns an independent array of frozen, readonly entries.
Updates replace entries; unchanged entries retain stable references. `getState()`
copies plain objects, arrays, and dates within `data`; opaque SDK/DOM instances
remain references and must not be mutated through snapshots.

Changing a React panel's `core` refreshes conversation, configuration, status, and
notes, clears its draft, and unsubscribes from the previous core. Tool logs distinguish
success, failure, cancellation, and unknown outcomes, with elapsed time and error
summaries capped at 300 characters. Missing result events never imply success.
