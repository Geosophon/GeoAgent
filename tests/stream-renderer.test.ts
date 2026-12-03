import { describe, expect, it } from 'vitest';
import { ConversationStreamRenderer, type StreamRendererCallbacks } from '../src/lib/core/conversation/stream-renderer';
import type { AgentStreamEvent } from '@strands-agents/sdk';
import type { GeoAgentConversationEntry } from '../src/lib/core/types';

/** 测试用回调：内存会话 + 直译文案。 */
function makeCallbacks(): StreamRendererCallbacks & {
  entries: Map<string, string>;
  cancelRequested: boolean;
} {
  const entries = new Map<string, string>();
  let seq = 0;
  const state = {
    entries,
    cancelRequested: false,
    appendEntry(role: GeoAgentConversationEntry['role'], content: string, markdown?: boolean): GeoAgentConversationEntry {
      seq += 1;
      const entry = { id: 'e' + seq, role, content, ...(markdown ? { markdown: true } : {}) };
      entries.set(entry.id, content);
      return entry;
    },
    updateEntry(id: string, content: string): void {
      entries.set(id, content);
    },
    translate(key: string, params?: Record<string, string | number>): string {
      return key + (params ? '(' + JSON.stringify(params) + ')' : '');
    },
    isCancelRequested(): boolean {
      return state.cancelRequested;
    },
  };
  return state;
}

const textDelta = (text: string): AgentStreamEvent =>
  ({
    type: 'modelStreamUpdateEvent',
    event: { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text } },
  }) as unknown as AgentStreamEvent;

const beforeTool = (id: string, name: string): AgentStreamEvent =>
  ({ type: 'beforeToolCallEvent', toolUse: { toolUseId: id, name } }) as unknown as AgentStreamEvent;

const afterTool = (id: string, name: string, opts: { error?: Error; status?: string } = {}): AgentStreamEvent =>
  ({
    type: 'afterToolCallEvent',
    toolUse: { toolUseId: id, name },
    error: opts.error,
    result: opts.status === 'error' ? { status: 'error', error: { message: 'boom' }, content: [] } : { status: 'success', content: [{ type: 'textBlock', text: 'ok' }] },
  }) as unknown as AgentStreamEvent;

describe('ConversationStreamRenderer', () => {
  it('accumulates text deltas into a single markdown assistant entry', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(textDelta('你'));
    r.handleAgentStreamEvent(textDelta('好'));
    const ids = [...cb.entries.keys()];
    expect(ids).toHaveLength(1);
    expect(cb.entries.get(ids[0])).toBe('你好');
    expect(r.streamingEntryId).toBe(ids[0]);
    expect(r.streamingAssistantText).toBe('你好');
  });

  it('ignores empty deltas', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(textDelta(''));
    expect(cb.entries.size).toBe(0);
    expect(r.streamingEntryId).toBeNull();
  });

  it('merges adjacent tool calls into one running row, then expands details', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(beforeTool('t1', 'fly_to'));
    r.handleAgentStreamEvent(beforeTool('t2', 'add_marker'));
    const toolRow = [...cb.entries.values()].find((v) => v.startsWith('logRunningToolsGroup'))!;
    // 运行中的合并行展示“最新工具名 + 当前步数”；首个工具名在定稿后的明细里。
    expect(toolRow).toContain('"step":2');
    expect(toolRow).toContain('add_marker');

    r.handleAgentStreamEvent(afterTool('t1', 'fly_to'));
    r.handleAgentStreamEvent(afterTool('t2', 'add_marker'));
    const expanded = cb.entries.get([...cb.entries.keys()].find((k) => cb.entries.get(k)!.startsWith('logToolsEnded'))!)!;
    expect(expanded).toContain('logToolsEnded({"count":2})');
    expect(expanded).toContain('fly_to');
    expect(expanded).toContain('logToolSucceeded');
    expect(expanded).toMatch(/\(\d+ ms\)/);
  });

  it('marks tool calls failed on error events and carries the message', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(beforeTool('t1', 'buffer_layer'));
    r.handleAgentStreamEvent(afterTool('t1', 'buffer_layer', { error: new Error('layer missing') }));
    const expanded = [...cb.entries.values()].find((v) => v.startsWith('logToolsEnded'))!;
    expect(expanded).toContain('logToolFailed');
    expect(expanded).toContain('layer missing');
  });

  it('marks running calls cancelled in finalizeToolRun and stamps elapsed time', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(beforeTool('t1', 'fly_to'));
    r.finalizeToolRun('cancelled');
    const expanded = [...cb.entries.values()].find((v) => v.startsWith('logToolsEnded'))!;
    expect(expanded).toContain('logToolCancelled');
    expect(r.streamingEntryId).toBeNull();
  });

  it('seals the streaming entry before a tool call so later text starts fresh', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(textDelta('先说话'));
    const firstId = r.streamingEntryId;
    r.handleAgentStreamEvent(beforeTool('t1', 'fly_to'));
    r.handleAgentStreamEvent(textDelta('再说'));
    expect(r.streamingEntryId).not.toBe(firstId);
    expect(r.streamingAssistantText).toBe('再说');
  });

  it('finalizes the tool row and returns the result text on agentResultEvent', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(beforeTool('t1', 'fly_to'));
    const answer = r.handleAgentStreamEvent({
      type: 'agentResultEvent',
      result: { toString: () => '最终答案' },
    } as unknown as AgentStreamEvent);
    expect(answer).toBe('最终答案');
    expect([...cb.entries.values()].some((v) => v.startsWith('logToolsEnded'))).toBe(true);
  });

  it('treats an AbortError tool result as cancelled, not failed', () => {
    const cb = makeCallbacks();
    cb.cancelRequested = false;
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(beforeTool('t1', 'fly_to'));
    r.handleAgentStreamEvent(afterTool('t1', 'fly_to', { error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }));
    const expanded = [...cb.entries.values()].find((v) => v.startsWith('logToolsEnded'))!;
    expect(expanded).toContain('logToolCancelled');
    expect(expanded).not.toContain('logToolFailed');
  });

  it('resetRun clears streaming state between runs', () => {
    const cb = makeCallbacks();
    const r = new ConversationStreamRenderer(cb);
    r.handleAgentStreamEvent(textDelta('上一轮'));
    r.resetRun();
    expect(r.streamingEntryId).toBeNull();
    expect(r.streamingAssistantText).toBe('');
    r.handleAgentStreamEvent(textDelta('新一轮'));
    const ids = [...cb.entries.keys()];
    expect(ids).toHaveLength(2);
  });
});
