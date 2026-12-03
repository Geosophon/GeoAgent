import { describe, expect, it } from 'vitest';
import {
  clearDeepSeekReasoningCacheForTest,
  withDeepSeekReasoningPassback,
} from '../src/lib/core/llm/deepseek-reasoning-fetch';

/** 构造一段模拟 DeepSeek 流式 SSE 响应的 ReadableStream。 */
function sseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event + '\n\n'));
      controller.close();
    },
  });
}

/** 用 JSON.stringify 构造 SSE 事件，避免手写转义出错。 */
function sseEvent(payload: unknown): string {
  return 'data: ' + JSON.stringify(payload);
}

const TOOL_ARGS = JSON.stringify({ name: 'sites' });
const SSE_EVENTS = [
  sseEvent({ choices: [{ delta: { reasoning_content: '先查图层再画缓冲区' } }] }),
  sseEvent({ choices: [{ delta: { content: '' } }] }),
  sseEvent({
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, id: 'call_1', type: 'function', function: { name: 'buffer_layer', arguments: TOOL_ARGS } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
  }),
  'data: [DONE]',
];

describe('withDeepSeekReasoningPassback', () => {
  it('captures reasoning from stream and injects it into the matching assistant message', async () => {
    clearDeepSeekReasoningCacheForTest();
    let capturedBody: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(sseStream(SSE_EVENTS), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch);

    // 第一轮：模型思考并调用工具。
    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: '给 sites 画 5km 缓冲区' }] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    // 第二轮：SDK 回放带 tool_calls 的 assistant 消息 + tool 结果。
    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'user', content: '给 sites 画 5km 缓冲区' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'buffer_layer', arguments: TOOL_ARGS } }],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
        ],
      }),
    });

    const messages = (capturedBody as { messages: Array<Record<string, unknown>> }).messages;
    const assistant = messages.find((m) => m['role'] === 'assistant');
    expect(assistant?.['reasoning_content']).toBe('先查图层再画缓冲区');
  });

  it('falls back to injecting latest reasoning when signature misses', async () => {
    clearDeepSeekReasoningCacheForTest();
    let capturedBody: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(sseStream(SSE_EVENTS), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch);

    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-chat', messages: [] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        messages: [
          { role: 'assistant', content: '别的回答', tool_calls: [{ id: 'other', type: 'function', function: { name: 'x', arguments: '1' } }] },
        ],
      }),
    });

    const messages = (capturedBody as { messages: Array<Record<string, unknown>> }).messages;
    // 签名未命中，但兜底逻辑会把最近一轮 reasoning 注入工具循环里的 assistant。
    expect(messages[0]['reasoning_content']).toBe('先查图层再画缓冲区');
  });

  it('does not blind-inject latest reasoning into plain (non tool-loop) replays', async () => {
    clearDeepSeekReasoningCacheForTest();
    let capturedBody: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(sseStream(SSE_EVENTS), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch);

    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-chat', messages: [] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    // 会话恢复后的普通重放：纯文本 assistant，无 tool_calls，后面也没有
    // tool 结果——不属于工具循环，兜底注入不应命中。
    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [{ role: 'assistant', content: '别的回答' }],
      }),
    });
    const messages = (capturedBody as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages[0]['reasoning_content']).toBeUndefined();
  });

  it('enables passback for deepseek model names behind generic proxies', async () => {
    clearDeepSeekReasoningCacheForTest();
    let capturedBody: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          const event = (p: unknown) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(p) + '\n\n'));
          event({ choices: [{ delta: { reasoning_content: '代理链路也注入' } }] });
          event({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch);

    const proxyChat = 'https://gateway.example.com/v1/chat/completions';
    await wrapped(proxyChat, {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek-chat', messages: [] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    await wrapped(proxyChat, {
      method: 'POST',
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'assistant', content: 'ok', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '1' } }] },
          { role: 'tool', tool_call_id: 'c1', content: 'done' },
        ],
      }),
    });
    const messages = (capturedBody as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages[0]['reasoning_content']).toBe('代理链路也注入');
  });

  it('passes through non-chat or non-deepseek requests untouched', async () => {
    clearDeepSeekReasoningCacheForTest();
    const seenUrls: string[] = [];
    const wrapped = withDeepSeekReasoningPassback((async (input) => {
      seenUrls.push(String(input));
      return new Response('plain', { status: 200, headers: { 'content-type': 'text/plain' } });
    }) as typeof fetch);

    await wrapped('https://example.com/v1/models', { method: 'GET' });
    await wrapped('https://example.com/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[1]).toBe('https://example.com/v1/chat/completions');
  });
});
