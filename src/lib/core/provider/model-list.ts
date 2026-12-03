/**
 * 模型列表服务：配置代际（版本签名）、进行中请求的中止管理与兼容端点的
 * /models 拉取。从 GeoAgentCore 抽出；core 经 context 对象提供当前的
 * provider 状态读取与本地化文案。
 */
import { fetchBoundedText } from '../../utils/request';
import type { GeoAgentMessageKey } from '../../i18n';
import type { GeoAgentProviderId } from '../types';

/** 模型列表服务依赖的运行时上下文（由 GeoAgentCore 提供）。 */
export interface ModelListContext {
  /** 当前 provider 标识。 */
  getProviderId(): GeoAgentProviderId;
  /** 已提交的 API key（trim 前原值）。 */
  getApiKey(): string;
  /** 输入框中的原始 base URL（未归一化）。 */
  getRawBaseUrl(): string;
  /** base URL 归一化（去尾斜杠等）。 */
  normalizeBaseUrl(baseUrl: string): string;
  /** 本地化文案。 */
  translate(key: GeoAgentMessageKey, params?: Record<string, string | number>): string;
}

/** 单个 GeoAgentCore 实例的模型列表请求管理器。 */
export class ModelListService {
  private signature = '';
  private version = 0;
  private requests = new Set<AbortController>();

  /** Opaque configuration generation; credentials are never exposed in the token. */
  configVersion(ctx: ModelListContext): number {
    const signature = JSON.stringify([
      ctx.getProviderId(), ctx.normalizeBaseUrl(ctx.getRawBaseUrl()), ctx.getApiKey().trim(),
    ]);
    if (signature !== this.signature) {
      this.signature = signature;
      this.invalidate();
    }
    return this.version;
  }

  /** 配置变化时中止所有进行中的模型列表请求并推进代际。 */
  invalidate(): void {
    this.version++;
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
  }

  /**
   * 从当前 provider 的兼容端点拉取可用模型 ID 列表。
   * OpenAI 兼容端点走 `GET {base}/models`（Bearer 鉴权）；
   * Anthropic 兼容端点走 `GET {base}/v1/models`（x-api-key 鉴权）。
   * 请求带 15 秒超时与 2 MiB 响应上限；缺少 key 或 base URL、请求失败或
   * 响应不符合约定结构时，抛出本地化错误信息供面板直接展示。
   */
  async fetch(ctx: ModelListContext, signal?: AbortSignal): Promise<string[]> {
    const version = this.configVersion(ctx);
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    this.requests.add(controller);
    try {
      controller.signal.throwIfAborted();
      const providerId = ctx.getProviderId();
      const apiKey = ctx.getApiKey().trim();
      const baseUrl = ctx.normalizeBaseUrl(ctx.getRawBaseUrl());
      if (!apiKey || !baseUrl) {
        throw new Error(ctx.translate('noteModelsNeedConfig'));
      }
      const url =
        providerId === 'anthropic-compatible'
          ? `${baseUrl}/v1/models`
          : `${baseUrl}/models`;
      const headers: Record<string, string> =
        providerId === 'anthropic-compatible'
          ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
          : { Authorization: `Bearer ${apiKey}` };
      let parsed: unknown;
      try {
        const text = await fetchBoundedText(url, {
          headers,
          signal: controller.signal,
          timeoutMs: 15_000,
          maxBytes: 2 * 1024 * 1024,
          label: 'model list',
        });
        parsed = JSON.parse(text);
      } catch (error) {
        controller.signal.throwIfAborted();
        throw new Error(
          ctx.translate('noteModelsLoadFailed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      if (version !== this.configVersion(ctx)) controller.abort();
      controller.signal.throwIfAborted();
      const rows = (parsed as { data?: unknown })?.data;
      if (!Array.isArray(rows)) {
        throw new Error(ctx.translate('noteModelsEmpty'));
      }
      const ids = rows
        .map((row) => (row && typeof row === 'object' ? (row as { id?: unknown }).id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim());
      return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.requests.delete(controller);
    }
  }
}
