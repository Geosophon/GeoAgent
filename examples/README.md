# GeoAgent examples

[简体中文](README.zh-CN.md) · [Project README](../README.en.md)

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm dev`, then open [localhost:5173](http://localhost:5173/). Pick a language on the home page to apply it across the examples. Each example uses “定位到武汉大学信息学部” as its empty-input placeholder.

| Example | Local page | Source |
| --- | --- | --- |
| MapLibre GL, native | [Basic](http://localhost:5173/examples/basic/) | [Floating control and globe projection](basic/main.tsx) |
| MapLibre GL, React | [React](http://localhost:5173/examples/react/) | [CopilotKit sidebar and MapLibre controls](react/main.tsx) |
| Leaflet | [Leaflet](http://localhost:5173/examples/leaflet/) | [Leaflet engine and React panel](leaflet/main.tsx) |
| OpenLayers | [OpenLayers](http://localhost:5173/examples/openlayers/) | [OpenLayers engine and React panel](openlayers/main.tsx) |
| ArcGIS MapView | [ArcGIS map](http://localhost:5173/examples/arcgis-map/) | [Controlled core and sample vector layers](arcgis-map/main.tsx) |
| ArcGIS SceneView | [ArcGIS scene](http://localhost:5173/examples/arcgis-scene/) | [Controlled core, satellite basemap, and 3D buildings](arcgis-scene/main.tsx) |

The basic example uses `map.addControl()`. The others mount `GeoAgentPanel` beside the map. Leaflet and OpenLayers pass a matching `mapEngine` with the host's SDK namespace. The ArcGIS examples configure `viewKind: 'map'` or `'scene'` and await `waitForArcGISComponent(element)` before binding the component's view.

To run real conversations, enter a compatible model endpoint, model ID, and API key in the panel. Local demos can use the GIS proxies configured through [the environment template](../.env.example). See the [configuration guide](../README.en.md#configuration-and-data) for static deployments.

Run `pnpm build:examples` to write the demo site to `dist-examples/`. It uses the `/GeoAgent/` deployment base from [the Vite config](../vite.examples.config.ts).
