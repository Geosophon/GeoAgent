/**
 * 底图与 overlay 命令：底图添加/切换、marker、GeoJSON/矢量/瓦片/影像/
 * 聚合/分级渲染图层、移除与清空。从 geoagent-tools.ts 抽出；宿主状态经
 * context 注入，命令体与原实现一致。
 */
import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { clampUnit, objectArg, slug, stringArg } from "../args";
import { RASTER_BASEMAPS } from "../basemaps";
import type { GeoAgentMapSurface, JsonObject, Overlay } from "../geoagent-tools";

/** 底图与 overlay 命令的宿主面。 */
export interface BasemapOverlayCommandsContext {
  /** 地图 surface。 */
  map: GeoAgentMapSurface;
  /** overlay 注册表（共享引用）。 */
  overlays: globalThis.Map<string, Overlay>;
  /** 生效底图清单（内置清单与宿主 options.basemaps 合并后的结果）。 */
  basemaps: Record<string, string | StyleSpecification>;
  /** 瓦片/底图 overlay 统一管线。 */
  addTileOverlay(spec: {
    name: string;
    url: string;
    kind: "raster" | "basemap";
    attribution?: string;
    opacity?: number;
    beneathUserLayers?: boolean;
  }): Promise<void>;
  /** 深拷贝规格对象（JSON 往返）。 */
  cloneSpec<T>(value: T): T;
  /** 等待地图触发一次指定事件。 */
  waitForMapEvent(eventName: string, trigger?: () => void): Promise<boolean>;
  /** setStyle 后按记账重放用户 overlay，返回失败摘要。 */
  restoreOverlaysAfterStyleChange(
    liveLayers: ReadonlyMap<string, LayerSpecification>,
  ): Promise<string[]>;
  /** 添加 marker overlay，返回 marker 名。 */
  addMarkerOverlay(args: JsonObject): string;
  /** 通用 GeoJSON 渲染管线。 */
  addGeoJsonOverlay(overlay: {
    name: string;
    data?: GeoJSON.GeoJSON;
    url?: string;
    style?: JsonObject;
    zoomTo?: boolean;
  }): Promise<void>;
  /** 记录完整 source/layer 规格的 native overlay 管线。 */
  addNativeOverlay(overlay: {
    name: string;
    sourceSpecs?: Record<string, SourceSpecification>;
    layerSpecs?: Array<{ layer: LayerSpecification; beforeId?: string }>;
    terrain?: { source: string; exaggeration?: number };
    sky?: JsonObject;
  }): Promise<void>;
  /** 校验并规整图像四角坐标。 */
  cornerCoordinates(
    value: unknown,
  ): [[number, number], [number, number], [number, number], [number, number]];
  /** 点聚合（cluster）图层组构建。 */
  addClusterLayer(args: JsonObject): Promise<void>;
  /** 分级设色（choropleth）图层组构建。 */
  addChoroplethLayer(args: JsonObject): Promise<void>;
  /** 破坏性操作的宿主放行校验。 */
  requireDestructiveApproval(action: string): void;
  /** 按名移除 overlay（含资源清理）。 */
  removeOverlay(name: string): boolean;
  /** 清空全部用户 overlay。 */
  clearOverlays(): void;
}

/** 底图与 overlay 命令：底图添加/切换、marker、GeoJSON/矢量/瓦片/影像/聚合/分级渲染图层、移除与清空。 */
export function basemapOverlayCommands(
  ctx: BasemapOverlayCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    add_basemap: async (args) => {
      // provider 键统一小写后查内置表；也允许直接给自定义 XYZ url。
      const providerKey = stringArg(args, "provider").trim().toLowerCase();
      const provider = providerKey ? RASTER_BASEMAPS[providerKey] : undefined;
      const url = stringArg(args, "url") || provider?.url;
      if (!url) {
        throw new Error(
          "add_basemap requires provider or url. Known providers: google_satellite, google_hybrid, esri_world_imagery.",
        );
      }
      // 名称优先级：显式 name > provider 显示名 > provider key > 通用默认名。
      const name = stringArg(args, "name") || provider?.name || providerKey || "Raster Basemap";
      await ctx.addTileOverlay({
        kind: "basemap",
        beneathUserLayers: true,
        name,
        url,
        attribution: stringArg(args, "attribution") || provider?.attribution,
        // opacity 夹取到 [0,1]，非数值（NaN 路径）回退为 1。
        opacity: args.opacity == null ? undefined : clampUnit(args.opacity, 1),
      });
      return `Added basemap ${name}.`;
    },
    change_basemap: async (args) => {
      // 先按小写 key 查内置底图清单，查不到则把整个字符串当 style URL 用。
      const rawStyle = stringArg(args, "style", "liberty").trim();
      let style = ctx.basemaps[rawStyle.toLowerCase()] ?? rawStyle;
      // style 值仍是字符串且命中清单（如 "osm" 别名指向 StyleSpecification）时二次解析。
      if (typeof style === "string" && ctx.basemaps[style]) {
        style = ctx.basemaps[style];
      }
      const overlayLayerIds = new Set(Array.from(ctx.overlays.values()).flatMap((overlay) => overlay.layerIds));
      const liveLayers = new Map(
        (ctx.map.getStyle()?.layers ?? [])
          .filter((layer) => overlayLayerIds.has(layer.id))
          .map((layer) => [layer.id, ctx.cloneSpec(layer)]),
      );
      // 等待新 style 加载完成；超时视为失败，避免在残缺 style 上继续操作。
      const styleLoaded = await ctx.waitForMapEvent("style.load", () => ctx.map.setStyle(style));
      if (!styleLoaded) {
        throw new Error(`Basemap change to ${rawStyle} timed out waiting for style.load.`);
      }
      // setStyle 会清空旧 style 的全部图层，需要按记账重放用户 overlay。
      const failures = await ctx.restoreOverlaysAfterStyleChange(liveLayers);
      if (failures.length) {
        throw new Error(`Basemap changed to ${rawStyle}, but some overlays could not be restored: ${failures.join("; ")}.`);
      }
      return `Basemap changed to ${rawStyle}.`;
    },
    add_marker: async (args) => {
      const name = ctx.addMarkerOverlay(args);
      return `Added marker ${name}.`;
    },
    add_geojson_data: async (args) => {
      await ctx.addGeoJsonOverlay({
        name: stringArg(args, "name", "geojson"),
        data: args.data as GeoJSON.GeoJSON,
        style: objectArg(args, "style"),
        zoomTo: true,
      });
      return `Added GeoJSON layer ${stringArg(args, "name", "geojson")}.`;
    },
    add_vector_data: async (args) => {
      await ctx.addGeoJsonOverlay({
        name: stringArg(args, "name", "vector-data"),
        url: stringArg(args, "url"),
        style: objectArg(args, "style"),
        zoomTo: true,
      });
      return `Added GeoJSON URL layer ${stringArg(args, "name", "vector-data")}.`;
    },
    add_xyz_tile_layer: async (args) => {
      await ctx.addTileOverlay({
        kind: "raster",
        name: stringArg(args, "name", "xyz-tiles"),
        url: stringArg(args, "url"),
        attribution: stringArg(args, "attribution"),
      });
      return `Added XYZ tile layer ${stringArg(args, "name", "xyz-tiles")}.`;
    },
    add_image_layer: async (args) => {
      const id = slug(stringArg(args, "id", "image-overlay"));
      const url = stringArg(args, "url");
      // 四角坐标逐个校验合法性（数量、格式、有限性）。
      const coordinates = ctx.cornerCoordinates(args.coordinates);
      // opacity 夹取到 [0,1]；非数值（NaN 路径）回退为 1。
      const opacity = clampUnit(args.opacity ?? 1, 1);
      const sourceId = `${id}-source`;
      await ctx.addNativeOverlay({
        name: id,
        sourceSpecs: {
          [sourceId]: {
            type: "image",
            url,
            coordinates,
          } as SourceSpecification,
        },
        layerSpecs: [
          {
            layer: {
              id,
              type: "raster",
              source: sourceId,
              paint: { "raster-opacity": opacity },
            } as LayerSpecification,
          },
        ],
      });
      return `Added image layer ${id}.`;
    },
    add_cluster_layer: async (args) => {
      await ctx.addClusterLayer(args);
      return `Added cluster layer ${stringArg(args, "name")}.`;
    },
    add_choropleth_layer: async (args) => {
      await ctx.addChoroplethLayer(args);
      return `Added choropleth layer ${stringArg(args, "name")}.`;
    },
    remove_layer: async (args) => {
      ctx.requireDestructiveApproval("Layer removal");
      const name = stringArg(args, "name");
      // removeOverlay 按 slug 比对查找；找不到说明不是用户添加的图层。
      if (!ctx.removeOverlay(name)) {
        throw new Error(`User-added layer not found: ${name}`);
      }
      return `Removed layer ${name}.`;
    },
    clear_layers: async () => {
      ctx.requireDestructiveApproval("Clearing layers");
      ctx.clearOverlays();
      return "Cleared user-added layers.";
    },
  };
}
