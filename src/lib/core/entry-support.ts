/**
 * 会话条目的展示辅助：角色标题转换、引擎展示名与模块级唯一 entry id。
 */

/** 把角色名转成“首字母大写、其余小写”的展示标题（如 markdown 导出用）。 */
export function markdownHeading(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1).toLowerCase();
}

/** 日志消息用的地图引擎展示名，按 `mapEngine.kind` 索引。 */
export const ENGINE_LABELS: Record<string, string> = {
  maplibre: 'MapLibre',
  mapbox: 'Mapbox GL JS',
  leaflet: 'Leaflet',
  openlayers: 'OpenLayers',
  arcgis: 'ArcGIS Maps SDK',
};

/** 会话条目自增计数器，用于生成模块内唯一的 entry id。 */
let conversationEntryCount = 0;

/** 生成下一个会话条目 id（形如 geoagent-entry-N）。 */
export function generateEntryId(): string {
  conversationEntryCount += 1;
  return `geoagent-entry-${conversationEntryCount}`;
}

/** 恢复持久化会话后同步计数器，避免新条目 id 与恢复的条目冲突。 */
export function syncEntryIdCounter(seen: number): void {
  conversationEntryCount = Math.max(conversationEntryCount, seen);
}
