/**
 * 基础命令组：任务计划（create_plan / update_plan_step / clear_plan）、
 * 空间分析（buffer_layer）、地图状态与查询（list_layers / get_map_state /
 * query_source_features / query_rendered_features）。
 * 从 geoagent-tools.ts 抽出；宿主状态经 context 注入，命令体与原实现一致。
 */
import type { FilterSpecification } from "maplibre-gl";
import { numberArg, stringArg } from "../args";
import { searchPlaceChain, type PlaceSearchOptions } from "../../geocoding/place-search";
import type { GeoAgentPlan } from "../../types";
import type {
  GeoAgentMapSurface,
  GeoAgentSurfaceFeature,
  JsonObject,
  Overlay,
} from "../geoagent-tools";

/** 任务计划命令的宿主面：plan 经存取器属性访问，宿主保留状态所有权。 */
export interface PlanCommandsContext {
  /** 当前计划（getter/setter 属性，透传到宿主字段）。 */
  plan: GeoAgentPlan | null;
  /** 把最新计划快照推给宿主状态。 */
  publishPlan(): void;
  /** 当前计划的深拷贝快照（无计划时为 null）。 */
  planSnapshot(): JsonObject | null;
}

/** 空间分析命令的宿主面。 */
export interface SpatialAnalysisCommandsContext {
  /** overlay 注册表（共享引用，宿主持有所有权）。 */
  overlays: globalThis.Map<string, Overlay>;
  /** 名称 → 注册表 key 的归一化查找。 */
  overlayKey(name: string): string | undefined;
  /** 复用 add_geojson_data 的完整管线（校验、图层物化、记账、适配视野）。 */
  addGeoJsonOverlay(overlay: {
    name: string;
    data?: GeoJSON.GeoJSON;
    url?: string;
    style?: JsonObject;
    zoomTo?: boolean;
  }): Promise<void>;
}

/** 地图状态与查询命令的宿主面。 */
export interface MapStateCommandsContext {
  /** 地图 surface（命令面板）。 */
  map: GeoAgentMapSurface;
  /** overlay 注册表（共享引用）。 */
  overlays: globalThis.Map<string, Overlay>;
  /** 判断图层 id 是否为 agent 添加的 overlay。 */
  isOverlayLayerId(layerId: string): boolean;
  /** 把渲染要素摘要化为可序列化 JsonObject。 */
  serializableFeature(feature: GeoAgentSurfaceFeature): JsonObject;
}

/** 任务计划命令：多步任务的计划创建与步骤推进。纯状态操作，不触碰地图。 */
export function planCommands(
  ctx: PlanCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  /** 计划步骤数上限。 */
  const MAX_PLAN_STEPS = 12;
  return {
    create_plan: async (args) => {
      const rawSteps = Array.isArray(args.steps) ? args.steps : [];
      const titles = rawSteps
        .map((step) => (typeof step === "string" ? step.trim() : ""))
        .filter((title) => title.length > 0)
        .slice(0, MAX_PLAN_STEPS);
      if (titles.length === 0) {
        throw new Error("create_plan requires a non-empty steps array of short step titles.");
      }
      ctx.plan = {
        steps: titles.map((title, index) => ({
          id: index + 1,
          title: title.slice(0, 120),
          status: "pending" as const,
        })),
        updatedAt: Date.now(),
      };
      ctx.publishPlan();
      return ctx.planSnapshot();
    },
    update_plan_step: async (args) => {
      if (!ctx.plan) {
        throw new Error("No plan is active; call create_plan first.");
      }
      const index = typeof args.index === "number" ? Math.round(args.index) : NaN;
      const step = ctx.plan.steps.find((candidate) => candidate.id === index);
      if (!step) {
        const valid = ctx.plan.steps.map((candidate) => candidate.id).join(", ");
        throw new Error(`update_plan_step: unknown step index ${String(args.index)}; valid ids are ${valid}.`);
      }
      const status = typeof args.status === "string" ? args.status : "";
      if (status !== "pending" && status !== "in_progress" && status !== "done" && status !== "failed") {
        throw new Error("update_plan_step: status must be one of pending | in_progress | done | failed.");
      }
      step.status = status;
      const note = typeof args.note === "string" ? args.note.trim().slice(0, 200) : "";
      if (note) {
        step.note = note;
      } else {
        delete step.note;
      }
      ctx.plan.updatedAt = Date.now();
      ctx.publishPlan();
      return ctx.planSnapshot();
    },
    clear_plan: async () => {
      ctx.plan = null;
      ctx.publishPlan();
      return { cleared: true };
    },
  };
}

/** 空间分析命令：对用户添加的 GeoJSON 图层做缓冲区分析（引擎无关）。 */
export function spatialAnalysisCommands(
  ctx: SpatialAnalysisCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    buffer_layer: async (args) => {
      const name = stringArg(args, "name");
      const key = ctx.overlayKey(name);
      const overlay = key ? ctx.overlays.get(key) : undefined;
      if (!overlay || overlay.kind !== "geojson" || !overlay.data) {
        throw new Error(
          `User-added GeoJSON layer not found: ${name}. Call list_layers first and pick a geojson layer.`,
        );
      }
      const radiusKm = typeof args.radiusKm === "number" ? args.radiusKm : NaN;
      if (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 1000) {
        throw new Error("buffer_layer: radiusKm must be a positive number (max 1000).");
      }
      const resultName = stringArg(args, "resultName", `${overlay.name}-buffer`);
      // turf 惰性加载：仅在实际执行缓冲区分析时才拉取依赖，不进主包。
      const [{ default: turfBuffer }, { default: turfArea }] = await Promise.all([
        import("@turf/buffer"),
        import("@turf/area"),
      ]);
      const buffered = turfBuffer(overlay.data as never, radiusKm, {
        units: "kilometers",
      }) as { type: string; features?: unknown[] };
      const featureCount = buffered.type === "FeatureCollection" ? (buffered.features?.length ?? 0) : 1;
      if (featureCount === 0) {
        throw new Error(`Buffering layer ${overlay.name} produced no features.`);
      }
      const areaKm2 = turfArea(buffered as never) / 1e6;
      // 复用 add_geojson_data 的完整管线：校验、图层物化、记账、适配视野。
      await ctx.addGeoJsonOverlay({
        name: resultName,
        data: buffered as never,
        zoomTo: true,
      });
      return {
        success: true,
        name: resultName,
        radiusKm,
        featureCount,
        areaKm2: Number(areaKm2.toFixed(2)),
      };
    },
  };
}

/** 地图状态与查询命令：图层清单、全图状态、来源/渲染要素查询。 */
export function mapStateCommands(
  ctx: MapStateCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    list_layers: async () => {
      // style 中的图层逐个摘要：id/类型/source/可见性/是否 agent 添加。
      const styleLayers = (ctx.map.getStyle().layers ?? []).map((layer) => ({
        id: layer.id,
        type: layer.type,
        source: "source" in layer ? layer.source : null,
        visible: layer.layout?.visibility !== "none",
        user_added: ctx.isOverlayLayerId(layer.id),
      }));
      // marker 不在 style 里：单独从 overlay 注册表取，追加到列表尾部。
      const markerLayers = Array.from(ctx.overlays.values())
        .filter((overlay) => overlay.kind === "marker")
        .map((overlay) => ({
          id: overlay.name,
          type: "marker",
          source: null,
          // 反映 set_layer_visibility 的切换结果，而不是恒为 true。
          visible: overlay.marker?.getElement().style.display !== "none",
          user_added: true,
        }));
      return [...styleLayers, ...markerLayers];
    },
    get_map_state: async () => {
      const center = ctx.map.getCenter();
      const bounds = ctx.map.getBounds();
      // 两种拼写都要读：MapLibre 返回 `{ type }`，mapbox-gl 返回 `{ name }`。
      const projection = ctx.map.getProjection() as { type?: string; name?: string } | undefined;
      return {
        center: [center.lng, center.lat],
        zoom: ctx.map.getZoom(),
        bearing: ctx.map.getBearing(),
        pitch: ctx.map.getPitch(),
        projection: projection?.type ?? projection?.name ?? "mercator",
        bounds: {
          west: bounds.getWest(),
          south: bounds.getSouth(),
          east: bounds.getEast(),
          north: bounds.getNorth(),
        },
        user_layers: Array.from(ctx.overlays.keys()),
      };
    },
    query_source_features: async (args) => {
      const sourceId = stringArg(args, "source_id");
      if (!sourceId) {
        throw new Error("query_source_features requires source_id.");
      }
      const options: { sourceLayer?: string; filter?: FilterSpecification } = {};
      const sourceLayer = stringArg(args, "source_layer");
      // vector source 的要素按 source-layer 组织，指定后才能查到。
      if (sourceLayer) {
        options.sourceLayer = sourceLayer;
      }
      if (Array.isArray(args.filter)) {
        options.filter = args.filter as FilterSpecification;
      }
      // 归一化为标准 FeatureCollection 返回。
      return {
        type: "FeatureCollection",
        features: ctx.map.querySourceFeatures(sourceId, options).map((feature) => ({
          type: "Feature",
          geometry: feature.geometry ?? null,
          properties: feature.properties ?? {},
          id: feature.id,
        })),
      };
    },
    query_rendered_features: async (args) => {
      const canvas = ctx.map.getCanvas();
      // 未给 x/y 时退化为画布中心点。
      const point: [number, number] =
        args.x == null || args.y == null
          ? [canvas.clientWidth / 2, canvas.clientHeight / 2]
          : [Number(args.x), Number(args.y)];
      const layers: string[] = [];
      if (Array.isArray(args.layers)) {
        for (const requested of args.layers) {
          const layerName = String(requested);
          const overlay = ctx.overlays.get(layerName);
          if (overlay) {
            // overlay 名展开为其名下的全部 layer id。
            layers.push(...overlay.layerIds);
          } else if (ctx.map.getLayer(layerName)) {
            layers.push(layerName);
          } else {
            // 未知图层名不能退化成全图扫描 —— 模型明确指定了图层，
            // 否则会拿到不相关结果且没有任何报错。
            throw new Error(`Layer not found: ${layerName}`);
          }
        }
      }
      // 结果裁剪到 50 条并摘要化，避免超大响应撑爆上下文。
      return ctx.map
        .queryRenderedFeatures(point, layers.length ? { layers } : {})
        .slice(0, 50)
        .map((feature) => ctx.serializableFeature(feature));
    },
  };
}

/** 地名搜索命令的宿主面。 */
export interface PlaceSearchCommandsContext {
  /** 地图 surface（读视口包围盒作为搜索焦点）。 */
  map: GeoAgentMapSurface;
  /** 地名搜索配置（未配置时按 `{}` 处理）。 */
  placeSearch: PlaceSearchOptions | undefined;
}

/** 地名/地址搜索命令：search_place，走天地图 → ArcGIS → LLM 三级回退链。 */
export function placeSearchCommands(
  ctx: PlaceSearchCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    search_place: async (args) => {
      const query = stringArg(args, "query");
      const bounds = ctx.map.getBounds();
      return searchPlaceChain(
        query,
        ctx.placeSearch ?? {},
        {
          west: bounds.getWest(),
          south: bounds.getSouth(),
          east: bounds.getEast(),
          north: bounds.getNorth(),
        },
      );
    },
  };
}

/** 视角导航命令的宿主面。 */
export interface NavigationCommandsContext {
  /** 地图 surface。 */
  map: GeoAgentMapSurface;
  /** 相机动作执行体（await/超时/中止统一处理）。 */
  runCameraAction(action: () => unknown): Promise<void>;
  /** 中心点跳转（子类可覆写以适配引擎差异）。 */
  setCenterCamera(center: [number, number], zoom: number): unknown;
}

/** 视角导航命令：中心点、飞行、缩放、范围缩放。 */
export function navigationCommands(
  ctx: NavigationCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    set_center: async (args) => {
      // zoom 与 lat/lon 一样走有限数值校验，坏值会干净地报错，
      // 而不是把 NaN 交给相机。
      const zoom = args.zoom == null ? ctx.map.getZoom() : numberArg(args, "zoom");
      const center: [number, number] = [numberArg(args, "lon"), numberArg(args, "lat")];
      await ctx.runCameraAction(() => ctx.setCenterCamera(center, zoom));
      return "Centered map.";
    },
    fly_to: async (args) => {
      // zoom 缺省保持当前级别；numberArg 校验传入了的 zoom。
      const zoom = args.zoom == null ? ctx.map.getZoom() : numberArg(args, "zoom");
      await ctx.runCameraAction(() => ctx.map.flyTo({
        center: [numberArg(args, "lon"), numberArg(args, "lat")],
        zoom,
      }));
      return "Moved map.";
    },
    set_zoom: async (args) => {
      await ctx.runCameraAction(() => ctx.map.setZoom(numberArg(args, "zoom")));
      return "Zoom updated.";
    },
    zoom_to_bounds: async (args) => {
      // fitBounds 带 48px 内边距与 maxZoom 16，避免小范围时过度放大。
      await ctx.runCameraAction(() => ctx.map.fitBounds(
        [
          [numberArg(args, "west"), numberArg(args, "south")],
          [numberArg(args, "east"), numberArg(args, "north")],
        ],
        { padding: 48, maxZoom: 16 },
      ));
      return "Zoomed to bounds.";
    },
  };
}

/** 脚本执行命令的宿主面。 */
export interface ScriptCommandsContext {
  /** 代码执行权限开关（宿主实时读取）。 */
  allowCodeExecution(): boolean;
  /** 引擎展示名（报错文案用）。 */
  engineDisplayName(): string;
  /** 共享脚本执行器（引擎绑定由子类提供）。 */
  runEngineScript(args: JsonObject): Promise<unknown>;
}

/** 脚本执行命令：任意 MapLibre JavaScript 片段（受权限开关门控）。 */
export function scriptCommands(
  ctx: ScriptCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    run_maplibre_script: async (args) => {
      if (!ctx.allowCodeExecution()) {
        throw new Error(`${ctx.engineDisplayName()} JavaScript execution is disabled.`);
      }
      // 分发到共享脚本执行器；引擎绑定由子类提供。
      return ctx.runEngineScript(args);
    },
  };
}
