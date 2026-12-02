import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ChevronDownIcon,
  CopyIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import { GeoAgentCore } from '../core/GeoAgentCore';
import type { GeoAgentMapFor, GeoAgentMapKind, GeoAgentOptionsFor } from '../core/map-binding';
import type {
  GeoAgentConversationChange,
  GeoAgentConversationEntry,
  GeoAgentControlOptions,
  GeoAgentNoteState,
  GeoAgentPlan,
  GeoAgentProviderId,
  GeoAgentState,
  GeoAgentStatusState,
} from '../core/types';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Textarea } from '../ui/textarea';
import { cn } from '../ui/utils';
import { renderMarkdownToSafeHtml } from './markdown';

interface PanelOptions extends Omit<GeoAgentControlOptions, 'mapEngine'> {
  onStateChange?: (state: GeoAgentState) => void;
  /** 面板宽度（像素）。缺省取 `panelWidth` 选项（390）。 */
  width?: number;
  /** 是否显示头部折叠按钮（默认 true）。 */
  showCollapseButton?: boolean;
  className?: string;
}

/** The map follows the engine selected by the supplied Core or mapEngine option. */
export type GeoAgentPanelProps = {
  [K in GeoAgentMapKind]: PanelOptions & { map?: GeoAgentMapFor<K> | null } & (
    | { core: GeoAgentCore<K>; mapEngine?: GeoAgentOptionsFor<K>['mapEngine'] }
    | (GeoAgentOptionsFor<K> & { core?: undefined })
  );
}[GeoAgentMapKind];

/** 根据状态种类返回对应徽章外观（variant）。 */
function statusVariant(kind: string): ComponentProps<typeof Badge>['variant'] {
  switch (kind) {
    case 'connected':
      return 'success';
    case 'setup':
      return 'warning';
    case 'error':
      return 'destructive';
    default:
      return 'secondary';
  }
}

/**
 * 单条对话条目视图：显示角色标签与内容。内容可按 markdown 渲染
 * （先经 DOMPurify 消毒）或按纯文本换行展示。
 *
 * memo 化是流式渲染性能的关键：core 的 updateEntry 会原地改写条目内容
 * （对象引用不变），增量更新路径对被更新的条目做浅拷贝产生新引用，
 * 其余条目保持引用稳定，因此每个文本增量只重渲染正在输出的那一条，
 * 而不是对整个会话逐条重跑 marked + DOMPurify。
 */
const ConversationEntryView = memo(function ConversationEntryView({
  entry,
  roleLabel,
}: {
  entry: GeoAgentConversationEntry;
  roleLabel: string;
}) {
  return (
    <div
      data-testid="geoagent-entry"
      data-role={entry.role}
      className="border-border/70 border-b py-2 last:border-b-0 last:pb-0"
    >
      <div className="text-muted-foreground mb-0.5 text-[11px] font-extrabold tracking-wide uppercase">
        {roleLabel}
      </div>
      {entry.markdown ? (
        // markdown 模式：先渲染再消毒，结果交给 dangerouslySetInnerHTML 是安全的。
        <div
          className="geoagent-md"
          data-testid="geoagent-entry-markdown"
          dangerouslySetInnerHTML={{ __html: renderMarkdownToSafeHtml(entry.content) }}
        />
      ) : (
        // 纯文本模式：保留换行并允许断词。
        <div className="text-[13px] break-words whitespace-pre-wrap">{entry.content}</div>
      )}
    </div>
  );
});

/**
 * GeoAgent 的 React 聊天面板：完全基于 shadcn/ui 组件构建，架在无头
 * （headless）的 {@link GeoAgentCore} 之上。可渲染到任意位置（侧栏、
 * portal、停靠列）——地图工具接线、provider 持久化与智能体运行生命周期
 * 都由 core 负责。
 */
export function GeoAgentPanel({
  core: controlledCore,
  map,
  onStateChange,
  width,
  showCollapseButton = true,
  className,
  ...options
}: GeoAgentPanelProps) {
  // 传入 core 就复用，否则自行持有；options 仅在挂载时捕获一次。
  const [ownedCore] = useState(() => new GeoAgentCore<GeoAgentMapKind>(options));
  const core = controlledCore ?? ownedCore;

  // 从 core 的当前快照初始化各状态，避免首帧闪烁。
  const [state, setState] = useState<GeoAgentState>(() => core.getState());
  const [entries, setEntries] = useState(() => core.getConversation());
  const [status, setStatus] = useState<GeoAgentStatusState>(() => core.getStatus());
  const [note, setNote] = useState<GeoAgentNoteState>(() => core.getNote());
  const [apiKey, setApiKey] = useState(() => core.getCommittedApiKey());
  const [prompt, setPrompt] = useState('');
  // 模型列表：点击「加载模型」后从兼容端点拉取，成功后展示下拉选择。
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const modelsRequestRef = useRef<AbortController | null>(null);
  // 任务计划区块展开状态：默认收起；有步骤进行中时自动展开一次，
  // 之后尊重用户手动收起（绝不自动收起）。
  const [planOpen, setPlanOpen] = useState(false);
  // 未完成配置时默认展开设置区，方便用户先填 key。
  const [settingsOpen, setSettingsOpen] = useState(() => !core.isConfigured());
  // Earth Engine 区块：缺少凭据（OAuth Client ID / access token 都没有）或
  // 还没有项目 ID 时默认展开，引导用户先完成配置。
  const [earthEngineOpen, setEarthEngineOpen] = useState(() => {
    const ee = core.options.earthEngine;
    const hasCredentials = !!(ee?.oauthClientId?.trim() || ee?.accessToken?.trim());
    return hasCredentials === false || !core.getEarthEngineProjectId();
  });
  const [earthEngineProjectId, setEarthEngineProjectId] = useState(
    () => core.getEarthEngineProjectId(),
  );

  const logRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  // 用 ref 持有 onStateChange 回调，使订阅 effect 无需因回调更新而重新绑定。
  const onStateChangeRef = useRef(onStateChange);
  // 记录上一帧的「已配置」状态，用于识别配置完成的边沿。
  const wasConfiguredRef = useRef(core.isConfigured());

  // 每次渲染都同步最新回调到 ref（直接赋值，非 effect）。
  onStateChangeRef.current = onStateChange;

  const provider = core.providerConfig(state.providerId);
  const providerConfigs = core.providerConfigs();
  const configured = core.isConfigured();
  const busy = state.busy;
  // Earth Engine 设置区是否渲染：仅当配置了 earthEngine 且未被显式禁用时显示。
  const earthEngineEnabled = !!core.options.earthEngine && core.options.earthEngine.enabled !== false;
  // 任务计划快照（agent 经 create_plan / update_plan_step 经 state.data.plan 推送）。
  const plan = (state.data as { plan?: GeoAgentPlan | null } | undefined)?.plan;
  const planHasActive = !!plan?.steps.some((step) => step.status === 'in_progress');

  // Core 对更新条目生成新引用；完整快照保留同一帧所有条目的变化。
  const applyConversation = useCallback(
    (_change: GeoAgentConversationChange, next: GeoAgentConversationEntry[]) => {
      setEntries(next);
    },
    [],
  );

  // 流式输出期间 core 对每个文本增量都广播一次 update；rAF 合帧把一帧内
  // 的多次更新折叠成一次应用。用最后一次变更类型 + 最后一次全量快照即可
  // 完整表达结果（快照始终是 core 的当前全量状态）。
  const pendingChangeRef = useRef<GeoAgentConversationChange | null>(null);
  const pendingSnapshotRef = useRef<GeoAgentConversationEntry[]>([]);
  const conversationRafRef = useRef<number | null>(null);

  const scheduleConversation = useCallback(
    (change: GeoAgentConversationChange, next: GeoAgentConversationEntry[]) => {
      pendingChangeRef.current = change;
      pendingSnapshotRef.current = next;
      if (conversationRafRef.current !== null) {
        return;
      }
      conversationRafRef.current = requestAnimationFrame(() => {
        conversationRafRef.current = null;
        const pendingChange = pendingChangeRef.current;
        pendingChangeRef.current = null;
        if (pendingChange) {
          applyConversation(pendingChange, pendingSnapshotRef.current);
        }
      });
    },
    [applyConversation],
  );

  // 订阅 core 的各路事件流（对话、状态徽章、配置提示、整体状态）。
  useEffect(() => {
    let modelsVersion = core.getModelsConfigVersion();
    const resetModels = () => {
      modelsRequestRef.current?.abort();
      modelsRequestRef.current = null;
      setModels([]);
      setModelsLoading(false);
    };
    resetModels();
    const onConversation = (change: GeoAgentConversationChange, next: ReturnType<GeoAgentCore['getConversation']>) => {
      scheduleConversation(change, next);
    };
    const onStatus = (next: GeoAgentStatusState) => setStatus(next);
    const onNote = (next: GeoAgentNoteState) => setNote(next);
    const onStateChange = (event: { state: GeoAgentState }) => {
      const version = core.getModelsConfigVersion();
      if (version !== modelsVersion) {
        modelsVersion = version;
        resetModels();
      }
      // 同步 core 状态到 React，同时透传给宿主的 onStateChange 回调。
      setState(event.state);
      onStateChangeRef.current?.(event.state);
    };
    core.onConversation(onConversation);
    core.onStatus(onStatus);
    core.onNote(onNote);
    core.on('statechange', onStateChange);
    // 订阅不会重放历史；更换 core 时主动读取完整快照。
    setState(core.getState());
    setEntries(core.getConversation());
    setStatus(core.getStatus());
    setNote(core.getNote());
    setApiKey(core.getCommittedApiKey());
    setEarthEngineProjectId(core.getEarthEngineProjectId());
    setSettingsOpen(!core.isConfigured());
    const ee = core.options.earthEngine;
    setEarthEngineOpen(!(ee?.oauthClientId?.trim() || ee?.accessToken?.trim()) || !core.getEarthEngineProjectId());
    setPrompt('');
    wasConfiguredRef.current = core.isConfigured();

    // 卸载时解除全部订阅，并取消尚未触发的合帧，避免卸载后 setState。
    return () => {
      pendingChangeRef.current = null;
      pendingSnapshotRef.current = [];
      modelsRequestRef.current?.abort();
      modelsRequestRef.current = null;
      core.offConversation(onConversation);
      core.offStatus(onStatus);
      core.offNote(onNote);
      core.off('statechange', onStateChange);
      if (conversationRafRef.current !== null) {
        cancelAnimationFrame(conversationRafRef.current);
        conversationRafRef.current = null;
      }
    };
  }, [core, scheduleConversation]);

  // 挂载/更新时绑定地图，卸载时解绑。
  useEffect(() => {
    if (!map) {
      return;
    }
    core.attach(map);
    // attach() 会重新加载已提交的 key（来自 storage、apiKeys 或部署默认值）
    // —— 把它同步进输入框以便用户看到当前值。
    setApiKey(core.getCommittedApiKey());
    return () => core.detach();
  }, [core, map]);

  // 面板卸载时释放自建的 core（外部传入的 core 归属宿主，不在此释放）。
  useEffect(
    () => () => {
      if (!controlledCore) {
        core.dispose();
      }
    },
    [core, controlledCore],
  );

  // 跟随对话更新，把日志滚动到最新条目。
  useEffect(() => {
    const log = logRef.current;
    if (log) {
      log.scrollTop = log.scrollHeight;
    }
  }, [entries]);

  // 宿主通过 setState 切换 provider 时，也同步 key，避免旧输入被提交给新 provider。
  useEffect(() => {
    setApiKey(core.getCommittedApiKey());
  }, [core, state.providerId]);

  // 首次完成配置时自动收起设置区（与命令式控件相同的边沿规则：
  // 绝不自动展开，尊重用户手动重新展开的操作）。
  useEffect(() => {
    if (configured && !wasConfiguredRef.current) {
      setSettingsOpen(false);
    }
    wasConfiguredRef.current = configured;
  }, [state, configured, core]);

  // 有步骤进入 in_progress 时自动展开计划区块一次：用 ref 记录上一帧的
  // 活跃状态，只在边沿触发；用户随后手动收起不会再被顶开。
  const planHadActiveRef = useRef(false);
  useEffect(() => {
    if (planHasActive && !planHadActiveRef.current) {
      setPlanOpen(true);
    }
    planHadActiveRef.current = planHasActive;
  }, [planHasActive]);

  // 一轮对话结束（busy -> idle）时把焦点还给 prompt，用户无需再用鼠标点选；
  // 用户正在其它输入字段里编辑时不抢焦点。
  const wasBusyRef = useRef(false);
  useEffect(() => {
    if (wasBusyRef.current && !busy && configured) {
      const active = document.activeElement;
      const editingOtherField =
        !!active &&
        active !== document.body &&
        active !== promptRef.current &&
        /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
      if (!editingOtherField) {
        promptRef.current?.focus({ preventScroll: true });
      }
    }
    wasBusyRef.current = busy;
  }, [busy, configured]);

  /** 提交提示词：空文本或 agent 忙碌时忽略；发出后清空输入框。 */
  const submitPrompt = (): void => {
    const text = prompt.trim();
    if (!text || busy) {
      return;
    }
    // 发送为异步操作，面板不 await，交给 core 内部管理运行状态。
    void core.sendPrompt(text);
    setPrompt('');
  };

  /**
   * 从端点拉取模型列表：成功后展示下拉选择；端点未返回模型时提示，
   * 请求失败时直接展示 core 抛出的本地化错误信息。
   */
  const loadModels = async (): Promise<void> => {
    if (modelsLoading || busy) return;
    modelsRequestRef.current?.abort();
    const controller = new AbortController();
    modelsRequestRef.current = controller;
    const version = core.getModelsConfigVersion();
    const isCurrent = () => modelsRequestRef.current === controller &&
      !controller.signal.aborted && core.getModelsConfigVersion() === version;
    setModelsLoading(true);
    try {
      const list = await core.fetchAvailableModels(controller.signal);
      if (!isCurrent()) return;
      setModels(list);
      setNote(
        list.length === 0
          ? { text: core.translate('noteModelsEmpty'), kind: 'info' }
          : { text: core.translate('noteModelsLoaded', { count: list.length }), kind: 'success' },
      );
    } catch (error) {
      if (!isCurrent()) return;
      setModels([]);
      setNote({ text: error instanceof Error ? error.message : String(error), kind: 'error' });
    } finally {
      if (modelsRequestRef.current === controller) {
        modelsRequestRef.current = null;
        setModelsLoading(false);
      }
    }
  };

  /**
   * 提示词输入框键盘处理：
   * - Ctrl+Enter 插入换行；裸 Enter 发送；上下方向键在历史记录间回溯。
   * - isComposing 检查避免中文等 IME 组合输入被误当作回车提交。
   */
  const handlePromptKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const textarea = promptRef.current;
    // Ctrl+Enter：在光标处插入换行符，并把新文本同步回受控 state。
    if (event.key === 'Enter' && event.ctrlKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (textarea) {
        textarea.setRangeText('\n', textarea.selectionStart, textarea.selectionEnd, 'end');
        setPrompt(textarea.value);
      }
      return;
    }
    // 裸 Enter（无修饰键、非 IME 组合中）：直接发送提示词。
    if (
      event.key === 'Enter' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submitPrompt();
      return;
    }
    // 上/下方向键：回溯输入历史（historyUp/historyDown 返回 null 表示到头了）。
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (!textarea) {
        return;
      }
      const next =
        event.key === 'ArrowUp'
          ? core.historyUp(prompt, textarea.selectionStart, textarea.selectionEnd)
          : core.historyDown(prompt, textarea.selectionStart, textarea.selectionEnd);
      if (next === null) {
        return;
      }
      event.preventDefault();
      setPrompt(next);
      // 等受控值渲染后，把光标移到回填文本的末尾。
      requestAnimationFrame(() => {
        textarea.setSelectionRange(next.length, next.length);
      });
    }
  };

  // 折叠状态的面板不渲染任何内容 —— 停靠面板会从容器中直接消失，
  // 直到宿主调用 expand()/设置 collapsed={false}。
  if (state.collapsed) {
    return null;
  }

  // 面板宽度优先级：width prop > panelWidth 选项 > 默认 390。
  const panelWidth = width ?? options.panelWidth ?? 390;

  return (
    <div
      data-testid="geoagent-panel"
      className={cn(
        'bg-background text-foreground flex h-full min-h-0 w-full flex-col overflow-hidden text-[13px]',
        className,
      )}
      style={{ width: `${panelWidth}px` }}
    >
      {/* 头部 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
        <span className="truncate text-sm font-semibold">{options.title ?? 'GeoAgent'}</span>
        <div className="flex items-center gap-1.5">
          <Badge data-testid="geoagent-status" variant={statusVariant(status.kind)}>
            {status.text}
          </Badge>
          {showCollapseButton && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={core.translate('closeButtonLabel')}
              title={core.translate('closeButtonLabel')}
              onClick={() => core.collapse()}
            >
              <XIcon />
            </Button>
          )}
        </div>
      </div>

      {/* 提供商与模型设置 */}
      <Collapsible
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        className="shrink-0 border-b"
      >
        <CollapsibleTrigger
          className="hover:bg-accent/60 flex w-full items-center gap-1 px-3 py-2 text-xs font-semibold"
          data-testid="geoagent-settings-summary"
        >
          <ChevronDownIcon
            className={cn('size-3.5 transition-transform', !settingsOpen && '-rotate-90')}
          />
          {core.translate('settingsSummary')}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid gap-2.5 px-3 pt-0.5 pb-3">
            <Label className="flex-col items-start gap-1">
              {core.translate('providerLabel')}
              <Select
                value={state.providerId}
                onValueChange={(value) => {
                  // 切换提供商后重新读取该提供商已提交的 key 回填输入框。
                  core.switchProvider(value as GeoAgentProviderId);
                  setApiKey(core.getCommittedApiKey());
                  // 切换提供商后旧端点的模型列表不再适用。
                  setModels([]);
                }}
              >
                <SelectTrigger data-testid="geoagent-provider" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.values(providerConfigs).map((config) => (
                    <SelectItem key={config.id} value={config.id}>
                      {config.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Label>

            <Label className="flex-col items-start gap-1" htmlFor="geoagent-panel-api-key">
              {core.localizedApiKeyLabel(state.providerId)}
              <Input
                id="geoagent-panel-api-key"
                data-testid="geoagent-api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                placeholder={provider.keyPlaceholder}
                onChange={(event) => {
                  // 输入过程先标记为“已编辑”，提交则留到 blur / Enter。
                  setApiKey(event.target.value);
                  core.setApiKeyEdited(event.target.value);
                }}
                onBlur={() => core.commitApiKey(apiKey)}
                onKeyDown={(event) => {
                  // Enter（非 IME 组合中）也可提交 API key。
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    core.commitApiKey(apiKey);
                  }
                }}
              />
            </Label>

            {/* 仅当当前提供商需要自定义 Base URL 时显示该输入项（如 OpenAI 兼容端点）。 */}
            {provider.requiresBaseUrl && (
              <Label className="flex-col items-start gap-1" htmlFor="geoagent-panel-base-url">
                {core.translate('baseUrlLabel')}
                <Input
                  id="geoagent-panel-base-url"
                  data-testid="geoagent-base-url"
                  autoComplete="off"
                  value={state.baseUrl}
                  placeholder={provider.baseUrlPlaceholder || 'https://host/v1'}
                  onChange={(event) => core.setBaseUrl(event.target.value)}
                />
              </Label>
            )}

            <div className="grid gap-1">
              <Label htmlFor="geoagent-panel-model">{core.translate('modelLabel')}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="geoagent-panel-model"
                  data-testid="geoagent-model"
                  autoComplete="off"
                  value={state.modelId}
                  placeholder={provider.defaultModel || core.translate('modelNamePlaceholder')}
                  onChange={(event) => core.setModelId(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="geoagent-load-models"
                  disabled={busy || !provider.defaultModel}
                  title={
                    provider.defaultModel
                      ? undefined
                      : core.translate('noteEnterCustomModelId')
                  }
                  onClick={() => core.applyLatestModel()}
                >
                  {core.translate('useLatestButton')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="geoagent-fetch-models"
                  disabled={busy || modelsLoading}
                  title={core.translate('loadModelsButton')}
                  onClick={() => void loadModels()}
                >
                  <RefreshCwIcon className={cn(modelsLoading && 'animate-spin')} />
                  {core.translate('loadModelsButton')}
                </Button>
              </div>
              {/* 加载成功后展示模型下拉，选中即写入模型输入框并持久化。 */}
              {models.length > 0 && (
                <Select onValueChange={(value) => core.setModelId(value)}>
                  <SelectTrigger data-testid="geoagent-model-list" className="w-full">
                    <SelectValue placeholder={core.translate('loadModelsButton')} />
                  </SelectTrigger>
                  <SelectContent>
                    {models.map((model) => (
                      <SelectItem key={model} value={model}>
                        {model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* 配置提示/成功/错误消息（aria-live 保证屏幕阅读器可感知）。 */}
            {note.text && (
              <div
                data-testid="geoagent-config-note"
                className={cn(
                  'rounded-md px-2 py-1 text-xs',
                  note.kind === 'success' && 'bg-primary/10 text-primary',
                  note.kind === 'info' && 'bg-muted text-muted-foreground',
                  note.kind === 'error' && 'bg-destructive/10 text-destructive',
                )}
                aria-live="polite"
              >
                {note.text}
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>

      {/* Earth Engine 设置 */}
      {earthEngineEnabled && (
        <Collapsible
          open={earthEngineOpen}
          onOpenChange={setEarthEngineOpen}
          className="shrink-0 border-b"
        >
          <CollapsibleTrigger className="hover:bg-accent/60 flex w-full items-center gap-1 px-3 py-2 text-xs font-semibold">
            <ChevronDownIcon
              className={cn('size-3.5 transition-transform', !earthEngineOpen && '-rotate-90')}
            />
            {core.translate('earthEngineSummary')}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="grid gap-2 px-3 pt-0.5 pb-3">
              <Label className="flex-col items-start gap-1" htmlFor="geoagent-panel-ee-project">
                {core.translate('earthEngineProjectLabel')}
                <Input
                  id="geoagent-panel-ee-project"
                  data-testid="geoagent-ee-project-id"
                  autoComplete="off"
                  value={earthEngineProjectId}
                  placeholder="Earth Engine project"
                  onChange={(event) => {
                    // 本地受控值与 core 设置同步更新，保证状态文本即时反映。
                    setEarthEngineProjectId(event.target.value);
                    core.setEarthEngineSettings({ projectId: event.target.value });
                  }}
                />
              </Label>
              {/* Earth Engine 鉴权/初始化状态说明文本。 */}
              <div
                data-testid="geoagent-earth-engine-status"
                className="text-muted-foreground text-xs leading-relaxed"
              >
                {core.getEarthEngineStatusText()}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* 权限开关 */}
      {options.showPermissionToggles && (
        <div
          className="grid shrink-0 gap-1.5 border-b px-3 py-2"
          aria-label={core.translate('permissionRowLabel')}
        >
          <Label className="items-center">
            <Checkbox
              data-testid="geoagent-allow-code"
              checked={state.allowCodeExecution}
              onCheckedChange={(checked) => core.setAllowCodeExecution(checked === true)}
            />
            {core.translate('permissionCodeLabel')}
          </Label>
          <Label className="items-center">
            <Checkbox
              data-testid="geoagent-allow-destructive"
              checked={state.allowDestructiveTools}
              onCheckedChange={(checked) => core.setAllowDestructiveTools(checked === true)}
            />
            {core.translate('permissionDestructiveLabel')}
          </Label>
        </div>
      )}

      {/* 任务计划进度：agent 经 create_plan / update_plan_step 维护，经
          state.data.plan 推送。默认收起，点标题展开/收起；有步骤进行中时
          自动展开一次。无计划时整块不渲染。 */}
      {plan && plan.steps.length > 0 && (
        <Collapsible
          open={planOpen}
          onOpenChange={setPlanOpen}
          className="shrink-0 border-b"
          data-testid="geoagent-plan"
        >
          <CollapsibleTrigger
            className="hover:bg-accent/60 flex w-full items-center gap-1 px-3 py-2 text-xs font-semibold"
            data-testid="geoagent-plan-toggle"
          >
            <ChevronDownIcon
              className={cn('size-3.5 transition-transform', !planOpen && '-rotate-90')}
            />
            <span>{core.translate('planLabel')}</span>
            <span className="text-muted-foreground ml-auto font-normal">
              {core.translate('planProgress', {
                done: plan.steps.filter((step) => step.status === 'done').length,
                total: plan.steps.length,
              })}
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="grid gap-1 px-3 pt-0.5 pb-3">
              {plan.steps.map((step) => (
                <li
                  key={step.id}
                  data-testid={`geoagent-plan-step-${step.id}`}
                  data-status={step.status}
                  className="flex items-start gap-2 text-[13px]"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      step.status === 'done' && 'bg-primary',
                      step.status === 'in_progress' && 'animate-pulse bg-blue-500',
                      step.status === 'failed' && 'bg-destructive',
                      step.status === 'pending' && 'bg-muted-foreground/40',
                    )}
                  />
                  <span
                    className={cn(
                      'break-words',
                      step.status === 'done' && 'text-muted-foreground line-through',
                    )}
                  >
                    {step.title}
                    {step.note && (
                      <span className="text-muted-foreground"> — {step.note}</span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* 对话日志 */}
      <div
        ref={logRef}
        data-testid="geoagent-log"
        aria-live="polite"
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
      >
        {entries.map((entry) => (
          <ConversationEntryView
            key={entry.id}
            entry={entry}
            roleLabel={core.roleLabel(entry.role)}
          />
        ))}
      </div>

      {/* 提示词表单 */}
      <form
        className="shrink-0 border-t px-3 pt-2 pb-2.5"
        data-testid="geoagent-form"
        onSubmit={(event) => {
          // 阻止原生表单提交导致的页面刷新，改走 submitPrompt。
          event.preventDefault();
          submitPrompt();
        }}
      >
        <Label htmlFor="geoagent-panel-prompt">{core.translate('promptLabel')}</Label>
        <Textarea
          id="geoagent-panel-prompt"
          ref={promptRef}
          data-testid="geoagent-prompt"
          className="mt-1 min-h-16"
          value={prompt}
          // 运行期间输入框保持可用（Send 仍禁用），焦点不会因 disabled 丢失。
          disabled={!configured}
          placeholder={
            configured
              ? core.translate('promptPlaceholder')
              : core.blockedPromptHint(configured)
          }
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handlePromptKeyDown}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* 发送按钮：忙碌、无输入或未配置时禁用；未配置时 title 提示原因。 */}
          <Button
            type="submit"
            data-testid="geoagent-send"
            disabled={busy || !prompt.trim() || !configured}
            title={configured ? undefined : core.sendBlockedHint()}
          >
            <SendIcon />
            {core.translate('sendButton')}
          </Button>
          {/* 取消按钮：仅在运行中且尚未请求过取消时可用。 */}
          <Button
            type="button"
            variant="secondary"
            data-testid="geoagent-cancel"
            disabled={!busy || core.isCancelRequested()}
            onClick={() => core.cancelActiveRun()}
          >
            <SquareIcon />
            {core.translate('cancelButton')}
          </Button>
          {/* 复制按钮：对话为空时禁用；把整段对话复制为 markdown 文本。 */}
          <Button
            type="button"
            variant="secondary"
            data-testid="geoagent-copy"
            disabled={entries.length === 0}
            onClick={() => void core.copyConversationAsMarkdown()}
          >
            <CopyIcon />
            {core.translate('copyMarkdownButton')}
          </Button>
        </div>
      </form>
    </div>
  );
}
