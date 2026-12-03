/**
 * 路径规划命令：plan_drive（驾车）/ plan_transit（公交），走天地图
 * 路径规划服务。起终点支持地名（经 search_place 链解析）或 "lat,lon" /
 * "lon,lat" 坐标串；路线以 GeoJSON overlay 绘制（可 remove_layer 移除），
 * 并把距离/耗时/分段步骤作为结构化结果返回给模型。
 * 从 geoagent-tools.ts 抽出；宿主状态经 context 注入，命令体与原实现一致。
 */
import { numberArg, stringArg } from "../args";
import type { PlaceSearchOptions } from "../../geocoding/place-search";
import {
  buildRoutePlanResult,
  parseCoordinateText,
  planDriveRoute,
  planTransitRoutes,
  resolvePlaceRef,
  type RoutePlanOptions,
  type RoutePoint,
  type RouteStation,
  type TransitLineParsed,
} from "../../routing/route-plan";
import { planAmapDriveRoute, planAmapTransitRoutes } from "../../routing/amap-route-plan";
import type { GeoAgentMapSurface, JsonObject } from "../geoagent-tools";

/** 路径规划命令的宿主面。 */
export interface RoutingCommandsContext {
  /** 地图 surface（读视口包围盒作为地名解析焦点）。 */
  map: GeoAgentMapSurface;
  /** 地名搜索配置（search_place 链）。 */
  placeSearch: PlaceSearchOptions | undefined;
  /** 路径规划配置（provider/密钥/端点）。 */
  routePlan: RoutePlanOptions | undefined;
  /** 公交路线专用渲染（折线 + 站点徽标图层组）。 */
  addTransitRouteOverlay(name: string, data: GeoJSON.GeoJSON): Promise<void>;
  /** 通用 GeoJSON 渲染管线（校验、图层物化、记账、适配视野）。 */
  addGeoJsonOverlay(overlay: {
    name: string;
    data?: GeoJSON.GeoJSON;
    url?: string;
    style?: JsonObject;
    zoomTo?: boolean;
  }): Promise<void>;
}

/** 路径规划命令：plan_drive（驾车）/ plan_transit（公交）。 */
export function routingCommands(
  ctx: RoutingCommandsContext,
): Record<string, (args: JsonObject) => Promise<unknown>> {
  return {
    plan_drive: async (args) => runRoutePlanCommand(ctx, "drive", args),
    plan_transit: async (args) => runRoutePlanCommand(ctx, "transit", args),
  };
}

/** 解析一个起终点引用：坐标串优先，地名走 search_place 链。 */
async function resolveRoutePlace(ctx: RoutingCommandsContext, text: string): Promise<RoutePoint> {
  const coordinate = parseCoordinateText(text);
  if (coordinate) {
    return { name: text, ...coordinate };
  }
  const bounds = ctx.map.getBounds();
  return resolvePlaceRef(
    { query: text },
    ctx.placeSearch,
    {
      west: bounds.getWest(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      north: bounds.getNorth(),
    },
  );
}

/** plan_drive / plan_transit 共用执行体：解析 → 请求 → 绘制 → 汇总。 */
async function runRoutePlanCommand(
  ctx: RoutingCommandsContext,
  mode: "drive" | "transit",
  args: JsonObject,
): Promise<unknown> {
  const originText = stringArg(args, "origin");
  const destinationText = stringArg(args, "destination");
  if (!originText || !destinationText) {
    throw new Error("plan_drive/plan_transit requires non-empty origin and destination.");
  }
  const [origin, destination] = await Promise.all([
    resolveRoutePlace(ctx, originText),
    resolveRoutePlace(ctx, destinationText),
  ]);
  const options = ctx.routePlan ?? {};
  // 提供方判定：显式 provider 优先；否则配置了天地图用天地图，
  // 只配了高德时自动切高德（两者共存时默认仍走天地图）。
  const provider = options.provider ??
    ((options.tiandituKey || options.tiandituDriveUrl || options.tiandituTransitUrl)
      ? "tianditu"
      : ((options.amapKey || options.amapDriveUrl || options.amapTransitUrl) ? "amap" : "tianditu"));
  const routeLabel = origin.name ?? originText;
  let result;
  let transitLines: TransitLineParsed[] | null = null;
  if (mode === "drive") {
    const style = args.style == null ? 0 : numberArg(args, "style");
    // 提供方二选一：高德（GCJ-02 转换在模块内处理）或天地图（WGS-84 直出）。
    const parsed = provider === "amap"
      ? await planAmapDriveRoute(origin, destination, options, style)
      : await planDriveRoute(origin, destination, options, style);
    result = buildRoutePlanResult("drive", origin, destination, {
      ...parsed,
      segments: parsed.steps.map((step) => ({ coords: [], text: step.text })),
    });
  } else {
    // 公交：两条提供方共用同一套候选方案解析/绘制体。
    if (provider === "amap") {
      transitLines = await planAmapTransitRoutes(origin, destination, options);
    } else {
      const linetype = args.linetype == null ? 1 : numberArg(args, "linetype");
      transitLines = await planTransitRoutes(origin, destination, options, linetype);
    }
    if (!transitLines || transitLines.length === 0) {
      throw new Error("Transit service returned no route for this origin/destination.");
    }
    const best = transitLines[0];
    // 按行车顺序收集站点锚点：起点 → 各段上下车站 → 终点，相邻去重；
    // 缺坐标的站（如步行接驳）跳过，徽标必须锚定经纬度。
    const stations: RouteStation[] = [];
    const pushStation = (station: RouteStation | null): void => {
      if (!station) return;
      const last = stations[stations.length - 1];
      if (last && last.coord[0] === station.coord[0] && last.coord[1] === station.coord[1]) return;
      stations.push(station);
    };
    pushStation({ coord: [origin.lon, origin.lat], ...(origin.name ? { name: origin.name } : {}) });
    for (const segment of best.segments) {
      if (segment.stationStartCoord) {
        pushStation({
          coord: segment.stationStartCoord,
          ...(segment.stationStart ? { name: segment.stationStart } : {}),
        });
      }
      if (segment.stationEndCoord) {
        pushStation({
          coord: segment.stationEndCoord,
          ...(segment.stationEnd ? { name: segment.stationEnd } : {}),
        });
      }
    }
    pushStation({
      coord: [destination.lon, destination.lat],
      ...(destination.name ? { name: destination.name } : {}),
    });
    result = buildRoutePlanResult("transit", origin, destination, {
      distanceM: best.distanceM,
      durationSec: best.durationSec,
      steps: best.segments.map((s) => ({ text: s.text, distanceM: s.distanceM, durationSec: s.durationSec })),
      segments: best.segments.map((s) => ({ coords: s.coords, text: s.text, segType: s.type })),
      stations,
      alternatives: transitLines.slice(1, 4).map(
        (line, i) =>
          "方案" + (i + 2) + "：" + Math.round(line.durationSec / 60) + "分钟 / " +
          (Math.round((line.distanceM / 1000) * 10) / 10) + "km",
      ),
    });
  }
  const layerName = (mode === "drive" ? "驾车路线：" : "公交路线：") + routeLabel + " → " + (destination.name ?? destinationText);
  if (mode === "transit") {
    // 公交线路专用渲染：单条折线 + "圆点 + 圈码"站点徽标，不建默认的
    // 站点 circle/symbol 图层（保持原始点符号与文字标签隐藏）。
    await ctx.addTransitRouteOverlay(layerName, result.geojson);
  } else {
    await ctx.addGeoJsonOverlay({
      name: layerName,
      data: result.geojson,
      zoomTo: true,
    });
  }
  return {
    mode,
    // 提供方回显：让模型在回答里能说清这条路线来自天地图还是高德。
    provider,
    distanceKm: result.distanceKm,
    duration: result.durationText,
    origin: result.origin.name ?? originText,
    destination: result.destination.name ?? destinationText,
    layerAdded: layerName,
    steps: result.steps.map((step) => ({
      text: step.text,
      ...(step.distanceM !== undefined ? { distanceM: step.distanceM } : {}),
      ...(step.durationSec !== undefined ? { durationSec: step.durationSec } : {}),
    })),
    ...(result.alternatives?.length ? { alternatives: result.alternatives } : {}),
  };
}
