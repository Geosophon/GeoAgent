/**
 * 会话流式渲染器：把 agent 流事件转成会话条目（流式 assistant 打字机、
 * 相邻工具调用合并行、结束后展开逐条明细）。从 GeoAgentCore 抽出；
 * 条目写入、文案与取消标记经回调注入，渲染器自身不持有会话列表。
 */
import type { AgentStreamEvent } from '@strands-agents/sdk';
import type { GeoAgentMessageKey } from '../../i18n';
import type { GeoAgentConversationEntry } from '../types';

/** 工具调用明细行记录（按调用顺序维护，结束后逐条展开）。 */
export interface ToolCallRecord {
  id?: string; name: string; startedAt: number; elapsedMs?: number;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  error?: string;
}

/** 流式渲染器依赖的回调（由 GeoAgentCore 注入）。 */
export interface StreamRendererCallbacks {
  /** 追加一条会话条目（core 负责广播与持久化调度）。 */
  appendEntry(role: GeoAgentConversationEntry['role'], content: string, markdown?: boolean): GeoAgentConversationEntry;
  /** 按 id 更新既有条目内容。 */
  updateEntry(id: string, content: string): void;
  /** 本地化文案。 */
  translate(key: GeoAgentMessageKey, params?: Record<string, string | number>): string;
  /** 用户是否已请求取消（决定工具调用的 cancelled 判定）。 */
  isCancelRequested(): boolean;
}

/** 单轮运行的流式渲染状态机。每轮 sendPrompt 开始时调用 resetRun。 */
export class ConversationStreamRenderer {
  /** 流式输出进行中的 assistant 条目 id；null 表示本轮流式输出尚未开始。 */
  private entryId: string | null = null;
  /** 本轮流式输出累计的 assistant 文本。 */
  private assistantText = '';
  /**
   * 相邻工具调用的合并行条目 id；null 表示当前没有未定稿的合并组。
   * 运行中该行展示「正在执行工具（第 N 步）」，定稿后展开为逐条详情。
   */
  private toolRunEntryId: string | null = null;
  /** 当前合并组内已执行的工具调用记录（按调用顺序）。 */
  private calls: ToolCallRecord[] = [];

  constructor(private readonly cb: StreamRendererCallbacks) {}

  /** 本轮流式 assistant 条目 id（null = 尚未开始或已封存）。 */
  get streamingEntryId(): string | null {
    return this.entryId;
  }

  /** 本轮流式输出累计的 assistant 文本。 */
  get streamingAssistantText(): string {
    return this.assistantText;
  }

  /** 开启新一轮运行：清空上一轮遗留的流式与工具合并状态。 */
  resetRun(): void {
    this.entryId = null;
    this.assistantText = '';
    this.toolRunEntryId = null;
    this.calls = [];
  }

  /** 把流式文本增量累加进同一条 assistant 条目；首个增量时才创建该条目。 */
  appendAssistantDelta(text: string): void {
    if (!text) {
      return;
    }
    // 流式文本夹在工具调用之间说明代理在讲话：先定稿当前工具合并组，
    // 之后到来的工具调用会另起新组（保持“相邻调用合并”语义）。
    this.finalizeToolRun();
    // 本轮尚无流式条目时先创建一个空的 markdown assistant 条目占位。
    if (!this.entryId) {
      const entry = this.cb.appendEntry('assistant', '', true);
      this.entryId = entry.id;
    }
    this.assistantText += text;
    // 每个增量都触发一次 update，UI 侧形成打字机效果。
    this.cb.updateEntry(this.entryId, this.assistantText);
  }

  /**
   * 处理单条 agent 流事件：文本增量写入流式条目、工具调用前追加 tool 日志、
   * 结果事件返回最终答案文本；其余事件返回 undefined。
   */
  handleAgentStreamEvent(event: AgentStreamEvent): string | undefined {
    if (event.type === 'modelStreamUpdateEvent') {
      const modelEvent = event.event;
      // 只关心文本增量（textDelta）；其他内容块类型（如工具参数）不进会话。
      if (
        modelEvent.type === 'modelContentBlockDeltaEvent' &&
        modelEvent.delta.type === 'textDelta'
      ) {
        this.appendAssistantDelta(modelEvent.delta.text);
      }
      return undefined;
    }

    if (event.type === 'beforeToolCallEvent') {
      // 相邻的工具调用合并进同一行：运行中只显示「正在执行工具（第 N 步）」，
      // 不逐个刷日志；整轮结束后再由 finalizeToolRun 展开逐条详情。
      // 同时封存当前流式文本条目：模型“边说边做”时，说话与工具调用按时序
      // 交错成多段，避免后续文本继续写入工具调用之前的那段，造成“答案在
      // 上、工具在下”的错位观感。
      this.entryId = null;
      this.assistantText = '';
      const name = event.toolUse.name;
      if (!this.toolRunEntryId) {
        const entry = this.cb.appendEntry(
          'tool',
          this.cb.translate('logRunningToolsGroup', { tool: name, step: 1 }),
        );
        this.toolRunEntryId = entry.id;
        this.calls = [];
      } else {
        this.cb.updateEntry(
          this.toolRunEntryId,
          this.cb.translate('logRunningToolsGroup', {
            tool: name,
            step: this.calls.length + 1,
          }),
        );
      }
      this.calls.push({ id: event.toolUse.toolUseId, name, startedAt: Date.now(), status: 'running' });
      return undefined;
    }

    if (event.type === 'afterToolCallEvent') {
      const call = [...this.calls].reverse().find((item) =>
        item.status === 'running' && (event.toolUse.toolUseId ? item.id === event.toolUse.toolUseId : item.name === event.toolUse.name),
      );
      if (!call) return undefined;
      let structuredError: string | undefined;
      for (const block of event.result?.content ?? []) {
        let value: unknown = block.type === 'jsonBlock' ? block.json : undefined;
        if (block.type === 'textBlock') {
          try { value = JSON.parse(block.text); } catch { /* ordinary text result */ }
        }
        if (value && typeof value === 'object' && (value as { success?: boolean }).success === false) {
          structuredError = String((value as { error?: unknown }).error ?? 'Tool reported success: false');
        }
      }
      const failed = !!event.error || event.result?.status === 'error' || !!structuredError;
      call.status = event.error?.name === 'AbortError' || this.cb.isCancelRequested() ? 'cancelled' : failed ? 'failed' : event.result ? 'succeeded' : 'unknown';
      call.elapsedMs = Math.max(0, Date.now() - call.startedAt);
      if (failed) {
        const text = event.result?.content?.filter((block) => block.type === 'textBlock').map((block) => block.text).join(' ');
        call.error = (event.error?.message || event.result?.error?.message || structuredError || text || '').slice(0, 300);
      }
      this.renderToolRun();
      return undefined;
    }

    if (event.type === 'agentResultEvent') {
      // 最终答案到来时本轮工具已全部执行完，先把合并行展开成详情。
      this.finalizeToolRun();
      return event.result.toString();
    }

    return undefined;
  }

  /**
   * 按实际结果渲染工具调用明细：状态、耗时和错误摘要。
   * 缺少结果事件时保留“结果未知”，不能推断成功。
   */
  private renderToolRun(): void {
    if (!this.toolRunEntryId) return;
    const statusKeys = {
      running: 'logToolRunning', succeeded: 'logToolSucceeded', failed: 'logToolFailed',
      cancelled: 'logToolCancelled', unknown: 'logToolUnknown',
    } as const;
    const lines = [
      this.cb.translate('logToolsEnded', { count: this.calls.length }),
      ...this.calls.map((call, index) => {
        const detail = this.cb.translate(statusKeys[call.status]);
        const elapsed = call.elapsedMs === undefined ? '' : ` (${call.elapsedMs} ms)`;
        return `${index + 1}. ${call.name} — ${detail}${elapsed}${call.error ? `: ${call.error}` : ''}`;
      }),
    ];
    this.cb.updateEntry(this.toolRunEntryId, lines.join('\n'));
  }

  /** 定稿当前工具合并组：running 调用按 pendingStatus 收尾并展开明细。 */
  finalizeToolRun(pendingStatus: 'cancelled' | 'failed' | 'unknown' = 'unknown'): void {
    if (!this.toolRunEntryId) return;
    for (const call of this.calls) {
      if (call.status === 'running') {
        call.status = pendingStatus;
        call.elapsedMs = Math.max(0, Date.now() - call.startedAt);
      }
    }
    this.renderToolRun();
    this.toolRunEntryId = null;
    this.calls = [];
  }
}
