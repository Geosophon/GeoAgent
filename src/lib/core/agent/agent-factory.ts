/**
 * Agent 工厂：provider 模型客户端创建（按需动态加载 SDK）、配置签名缓存、
 * 重建时的会话迁移与快照存取。从 GeoAgentCore 抽出；配置校验与工具解析
 * 留在 core，工厂只负责「给一份定型的构建输入，返回可用的 Agent」。
 */
import {
  Agent,
  type Model,
  type Snapshot,
  type Tool,
} from '@strands-agents/sdk';
import { withDeepSeekReasoningPassback } from '../llm/deepseek-reasoning-fetch';
import { BROWSER_MAP_SYSTEM_PROMPT, codeExecutionPrompt, engineCapabilityPrompt } from '../prompts';
import { BrowserSessionStorage } from '../session/browser-session-storage';
import type { GeoAgentProviderId } from '../types';

/** 一次 agent 构建所需的定型输入（由 core 校验后组装）。 */
export interface AgentBuildInput {
  providerId: GeoAgentProviderId;
  modelId: string;
  apiKey: string;
  baseUrl: string;
  allowCodeExecution: boolean;
  /** 本轮可用的工具清单（core 已合并地图工具与 customTools）。 */
  tools: Tool[];
  /** 引擎类型（system prompt 的能力/代码执行段按它感知生成）。 */
  engineKind: string | undefined;
  arcgisViewKind: 'map' | 'scene' | undefined;
  /** 宿主自定义 system prompt（已 trim，可为空串）。 */
  customSystemPrompt: string;
  /** 参与配置签名的 base URL（provider 不要求 base URL 时 core 传空串）。 */
  signatureBaseUrl?: string;
  /** 运行的中止信号；模型加载完成后检查，尽早放弃已取消的构建。 */
  signal?: AbortSignal;
  /**
   * 可选的模型客户端创建钩子：core 注入它以保留「按实例 mock 创建」的
   * 测试入口；缺省时工厂用自己的 createProviderModel。
   */
  createModel?: (
    providerId: GeoAgentProviderId,
    modelId: string,
    apiKey: string,
    baseUrl: string,
  ) => Promise<Model>;
}

/** 工厂依赖的宿主函数。 */
export interface AgentFactoryDeps {
  /** base URL 归一化（去尾斜杠等）。 */
  normalizeBaseUrl(url: string): string;
}

/** 会话快照持久化配置。 */
export interface AgentSessionPersistOptions {
  persistAgentSession: boolean;
  storagePrefix: string;
}

/** 单个 GeoAgentCore 实例的 agent 构建与会话快照管理器。 */
export class AgentFactory {
  /** 缓存的 agent 实例；配置签名变化后重建。 */
  private agent: Agent | null = null;
  /** 创建当前 agent 时的配置签名，用于判断缓存实例是否仍然有效。 */
  private signature = '';
  /** 重建时暂存的旧 agent，供会话迁移（只取 messages/state）。 */
  private previousAgentForMigration: Agent | null = null;
  /** agent 会话快照的存储后端（惰性创建）。 */
  private sessionStore: BrowserSessionStorage | null = null;

  /** 快照在存储里的相对键。 */
  private static readonly SNAPSHOT_KEY = 'snapshot_latest';

  /** 当前缓存的 agent（core 取消运行时需要触达它）。 */
  get current(): Agent | null {
    return this.agent;
  }

  /** 失效缓存 agent：下次 getAgent 必然重建（地图重新绑定、配置变化等）。 */
  invalidate(): void {
    this.agent = null;
    this.signature = '';
  }

  /** 请求缓存的 agent 中止进行中的推理循环。 */
  cancelAgent(): void {
    this.agent?.cancel();
  }

  /**
   * 取得可用的 Agent 实例：配置签名一致时复用缓存；否则按输入重建
   * （system prompt 按引擎与权限开关组装），并做会话迁移 / 快照恢复。
   */
  async getAgent(
    input: AgentBuildInput,
    deps: AgentFactoryDeps,
    persist: AgentSessionPersistOptions,
  ): Promise<Agent> {
    // 配置签名：签名一致即可复用缓存实例；key/model/baseUrl/权限任一变化都会
    // 触发重建（provider.requiresBaseUrl 为假时 base URL 不参与签名——由
    // core 在组装输入时决定 baseUrl 是否参与）。
    const signature = JSON.stringify({
      providerId: input.providerId,
      modelId: input.modelId,
      baseUrl: input.signatureBaseUrl ?? input.baseUrl,
      apiKey: input.apiKey,
      allowCodeExecution: input.allowCodeExecution,
    });
    if (this.agent && this.signature === signature) {
      return this.agent;
    }
    // 即将重建：暂存旧 agent，供会话迁移（只取 messages/state）。
    this.previousAgentForMigration = this.agent;

    // system prompt 分段拼装：基础段 + 引擎能力段 + （启用时的）代码执行段 +
    // 宿主自定义段，过滤空段后以空行连接。
    const systemPromptParts = [
      BROWSER_MAP_SYSTEM_PROMPT,
      engineCapabilityPrompt(input.engineKind, input.arcgisViewKind),
      input.allowCodeExecution
        ? codeExecutionPrompt(input.engineKind, input.arcgisViewKind)
        : '',
      input.customSystemPrompt,
    ].filter(Boolean);
    const systemPrompt = systemPromptParts.join('\n\n');
    const model = input.createModel
      ? await input.createModel(input.providerId, input.modelId, input.apiKey, input.baseUrl)
      : await this.createProviderModel(
          input.providerId,
          input.modelId,
          input.apiKey,
          input.baseUrl,
          deps,
        );
    input.signal?.throwIfAborted();
    const agent = new Agent({
      name: 'Web GeoAgent Browser',
      model,
      systemPrompt,
      tools: input.tools,
      // 关闭 SDK 自带的控制台打印；工具串行执行，保证地图操作的时序可预期。
      printer: false,
      toolExecutor: 'sequential',
    });
    this.agent = agent;

    // 会话记忆恢复：重建时从上一个 agent 迁移对话；首建时从 storage 读取
    // 上次运行的快照。只迁移 messages/state，不回灌旧的 systemPrompt 与
    // modelState——新 agent 的 prompt 与模型配置必须以当前配置为准。
    const store = this.sessionStoreFor(persist);
    if (store) {
      if (this.previousAgentForMigration) {
        try {
          const migrated = this.previousAgentForMigration.takeSnapshot({ include: ['messages', 'state'] });
          agent.loadSnapshot(migrated);
        } catch {
          // 迁移失败不阻塞新 agent；对话从头开始。
        }
        this.previousAgentForMigration = null;
      } else {
        await this.restoreAgentSession(agent, store);
      }
    }
    this.signature = signature;
    return agent;
  }

  /** 每轮 invocation 成功结束后，把当前对话写回 storage。 */
  async saveSession(agent: Agent, persist: AgentSessionPersistOptions): Promise<void> {
    const store = this.sessionStoreFor(persist);
    if (!store) return;
    try {
      const snapshot = agent.takeSnapshot({ include: ['messages', 'state'] });
      await store.write(
        AgentFactory.SNAPSHOT_KEY,
        new TextEncoder().encode(JSON.stringify(snapshot)),
      );
    } catch {
      // 保存失败不影响本轮回答的展示。
    }
  }

  /**
   * 创建 provider 对应的模型客户端实例；模型实现按需动态加载，
   * 避免把未使用的 provider SDK 打进主包。
   */
  async createProviderModel(
    providerId: GeoAgentProviderId,
    modelId: string,
    apiKey: string,
    baseUrl: string,
    deps: AgentFactoryDeps,
  ): Promise<Model> {
    if (providerId === 'openai-compatible') {
      const { OpenAIModel } = await import('@strands-agents/sdk/models/openai');
      return new OpenAIModel({
        api: 'chat',
        modelId,
        apiKey,
        clientConfig: {
          // 浏览器端直连需要显式放行 SDK 的“仅在服务端使用”限制。
          dangerouslyAllowBrowser: true,
          baseURL: deps.normalizeBaseUrl(baseUrl),
          // DeepSeek 思考模式要求把 assistant 的 reasoning_content 传回 API，
          // 而 strands SDK 的 chat 适配器会丢弃它；在 fetch 层透明补齐。
          fetch: withDeepSeekReasoningPassback(),
        },
      });
    }
    if (providerId === 'anthropic-compatible') {
      const { AnthropicModel } = await import('@strands-agents/sdk/models/anthropic');
      return new AnthropicModel({
        modelId,
        apiKey,
        // Anthropic-compatible 网关同样可以指向自建 base URL，与
        // OpenAI-compatible 端点一致。
        clientConfig: {
          dangerouslyAllowBrowser: true,
          baseURL: deps.normalizeBaseUrl(baseUrl),
        },
      });
    }
    throw new Error(`Unsupported browser provider: ${providerId}`);
  }

  /** 返回 agent 会话快照的存储；未开启持久化时返回 null。 */
  private sessionStoreFor(persist: AgentSessionPersistOptions): BrowserSessionStorage | null {
    if (!persist.persistAgentSession) return null;
    if (!this.sessionStore) {
      this.sessionStore = new BrowserSessionStorage(
        globalThis.sessionStorage ?? null,
        persist.storagePrefix + '.agent-session',
      );
    }
    return this.sessionStore;
  }

  /** 从 storage 读取上次运行的快照并恢复进 agent；读取失败静默跳过。 */
  private async restoreAgentSession(agent: Agent, store: BrowserSessionStorage): Promise<void> {
    try {
      const raw = await store.read(AgentFactory.SNAPSHOT_KEY);
      if (!raw) return;
      const snapshot = JSON.parse(new TextDecoder().decode(raw)) as Snapshot;
      agent.loadSnapshot(snapshot);
    } catch {
      // 快照损坏或版本不兼容：忽略，对话从头开始。
    }
  }
}
