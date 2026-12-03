/**
 * 会话持久化的纯逻辑：localStorage 载荷的解析校验与序列化裁剪。
 * 定时器调度与选项开关留在 GeoAgentCore；本模块只做数据形状转换，
 * 便于独立测试。
 */
import type { GeoAgentConversationEntry } from '../types';
import { syncEntryIdCounter } from '../entry-support';

/** 持久化载荷的格式版本（当前固定为 1）。 */
const PERSISTENCE_VERSION = 1;

/** 合法会话角色的集合（与 GeoAgentConversationEntry 的 role 联合一致）。 */
const ROLES: ReadonlySet<string> = new Set(['system', 'user', 'assistant', 'tool', 'error']);

/** 恢复条目 id 形如 geoagent-entry-N；用它把计数器推进到最大编号之后。 */
const ENTRY_ID_PATTERN = /^geoagent-entry-(\d+)$/;

/**
 * 解析 localStorage 恢复的会话 JSON：逐条校验条目形状，跳过损坏数据，
 * 并把模块级条目计数器推进到已恢复的最大编号之后（保证新条目 id 不冲突）。
 *
 * @returns 合法条目列表；无条目或 JSON 损坏时返回 null（调用方保持空白会话）
 */
export function parsePersistedConversation(raw: string): GeoAgentConversationEntry[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // JSON 损坏时忽略持久化数据，从空白会话开始。
    return null;
  }
  const list = (parsed as { entries?: unknown })?.entries;
  if (!Array.isArray(list)) return null;
  const restored: GeoAgentConversationEntry[] = [];
  for (const item of list) {
    const record = item as Partial<GeoAgentConversationEntry> | null;
    const role = record?.role;
    if (
      !record ||
      typeof record.id !== 'string' ||
      typeof record.content !== 'string' ||
      (typeof role !== 'string' || !ROLES.has(role))
    ) {
      continue;
    }
    restored.push(
      record.markdown === true
        ? { id: record.id, role: role as GeoAgentConversationEntry['role'], content: record.content, markdown: true }
        : { id: record.id, role: role as GeoAgentConversationEntry['role'], content: record.content },
    );
  }
  if (!restored.length) return null;
  for (const entry of restored) {
    const match = ENTRY_ID_PATTERN.exec(entry.id);
    if (match) syncEntryIdCounter(Number(match[1]));
  }
  return restored;
}

/**
 * 序列化待写入的会话条目：裁掉容量上限之前的旧条目（保留最新的 limit 条）。
 */
export function serializeConversationEntries(
  entries: readonly GeoAgentConversationEntry[],
  limit: number,
): string {
  return JSON.stringify({ version: PERSISTENCE_VERSION, entries: entries.slice(-limit) });
}
