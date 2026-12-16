import {
  AGENT_BUILTIN_TOOL_MAP,
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODE_LABELS,
  type AdminTestRunMetricDto,
  type AdminTestSessionDto,
  type AgentBuiltinToolCode,
  type AgentPresetVersionDto,
  type AgentThinkingMode,
  type PresetTestSnapshotDto,
  type ProjectedSessionMessage,
  type TurnStateEventPayload,
} from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  AiChatComposer,
  AlertDialog,
  Button,
  EmptyState,
  InlineCallout,
  KeyValueList,
  SelectInput,
  StatusBadge,
  StepRail,
  Surface,
  Tag,
  Text,
  toast,
  type LiquidActionHostAdapter,
  type StepRailItem,
} from '@lingshu/ui';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { consumeAdminTestSessionSse } from '../../../api/admin-test-sse';
import { adminCapabilityApi } from '../../../api/capability-api';
import { formatShortDateTime, isVersionTestedSinceLastUpdate, VERSION_STATUS_META } from './agent-category';

function formatRunEndStatus(metric: AdminTestRunMetricDto): { readonly label: string; readonly tone: 'green' | 'yellow' | 'red' | 'gray' } {
  const reason = metric.turnEndReason ?? metric.status;
  switch (reason) {
    case 'COMPLETED':
      return { label: '正常完成', tone: 'green' };
    case 'MAX_STEPS_EXCEEDED':
      return { label: '达步数上限', tone: 'yellow' };
    case 'CREDIT_BUDGET_EXCEEDED':
      return { label: '达积分上限', tone: 'yellow' };
    case 'DURATION_EXCEEDED':
      return { label: '达超时上限', tone: 'yellow' };
    case 'USER_ABORTED':
    case 'CANCELLED':
      return { label: '已停止', tone: 'gray' };
    case 'WAITING':
    case 'PAUSED':
      return { label: '等待审批', tone: 'yellow' };
    case 'FAILED':
      return { label: '执行失败', tone: 'red' };
    default:
      return { label: '运行中', tone: 'gray' };
  }
}

function formatDurationSeconds(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  return `${(ms / 1000).toFixed(1)}s`;
}

export interface AgentTestRunTabProps {
  readonly agentCode: string;
  readonly versions: readonly AgentPresetVersionDto[];
  readonly initialVersion: number | null;
  readonly canManage: boolean;
  readonly onTestRunActivity: () => void;
}

/** Tab 2：平台租户真实多轮对话试跑（物理独立入口 + 双轨 SSE + 原位 HITL 审批 + 配置快照栏） */
export function AgentTestRunTab({
  agentCode,
  versions,
  initialVersion,
  canManage,
  onTestRunActivity,
}: AgentTestRunTabProps) {
  const [targetVersion, setTargetVersion] = useState<number>(
    initialVersion ?? versions[0]?.version ?? 1,
  );
  const [sessions, setSessions] = useState<readonly AdminTestSessionDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<readonly ProjectedSessionMessage[]>([]);
  const [runMetrics, setRunMetrics] = useState<readonly AdminTestRunMetricDto[]>([]);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingSteps, setStreamingSteps] = useState<readonly StepRailItem[]>([]);
  const [isStale, setIsStale] = useState(false);
  const [snapshot, setSnapshot] = useState<PresetTestSnapshotDto | null>(null);
  const [inputText, setInputText] = useState('');
  const [thinkingMode, setThinkingMode] = useState<AgentThinkingMode>('AUTO');
  const [sending, setSending] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const sseAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (initialVersion !== null) setTargetVersion(initialVersion);
  }, [initialVersion]);

  const loadSessions = useCallback(async () => {
    if (!canManage) return;
    try {
      const res = await adminCapabilityApi.listTestSessions(agentCode, targetVersion);
      setSessions(res.items);
      if (res.items.length > 0 && !res.items.some((s) => s.id === activeSessionId)) {
        setActiveSessionId(res.items[0]!.id);
      } else if (res.items.length === 0) {
        setActiveSessionId(null);
        setMessages([]);
        setSnapshot(null);
        setIsStale(false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载试跑会话失败');
    }
  }, [agentCode, targetVersion, canManage, activeSessionId]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const loadMessages = useCallback(async (sessionId: string) => {
    try {
      const detail = await adminCapabilityApi.getTestSessionMessages(agentCode, sessionId);
      setMessages(detail.messages);
      setRunMetrics(detail.runMetrics ?? []);
      setActiveTurnId(detail.activeTurn?.turnId ?? null);
      setIsStale(detail.isStale);
      setSnapshot(detail.presetSnapshot);
      setStreamingText('');
      setStreamingSteps([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载试跑消息失败');
    }
  }, [agentCode]);

  useEffect(() => {
    if (sseAbortRef.current) {
      sseAbortRef.current.abort();
      sseAbortRef.current = null;
    }
    if (!activeSessionId || !canManage) return;
    void loadMessages(activeSessionId);

    const abort = new AbortController();
    sseAbortRef.current = abort;

    void consumeAdminTestSessionSse({
      agentCode,
      sessionId: activeSessionId,
      signal: abort.signal,
      onPreviewEvent: (type, rawData) => {
        const payload = (rawData ?? {}) as Record<string, unknown>;
        if (type === 'text.delta' && typeof payload.delta === 'string') {
          setStreamingText((prev) => prev + payload.delta);
        } else if (type === 'tool.progress') {
          const stepKey = String(payload.step ?? 'step');
          const summary =
            typeof payload.summary === 'string' && payload.summary
              ? payload.summary
              : AGENT_BUILTIN_TOOL_MAP[stepKey as AgentBuiltinToolCode]?.label ?? stepKey;
          const status: StepRailItem['status'] =
            payload.status === 'done'
              ? 'complete'
              : payload.status === 'failed'
                ? 'blocked'
                : 'current';
          setStreamingSteps((prev) => {
            const exists = prev.some((s) => s.id === stepKey);
            const nextItem: StepRailItem = { id: stepKey, label: summary, status };
            return exists ? prev.map((s) => (s.id === stepKey ? nextItem : s)) : [...prev, nextItem];
          });
        }
      },
      onCommittedEvent: (_seq, type, rawData) => {
        if (type === 'snapshot.reset' || type === 'a2ui.surface' || type === 'message.committed') {
          void loadMessages(activeSessionId);
        } else if (type === 'turn.state') {
          const payload = (rawData ?? {}) as Partial<TurnStateEventPayload>;
          if (
            payload.status === 'COMPLETED' ||
            payload.status === 'CANCELLED' ||
            payload.status === 'WAITING' ||
            payload.status === 'PAUSED' ||
            payload.status === 'FAILED'
          ) {
            setStreamingText('');
            setStreamingSteps([]);
            setActiveTurnId(null);
            void loadMessages(activeSessionId);
          }
        }
      },
    });

    return () => {
      abort.abort();
      if (sseAbortRef.current === abort) {
        sseAbortRef.current = null;
      }
    };
  }, [activeSessionId, agentCode, canManage, loadMessages]);

  const handleCreateSession = async () => {
    try {
      const created = await adminCapabilityApi.createTestSession(agentCode, {
        presetVersion: targetVersion,
      });
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setIsStale(false);
      setSnapshot(created.presetSnapshot);
      setMessages([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新建试跑会话失败');
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await adminCapabilityApi.deleteTestSession(agentCode, sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setMessages([]);
      }
      toast.success('已删除试跑会话');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除试跑会话失败');
    }
  };

  const handleSend = async () => {
    const content = inputText.trim();
    if (!content || sending || isStale) return;
    setSending(true);
    try {
      let sid = activeSessionId;
      if (!sid) {
        const created = await adminCapabilityApi.createTestSession(agentCode, {
          presetVersion: targetVersion,
        });
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        setSnapshot(created.presetSnapshot);
        sid = created.id;
      }
      const res = await adminCapabilityApi.sendTestMessage(agentCode, sid, {
        content,
        thinkingMode,
      });
      setInputText('');
      setActiveTurnId(res.turnId);
      onTestRunActivity();
      await loadMessages(sid);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送试跑消息失败');
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    if (!activeTurnId) return;
    try {
      await adminCapabilityApi.cancelTestTurn(agentCode, activeTurnId);
      setActiveTurnId(null);
      toast.success('已请求停止本轮生成');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停止生成失败');
    }
  };

  const liquidAdapter = useMemo<LiquidActionHostAdapter>(
    () => ({
      canDecide: !isStale,
      readonlyMode: isStale,
      onHitlDecide: async (action) => {
        await adminCapabilityApi.decideTestApproval(agentCode, action.approvalId, {
          decision: action.decision,
          reason: action.reason,
          editedArgs: action.editedArgs,
          idempotencyKey: action.idempotencyKey,
        });
        if (activeSessionId) {
          await loadMessages(activeSessionId);
        }
        return {};
      },
    }),
    [agentCode, activeSessionId, isStale, loadMessages],
  );

  if (!canManage) {
    return (
      <EmptyState
        icon={<FlaskConical className="h-8 w-8" aria-hidden="true" />}
        title="无权使用对话试跑"
        description="您当前为只读角色，仅具备管理权限的平台管理员可发起真实对话试跑与原位审批。"
      />
    );
  }

  const currentVersionObj = versions.find((v) => v.version === targetVersion);
  const testedFresh = currentVersionObj ? isVersionTestedSinceLastUpdate(currentVersionObj) : false;

  return (
    <div className="space-y-4">
      {/* 顶部版本与会话切换条 */}
      <Surface
        tone="plain"
        border="hairline"
        radius="lg"
        padding="md"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-56">
            <SelectInput
              aria-label="选择试跑版本"
              value={String(targetVersion)}
              options={versions.map((v) => ({
                value: String(v.version),
                label: `v${v.version}（${VERSION_STATUS_META[v.status].label}）`,
              }))}
              onValueChange={(v) => setTargetVersion(Number(v))}
            />
          </div>
          {sessions.length > 0 ? (
            <div className="w-60">
              <SelectInput
                aria-label="切换试跑会话"
                value={activeSessionId ?? ''}
                options={sessions.map((s) => ({
                  value: s.id,
                  label: `${s.title}${s.isStale ? '（旧配置只读）' : ''}`,
                }))}
                onValueChange={(sid) => setActiveSessionId(sid)}
              />
            </div>
          ) : null}
          <Button type="button" variant="primary" size="sm" onClick={() => void handleCreateSession()}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            新建试跑会话
          </Button>
          {activeSessionId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDeleteConfirmOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              删除会话
            </Button>
          ) : null}
        </div>

        <StatusBadge tone={testedFresh ? 'green' : 'yellow'}>
          {testedFresh
            ? `已验证 · ${formatShortDateTime(currentVersionObj?.lastTestedAt)}`
            : '当前修改尚未试跑'}
        </StatusBadge>
      </Surface>

      {isStale ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>此会话使用旧配置，仅供查看。草稿配置已更新，旧审批已失效，请新建会话重测。</span>
            <Button type="button" variant="primary" size="sm" onClick={() => void handleCreateSession()}>
              新建试跑会话
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {/* 主试跑区 + 右侧轻量配置快照 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_320px]">
        <Surface
          tone="plain"
          border="hairline"
          radius="lg"
          padding="md"
          className="flex min-h-[480px] flex-col justify-between gap-4"
        >
          <div className="flex-1 space-y-4 overflow-y-auto pr-1">
            {messages.length === 0 && !streamingText && streamingSteps.length === 0 ? (
              <EmptyState
                icon={<FlaskConical className="h-7 w-7" aria-hidden="true" />}
                title={`开始试跑 v${targetVersion}`}
                description="试跑运行在平台独立租户下，使用真实模型路由、工具与分级 HITL 审批链路，不扣减任何商家积分。"
              />
            ) : (
              <>
                {(() => {
                  let assistantIdx = 0;
                  return messages.map((msg) => {
                    const metric = msg.role === 'assistant' ? runMetrics[assistantIdx++] : undefined;
                    const endMeta = metric ? formatRunEndStatus(metric) : null;
                    return (
                      <Surface
                        key={`${msg.seq}_${msg.role}`}
                        tone={msg.role === 'user' ? 'subtle' : 'plain'}
                        border="hairline"
                        radius="md"
                        padding="sm"
                        className="space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Tag tone={msg.role === 'user' ? 'blue' : 'gray'}>
                            {msg.role === 'user' ? '管理员' : '数字员工'}
                          </Tag>
                          <Text as="span" size="label" tone="muted">
                            {formatShortDateTime(msg.createdAt)}
                          </Text>
                        </div>
                        {msg.content ? (
                          <Text as="p" size="body" className="whitespace-pre-wrap break-words">
                            {msg.content}
                          </Text>
                        ) : null}
                        {msg.a2uiSurfaces && msg.a2uiSurfaces.length > 0 ? (
                          <A2UISurfaceRenderer frames={msg.a2uiSurfaces} adapter={liquidAdapter} />
                        ) : null}
                        {metric && endMeta ? (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <StatusBadge tone={endMeta.tone}>{endMeta.label}</StatusBadge>
                            <Text as="span" size="label" mono tone="muted">
                              {metric.stepCount}/{metric.maxSteps} 步
                            </Text>
                            <Text as="span" size="label" tone="muted">
                              {metric.thinkingMode === 'DEEP' ? '深度思考' : '自动思考'}
                            </Text>
                            <Text as="span" size="label" mono tone="muted">
                              耗时 {formatDurationSeconds(metric.totalDurationMs)}
                            </Text>
                          </div>
                        ) : null}
                      </Surface>
                    );
                  });
                })()}
                {streamingText || streamingSteps.length > 0 ? (
                  <Surface
                    tone="plain"
                    border="hairline"
                    radius="md"
                    padding="sm"
                    className="space-y-2"
                    aria-live="polite"
                  >
                    <Tag tone="blue">生成中…</Tag>
                    {streamingSteps.length > 0 ? (
                      <StepRail label="试跑执行步骤" steps={streamingSteps} />
                    ) : null}
                    {streamingText ? (
                      <Text as="p" size="body" className="whitespace-pre-wrap break-words">
                        {streamingText}
                      </Text>
                    ) : null}
                  </Surface>
                ) : null}
              </>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-end gap-2">
              <Text as="span" size="label" tone="muted">
                思考模式：
              </Text>
              <div className="w-32">
                <SelectInput
                  aria-label="试跑思考模式"
                  value={thinkingMode}
                  options={[
                    { value: 'AUTO', label: '自动思考' },
                    { value: 'DEEP', label: '深度思考' },
                  ]}
                  onValueChange={(v) => setThinkingMode(v as AgentThinkingMode)}
                />
              </div>
            </div>
            <AiChatComposer
              value={inputText}
              onChange={setInputText}
              onSend={() => void handleSend()}
              onStop={activeTurnId ? () => void handleStop() : undefined}
              isStreaming={Boolean(activeTurnId)}
              sending={sending}
              disabled={isStale}
              placeholder={
                isStale ? '旧配置会话只读，请新建会话重测…' : '输入测试指令验证提示词、工具与 HITL 审批…'
              }
            />
          </div>
        </Surface>

        {/* 右侧固化配置快照 */}
        <Surface tone="plain" border="hairline" radius="lg" padding="md" className="space-y-3 self-start">
          <Text as="h3" size="body" weight="semibold">
            当前会话配置快照
          </Text>
          {snapshot ? (
            <KeyValueList
              items={[
                { key: 'version', label: '试跑版本', value: `v${snapshot.version}（r${snapshot.configRevision}）`, mono: true },
                { key: 'profile', label: '对话路由', value: snapshot.modelProfileDisplayName },
                {
                  key: 'tools',
                  label: '启用工具',
                  value:
                    snapshot.allowedTools.length > 0
                      ? snapshot.allowedTools
                          .map((c) => AGENT_BUILTIN_TOOL_MAP[c as AgentBuiltinToolCode]?.label ?? c)
                          .join('、')
                      : '无',
                },
                {
                  key: 'connectors',
                  label: '连接器策略',
                  value: AGENT_CONNECTOR_POLICY_MODE_LABELS[snapshot.connectorPolicy.mode],
                },
                {
                  key: 'kbPolicy',
                  label: '知识库策略',
                  value: AGENT_KB_POLICY_MODE_LABELS[snapshot.kbPolicy.mode],
                },
                {
                  key: 'limits',
                  label: '最大步数 / 积分',
                  value: `${snapshot.harnessPolicy.maxSteps} 步 / ${snapshot.harnessPolicy.maxRunCredits} 点`,
                  mono: true,
                },
                {
                  key: 'memory',
                  label: '记忆与上下文',
                  value: `${snapshot.harnessPolicy.memoryEnabled ? '开启记忆' : '关闭记忆'} · 保留 ${snapshot.harnessPolicy.keepRecentMessages} 条`,
                },
                { key: 'hitl', label: 'HITL 覆写条数', value: `${snapshot.hitlOverrideCount} 条`, mono: true },
              ]}
            />
          ) : (
            <Text as="p" size="label" tone="muted">
              创建或选择试跑会话后，此处将固定展示该会话创建时的完整生效配置快照。
            </Text>
          )}
        </Surface>
      </div>
      <AlertDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title="确认删除该试跑会话？"
        description="删除后该会话的历史对话记录与配置快照将不再显示，此操作不可撤销。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={() => {
          if (activeSessionId) {
            void handleDeleteSession(activeSessionId).then(() => setDeleteConfirmOpen(false));
          }
        }}
      />
    </div>
  );
}
