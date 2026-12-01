import { describe, expect, it } from 'vitest';
import {
  __testables,
  clearDeepSeekReasoningCacheForTest,
  withDeepSeekReasoningPassback,
} from '../src/lib/core/llm/deepseek-reasoning-fetch';

describe('tap race', () => {
  it('waits for the previous stream tap before injecting into the next request', async () => {
    clearDeepSeekReasoningCacheForTest();
    let captured: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if ((body as { messages: unknown[] }).messages.length > 0) {
        captured = body;
        return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      // 第一轮：chunk 分两次、间隔 30ms 推送，模拟网络分片；主分支没人读。
      const encoder = new TextEncoder();
      const chunks = [
        'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '竞争修复' } }] }) + '\n\n',
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\n',
      ];
      let index = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
          else controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch);

    // SDK 读完上一轮流后立刻发下一轮：此时响应头已到（tap 已登记），但延迟
    // 推送的 chunk 还没解析完——不等待 tap 就会漏注入。
    const first = await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'assistant', content: 'ok' }] }),
    });
    void (await first).body?.cancel();

    const messages = (captured as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages[0]['reasoning_content']).toBe('竞争修复');
  });
});

describe('fallback injection', () => {
  it('injects latest reasoning into the last assistant message when signature misses', async () => {
    clearDeepSeekReasoningCacheForTest();
    const { createSseAccumulator, feedSseEvent, settleSseAccumulator, rememberReasoning } = __testables;
    const acc = createSseAccumulator();
    // 模拟：思考文本与 finish 在不同事件；arguments 带空格（签名会 miss）。
    feedSseEvent(acc, 'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '先搜索再标注' } }]}));
    feedSseEvent(acc, 'data: ' + JSON.stringify({
      choices: [{
        delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'add_marker', arguments: '{ "name": "武汉工程大学" }' } }] },
        finish_reason: 'tool_calls',
      }],
    }));
    const settled = settleSseAccumulator(acc);
    expect(settled?.reasoning).toBe('先搜索再标注');
    const signature = JSON.stringify(['tools', settled!.toolCalls]);

    // 请求侧：SDK 重新序列化后的 arguments 无空格 -> 签名不同 -> 应走兜底。
    const body = {
      messages: [
        { role: 'user', content: '定位到武汉工程大学武昌校区' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'add_marker', arguments: '{"name":"武汉工程大学"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      ],
    };
    rememberReasoning(signature, settled!.reasoning);
    const injected = __testables.injectReasoningIntoBody(structuredClone(body)) as typeof body;
    const assistant = injected.messages.find((m) => m.role === 'assistant') as Record<string, unknown>;
    expect(assistant['reasoning_content']).toBe('先搜索再标注');
  });

  it('still back-fills the last assistant message when earlier ones matched by signature', () => {
    clearDeepSeekReasoningCacheForTest();
    const { rememberReasoning, injectReasoningIntoBody } = __testables;
    // 第一轮的 tool_calls 已按签名缓存；第二轮（add_marker）的签名未命中。
    const first = { id: 'c1', type: 'function', function: { name: 'search_place', arguments: '{"q":"武汉工程大学"}' } };
      rememberReasoning(__testables.assistantSignature({ tool_calls: [first] }), '第一轮思考');
    const body = {
      messages: [
        { role: 'user', content: '定位' },
        { role: 'assistant', content: '', tool_calls: [first] },
        { role: 'tool', tool_call_id: 'c1', content: 'ok' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'add_marker', arguments: '{"lat":30.5,"lng":114.3}' } }] },
        { role: 'tool', tool_call_id: 'c2', content: 'ok' },
      ],
    };
    rememberReasoning('unmatched-signature', '第二轮思考');
    const injected = injectReasoningIntoBody(structuredClone(body)) as typeof body;
    const assistants = injected.messages.filter((m) => m.role === 'assistant') as Array<Record<string, unknown>>;
    expect(assistants[0]['reasoning_content']).toBe('第一轮思考');
    expect(assistants[1]['reasoning_content']).toBe('第二轮思考');
  });

  it('matches each half of a split parallel tool-call round by call id', () => {
    clearDeepSeekReasoningCacheForTest();
    const { rememberReasoning, injectReasoningIntoBody } = __testables;
    // 模型一轮输出两个并行 tool_calls（reasoning 524 字符）；SDK 把它们拆成
    // 两条单调用 assistant 消息分两轮请求回放。
    const streamReasoning = '先查图层再取地图状态';
    const combined = JSON.stringify(['tools', [
      { id: 'call_00', function: { name: 'get_map_state', arguments: '{}' } },
      { id: 'call_01', function: { name: 'list_layers', arguments: '{}' } },
    ]]);
    rememberReasoning(combined, streamReasoning);
    rememberReasoning(JSON.stringify(['id', 'call_00']), streamReasoning);
    rememberReasoning(JSON.stringify(['id', 'call_01']), streamReasoning);

    const body = {
      messages: [
        { role: 'user', content: '做热力图演示' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call_01', type: 'function', function: { name: 'list_layers', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_01', content: '[]' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call_00', type: 'function', function: { name: 'get_map_state', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_00', content: '{}' },
      ],
    };
    const injected = injectReasoningIntoBody(structuredClone(body)) as typeof body;
    const assistants = injected.messages.filter((m) => m.role === 'assistant') as Array<Record<string, unknown>>;
    expect(assistants[0]['reasoning_content']).toBe(streamReasoning);
    expect(assistants[1]['reasoning_content']).toBe(streamReasoning);
  });

  it('caches rounds that produced no reasoning as empty-string entries', () => {
    clearDeepSeekReasoningCacheForTest();
    const { rememberReasoning, injectReasoningIntoBody } = __testables;
    rememberReasoning(JSON.stringify(['id', 'call_x']), '');
    const body = {
      messages: [
        { role: 'assistant', content: '', tool_calls: [{ id: 'call_x', type: 'function', function: { name: 't', arguments: '{}' } }] },
      ],
    };
    const injected = injectReasoningIntoBody(structuredClone(body)) as typeof body;
    expect((injected.messages[0] as Record<string, unknown>)['reasoning_content']).toBe('');
  });

  it('exact signature match wins over fallback', () => {
    clearDeepSeekReasoningCacheForTest();
    const { rememberReasoning, injectReasoningIntoBody } = __testables;
    rememberReasoning(JSON.stringify(['text', '精确匹配']), '签名推理');
    rememberReasoning(JSON.stringify(['text', '其它内容']), '最新推理');
    const body = { messages: [{ role: 'assistant', content: '精确匹配' }] };
    const injected = injectReasoningIntoBody(structuredClone(body)) as typeof body;
    expect((injected.messages[0] as Record<string, unknown>)['reasoning_content']).toBe('签名推理');
  });

  it('wrapper passes injected reasoning through a real fetch round-trip', async () => {
    clearDeepSeekReasoningCacheForTest();
    let capturedBody: unknown;
    const wrapped = withDeepSeekReasoningPassback((async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          const event = (p: unknown) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(p) + '\n\n'));
          event({ choices: [{ delta: { reasoning_content: '兜底验证' } }] });
          event({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch);

    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ messages: [] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    await wrapped('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        messages: [
          { role: 'assistant', content: 'done' },
          { role: 'user', content: '继续' },
        ],
      }),
    });
    const messages = (capturedBody as { messages: Array<Record<string, unknown>> }).messages;
    expect(messages[0]['reasoning_content']).toBe('兜底验证');
  });
});
