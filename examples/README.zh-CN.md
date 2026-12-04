# GeoAgent 示例

[English](README.md) · [项目 README](../README.zh-CN.md)

在仓库根目录执行 `pnpm install --frozen-lockfile` 和 `pnpm dev`，然后打开 [localhost:5173](http://localhost:5173/)。在首页选择语言后，各示例会沿用该设置。所有示例的输入框都以「定位到武汉大学信息学部」作为占位提示。

| 示例 | 本地页面 | 源码 |
| --- | --- | --- |
| MapLibre GL 原生控件 | [基础示例](http://localhost:5173/examples/basic/) | [浮动控件与地球投影](basic/main.tsx) |
| MapLibre GL React | [React 示例](http://localhost:5173/examples/react/) | [CopilotKit 侧栏与 MapLibre 控件](react/main.tsx) |
| Leaflet | [Leaflet 示例](http://localhost:5173/examples/leaflet/) | [Leaflet 引擎与 React 面板](leaflet/main.tsx) |
| OpenLayers | [OpenLayers 示例](http://localhost:5173/examples/openlayers/) | [OpenLayers 引擎与 React 面板](openlayers/main.tsx) |
| ArcGIS MapView | [ArcGIS 地图](http://localhost:5173/examples/arcgis-map/) | [受控核心与示例矢量图层](arcgis-map/main.tsx) |
| ArcGIS SceneView | [ArcGIS 场景](http://localhost:5173/examples/arcgis-scene/) | [受控核心、卫星底图与三维建筑](arcgis-scene/main.tsx) |

基础示例通过 `map.addControl()` 将控件挂到地图上，其余示例把 `GeoAgentPanel` 放在地图旁。Leaflet 和 OpenLayers 通过 `mapEngine` 传入对应的 SDK 命名空间。ArcGIS 两个示例分别配置 `viewKind: 'map'` 和 `'scene'`，并等待 `waitForArcGISComponent(element)` 返回后再绑定视图。

运行真实对话时，在面板里填写兼容模型端点、模型 ID 和 API Key。本地 GIS 代理可根据[环境变量模板](../.env.example)配置。静态部署方式见[配置说明](../README.zh-CN.md#配置与数据)。

运行 `pnpm build:examples` 可将示例站构建到 `dist-examples/`，默认部署路径为 `/GeoAgent/`，见 [Vite 配置](../vite.examples.config.ts)。
