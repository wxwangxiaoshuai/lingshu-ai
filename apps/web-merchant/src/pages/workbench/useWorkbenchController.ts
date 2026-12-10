import {
  AGENT_KERNEL_INVARIANTS,
  formatAgentToolStepLabel,
  type A2UIUserAction,
  type A2UIV1Message,
  type AgentRunId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type AgentThinkingMode,
  type ComplianceAnnotationItem,
  type FileId,
  type LiquidActionSpec,
  type ProjectedSessionMessage,
  type SessionId,
  type SseDonePayload,
  type StoreId,
} from '@lingshu/shared';
import { toast } from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { merchantComplianceApi } from '../../api/compliance-api';
import { consumeAgentRunSse } from '../../api/sse-stream';
import type { UploadedAttachmentItem } from './WorkbenchComposer';
import type { StreamingAssistantState } from './WorkbenchMessageFeed';
import { shouldResetWorkbenchOnStoreSwitch } from './workbench-rules';

interface ComposerDraft {
  readonly text: string;
  readonly skills: readonly AgentSkillItemDto[];
  readonly attachments: readonly UploadedAttachmentItem[];
  readonly thinkingMode: AgentThinkingMode;
}

const EMPTY_DRAFT: ComposerDraft = { text: '', skills: [], attachments: [], thinkingMode: 'AUTO' };

function makeClientKey(prefix: string): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

/** 商家端多会话 AI 工作台核心控制器（会话状态机、草稿暂存、SSE 续流与 rAF 批合并、5 类动作回调） */
export function useWorkbenchController(opts: {
  readonly currentStoreId: StoreId | null;
  readonly initialAgentCode?: string | null;
  readonly initialSessionId?: SessionId | null;
  readonly onRefreshPendingBadge: () => Promise<void>;
}) {
  const { currentStoreId, initialAgentCode, initialSessionId } = opts;
  const onRefreshBadgeRef = useRef(opts.onRefreshPendingBadge);
  onRefreshBadgeRef.current = opts.onRefreshPendingBadge;
  const initialLoadedSessionRef = useRef<SessionId | null>(null);

  const [sessions, setSessions] = useState<AgentSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'ARCHIVED'>('ALL');
  const [keyword, setKeyword] = useState('');
  const [activeSession, setActiveSession] = useState<AgentSessionDetailDto | null>(null);
  const [streaming, setStreaming] = useState<StreamingAssistantState | null>(null);
  const [sending, setSending] = useState(false);
  const [availableSkills, setAvailableSkills] = useState<AgentSkillItemDto[]>([]);
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => new Set());

  const draftsRef = useRef<Map<string, ComposerDraft>>(new Map());
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const sseAbortRef = useRef<AbortController | null>(null);
  const activeSessionIdRef = useRef<SessionId | null>(null);
  const lastSubmittedRef = useRef<{ content: string; fileIds: FileId[]; skillCodes: string[] } | null>(null);

  const currentDraftKey = activeSession?.id ?? '__new__';

  const updateDraft = useCallback(
    (updater: (prev: ComposerDraft) => ComposerDraft) => {
      setDraft((prev) => {
        const next = updater(prev);
        draftsRef.current.set(currentDraftKey, next);
        return next;
      });
    },
    [currentDraftKey],
  );

  const loadSessions = useCallback(
    async (cursor?: string) => {
      setSessionsLoading(true);
      try {
        const res = await merchantAgentApi.listSessions({
          cursor,
          limit: 20,
          status: statusFilter === 'ALL' ? undefined : statusFilter,
          keyword: keyword.trim() || undefined,
        });
        setSessions((prev) => (cursor ? [...prev, ...res.items] : res.items));
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载会话列表失败');
      } finally {
        setSessionsLoading(false);
      }
    },
    [statusFilter, keyword],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadSessions();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadSessions, currentStoreId]);

  useEffect(() => {
    void merchantAgentApi
      .listSkills({ includeOfficial: true, enabledOnly: true })
      .then((res) => setAvailableSkills(res.items))
      .catch(() => {});
  }, []);

  const stopSse = useCallback(() => {
    sseAbortRef.current?.abort();
    sseAbortRef.current = null;
  }, []);

  const refreshSessionDetail = useCallback(async (sessionId: SessionId) => {
    const detail = await merchantAgentApi.getSessionDetail(sessionId);
    if (activeSessionIdRef.current === sessionId) {
      setActiveSession(detail);
    }
    return detail;
  }, []);

  const subscribeRun = useCallback(
    (sessionId: SessionId, runId: AgentRunId) => {
      stopSse();
      const abort = new AbortController();
      sseAbortRef.current = abort;

      let pendingText = '';
      let pendingThinking = '';
      let rafId: number | null = null;

      const flushDeltas = () => {
        rafId = null;
        if (!pendingText && !pendingThinking) return;
        const textChunk = pendingText;
        const thinkChunk = pendingThinking;
        pendingText = '';
        pendingThinking = '';
        setStreaming((prev) =>
          prev
            ? {
                ...prev,
                content: prev.content + textChunk,
                thinking: prev.thinking + thinkChunk,
              }
            : prev,
        );
      };

      const scheduleFlush = () => {
        if (rafId !== null) return;
        rafId = globalThis.requestAnimationFrame
          ? globalThis.requestAnimationFrame(flushDeltas)
          : (setTimeout(flushDeltas, 16) as unknown as number);
      };

      setStreaming({
        runId,
        thinking: '',
        content: '',
        steps: [],
        a2uiSurfaces: [],
        annotations: [],
        reconnectingAttempt: 0,
        errorMessage: null,
      });

      void consumeAgentRunSse({
        runId,
        signal: abort.signal,
        onReconnecting: (attempt) => {
          setStreaming((prev) => (prev ? { ...prev, reconnectingAttempt: attempt } : prev));
        },
        onReconnected: () => {
          setStreaming((prev) => (prev ? { ...prev, reconnectingAttempt: 0 } : prev));
        },
        onStreamExpired: () => {
          setStreaming(null);
          void refreshSessionDetail(sessionId);
        },
        onFatalError: (err) => {
          setStreaming((prev) => (prev ? { ...prev, reconnectingAttempt: 0, errorMessage: err.message } : prev));
        },
        onEvent: (evt) => {
          const payload = (evt.data ?? {}) as Record<string, unknown>;
          if (evt.type === 'text.delta') {
            pendingText += String(payload.delta ?? '');
            scheduleFlush();
          } else if (evt.type === 'thinking.delta') {
            pendingThinking += String(payload.delta ?? '');
            scheduleFlush();
          } else if (evt.type === 'step.update') {
            const stepKey = String(payload.step ?? 'step');
            const summary = typeof payload.summary === 'string' && payload.summary ? payload.summary : formatAgentToolStepLabel(stepKey);
            const status: 'current' | 'complete' = payload.status === 'done' ? 'complete' : 'current';
            setStreaming((prev) => {
              if (!prev) return prev;
              const exists = prev.steps.some((s) => s.id === stepKey);
              const nextSteps = exists
                ? prev.steps.map((s) => (s.id === stepKey ? { ...s, label: summary, status } : s))
                : [...prev.steps, { id: stepKey, label: summary, status }];
              return { ...prev, steps: nextSteps };
            });
          } else if (evt.type === 'a2ui.surface') {
            setStreaming((prev) =>
              prev ? { ...prev, a2uiSurfaces: [...prev.a2uiSurfaces, evt.data as A2UIV1Message] } : prev,
            );
          } else if (evt.type === 'compliance.annotate') {
            const list = Array.isArray(payload.annotations) ? (payload.annotations as ComplianceAnnotationItem[]) : [];
            setStreaming((prev) => (prev ? { ...prev, annotations: list } : prev));
          } else if (evt.type === 'error') {
            flushDeltas();
            setStreaming((prev) =>
              prev ? { ...prev, errorMessage: String(payload.message ?? '生成中断，请稍后重试') } : prev,
            );
          } else if (evt.type === 'done') {
            flushDeltas();
            const done = payload as SseDonePayload;
            if (done.nextRunId) {
              subscribeRun(sessionId, done.nextRunId as AgentRunId);
              return;
            }
            setStreaming(null);
            if (activeSessionIdRef.current !== sessionId) {
              setUnreadSessionIds((prev) => new Set(prev).add(sessionId));
            }
            void refreshSessionDetail(sessionId);
            void loadSessions();
            void onRefreshBadgeRef.current();
          }
        },
      });
    },
    [stopSse, refreshSessionDetail, loadSessions],
  );

  const selectSession = useCallback(
    async (sessionId: SessionId) => {
      stopSse();
      setStreaming(null);
      activeSessionIdRef.current = sessionId;
      setUnreadSessionIds((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
      setDraft(draftsRef.current.get(sessionId) ?? EMPTY_DRAFT);
      try {
        const detail = await merchantAgentApi.getSessionDetail(sessionId);
        if (activeSessionIdRef.current !== sessionId) return;
        setActiveSession(detail);
        if (detail.activeRunId) {
          subscribeRun(sessionId, detail.activeRunId);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载对话详情失败');
      }
    },
    [stopSse, subscribeRun],
  );

  const startNewSession = useCallback(() => {
    stopSse();
    activeSessionIdRef.current = null;
    setActiveSession(null);
    setStreaming(null);
    setDraft(draftsRef.current.get('__new__') ?? EMPTY_DRAFT);
  }, [stopSse]);

  useEffect(() => {
    if (initialSessionId && initialLoadedSessionRef.current !== initialSessionId) {
      initialLoadedSessionRef.current = initialSessionId;
      void selectSession(initialSessionId);
    }
  }, [initialSessionId, selectSession]);

  // 多店切换防呆：当前会话属于其他门店时自动切回新门店空态
  useEffect(() => {
    if (shouldResetWorkbenchOnStoreSwitch(activeSession?.storeId, currentStoreId)) {
      startNewSession();
    }
  }, [activeSession?.storeId, currentStoreId, startNewSession]);

  useEffect(() => () => stopSse(), [stopSse]);

  const sendMessage = useCallback(
    async (override?: {
      readonly content?: string;
      readonly fileIds?: readonly FileId[];
      readonly skillCodes?: readonly string[];
      readonly a2uiAction?: A2UIUserAction;
    }) => {
      const content = (override?.content ?? draft.text).trim();
      if (!content) return;
      const snapshotDraft = draft;
      let targetSessionId = activeSession?.id ?? null;
      let optimisticSeq: number | null = null;
      setSending(true);
      try {
        if (!targetSessionId) {
          const created = await merchantAgentApi.createSession({
            agentCode: initialAgentCode || AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE,
          });
          targetSessionId = created.id;
          activeSessionIdRef.current = created.id;
          setActiveSession({ ...created, activeRunId: null, messages: [] });
          setSessions((prev) => [created, ...prev]);
        }

        const fileIds = override?.fileIds
          ? [...override.fileIds]
          : override?.a2uiAction
            ? []
            : snapshotDraft.attachments.map((a) => a.fileId);
        const skillCodes = override?.skillCodes
          ? [...override.skillCodes]
          : override?.a2uiAction
            ? []
            : snapshotDraft.skills.map((s) => s.skillCode);
        lastSubmittedRef.current = { content, fileIds, skillCodes };

        // 乐观追加用户消息至当前视图
        optimisticSeq = Date.now();
        const optimisticMsg: ProjectedSessionMessage = {
          seq: optimisticSeq,
          role: 'user',
          content,
          ...(fileIds.length > 0 ? { fileIds } : {}),
          ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
          createdAt: new Date().toISOString(),
        };
        setActiveSession((prev) => (prev ? { ...prev, messages: [...prev.messages, optimisticMsg] } : prev));
        if (!override?.a2uiAction && !override?.fileIds) {
          draftsRef.current.set(targetSessionId, EMPTY_DRAFT);
          draftsRef.current.set('__new__', EMPTY_DRAFT);
          setDraft(EMPTY_DRAFT);
        }

        const receipt = await merchantAgentApi.sendMessage(targetSessionId, {
          content,
          ...(fileIds.length > 0 ? { fileIds } : {}),
          ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
          ...(override?.a2uiAction ? { a2uiAction: override.a2uiAction } : {}),
          thinkingMode: snapshotDraft.thinkingMode,
          idempotencyKey: makeClientKey('msg'),
        });

        if (receipt.mode === 'QUEUED') {
          toast.info(`上一轮正在执行，已自动排队接力（第 ${receipt.queuePosition} 位）`);
          if (!streaming) subscribeRun(targetSessionId, receipt.activeRunId);
        } else {
          subscribeRun(targetSessionId, receipt.runId);
        }
        void loadSessions();
      } catch (err) {
        const apiErr = err as {
          readonly code?: string;
          readonly httpStatus?: number;
          readonly message?: string;
          readonly meta?: Record<string, unknown>;
        };
        const errMsg = apiErr?.message || (err instanceof Error ? err.message : '发送消息失败');
        const isCreditInsufficient =
          apiErr?.httpStatus === 402 ||
          apiErr?.code === 'BILLING_INSUFFICIENT_CREDITS' ||
          apiErr?.code === 'CREDIT_INSUFFICIENT';
        const isConcurrencyLimited = apiErr?.httpStatus === 429 || apiErr?.code === 'AGENT_CONCURRENCY_LIMITED';

        // 首条消息建会话阶段即失败时恢复草稿，避免用户输入丢失
        if (!targetSessionId) {
          if (!override?.a2uiAction && !override?.fileIds) {
            draftsRef.current.set('__new__', snapshotDraft);
            setDraft(snapshotDraft);
          }
          toast.error(errMsg);
        } else if (isCreditInsufficient) {
          const requiredPoints = Number(apiErr.meta?.requiredPoints ?? apiErr.meta?.required ?? 0);
          const availablePoints = Number(apiErr.meta?.availablePoints ?? apiErr.meta?.available ?? 0);
          const surfaceId = makeClientKey('sfc_credit') as A2UIUserAction['surfaceId'];
          const creditFrames: A2UIV1Message[] = [
            {
              version: '1.0',
              createSurface: {
                surfaceId,
                catalogId: 'lingshu.business',
                catalogVersion: '1.0',
                title: '算力积分不足',
              },
            },
            {
              version: '1.0',
              updateComponents: {
                surfaceId,
                rootComponentId: 'ci_root',
                components: [
                  {
                    id: 'ci_root',
                    component: 'credit_insufficient',
                    props: { requiredPoints, availablePoints },
                  },
                ],
              },
            },
          ];
          const creditMsg: ProjectedSessionMessage = {
            seq: Date.now() + 1,
            role: 'assistant',
            content: '',
            a2uiSurfaces: creditFrames,
            createdAt: new Date().toISOString(),
          };
          setActiveSession((prev) => (prev ? { ...prev, messages: [...prev.messages, creditMsg] } : prev));
          setStreaming(null);
        } else {
          const displayError = isConcurrencyLimited
            ? `${errMsg}（可稍后重试，或前往「订阅与账本」升级套餐解锁更高并发）`
            : errMsg;
          setStreaming({
            runId: makeClientKey('err_send'),
            thinking: '',
            content: '',
            steps: [],
            a2uiSurfaces: [],
            annotations: [],
            reconnectingAttempt: 0,
            errorMessage: displayError,
          });
          if (optimisticSeq !== null && !override?.a2uiAction && !override?.fileIds) {
            draftsRef.current.set(targetSessionId, snapshotDraft);
          }
        }
      } finally {
        setSending(false);
      }
    },
    [activeSession?.id, draft, initialAgentCode, streaming, subscribeRun, loadSessions],
  );

  const stopGeneration = useCallback(async () => {
    const runId = streaming?.runId;
    stopSse();
    if (runId) {
      await merchantAgentApi.cancelRun(runId as AgentRunId).catch(() => {});
    }
    setStreaming(null);
    if (activeSession?.id) {
      void refreshSessionDetail(activeSession.id);
    }
  }, [streaming?.runId, stopSse, activeSession?.id, refreshSessionDetail]);

  const handleHitlDecide = useCallback(
    async (input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>) => {
      const res = await merchantAgentApi.decideApproval(input.approvalId, {
        decision: input.decision,
        editedArgs: input.editedArgs,
        reason: input.reason,
        rememberPreference: input.rememberPreference,
        preferenceSummary: input.preferenceSummary,
        autoApproveFuture: input.autoApproveFuture,
        idempotencyKey: input.idempotencyKey,
      });
      void onRefreshBadgeRef.current();
      if (res.resume.mode === 'DISPATCHED' && activeSession?.id) {
        subscribeRun(activeSession.id, res.resume.runId);
      } else if (activeSession?.id) {
        void refreshSessionDetail(activeSession.id);
      }
      return {
        resumeRunId: res.resume.mode === 'DISPATCHED' ? res.resume.runId : null,
        preferenceCreatedId: res.preferenceCreatedId ?? null,
      };
    },
    [activeSession?.id, subscribeRun, refreshSessionDetail],
  );

  const directApiHandlers = useMemo(
    () =>
      ({
        'compliance.rewrite': async (payload: Record<string, unknown>) => {
          const fields = Array.isArray(payload.fields)
            ? (payload.fields as Array<{ key: string; text: string }>)
            : [];
          const rewritten: Record<string, string> = {};
          for (const f of fields) {
            const r = await merchantComplianceApi.rewrite({ mode: 'auto', channel: 'GENERAL', text: f.text });
            rewritten[f.key] = r.rewrittenText ?? f.text;
          }
          return { rewritten };
        },
        'compliance.check': async (payload: Record<string, unknown>) => {
          const text = String(payload.text ?? '');
          const check = await merchantComplianceApi.check({ channel: 'GENERAL', text });
          return {
            decision: check.decision,
            annotations: check.fields.flatMap((f) =>
              f.hits.map((h) => ({
                start: h.start,
                end: h.end,
                matchedText: h.matchedText,
                severity: h.severity,
                reason: h.legalBasis,
                suggestedReplacement: h.suggestedReplacement ?? undefined,
              })),
            ),
          };
        },
      }) as const,
    [],
  );

  return {
    sessions,
    sessionsLoading,
    hasMore,
    statusFilter,
    setStatusFilter,
    keyword,
    setKeyword,
    activeSession,
    streaming,
    sending,
    draft,
    updateDraft,
    availableSkills,
    unreadSessionIds,
    loadMoreSessions: () => (nextCursor ? void loadSessions(nextCursor) : undefined),
    selectSession,
    startNewSession,
    sendMessage,
    stopGeneration,
    retryLast: () =>
      lastSubmittedRef.current
        ? void sendMessage({
            content: lastSubmittedRef.current.content,
            fileIds: lastSubmittedRef.current.fileIds,
            skillCodes: lastSubmittedRef.current.skillCodes,
          })
        : undefined,
    renameSession: async (id: SessionId, title: string) => {
      const updated = await merchantAgentApi.updateSession(id, { title });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title: updated.title } : s)));
      if (activeSession?.id === id) setActiveSession((prev) => (prev ? { ...prev, title: updated.title } : prev));
    },
    changeVisibility: async (id: SessionId, visibilityScope: AgentSessionVisibility) => {
      const updated = await merchantAgentApi.updateSession(id, { visibilityScope });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, visibilityScope: updated.visibilityScope } : s)));
      if (activeSession?.id === id) {
        setActiveSession((prev) => (prev ? { ...prev, visibilityScope: updated.visibilityScope } : prev));
      }
      toast.success('已更新会话可见范围');
    },
    toggleArchiveSession: async (id: SessionId, nextStatus: AgentSessionStatus) => {
      const updated =
        nextStatus === 'ARCHIVED'
          ? await merchantAgentApi.archiveSession(id)
          : await merchantAgentApi.unarchiveSession(id);
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, status: updated.status } : s)));
      if (activeSession?.id === id) setActiveSession((prev) => (prev ? { ...prev, status: updated.status } : prev));
      toast.success(nextStatus === 'ARCHIVED' ? '已归档会话' : '已恢复会话');
    },
    deleteSession: async (id: SessionId) => {
      await merchantAgentApi.deleteSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSession?.id === id) startNewSession();
      toast.success('已删除会话');
    },
    handleHitlDecide,
    directApiHandlers,
  };
}
