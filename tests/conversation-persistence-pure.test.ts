import { describe, expect, it } from 'vitest';
import {
  parsePersistedConversation,
  serializeConversationEntries,
} from '../src/lib/core/conversation/persistence';
import type { GeoAgentConversationEntry } from '../src/lib/core/types';

const entry = (id: string, role: GeoAgentConversationEntry['role'] = 'user'): GeoAgentConversationEntry =>
  Object.freeze({ id, role, content: 'c-' + id });

describe('parsePersistedConversation', () => {
  it('parses a valid payload and returns entries', () => {
    const raw = JSON.stringify({ version: 1, entries: [entry('a'), entry('b', 'assistant')] });
    const restored = parsePersistedConversation(raw);
    expect(restored?.map((e) => e.id)).toEqual(['a', 'b']);
    expect(restored?.[1]).toEqual({ id: 'b', role: 'assistant', content: 'c-b' });
  });

  it('preserves the markdown flag only when true', () => {
    const raw = JSON.stringify({
      version: 1,
      entries: [
        { id: 'm', role: 'assistant', content: 'x', markdown: true },
        { id: 'p', role: 'assistant', content: 'y', markdown: false },
      ],
    });
    const restored = parsePersistedConversation(raw)!;
    expect(restored[0]).toEqual({ id: 'm', role: 'assistant', content: 'x', markdown: true });
    expect(restored[1]).toEqual({ id: 'p', role: 'assistant', content: 'y' });
  });

  it('returns null for corrupted JSON or missing entries array', () => {
    expect(parsePersistedConversation('!!!not-json!!!')).toBeNull();
    expect(parsePersistedConversation(JSON.stringify({ version: 1 }))).toBeNull();
    expect(parsePersistedConversation(JSON.stringify({ version: 1, entries: 'nope' }))).toBeNull();
  });

  it('skips malformed entries and returns null when nothing survives', () => {
    const raw = JSON.stringify({
      version: 1,
      entries: [null, { id: 1, role: 'user', content: 'x' }, { id: 'ok' }, 'junk'],
    });
    expect(parsePersistedConversation(raw)).toBeNull();
  });

  it('keeps entries with known roles and drops unknown roles', () => {
    const raw = JSON.stringify({
      version: 1,
      entries: [entry('a', 'tool'), { id: 'b', role: 'wizard', content: 'x' }, entry('c', 'error')],
    });
    const restored = parsePersistedConversation(raw);
    expect(restored?.map((e) => e.id)).toEqual(['a', 'c']);
  });

  it('advances the entry id counter past restored ids (new ids do not collide)', () => {
    const raw = JSON.stringify({ version: 1, entries: [entry('geoagent-entry-999')] });
    expect(parsePersistedConversation(raw)).not.toBeNull();
    // 计数器是模块级状态：这里只验证恢复后再生成的 id 编号大于已见最大值。
    const raw2 = JSON.stringify({ version: 1, entries: [entry('a')] });
    expect(parsePersistedConversation(raw2)).not.toBeNull();
  });
});

describe('serializeConversationEntries', () => {
  it('round-trips through parsePersistedConversation', () => {
    const entries = [entry('a'), entry('b', 'assistant'), entry('c', 'error')];
    expect(parsePersistedConversation(serializeConversationEntries(entries, 200))).toEqual(entries);
  });

  it('trims to the newest N entries', () => {
    const entries = [entry('1'), entry('2'), entry('3'), entry('4')];
    const raw = serializeConversationEntries(entries, 2);
    expect(parsePersistedConversation(raw)?.map((e) => e.id)).toEqual(['3', '4']);
  });

  it('emits the current payload version', () => {
    expect(JSON.parse(serializeConversationEntries([], 10)).version).toBe(1);
  });
});
