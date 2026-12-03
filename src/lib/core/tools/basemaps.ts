/**
 * 内置底图清单：change_basemap 的 style id → 样式 URL/内联样式映射，以及
 * add_basemap 支持的 raster 底图提供商。从 geoagent-tools.ts 抽出。
 */
import type { StyleSpecification } from "maplibre-gl";

/**
 * 默认底图清单：change_basemap 工具可用的 style id → 样式 URL 或内联
 * StyleSpecification 映射。值为 string 时视作 MapLibre style URL（`"osm"`
 * 除外，它是 MapLibre 内置的 osm 样式别名）；宿主可通过 options.basemaps
 * 覆盖或追加。
 */
export const DEFAULT_BASEMAPS: Record<string, string | StyleSpecification> = {
  liberty: "https://tiles.openfreemap.org/styles/liberty",
  positron: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  voyager: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
  demotiles: "https://demotiles.maplibre.org/style.json",
  openstreetmap: "osm",
  osm: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: [
          "https://a.tile.openstreetmap.org/{z}/{x}/{y}.png",
          "https://b.tile.openstreetmap.org/{z}/{x}/{y}.png",
          "https://c.tile.openstreetmap.org/{z}/{x}/{y}.png",
        ],
        tileSize: 256,
        attribution: "OpenStreetMap contributors",
      },
    },
    layers: [{ id: "osm", type: "raster", source: "osm" }],
  },
};

/**
 * add_basemap 工具支持的内置 raster 底图提供商：key → 显示名 / XYZ 瓦片
 * URL 模板 / attribution。这些底图以叠加层方式添加在用户图层之下，不替换
 * 当前 style。
 */
export const RASTER_BASEMAPS: Record<string, { name: string; url: string; attribution: string }> = {
  google_satellite: {
    name: "Google Satellite",
    url: "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
    attribution: "Google",
  },
  google_hybrid: {
    name: "Google Hybrid",
    url: "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
    attribution: "Google",
  },
  esri_world_imagery: {
    name: "Esri World Imagery",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
  },
};
