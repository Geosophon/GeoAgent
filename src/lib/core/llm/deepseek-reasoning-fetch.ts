/**
 * DeepSeek 思考模式（reasoning_content）回传修复的 fetch 包装层。
 *
 * 背景：DeepSeek V3.x 的思考模式要求，在同一轮工具调用循环或后续多轮请求里，
 * 把 assistant 消息上一轮产生的 `reasoning_content` 原样传回 API，否则返回
 * 400 "The reasoning_content in the thinking mode must be passed back to the API"。
 * `@strands-agents/sdk` 的 OpenAI chat 适配器在序列化 assistant 消息时会丢弃
 * reasoning 内容（既不从流式 delta 里读取 `reasoning_content`，也不在请求里带上），
 * 因此这里在 fetch 层做透明修复：
 *
 * 1. 拦截 `/chat/completions` 的流式响应，从 SSE chunk 的
 *    `delta.reasoning_content` 里累计思考文本，并记录最终 assistant 消息的
 *    content / tool_calls 签名；
 * 2. 后续请求遇到匹配签名的 assistant 消息时，把缓存的 `reasoning_content`
 *    注入回去。
 *
 * 仅对 DeepSeek 端点（URL 或 model 名含 deepseek，代理/网关也能识别）
 * 启用注入，避免把非标准字段发给严格校验的 OpenAI 兼容服务。
 */

/** assistant 消息签名 -> 该消息对应的 reasoning_content。 */
const reasoningCache = new Map<string, string>();

/** 最近一次流式响应产生的 reasoning_content；签名未命中时的兜底注入来源。 */
let latestReasoning = '';

/**
 * 尚未读完的流式 tap。SDK 在流结束的瞬间就会发起下一轮请求（工具循环），
 * 而 reasoning 缓存要等 tap 分支解析完才写入；下一次注入前先等这些 tap
 * 落地，否则会与下一轮请求竞争导致回传缺失（DeepSeek 再报 400）。
 */
const pendingTaps = new Set<Promise<void>>();

/** tap 等待上限：SDK 中途放弃读取时 tee 源可能推不完，不能让请求无限等。 */
const TAP_WAIT_LIMIT_MS = 1500;

/** 登记一个进行中的 tap，结束后自动移除。 */
function trackTap(tap: Promise<void>): void {
  pendingTaps.add(tap);
  void tap.finally(() => pendingTaps.delete(tap));
}

/** 等待所有进行中的 tap 结束（有上限），再继续处理下一轮请求。 */
async function waitForPendingTaps(): Promise<void> {
  if (pendingTaps.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, TAP_WAIT_LIMIT_MS);
  });
  try {
    await Promise.race([Promise.all([...pendingTaps]), cap]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 缓存容量上限，超出时丢弃最早的条目，防止长会话内存膨胀。 */
const MAX_CACHE_ENTRIES = 128;

/** 记录一条 reasoning_content；同签名覆盖，容量超限时丢弃最早条目。
 *  reasoning 允许为空串：该轮模型没有输出思考时也要回传空串占位。
 */
function rememberReasoning(signature: string, reasoning: string): void {
  if (reasoning) latestReasoning = reasoning;
  if (!signature) return;
  if (reasoningCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = reasoningCache.keys().next().value;
    if (oldest !== undefined) reasoningCache.delete(oldest);
  }
  reasoningCache.set(signature, reasoning);
}

/** 归一化后的单个 tool call：只保留签名相关的字段。 */
interface NormalizedToolCall {
  id: string;
  function: { name: string; arguments: string };
}

/** 把任意形态的 tool call 列表归一化，保证请求侧与流式侧签名完全一致。 */
function normalizeToolCalls(calls: unknown): NormalizedToolCall[] {
  if (!Array.isArray(calls)) return [];
  return calls
    .filter((call): call is Record<string, unknown> => !!call && typeof call === 'object')
    .map((call) => {
      const fn = call['function'] as Record<string, unknown> | undefined;
      const rawArguments = typeof fn?.['arguments'] === 'string' ? fn['arguments'] : '';
      // arguments 在流式侧是模型原文、请求侧是 SDK 重新序列化的结果，
      // 空格/键序可能有差异；统一 parse 后再 stringify 消除格式差异。
      let canonicalArguments = rawArguments;
      try {
        canonicalArguments = JSON.stringify(JSON.parse(rawArguments || 'null'));
      } catch {
        // 解析失败保留原文，退化为字符串比较。
      }
      return {
        id: typeof call['id'] === 'string' ? call['id'] : '',
        function: {
          name: typeof fn?.['name'] === 'string' ? fn['name'] : '',
          arguments: canonicalArguments,
        },
      };
    });
}

/**
 * 计算请求中 assistant 消息的签名：优先用 tool_calls（工具循环里 id/参数一致），
 * 否则用 content 文本。签名只在"同一 assistant 消息被原样重放"时匹配，
 * 不会把 reasoning 注入到无关轮次。
 */
function assistantSignature(message: Record<string, unknown>): string {
  const normalized = normalizeToolCalls(message['tool_calls']);
  if (normalized.length > 0) {
    return JSON.stringify(['tools', normalized]);
  }
  const content = message['content'];
  if (typeof content === 'string' && content.length > 0) {
    return JSON.stringify(['text', content]);
  }
  return '';
}

/**
 * 判断该请求是否发往 DeepSeek（唯一需要回传 reasoning_content 的端点）。
 * 自定义 baseUrl 常常是代理/网关，域名里不一定带 "deepseek"，
 * 因此同时检查 URL 与请求体里的 model 名。
 */
function isDeepSeekTarget(url: string, body: Record<string, unknown> | null): boolean {
  if (/deepseek/i.test(url)) return true;
  const model = typeof body?.['model'] === 'string' ? body['model'] : '';
  return /deepseek/i.test(model);
}

/** 跨 SSE 事件的流式累加器：reasoning 与 finish_reason 分属不同事件，必须累计。 */
interface SseAccumulator {
  reasoning: string;
  content: string;
  toolCalls: Record<string, { id?: string; name?: string; args: string }>;
  finished: boolean;
}

/** 新建一个流式累加器。 */
function createSseAccumulator(): SseAccumulator {
  return { reasoning: '', content: '', toolCalls: {}, finished: false };
}

/** 把一个 SSE 事件块喂进累加器。 */
function feedSseEvent(acc: SseAccumulator, text: string): void {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }
    const choices = (parsed as { choices?: Array<Record<string, unknown>> })['choices'] ?? [];
    const choice = choices[0];
    if (!choice) continue;
    if (choice['finish_reason'] !== undefined && choice['finish_reason'] !== null) acc.finished = true;
    const delta = choice['delta'] as Record<string, unknown> | undefined;
    if (!delta) continue;
    if (typeof delta['reasoning_content'] === 'string') acc.reasoning += delta['reasoning_content'];
    if (typeof delta['content'] === 'string') acc.content += delta['content'];
    const deltaCalls = delta['tool_calls'];
    if (Array.isArray(deltaCalls)) {
      for (const call of deltaCalls as Array<Record<string, unknown>>) {
        const index = typeof call['index'] === 'number' ? call['index'] : 0;
        const entry = acc.toolCalls[index] ?? { args: '' };
        if (typeof call['id'] === 'string') entry.id = call['id'];
        const fn = call['function'] as Record<string, unknown> | undefined;
        if (fn && typeof fn['name'] === 'string') entry.name = fn['name'];
        if (fn && typeof fn['arguments'] === 'string') entry.args += fn['arguments'];
        acc.toolCalls[index] = entry;
      }
    }
  }
}

/**
 * 流结束后导出签名结果。流已读完即视为消息完整：有些响应最后一条
 * chunk 不带 finish_reason，若因此丢弃缓存会漏回传。
 */
function settleSseAccumulator(acc: SseAccumulator): { reasoning: string; content: string; toolCalls: NormalizedToolCall[] } | null {
  if (!acc.reasoning && !acc.content && Object.keys(acc.toolCalls).length === 0) return null;
  const normalizedCalls = normalizeToolCalls(
    Object.values(acc.toolCalls).map((call) => ({
      id: call.id ?? '',
      type: 'function',
      function: { name: call.name ?? '', arguments: call.args },
    })),
  );
  return { reasoning: acc.reasoning, content: acc.content, toolCalls: normalizedCalls };
}

/**
 * 包装后的请求体注入：优先按签名精确匹配缓存的 assistant 消息；
 * 未命中时兜底注入到最后一条 assistant 消息（串行工具循环里 DeepSeek
 * 要求的就是紧邻上一轮的 reasoning_content）。
 */
function injectReasoningIntoBody(body: Record<string, unknown>): Record<string, unknown> {
  const messages = body['messages'];
  if (!Array.isArray(messages)) return body;
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const record = message as Record<string, unknown>;
    if (record['role'] !== 'assistant' || record['reasoning_content'] !== undefined) continue;
    const signature = assistantSignature(record);
    if (!signature) continue;
    // 命中顺序：整条消息签名 → 逐 tool_call id（SDK 拆分并行调用的场景）。
    let reasoning = reasoningCache.get(signature);
    if (reasoning === undefined) {
      const calls = normalizeToolCalls(record['tool_calls']);
      for (const call of calls) {
        const perCall = reasoningCache.get(JSON.stringify(['id', call.id]));
        if (perCall !== undefined) {
          reasoning = perCall;
          break;
        }
      }
    }
    if (reasoning !== undefined) {
      record['reasoning_content'] = reasoning;
    }
  }
  // 兜底：即使前面的消息按签名命中了，最后一条 assistant 仍可能漏掉
  // （签名差异或流未正常收尾）——DeepSeek 要求的是它必须带 reasoning。
  // 只对「工具循环里的回放」兜底：最后一条 assistant 带 tool_calls，或
  // 其后紧跟 tool 结果消息。普通重放（如会话恢复后回显更早的纯文本
  // assistant 消息）不属于工具循环，把上一轮的 reasoning 贴上去反而可能
  // 触发新的 400 或污染思考上下文。
  if (!latestReasoning) return body;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || typeof message !== 'object') continue;
    const record = message as Record<string, unknown>;
    if (record['role'] !== 'assistant') continue;
    if (record['reasoning_content'] !== undefined) break; // 已有则不动。
    const next = messages[i + 1] as Record<string, unknown> | undefined;
    const inToolLoop = record['tool_calls'] !== undefined ||
      next?.['role'] === 'tool';
    if (!inToolLoop) break;
    record['reasoning_content'] = latestReasoning;
    break;
  }
  return body;
}

/**
 * 返回一个可用于 OpenAI SDK `clientConfig.fetch` 的 fetch 包装：
 * 捕获 DeepSeek 思考模式输出并在后续请求里回传 `reasoning_content`。
 *
 * @param baseFetch 底层 fetch 实现，缺省使用全局 fetch。
 */
export function withDeepSeekReasoningPassback(
  baseFetch: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return async function deepSeekReasoningFetch(input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const isChat = init?.method === 'POST' && /\/chat\/completions/.test(url);
    if (!isChat) return baseFetch(input, init);

    const bodyText = typeof init?.body === 'string' ? init.body : '';
    let requestInit = init;
    // 注入此前缓存的 reasoning_content（若消息体是字符串）。
    if (bodyText) {
      try {
        const body = JSON.parse(bodyText) as Record<string, unknown>;
        if (!isDeepSeekTarget(url, body)) return baseFetch(input, init);
        // 先等上一轮流式响应的 tap 解析完成，保证下一轮请求能带上 reasoning_content。
        await waitForPendingTaps();
        const injected = injectReasoningIntoBody(body);
        requestInit = { ...init, body: JSON.stringify(injected) };
      } catch {
        // 非 JSON 请求体：不注入，原样放行。
      }
    }

    const response = await baseFetch(input, requestInit);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      return response;
    }

    // 流式响应：tee 一路异步解析，不阻塞调用方的正常消费。
    const [mainStream, tapStream] = response.body.tee();
    const tapDone = (async () => {
      try {
        const reader = tapStream.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const acc = createSseAccumulator();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const event = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            feedSseEvent(acc, event);
            boundary = buffer.indexOf('\n\n');
          }
        }
        buffer += decoder.decode();
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          feedSseEvent(acc, buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
        }
        if (buffer.trim()) feedSseEvent(acc, buffer);
        const extracted = settleSseAccumulator(acc);
        if (extracted) {
          const signature = extracted.toolCalls.length
            ? JSON.stringify(['tools', extracted.toolCalls])
            : JSON.stringify(['text', extracted.content]);
          rememberReasoning(signature, extracted.reasoning);
          // 关键：SDK 会把一轮里的多个并行 tool_calls 拆成多条单调用
          // assistant 消息分轮回放，合并签名匹配不上；再按每个 tool_call
          // id 各存一份，拆分后的单调用消息也能命中。
          for (const call of extracted.toolCalls) {
            if (call.id) {
              rememberReasoning(JSON.stringify(['id', call.id]), extracted.reasoning);
            }
          }
        }
      } catch {
        // 解析失败不影响主流程：最坏情况是回传缺失，DeepSeek 会再报同样的 400。
      }
    })();
    trackTap(tapDone);
    return new Response(mainStream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

/** 仅供测试：暴露内部解析与签名函数。 */
export const __testables = {
  createSseAccumulator,
  feedSseEvent,
  settleSseAccumulator,
  assistantSignature,
  injectReasoningIntoBody,
  rememberReasoning,
};

/** 仅供测试：清空 reasoning 缓存与最新缓存。 */
export function clearDeepSeekReasoningCacheForTest(): void {
  reasoningCache.clear();
  latestReasoning = '';
}
