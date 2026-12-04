# GeoAgent

[简体中文](README.zh-CN.md) · [Examples](examples/README.md) · [MIT License](LICENSE)

GeoAgent adds a map assistant to an existing web map. A Strands TypeScript agent runs in the browser, streams replies from a configured model endpoint, and uses the host map's tools to inspect or update the live view. Use the CopilotKit React sidebar, the native floating control, or `GeoAgentCore` with your own UI.

![GeoAgent React sidebar showing a prompt, two map tool calls, and a marked location on the MapLibre map](docs/agent_react.png)

_The running MapLibre GL React example in Chinese. A simulated model response drove the real camera and marker tools using demonstration coordinates._

## Quick start

Use Node.js 22, as in CI, and the pnpm version pinned in [package.json](package.json).

```bash
git clone https://gitea.geoportal.cn/AI/webmap-agent.git
cd webmap-agent
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:5173](http://localhost:5173/) and choose an example. In the panel, select a provider, enter its API base URL and model ID, and commit the API key with Enter or by leaving the field. Once the panel shows **Ready**, try “Zoom to [114.36, 30.53] and add a marker.” The example input starts empty with “定位到武汉大学信息学部” as its placeholder.

## Interfaces

| Interface | Use it when |
| --- | --- |
| `GeoAgentPanel` | You want a React sidebar. CopilotKit renders the messages and composer, and shadcn/ui renders the settings. |
| `GeoAgentControl` | You want a collapsible, resizable floating control on the map. `GeoAgentControlReact` mounts that same control from React. |
| `GeoAgentCore` | You want to own the UI or subscribe directly to conversation and state changes. |

The React sidebar uses 13px text for its messages and input. User messages and their role labels are right-aligned. Each user or assistant message has its own Markdown copy button beside the role label. On pointer devices, it appears on hover or keyboard focus. The round Send button becomes Cancel while a request is running, and the slim transcript scrollbar appears when the pointer enters the panel.

<details>
<summary>Native MapLibre control</summary>

![GeoAgent native floating control alongside the MapLibre globe](docs/agent_maplibregl.png)

_The running basic example with the floating control expanded._

</details>

## Architecture

![GeoAgent architecture showing host UI, browser agent, map tools and engine, browser storage, the model endpoint, and the optional GIS proxy](docs/architecture.svg)

1. The UI sends a prompt to [GeoAgentCore](src/lib/core/GeoAgentCore.ts). The core owns model configuration, the active run, cancellation, and streamed conversation updates.
2. The [Strands agent factory](src/lib/core/agent/agent-factory.ts) sets up the model client and registers the [tools for the selected engine](src/lib/core/tools/tools-factory.ts). Requests go to the configured OpenAI-compatible or Anthropic-compatible endpoint.
3. [Map tools](src/lib/core/tools/tool-defs.ts) validate arguments and execute in the browser against the host map. Tool results return to the agent. Place search and routing can make additional requests through a configured GIS proxy.
4. The UI receives state and conversation events from the core. CopilotKit supplies React presentation components. GeoAgent needs no CopilotKit runtime service.

## Map capabilities

- **Move and style the map.** Set the camera, add markers or GeoJSON, manage basemaps and layers, query features, and capture screenshots where the engine supports them.
- **Search and route.** Locate places and draw driving or public transit routes with the configured GIS services.
- **Analyze and extend.** Use `buffer_layer` for GeoJSON buffer analysis, follow multi-step plans in the panel, or register domain-specific Strands tools with `customTools` and guide their use with `customSystemPrompt`.

Supported hosts include MapLibre GL JS, Mapbox GL JS, Leaflet, OpenLayers, and ArcGIS MapView or SceneView. MapLibre is the default. Pass the matching `mapEngine` for other hosts. Tool availability depends on the engine. See the [examples](examples/README.md) and [engine bindings](src/lib/core/map-binding.ts).

## Embed in an application

Run `pnpm build` and `pnpm pack` in this repository. In your app, use the generated tarball with the local alias `geoagent` used below. Replace the sample path with the tarball path printed by `pnpm pack`.

```bash
pnpm add "geoagent@file:../webmap-agent/GeoAgent-0.6.1.tgz" maplibre-gl@5
```

If pnpm reports a blocked `@scarf/scarf` postinstall, set `allowBuilds['@scarf/scarf']` to `false` in the host's `pnpm-workspace.yaml`, as in [this repository](pnpm-workspace.yaml). GeoAgent does not need that analytics script.

### React sidebar

With React and React DOM installed, render the panel alongside an initialized MapLibre map. Give the panel's parent a height.

```tsx
import { GeoAgentPanel } from "geoagent/react";
import "geoagent/style.css";

<GeoAgentPanel
  map={map}
  collapsed={false}
  showCollapseButton={false}
  locale="en"
  promptPlaceholder="Zoom to Wuhan University and add a marker"
/>;
```

The panel manages an internally created core. To use an existing core, pass `core={core}` and `map={map}`, and dispose of the core when the host is done with it. See the [complete React example](examples/react/main.tsx).

### Native control or headless core

```ts
import { GeoAgentControl } from "geoagent";
import "geoagent/style.css";

map.addControl(new GeoAgentControl({ collapsed: false }), "top-left");
```

For a custom UI, create `new GeoAgentCore(options)`, call `core.attach(map)`, subscribe with `core.onConversation(handler)` and `core.on('statechange', handler)`, and submit with `core.sendPrompt(text)`. See [the public entry point](src/index.ts) and [the core implementation](src/lib/core/GeoAgentCore.ts). Map SDKs are supplied by the host. A bundler may need to resolve the lazy MapLibre import even when the host uses another engine.

## Configuration and data

| Setting | Behavior |
| --- | --- |
| Model provider | `openai-compatible` is the default and uses Chat Completions, typically at a base URL ending in `/v1`. `anthropic-compatible` uses Messages, typically with the service origin as the base URL. Use an endpoint that accepts browser requests and supports streaming and tool calling. |
| Model and credentials | The model ID can be entered manually or selected from the endpoint's model list when available. Runtime configuration reads the active provider's saved settings from `sessionStorage` before host defaults such as `apiKeys`, `defaultApiKey`, `defaultBaseUrl`, and `defaultModel`. |
| Language and input | `locale` supports `en`, `zh-CN`, and `zh-TW`. `promptPlaceholder` sets the hint for an empty input. |
| Conversation and session | `persistConversation` saves visible messages to `localStorage`. `persistAgentSession` saves Strands session snapshots to `sessionStorage`. Both default to `false`. |
| GIS services | `placeSearch` configures place lookup and `routePlan` configures Tianditu or AMap routing. For local demos, set service keys in `.env` using [.env.example](.env.example). |
| Tool permissions | `allowCodeExecutionDefault` is `false`, while `allowDestructiveToolsDefault` is `true`. Set the latter to `false` to block destructive map tools. Enable `showPermissionToggles` to expose permission controls in the panel. |

The demo can prefill model settings from `LLM_API_URL`, `LLM_API_MODEL`, and `LLM_API_KEY`. These Vite variables are accessible to the browser. Keep shared or privileged credentials on a gateway you control. The local Vite GIS proxies read `TIANDITU_SERVER_KEY` and `AMAP_SERVER_KEY` on the server. Static deployments can supply `VITE_TIANDITU_SEARCH_URL` for place lookup. Route planning in a static host needs its own proxy and `routePlan` configuration.

## Development

```bash
pnpm lint
pnpm typecheck:examples
pnpm test
pnpm build
pnpm build:examples
```

The library build writes to `dist/`. The demo site builds to `dist-examples/` with the `/GeoAgent/` base configured in [vite.examples.config.ts](vite.examples.config.ts). For the full option definitions, see [GeoAgentControlOptions](src/lib/core/types.ts). For the tool-call lifecycle and prompt policy, see the [design notes](llm-intent-and-map-tools.zh-CN.md).
