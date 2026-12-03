/**
 * 内置 provider 的基础配置与默认模型解析。与 GeoAgentCore 的存储键派生
 * 共同构成 provider 配置层。
 */
import type { GeoAgentControlOptions, GeoAgentProviderConfig, GeoAgentProviderId } from '../types';

/** 未指定 defaultProvider 时使用的默认 provider。 */
export const DEFAULT_PROVIDER: GeoAgentProviderId = 'openai-compatible';

/**
 * 两个内置 provider 的基础配置（不含 storageKey——它依赖运行时的
 * storagePrefix）；defaultModel 会被宿主的 defaultModel 选项覆盖。
 */
export const BASE_PROVIDER_CONFIGS: Record<
  GeoAgentProviderId,
  Omit<GeoAgentProviderConfig, 'storageKey'>
> = {
  'openai-compatible': {
    id: 'openai-compatible',
    label: 'OpenAI-Compatible (Custom)',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-... or token',
    // 无默认模型：自定义端点使用自己的模型名，由用户手动填写或从端点加载列表。
    defaultModel: '',
    requiresBaseUrl: true,
    baseUrlPlaceholder: 'https://host/v1',
  },
  'anthropic-compatible': {
    id: 'anthropic-compatible',
    label: 'Anthropic-Compatible (Custom)',
    keyLabel: 'Anthropic API Key',
    keyPlaceholder: 'sk-ant-... or token',
    defaultModel: 'claude-opus-4-8',
    requiresBaseUrl: true,
    baseUrlPlaceholder: 'https://host',
  },
};

/**
 * 解析某 provider 的默认模型。
 *
 * @param providerId provider 标识
 * @param defaultModel 宿主的 defaultModel 选项：全局字符串、按 provider 的
 *   映射，或 undefined
 * @returns 生效的默认模型 ID；宿主值缺省或为空时回退到 provider 自身默认值
 */
export function defaultModelFor(
  providerId: GeoAgentProviderId,
  defaultModel: GeoAgentControlOptions['defaultModel'],
): string {
  const providerDefault = BASE_PROVIDER_CONFIGS[providerId].defaultModel;
  if (defaultModel === undefined) {
    return providerDefault;
  }
  // 空字符串（或空的按 provider 条目）表示“宿主没有默认模型”（如未设置的
  // 环境变量），回退到 provider 自身默认值。
  if (typeof defaultModel === 'string') {
    return defaultModel || providerDefault;
  }
  return defaultModel[providerId] || providerDefault;
}
