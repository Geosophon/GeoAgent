/**
 * source/layer/style 操作命令：来源与图层增删、排序、paint/layout/filter、
 * 可见性与透明度。从 geoagent-tools.ts 抽出；宿主状态经 context 注入，
 * 命令体与原实现一致。
 */
import type {
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
} from "maplibre-gl";
import { numberArg, objectArg, stringArg } from "../args";
import type { GeoAgentMapSurface, JsonObject, Overlay } from "../geoagent-tools";

/** source/layer/style 命令的宿主面。 */
export interface SourceLayerStyleCommandsContext {
  /** 地图 surface。 */
  map: GeoAgentMapSurface;
  /** overlay 注册表（共享引用）。 */
  overlays: globalThis.Map<string, Overlay>;
  /** 记录完整 source/layer 规格的 native overlay 管线。 */
  addNativeOverlay(overlay: {
    name: string;
    sourceSpecs?: Record<string, SourceSpecification>;
    layerSpecs?: Array<{ layer: LayerSpecification; beforeId?: string }>;
    terrain?: { source: string; exaggeration?: number };
    sky?: JsonObject;
  }): Promise<void>;
  /** 破坏性操作的宿主放行校验。 */
  requireDestructiveApproval(action: string): void;
  /** 列出依赖某 source 的全部图层 id。 */
  layersUsingSource(sourceId: string): string[];
  /** source id → overlay 名反查。 */
  overlayNameForSource(sourceId: string): string | null;
  /** 按名移除 overlay（含资源清理）。 */
  removeOverlay(name: string): boolean;
  /** 从记账中剪除某 source 的引用。 */
  pruneOverlaySource(sourceId: string): void;
  /** 从记账中剪除某图层的引用。 */
  pruneOverlayLayer(layerId: string): void;
  /** 要求图层存在，否则抛错。 */
  requireLayer(layerId: string): void;
  /** 同步记录图层新的插入位置。 */
  updateOverlayLayerBeforeId(layerId: string, beforeId: string | undefined): void;
  /** 同步修改记账中的 layer 规格。 */
  updateOverlayLayerSpec(layerId: string, update: (layer: LayerSpecification) => void): void;
  /** 同步修改记账中的 source 规格。 */
  updateOverlaySourceSpec(sourceId: string, update: (source: SourceSpecification) => void): void;
  /** 解析 GeoJSON source id（图层名自动补 `-source` 后缀）。 */
  resolveGeoJsonSourceId(sourceId: string): string;
  /** 解析入参 GeoJSON（URL 拉取或直接解析 + 校验）。 */
  resolveGeoJsonData(value: unknown): Promise<GeoJSON.GeoJSON>;
  /** 命令活动性校验（命令进行中被取消时抛错）。 */
  assertCommandActive(): void;
  /** 要求 FeatureCollection 且含指定 geometry 类型。 */
  validateFeatureCollection(
    data: unknown,
    geometryTypes: GeoJSON.Geometry["type"][],
    label: string,
  ): asserts data is GeoJSON.FeatureCollection;
  /** source id → overlay 记录反查。 */
  overlayForSource(sourceId: string): Overlay | undefined;
}

/** source/layer/style 操作命令：来源与图层增删、排序、paint/layout/filter、可见性与透明度。 */
export function sourceLayerStyleCommands(
  ctx: SourceLayerStyleCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    add_map_source: async (args) => {
      const sourceId = stringArg(args, "source_id");
      if (!sourceId) {
        throw new Error("add_map_source requires source_id.");
      }
      // 以 sourceId 作为 overlay 名登记，使 remove/clear 能按名追踪。
      await ctx.addNativeOverlay({
        name: sourceId,
        sourceSpecs: {
          [sourceId]: objectArg(args, "source") as SourceSpecification,
        },
      });
      return `Added MapLibre source ${sourceId}.`;
    },
    remove_map_source: async (args) => {
      // 破坏性操作：先校验宿主是否放行。
      ctx.requireDestructiveApproval("Source removal");
      const sourceId = stringArg(args, "source_id");
      if (!sourceId) {
        throw new Error("remove_map_source requires source_id.");
      }
      // 有活动图层依赖该 source 时拒绝删除，避免渲染残缺。
      const dependentLayers = ctx.layersUsingSource(sourceId);
      if (dependentLayers.length > 0) {
        throw new Error(
          `Cannot remove source ${sourceId}; active layers depend on it: ${dependentLayers.join(", ")}`,
        );
      }
      const overlayName = ctx.overlayNameForSource(sourceId);
      if (overlayName && ctx.overlays.get(overlayName)?.terrain?.source === sourceId) {
        // source 被 terrain overlay 引用：整体移除该 overlay（含 terrain 清理）。
        ctx.removeOverlay(overlayName);
      } else {
        if (!ctx.map.getSource(sourceId)) {
          throw new Error(`Source not found: ${sourceId}`);
        }
        ctx.map.removeSource(sourceId);
        // 同步清理 overlay 记账中对该 source 的引用。
        ctx.pruneOverlaySource(sourceId);
      }
      return `Removed MapLibre source ${sourceId}.`;
    },
    add_map_layer: async (args) => {
      const layer = objectArg(args, "layer") as LayerSpecification;
      if (!layer.id) {
        throw new Error("add_map_layer requires layer.id.");
      }
      const beforeId = stringArg(args, "before_id") || undefined;
      // 在这里提前校验 beforeId，让代理在每个引擎上都拿到可操作的错误
      // （原生 MapLibre 只会记录 error 事件并静默跳过）。
      if (beforeId && !ctx.map.getLayer(beforeId)) {
        throw new Error(`Cannot add layer ${layer.id}; before_id not found: ${beforeId}`);
      }
      await ctx.addNativeOverlay({
        name: layer.id,
        layerSpecs: [{ layer, beforeId }],
      });
      return `Added MapLibre layer ${layer.id}.`;
    },
    remove_map_layer: async (args) => {
      ctx.requireDestructiveApproval("Layer removal");
      const layerId = stringArg(args, "layer_id");
      if (!layerId) {
        throw new Error("remove_map_layer requires layer_id.");
      }
      if (!ctx.map.getLayer(layerId)) {
        throw new Error(`Layer not found: ${layerId}`);
      }
      ctx.map.removeLayer(layerId);
      // 从 overlay 记账中剪除该图层的引用；全部引用耗尽的 native overlay 一并注销。
      ctx.pruneOverlayLayer(layerId);
      return `Removed MapLibre layer ${layerId}.`;
    },
    move_layer: async (args) => {
      const layerId = stringArg(args, "layer_id");
      const beforeId = stringArg(args, "before_id") || undefined;
      // 目标图层与参照图层都必须存在。
      ctx.requireLayer(layerId);
      if (beforeId) {
        ctx.requireLayer(beforeId);
      }
      ctx.map.moveLayer(layerId, beforeId);
      // 同步记录新的插入位置，保证样式切换重放后次序一致。
      ctx.updateOverlayLayerBeforeId(layerId, beforeId);
      return `Moved layer ${layerId}.`;
    },
    set_paint_property: async (args) => {
      const layerId = stringArg(args, "layer_id");
      const property = stringArg(args, "property");
      ctx.requireLayer(layerId);
      if (!property) {
        throw new Error("set_paint_property requires property.");
      }
      ctx.map.setPaintProperty(layerId, property, args.value);
      // 把修改同步进 overlay 记账的 layer 规格，供样式切换后重放。
      ctx.updateOverlayLayerSpec(layerId, (layer) => {
        layer.paint = {
          ...(layer.paint ?? {}),
          [property]: args.value,
        } as LayerSpecification["paint"];
      });
      return `Updated paint property ${property} on ${layerId}.`;
    },
    set_layout_property: async (args) => {
      const layerId = stringArg(args, "layer_id");
      const property = stringArg(args, "property");
      ctx.requireLayer(layerId);
      if (!property) {
        throw new Error("set_layout_property requires property.");
      }
      ctx.map.setLayoutProperty(layerId, property, args.value);
      ctx.updateOverlayLayerSpec(layerId, (layer) => {
        layer.layout = {
          ...(layer.layout ?? {}),
          [property]: args.value,
        } as LayerSpecification["layout"];
      });
      return `Updated layout property ${property} on ${layerId}.`;
    },
    set_layer_filter: async (args) => {
      const layerId = stringArg(args, "layer_id");
      ctx.requireLayer(layerId);
      // 必须显式带 filter 键（null 表示清除），避免漏传被误当成"无操作"。
      if (!("filter" in args)) {
        throw new Error("set_layer_filter requires filter (use null to clear).");
      }
      const filter = args.filter === null ? null : (args.filter as FilterSpecification);
      ctx.map.setFilter(layerId, filter);
      ctx.updateOverlayLayerSpec(layerId, (layer) => {
        const mutableLayer = layer as LayerSpecification & {
          filter?: FilterSpecification;
        };
        if (filter == null) {
          delete mutableLayer.filter;
        } else {
          mutableLayer.filter = filter;
        }
      });
      return `Updated filter on ${layerId}.`;
    },
    update_geojson_source: async (args) => {
      const requestedSourceId = stringArg(args, "source_id");
      // 允许传图层名：自动解析为其约定的 `{name}-source`。
      const sourceId = ctx.resolveGeoJsonSourceId(requestedSourceId);
      const source = ctx.map.getSource(sourceId) as {
        setData?: (data: GeoJSON.GeoJSON) => void;
      };
      // 只有 geojson source 才有 setData；其它类型/不存在的 source 报错。
      if (!source?.setData) {
        throw new Error(`GeoJSON source not found or not updateable: ${requestedSourceId}`);
      }
      const data = await ctx.resolveGeoJsonData(args.data);
      ctx.assertCommandActive();
      const sourceSpec = ctx.overlayForSource(sourceId)?.sourceSpecs?.[sourceId];
      if (sourceSpec?.type === "geojson" && sourceSpec.cluster) {
        ctx.validateFeatureCollection(data, ["Point"], "Cluster source");
      }
      source.setData(data);
      // 同步更新记账中的 source 规格与原始数据，保证重放一致性。
      ctx.updateOverlaySourceSpec(sourceId, (sourceSpec) => {
        if (sourceSpec.type === "geojson") {
          (sourceSpec as { data?: unknown }).data = data;
        }
      });
      const overlay = ctx.overlayForSource(sourceId);
      if (overlay?.kind === "geojson") {
        overlay.data = data;
      }
      return `Updated GeoJSON source ${sourceId}.`;
    },
    set_layer_visibility: async (args) => {
      const name = stringArg(args, "name");
      const overlay = ctx.overlays.get(name);
      const visibility = args.visible ? "visible" : "none";
      if (overlay) {
        // marker 没有 style layer，改为切换 marker 元素的 display，
        // 避免工具声称成功而 marker 仍停留在屏幕上。
        if (overlay.kind === "marker" && overlay.marker) {
          overlay.marker.getElement().style.display = args.visible ? "" : "none";
          return `Layer ${name} visibility updated.`;
        }
        // 逐个切换该 overlay 名下所有图层的可见性。
        for (const layerId of overlay.layerIds) {
          if (ctx.map.getLayer(layerId)) {
            ctx.map.setLayoutProperty(layerId, "visibility", visibility);
          }
        }
        return `Layer ${name} visibility updated.`;
      }
      // 不在注册表里：退而按 layer id 直查 style。
      if (ctx.map.getLayer(name)) {
        ctx.map.setLayoutProperty(name, "visibility", visibility);
        return `Layer ${name} visibility updated.`;
      }
      throw new Error(`Layer not found: ${name}`);
    },
    set_layer_opacity: async (args) => {
      const name = stringArg(args, "name");
      const opacity = Math.max(0, Math.min(1, numberArg(args, "opacity")));
      const overlay = ctx.overlays.get(name);
      // 命中 overlay 时作用于其全部图层，否则把 name 当作 layer id 直查。
      const layerIds = overlay ? overlay.layerIds : [name];
      let changed = false;
      for (const layerId of layerIds) {
        // 真实地图返回 StyleLayer、shim 返回注册表 spec：这里只读类型字段。
        const layer = ctx.map.getLayer(layerId) as { type?: string } | undefined;
        if (!layer) {
          continue;
        }
        // 透明度属性随图层类型不同，逐一映射；不支持的类型跳过。
        const prop =
          layer.type === "raster"
            ? "raster-opacity"
            : layer.type === "fill"
              ? "fill-opacity"
              : layer.type === "line"
                ? "line-opacity"
                : layer.type === "circle"
                  ? "circle-opacity"
                  : null;
        if (prop) {
          ctx.map.setPaintProperty(layerId, prop, opacity);
          changed = true;
        }
      }
      // 一个图层都没改到：要么图层不存在，要么类型不支持透明度。
      if (!changed) {
        throw new Error(`Layer not found or opacity unsupported: ${name}`);
      }
      return `Layer ${name} opacity updated.`;
    },
  };
}
