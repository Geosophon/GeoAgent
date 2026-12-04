# GeoAgent

[English](README.en.md) · [示例索引](examples/README.zh-CN.md) · [MIT 许可证](LICENSE)

GeoAgent 为已有 Web 地图添加对话助手。Strands TypeScript 智能体在浏览器内运行，从配置的模型端点接收流式回复，并调用宿主地图的工具查询或更新当前视图。UI 可以使用 CopilotKit React 侧栏、原生浮动控件，也可以基于 `GeoAgentCore` 自行接入。

![GeoAgent React 侧栏显示用户请求、地图工具调用和助手回复，右侧地图显示标记](docs/agent_react.png)

_MapLibre GL React 示例实拍。模拟模型回复驱动真实的地图镜头和标记工具，坐标仅用于演示。_

## 快速开始

使用与 CI 一致的 Node.js 22，以及 [package.json](package.json) 中锁定的 pnpm 版本。

```bash
git clone https://gitea.geoportal.cn/AI/webmap-agent.git
cd webmap-agent
pnpm install --frozen-lockfile
pnpm dev
```

打开 [localhost:5173](http://localhost:5173/) 并选择示例。在面板中选择模型提供商，填写 API 地址和模型 ID，再按 Enter 或离开输入框提交 API Key。面板显示「就绪」后，可以试试「缩放到经度 114.36、纬度 30.53，并添加标记」。示例输入框初始为空，显示占位提示「定位到武汉大学信息学部」。

## 界面

| 入口 | 适用场景 |
| --- | --- |
| `GeoAgentPanel` | 在 React 中嵌入侧栏。CopilotKit 提供消息和输入组件，shadcn/ui 提供设置区。 |
| `GeoAgentControl` | 在地图上挂载可折叠、可调整尺寸的原生浮动控件。React 宿主也可以通过 `GeoAgentControlReact` 挂载同一控件。 |
| `GeoAgentCore` | 自行实现界面，直接订阅对话和状态变化。 |

React 侧栏的消息和输入文字采用 13px 字号，用户消息及角色标签靠右。用户与助手的角色标签旁都有逐条复制 Markdown 按钮，鼠标悬停或键盘聚焦时显示。输入框中的圆形发送按钮在运行期间切换为取消。鼠标移入面板时，聊天记录区显示细圆角滚动条。

<details>
<summary>MapLibre 原生浮动控件</summary>

![MapLibre 地球视图上的 GeoAgent 原生浮动控件](docs/agent_maplibregl.png)

_基础示例实拍，原生控件处于展开状态。_

</details>

## 架构

![GeoAgent 架构图，包含宿主界面、浏览器智能体、地图工具与引擎、浏览器存储、模型端点和可选 GIS 代理](docs/architecture.zh-CN.svg)

1. 交互界面将提示词交给 [GeoAgentCore](src/lib/core/GeoAgentCore.ts)，由核心管理模型配置、运行状态、取消和流式对话更新。
2. [Strands 智能体工厂](src/lib/core/agent/agent-factory.ts) 创建模型客户端，并注册[当前地图引擎支持的工具](src/lib/core/tools/tools-factory.ts)。模型请求发送到配置的 OpenAI 兼容或 Anthropic 兼容端点。
3. [地图工具](src/lib/core/tools/tool-defs.ts) 校验参数，在浏览器内操作宿主地图，并将结果返回给智能体。地名搜索和路径规划可通过已配置的 GIS 代理请求外部服务。
4. 核心向界面发送状态和会话事件。CopilotKit 负责 React 界面呈现，接入时无需部署 CopilotKit 后端。

## 地图能力

- **地图操作。** 调整镜头、添加标记和 GeoJSON、管理底图和图层、查询要素，并在支持的引擎中截取地图图像。
- **地名搜索与路径规划。** 接入 GIS 服务后，可查找地名并绘制驾驶或公交路线。
- **空间分析与扩展。** 可用 `buffer_layer` 做 GeoJSON 缓冲区分析，在面板中查看多步任务的进度，也可以用 `customTools` 注册业务专用 Strands 工具，再用 `customSystemPrompt` 说明其调用方式。

支持 MapLibre GL JS、Mapbox GL JS、Leaflet、OpenLayers 和 ArcGIS MapView、SceneView。默认引擎是 MapLibre，其余宿主需传入对应的 `mapEngine`。工具可用性随引擎变化，见[示例索引](examples/README.zh-CN.md)与[引擎绑定](src/lib/core/map-binding.ts)。

## 接入应用

在本仓库执行 `pnpm build` 和 `pnpm pack`，然后在应用里安装生成的压缩包。下面使用本地别名 `geoagent`，请将路径替换为 `pnpm pack` 输出的文件路径。

```bash
pnpm add "geoagent@file:../webmap-agent/GeoAgent-0.6.1.tgz" maplibre-gl@5
```

若 pnpm 提示 `@scarf/scarf` 的安装脚本被阻止，参照[本仓库配置](pnpm-workspace.yaml)，在宿主的 `pnpm-workspace.yaml` 中把 `allowBuilds` 下的 `'@scarf/scarf'` 设为 `false`。GeoAgent 运行无需此统计脚本。

### React 侧栏

应用安装 React 和 React DOM 后，将面板与已初始化的 MapLibre 实例绑定，并给面板容器设置高度。

```tsx
import { GeoAgentPanel } from "geoagent/react";
import "geoagent/style.css";

<GeoAgentPanel
  map={map}
  collapsed={false}
  showCollapseButton={false}
  locale="zh-CN"
  promptPlaceholder="定位到武汉大学信息学部"
/>;
```

面板管理自己创建的核心。宿主可以传入 `core={core}` 和 `map={map}` 来复用已有核心，并在使用结束后自行释放。见[完整 React 示例](examples/react/main.tsx)。

### 原生控件与无头接入

```ts
import { GeoAgentControl } from "geoagent";
import "geoagent/style.css";

map.addControl(new GeoAgentControl({ collapsed: false }), "top-left");
```

使用自定义界面时，可创建 `new GeoAgentCore(options)`，通过 `core.attach(map)` 绑定地图，用 `core.onConversation(handler)` 和 `core.on('statechange', handler)` 订阅变化，并通过 `core.sendPrompt(text)` 发送消息。见[公开入口](src/index.ts)与[核心实现](src/lib/core/GeoAgentCore.ts)。地图 SDK 由宿主提供。使用其他引擎时，部分打包器仍需要解析延迟导入的 MapLibre 模块。

## 配置与数据

| 配置 | 说明 |
| --- | --- |
| 模型提供商 | 默认 `openai-compatible` 使用 Chat Completions，API 地址通常以 `/v1` 结尾。`anthropic-compatible` 使用 Messages，API 地址通常为服务域名。端点须允许浏览器请求，并支持流式响应和工具调用。 |
| 模型与凭据 | 可手动填写模型 ID，也可从支持的端点加载模型列表。已保存的提供商配置从 `sessionStorage` 读取，优先于宿主传入的 `apiKeys`、`defaultApiKey`、`defaultBaseUrl` 和 `defaultModel` 等默认配置。 |
| 界面语言 | `locale` 支持 `en`、`zh-CN`、`zh-TW`。`promptPlaceholder` 设置空输入框的提示文字。 |
| 对话与会话 | `persistConversation` 将可见记录写入 `localStorage`，`persistAgentSession` 将 Strands 会话快照写入 `sessionStorage`。两项默认都关闭。 |
| GIS 服务 | `placeSearch` 配置地名查找，`routePlan` 配置天地图或高德路径规划。本地示例可参考 [.env.example](.env.example) 配置服务端密钥。 |
| 工具权限 | `allowCodeExecutionDefault` 默认为 `false`，`allowDestructiveToolsDefault` 默认为 `true`。可将后者设为 `false` 来禁用破坏性工具，或通过 `showPermissionToggles` 在面板中显示权限开关。 |

演示站可通过 `LLM_API_URL`、`LLM_API_MODEL` 和 `LLM_API_KEY` 预填模型配置，这些 Vite 变量可被浏览器读取。共享或高权限的模型凭据应由自有网关保管。本地 Vite GIS 代理在服务端读取 `TIANDITU_SERVER_KEY` 和 `AMAP_SERVER_KEY`。静态部署可设置 `VITE_TIANDITU_SEARCH_URL` 来接入地名查询。静态宿主的路径规划需要接入自己的代理并配置 `routePlan`。

## 开发与构建

```bash
pnpm lint
pnpm typecheck:examples
pnpm test
pnpm build
pnpm build:examples
```

库产物在 `dist/`。示例站产物在 `dist-examples/`，默认部署路径为 `/GeoAgent/`，见 [vite.examples.config.ts](vite.examples.config.ts)。完整选项见 [GeoAgentControlOptions](src/lib/core/types.ts)，工具调用流程与提示词规则见[设计说明](docs/llm-intent-and-map-tools.zh-CN.md)。
