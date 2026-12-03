/**
 * GeoJSON 包围盒与 geometry 类型分析：坐标遍历、bbox 计算与类型收集。
 * 从 geoagent-tools.ts 抽出；全部为纯函数。
 */
/** 地理包围盒（bbox），按 [west, south, east, north]（西、南、东、北）顺序存放。 */
export type BBox = [number, number, number, number];

/**
 * 用单个 [lon, lat] 坐标扩展包围盒；坐标非法或缺失时原样返回。
 *
 * @param bounds - 当前包围盒（可为 null 表示尚未初始化）
 * @param coordinate - 形如 [lon, lat] 的坐标（宽松校验）
 * @returns 扩展后的包围盒；首个有效坐标会初始化为点包围盒
 */
export function extendBounds(bounds: BBox | null, coordinate: unknown): BBox | null {
  if (!Array.isArray(coordinate) || coordinate.length < 2) {
    return bounds;
  }
  const lon = Number(coordinate[0]);
  const lat = Number(coordinate[1]);
  // 非有限数值（NaN 等）不参与扩展，避免污染包围盒。
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    return bounds;
  }
  if (!bounds) {
    // 第一个有效坐标：初始化为退化为一个点的包围盒。
    return [lon, lat, lon, lat];
  }
  bounds[0] = Math.min(bounds[0], lon);
  bounds[1] = Math.min(bounds[1], lat);
  bounds[2] = Math.max(bounds[2], lon);
  bounds[3] = Math.max(bounds[3], lat);
  return bounds;
}

/**
 * 递归遍历任意 GeoJSON geometry 的坐标结构，把每个点并入包围盒。
 *
 * @param bounds - 当前包围盒（可为 null）
 * @param geometry - 待遍历的 geometry（可为 null）
 * @returns 覆盖该 geometry 全部坐标的包围盒
 */
export function extendGeometryBounds(
  bounds: BBox | null,
  geometry: GeoJSON.Geometry | null | undefined,
): BBox | null {
  if (!geometry) {
    return bounds;
  }
  // GeometryCollection：对每个子 geometry 递归求并集。
  if (geometry.type === "GeometryCollection") {
    return geometry.geometries.reduce(
      (currentBounds, item) => extendGeometryBounds(currentBounds, item),
      bounds,
    );
  }
  const visit = (coordinates: unknown): void => {
    if (!Array.isArray(coordinates)) {
      return;
    }
    // 命中一个坐标点（两个 number 元素）：并入包围盒并停止下钻。
    if (
      coordinates.length >= 2 &&
      typeof coordinates[0] === "number" &&
      typeof coordinates[1] === "number"
    ) {
      bounds = extendBounds(bounds, coordinates);
      return;
    }
    // 否则是嵌套坐标数组（多边形环、Multi* 等），继续递归下钻。
    for (const item of coordinates) {
      visit(item);
    }
  };
  visit(geometry.coordinates);
  return bounds;
}

/**
 * 计算 GeoJSON 的 bbox：优先使用数据自带的 `bbox` 字段（校验其有限性），
 * 否则遍历全部坐标实时计算。支持 FeatureCollection / Feature / 裸 geometry。
 *
 * @param geojson - 待计算的 GeoJSON 数据
 * @returns [west, south, east, north] 包围盒；无有效坐标时返回 null
 */
export function geoJsonBounds(geojson: GeoJSON.GeoJSON | undefined): BBox | null {
  if (!geojson) {
    return null;
  }
  // 数据自带 bbox（可能是 3 维的 6 元素）：取前两维压缩成 2D 包围盒。
  if (Array.isArray(geojson.bbox) && geojson.bbox.length >= 4) {
    const dimension = geojson.bbox.length / 2;
    const bbox = [
      geojson.bbox[0],
      geojson.bbox[1],
      geojson.bbox[dimension],
      geojson.bbox[dimension + 1],
    ].map(Number);
    // 声明的 bbox 必须全部有限才可信，否则回退到实测计算。
    if (bbox.every(Number.isFinite)) {
      return bbox as BBox;
    }
  }
  if (geojson.type === "FeatureCollection") {
    return geojson.features.reduce(
      (currentBounds, feature) => extendGeometryBounds(currentBounds, feature.geometry),
      null as BBox | null,
    );
  }
  if (geojson.type === "Feature") {
    return extendGeometryBounds(null, geojson.geometry);
  }
  // 裸 geometry（非 Feature/FeatureCollection）直接遍历。
  return extendGeometryBounds(null, geojson);
}

/**
 * collectGeometryTypes 的递归辅助：把单个 geometry 的类型并入集合；
 * GeometryCollection 展开为各子 geometry 的类型。
 */
function collectGeometryTypes(
  types: Set<GeoJSON.GeoJsonGeometryTypes>,
  geometry: GeoJSON.Geometry | null | undefined,
): Set<GeoJSON.GeoJsonGeometryTypes> {
  if (!geometry) {
    return types;
  }
  if (geometry.type === "GeometryCollection") {
    for (const item of geometry.geometries) {
      collectGeometryTypes(types, item);
    }
    return types;
  }
  types.add(geometry.type);
  return types;
}

/**
 * 收集 GeoJSON 中出现的全部 geometry 类型（Point/LineString/Polygon 及
 * Multi 变体、GeometryCollection 展开后），用于决定要生成哪几类图层。
 *
 * @param geojson - 待分析的 GeoJSON 数据
 * @returns geometry 类型集合；数据为空时为空集
 */
export function geoJsonGeometryTypes(
  geojson: GeoJSON.GeoJSON | undefined,
): Set<GeoJSON.GeoJsonGeometryTypes> {
  const types = new Set<GeoJSON.GeoJsonGeometryTypes>();
  if (!geojson) {
    return types;
  }
  if (geojson.type === "FeatureCollection") {
    for (const feature of geojson.features) {
      collectGeometryTypes(types, feature.geometry);
    }
    return types;
  }
  if (geojson.type === "Feature") {
    return collectGeometryTypes(types, geojson.geometry);
  }
  return collectGeometryTypes(types, geojson);
}
