/**
 * GeoJSON 图层样式与图层定义：宽松样式参数解析（fill/line/circle 三套
 * paint）、按 geometry 类型生成图层定义，以及公交路线专用图层定义。
 * 从 geoagent-tools.ts 抽出。
 */
import type { JsonObject } from "./geoagent-tools";
import { clampUnit, finiteOr, stringArg } from "./args";
import { geoJsonGeometryTypes } from "./bounds";

/** 一个 GeoJSON 图层的规格定义：由 geojsonLayerDefs 按 geometry 类型生成，逐个物化为 style layer。 */
export interface GeoJsonLayerDefinition {
  /** 完整的 layer id（含后缀，如 `xxx-fill`）。 */
  id: string;
  /** 相对基础 id 的后缀（`-fill` / `-line` / `-point`），用于改名时的去重判断。 */
  suffix: string;
  /** Style-Spec 图层类型：面用 fill、线用 line、点用 circle、站点徽标编号用 symbol。 */
  type: "fill" | "line" | "circle" | "symbol";
  /** MapLibre filter 表达式，按 geometry-type 过滤。 */
  filter: unknown[];
  /** 该图层的 paint 属性集合。 */
  paint: JsonObject;
  /** symbol 图层的 layout 属性（text-field 等）；其他图层省略。 */
  layout?: JsonObject;
}

/**
 * 把用户传入的宽松样式参数（支持驼峰与 Style-Spec 两种键名）解析为
 * fill / line / circle 三套 Style-Spec paint 属性，供 GeoJSON 图层使用。
 *
 * @param style - 用户样式对象（可混用 `fill-color` / `fillColor` 等键名）
 * @returns 三类图层各自的 paint 属性对象
 */
export function geojsonLayerPaint(style: JsonObject): {
  fill: JsonObject;
  line: JsonObject;
  circle: JsonObject;
} {
  // 基础色：优先 `color`，其次 `line-color`，都没有时用默认蓝。
  const color = stringArg(style, "color") || stringArg(style, "line-color") || "#1c7ed6";
  const fillColor = stringArg(style, "fill-color", stringArg(style, "fillColor", color));
  const lineColor = stringArg(style, "line-color", stringArg(style, "lineColor", color));
  const circleColor = stringArg(style, "circle-color", stringArg(style, "circleColor", color));
  // 透明度兼容三种键名：`opacity` / `fill-opacity`，默认 0.35。
  const opacity = style.opacity ?? style["fill-opacity"] ?? 0.35;
  return {
    fill: {
      "fill-color": fillColor,
      "fill-outline-color": lineColor,
      "fill-opacity": clampUnit(opacity, 0.35),
    },
    line: {
      "line-color": lineColor,
      "line-width": finiteOr(style["line-width"] ?? style.lineWidth, 2),
    },
    circle: {
      "circle-color": circleColor,
      "circle-radius": finiteOr(style["circle-radius"] ?? style.radius, 6),
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
    },
  };
}

/**
 * 依据 GeoJSON 中实际出现的 geometry 类型生成所需的图层定义列表：
 * 有面生成 fill 图层、有线生成 line 图层、有点生成 circle 图层，各自带
 * geometry-type 过滤；类型未知（如仅提供 URL）时三类全部生成兜底。
 *
 * @param baseId - 图层 id 基础名（会拼接 `-fill` 等后缀）
 * @param paint - geojsonLayerPaint 产出的三套 paint 属性
 * @param geojson - 待渲染的 GeoJSON 数据（用于类型判断）
 * @returns 按面 → 线 → 点顺序排列的图层定义
 */
export function geojsonLayerDefs(
  baseId: string,
  paint: ReturnType<typeof geojsonLayerPaint>,
  geojson: GeoJSON.GeoJSON | undefined,
): GeoJsonLayerDefinition[] {
  const geometryTypes = geoJsonGeometryTypes(geojson);
  const hasKnownTypes = geometryTypes.size > 0;
  // 类型未知时（hasKnownTypes 为 false）三类全建，避免 URL 数据落地后缺图层。
  const hasPolygons =
    !hasKnownTypes || geometryTypes.has("Polygon") || geometryTypes.has("MultiPolygon");
  const hasLines =
    !hasKnownTypes || geometryTypes.has("LineString") || geometryTypes.has("MultiLineString");
  const hasPoints = !hasKnownTypes || geometryTypes.has("Point") || geometryTypes.has("MultiPoint");
  const layerDefs: GeoJsonLayerDefinition[] = [];
  if (hasPolygons) {
    layerDefs.push({
      id: `${baseId}-fill`,
      suffix: "-fill",
      type: "fill",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: paint.fill,
    });
  }
  if (hasLines) {
    layerDefs.push({
      id: `${baseId}-line`,
      suffix: "-line",
      type: "line",
      filter: ["==", ["geometry-type"], "LineString"],
      paint: paint.line,
    });
  }
  if (hasPoints) {
    layerDefs.push({
      id: `${baseId}-point`,
      suffix: "-point",
      type: "circle",
      filter: ["==", ["geometry-type"], "Point"],
      paint: paint.circle,
    });
  }
  return layerDefs;
}

/** 公交线路折线的统一红色。 */
export const TRANSIT_LINE_COLOR = "#ff0000";
/** 站点徽标的统一深蓝填充色（所有徽标共用，不按类别区分色系）。 */
export const TRANSIT_BADGE_COLOR = "#1c4f9c";

/**
 * 公交路线专用图层定义：单条折线 + "圆点 + 圈码"站点徽标，共三层。
 *
 * - line：线路走向折线（kind=route），置于底图之上（由 overlay 插入顺序保证）。
 * - station-circle：站点徽标圆点（kind=station）——半径 3.25px、深蓝填充、
 *   1.5px 白描边；circle/symbol 都是屏幕像素恒定尺寸，缩放时大小不变，
 *   位置始终锚定站点经纬度。
 * - station-label：徽标内站序圈码（①②③…，数据层已写进 seq 属性），
 *   7px 白色，偏移 [0,0] 严格居中于圆心；allow-overlap 保证相邻徽标编号
 *   不被避让算法挪位。
 *
 * 不生成默认的站点 point/symbol 文字标签图层——站点信息只由徽标表达。
 */
export function transitRouteLayerDefs(baseId: string): GeoJsonLayerDefinition[] {
  return [
    {
      id: `${baseId}-line`,
      suffix: "-line",
      type: "line",
      filter: ["==", ["get", "kind"], "route"],
      paint: {
        "line-color": "#ffffff",
        "line-width": 7,
        "line-opacity": 0.9,
      },
    },
    {
      // 乘车段实线红（route-seg & segType!=walk）：公交/地铁行走段。
      id: `${baseId}-line-ride`,
      suffix: "-line-ride",
      type: "line",
      filter: ["all", ["==", ["get", "kind"], "route-seg"], ["!=", ["get", "segType"], "walk"]],
      paint: {
        "line-color": TRANSIT_LINE_COLOR,
        "line-width": 3.5,
        "line-opacity": 0.95,
      },
    },
    {
      // 步行段虚线灰蓝（route-seg & segType=walk）：接驳段一眼可辨。
      id: `${baseId}-line-walk`,
      suffix: "-line-walk",
      type: "line",
      filter: ["all", ["==", ["get", "kind"], "route-seg"], ["==", ["get", "segType"], "walk"]],
      paint: {
        "line-color": "#64748b",
        "line-width": 3,
        "line-opacity": 0.95,
        "line-dasharray": [2, 2.5],
      },
    },
    {
      id: `${baseId}-station-circle`,
      suffix: "-station-circle",
      type: "circle",
      filter: ["==", ["get", "kind"], "station"],
      paint: {
        "circle-radius": 6,
        "circle-color": TRANSIT_BADGE_COLOR,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
      },
    },
    {
      id: `${baseId}-station-label`,
      suffix: "-station-label",
      type: "symbol",
      filter: ["==", ["get", "kind"], "station"],
      layout: {
        "symbol-placement": "point",
        "text-field": ["get", "seq"],
        "text-size": 9,
        "text-anchor": "center",
        "text-offset": [0, 0],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: {
        "text-color": "#ffffff",
      },
    },
  ];
}
