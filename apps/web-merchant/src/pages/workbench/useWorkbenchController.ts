import {useAssetConsent} from './useAssetConsent';
import {archiveAttachments} from './archive-attachments';
import { merchantFetch } from '../../api-client';
import {
  AGENT_KERNEL_INVARIANTS,
  formatAgentToolStepLabel,
  inferModalityFromMime,
  type A2UIUserAction,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type AgentThinkingMode,
  type AgentTurnId,
  type CardStateEventPayload,
  type ComplianceAnnotationItem,
  type ConnectorAuthRequestId,
  type ConnectorDto,
  type ConnectorId,
  type FileId,
  type LiquidActionSpec,
  type ProjectedSessionMessage,
  type ReconcileDecision,
  type SessionId,
  type SessionSnapshotPayload,
  type StoreId,
  type TurnStateEventPayload,
  type WebSearchMode,
} from '@lingshu/shared';
import { toast, type LiquidDirectApiMeta, type WorkbenchConnectionStatus } from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { viralApi } from '../../api/viral';
import { merchantLeadApi } from '../crm/lead-api';
import { merchantCapabilityApi } from '../../api/capability-api';
import { geoApi } from '../../api/geo-api';
import { merchantComplianceApi } from '../../api/compliance-api';
import { fileApi } from '../../api/file-api';
import { consumeAgentSessionSse } from '../../api/sse-stream';
import { startOAuthPopupSession } from '../agents/oauth-popup';
import type { UploadedAttachmentItem } from './WorkbenchComposer';
import type { StreamingAssistantState } from './WorkbenchMessageFeed';
import { shouldResetWorkbenchOnStoreSwitch } from './workbench-rules';
import {
  persistWorkbenchSubmitSnapshot,
  planWorkbenchRetry,
  promoteWorkbenchSubmitSnapshot,
  readWorkbenchSubmitSnapshot,
  type WorkbenchSubmitSnapshot,
} from './workbench-submit-snapshot';
import {
  applyA2uiSurfaceEvent,
  applyAsyncInboxUpdatedEvent,
  applyCardStateEvent,
  applyCommittedMessage,
  applyComplianceAnnotateEvent,
  messageHasCreditInsufficientCard,
  applySnapshotReset,
  applyTurnStateEvent,
} from './workbench-sse-reducer';

interface ComposerDraft {
  readonly suggested?: { code: string; text: string } | undefined;
  readonly text: string;
  readonly skills: readonly AgentSkillItemDto[];
  readonly attachments: readonly UploadedAttachmentItem[];
  readonly thinkingMode: AgentThinkingMode;
  readonly webSearchMode: WebSearchMode;
  readonly connectorMode: 'AUTO' | 'CUSTOM';
  readonly selectedConnectorIds: readonly ConnectorId[];
}

const EMPTY_DRAFT: ComposerDraft = {
  text: '',
  skills: [],
  attachments: [],
  thinkingMode: 'AUTO',
  webSearchMode: 'AUTO',
  connectorMode: 'AUTO',
  selectedConnectorIds: [],
};

function makeClientKey(prefix: string): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function isConflictError(err: unknown): boolean {
  const apiErr = err as { readonly httpStatus?: number; readonly code?: string } | null;
  return apiErr?.httpStatus === 409 || apiErr?.code === 'RESOURCE_CONFLICT';
}

/** 商家端多会话 AI 工作台核心控制器（L4 Session 双轨 SSE、上翻分页、运行中控制面与排队编辑撤回） */
export function useWorkbenchController(opts: {
  readonly currentStoreId: StoreId | null;
  readonly initialSkillCode?: string | null;
  readonly initialSessionId?: SessionId | null;
  readonly onActiveSessionChange?: (sessionId: SessionId | null) => void;
  readonly onRefreshPendingBadge: () => Promise<void>;
}) {
  const { currentStoreId, initialSkillCode, initialSessionId } = opts;
  const archiveScope=useRef(new AbortController());
  useEffect(()=>{
    const next=new AbortController();
    archiveScope.current=next;
    return ()=>next.abort();
  },[currentStoreId]);
  const onRefreshBadgeRef = useRef(opts.onRefreshPendingBadge);
  onRefreshBadgeRef.current = opts.onRefreshPendingBadge;
  const onActiveSessionChangeRef = useRef(opts.onActiveSessionChange);
  onActiveSessionChangeRef.current = opts.onActiveSessionChange;
  const initialLoadedSessionRef = useRef<SessionId | null>(null);

  const [sessions, setSessions] = useState<AgentSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'ARCHIVED'>('ALL');
  const [keyword, setKeyword] = useState('');
  const [activeSession, setActiveSession] = useState<AgentSessionDetailDto | null>(null);
  const [streaming, setStreaming] = useState<StreamingAssistantState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<WorkbenchConnectionStatus>('connected');
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [sending, setSending] = useState(false);
  const [composerMode, setComposerMode] = useState<'queue' | 'steer'>('queue');
  const [turnBusyAction, setTurnBusyAction] = useState<'pause' | 'resume' | 'cancel' | null>(null);
  const [queueBusyTurnId, setQueueBusyTurnId] = useState<AgentTurnId | null>(null);
  const [availableSkills, setAvailableSkills] = useState<AgentSkillItemDto[]>([]);
  const [skillsLoadError, setSkillsLoadError] = useState(false);
  const [availableConnectors, setAvailableConnectors] = useState<ConnectorDto[]>([]);
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => new Set());
  const [oauthFallback, setOAuthFallback] = useState<{
    sessionId: SessionId;
    watchKey: string;
    href: string;
  } | null>(null);
  const activeOAuthWatchersRef = useRef<Map<string, () => void>>(new Map());
  const initialSkillAppliedRef = useRef<string | null>(null);
  const pendingPrefillSkillCodesRef = useRef<readonly string[]>([]);

  const draftsRef = useRef<Map<string, ComposerDraft>>(new Map());
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const sseAbortRef = useRef<AbortController | null>(null);
  const subscribedSessionRef = useRef<SessionId | null>(null);
  const lastCommittedSeqRef = useRef<number>(0);
  const activeSessionIdRef = useRef<SessionId | null>(null);
  const lastSubmittedRef = useRef(new Map<string, WorkbenchSubmitSnapshot>());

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

  const refreshConnectors = useCallback(async () => {
    try {
      const res = await merchantCapabilityApi.listConnectors();
      setAvailableConnectors(Array.isArray(res?.items) ? res.items : []);
    } catch {
      // 忽略静默加载失败
    }
  }, []);

  useEffect(() => {
    void merchantAgentApi
      .listSkills({ includeOfficial: true, enabledOnly: true })
      .then((res) => {
        setAvailableSkills(res.items);
        setSkillsLoadError(false);
      })
      .catch(() => {
        setSkillsLoadError(true);
      });
    void refreshConnectors();
  }, [refreshConnectors]);

  useEffect(() => {
    if (!initialSkillCode || initialSkillAppliedRef.current === initialSkillCode) return;
    const found = availableSkills.find((s) => s.skillCode === initialSkillCode);
    if (!found) return;
    initialSkillAppliedRef.current = initialSkillCode;
    updateDraft((prev) =>
      prev.skills.some((s) => s.skillCode === found.skillCode)
        ? prev
        : { ...prev, skills: [...prev.skills, found] },
    );
  }, [initialSkillCode, availableSkills, updateDraft]);

  // 职业档案首次跳转 /workbench 时 availableSkills 尚未加载完成，待列表返回后补齐预填技能胶囊
  useEffect(() => {
    const pending = pendingPrefillSkillCodesRef.current;
    if (pending.length === 0 || availableSkills.length === 0) return;
    pendingPrefillSkillCodesRef.current = [];
    const matched = pending
      .map((code) => availableSkills.find((s) => s.skillCode === code))
      .filter((s): s is AgentSkillItemDto => Boolean(s));
    if (matched.length === 0) return;
    const base = draftsRef.current.get('__new__') ?? EMPTY_DRAFT;
    const mergedSkills = matched.reduce(
      (acc, item) => (acc.some((s) => s.skillCode === item.skillCode) ? acc : [...acc, item]),
      [...base.skills],
    );
    const next: ComposerDraft = { ...base, skills: mergedSkills };
    draftsRef.current.set('__new__', next);
    if (activeSessionIdRef.current === null) {
      setDraft(next);
    }
  }, [availableSkills]);

  // 活跃 Turn 消失或进入 CANCELLING 时自动复位为默认排队模式
  useEffect(() => {
    const status = activeSession?.activeTurn?.status;
    if (!status || status === 'CANCELLING' || status === 'COMPLETED' || status === 'CANCELLED' || status === 'FAILED') {
      setComposerMode('queue');
    }
  }, [activeSession?.activeTurn?.status]);

  const stopSse = useCallback(() => {
    sseAbortRef.current?.abort();
    sseAbortRef.current = null;
    subscribedSessionRef.current = null;
    lastCommittedSeqRef.current = 0;
  }, []);

  const refreshSessionDetail = useCallback(async (sessionId: SessionId) => {
    const detail = await merchantAgentApi.getSessionDetail(sessionId);
    if (activeSessionIdRef.current === sessionId) {
      setActiveSession(detail);
      lastCommittedSeqRef.current = Math.max(lastCommittedSeqRef.current, detail.snapshotSeq);
    }
    return detail;
  }, []);

  const subscribeSession = useCallback(
    (sessionId: SessionId, initialLastEventSeq?: number) => {
      if (subscribedSessionRef.current === sessionId && sseAbortRef.current && !sseAbortRef.current.signal.aborted) {
        return;
      }
      stopSse();
      subscribedSessionRef.current = sessionId;
      lastCommittedSeqRef.current = initialLastEventSeq ?? 0;
      setConnectionStatus('connected');

      const abort = new AbortController();
      sseAbortRef.current = abort;

      let pendingText = '';
      let pendingThinking = '';
      let rafId: number | null = null;

      const clearPreviewBuffers = () => {
        pendingText = '';
        pendingThinking = '';
        if (rafId !== null && globalThis.cancelAnimationFrame) {
          globalThis.cancelAnimationFrame(rafId);
        }
        rafId = null;
      };

      const flushDeltas = () => {
        rafId = null;
        if (!pendingText && !pendingThinking) return;
        const textChunk = pendingText;
        const thinkChunk = pendingThinking;
        pendingText = '';
        pendingThinking = '';
        setStreaming((prev) => ({
          turnId: prev?.turnId ?? '',
          thinking: (prev?.thinking ?? '') + thinkChunk,
          content: (prev?.content ?? '') + textChunk,
          steps: prev?.steps ?? [],
          a2uiSurfaces: prev?.a2uiSurfaces ?? [],
          annotations: prev?.annotations ?? [],
          reconnectingAttempt: 0,
          errorMessage: null,
        }));
      };

      const scheduleFlush = () => {
        if (rafId !== null) return;
        rafId = globalThis.requestAnimationFrame
          ? globalThis.requestAnimationFrame(flushDeltas)
          : (setTimeout(flushDeltas, 16) as unknown as number);
      };

      void consumeAgentSessionSse({
        sessionId,
        initialLastEventSeq,
        signal: abort.signal,
        onReconnecting: () => {
          if (activeSessionIdRef.current === sessionId) setConnectionStatus('reconnecting');
        },
        onReconnected: () => {
          if (activeSessionIdRef.current === sessionId) setConnectionStatus('connected');
        },
        onFatalError: (err) => {
          clearPreviewBuffers();
          if (activeSessionIdRef.current !== sessionId) return;
          setConnectionStatus('disconnected');
          if (err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 404) {
            toast.error(err.message);
          }
        },
        onPreviewEvent: (type, rawData) => {
          if (activeSessionIdRef.current !== sessionId) return;
          const payload = (rawData ?? {}) as Record<string, unknown>;
          const turnId = typeof payload.turnId === 'string' ? payload.turnId : '';
          if (type === 'text.delta') {
            pendingText += String(payload.delta ?? '');
            scheduleFlush();
          } else if (type === 'thinking.delta') {
            pendingThinking += String(payload.delta ?? '');
            scheduleFlush();
          } else if (type === 'tool.progress') {
            const stepKey = String(payload.step ?? 'step');
            const summary =
              typeof payload.summary === 'string' && payload.summary
                ? payload.summary
                : stepKey === 'input_materialize'
                  ? '正在处理附件…'
                  : formatAgentToolStepLabel(stepKey);
            const status: 'current' | 'complete' | 'blocked' =
              payload.status === 'done'
                ? 'complete'
                : payload.status === 'failed'
                  ? 'blocked'
                  : 'current';
            const rawDetails = Array.isArray(payload.details)
              ? (payload.details as readonly {
                  readonly fileId?: string;
                  readonly fileName?: string;
                  readonly status?: 'running' | 'done' | 'failed';
                  readonly summary?: string;
                  readonly errorMessage?: string;
                }[])
              : undefined;
            const details = rawDetails?.map((d, i) => ({
              id: d.fileId ?? `att_${i}`,
              label: d.fileName ?? `附件 ${i + 1}`,
              status: d.status ?? 'running',
              summary: d.errorMessage ?? d.summary,
            }));
            setStreaming((prev) => {
              const base: StreamingAssistantState = prev ?? {
                turnId,
                thinking: '',
                content: '',
                steps: [],
                a2uiSurfaces: [],
                annotations: [],
                reconnectingAttempt: 0,
                errorMessage: null,
              };
              const exists = base.steps.some((s) => s.id === stepKey);
              const nextItem = { id: stepKey, label: summary, status, ...(details ? { details } : {}) };
              const nextSteps = exists
                ? base.steps.map((s) => (s.id === stepKey ? nextItem : s))
                : [...base.steps, nextItem];
              return { ...base, turnId: turnId || base.turnId, steps: nextSteps };
            });
          }
        },
        onCommittedEvent: (seq, type, rawData) => {
          if (type === 'snapshot.reset') {
            clearPreviewBuffers();
            const snap = rawData as SessionSnapshotPayload;
            lastCommittedSeqRef.current = snap.snapshotSeq;
            setStreaming(null);
            setActiveSession((prev) => (prev && prev.id === sessionId ? applySnapshotReset(prev, snap) : prev));
            return;
          }

          if (seq <= lastCommittedSeqRef.current) return;
          lastCommittedSeqRef.current = seq;

          if (type === 'message.committed') {
            const msg = rawData as ProjectedSessionMessage;
            if (msg.role === 'assistant') {
              clearPreviewBuffers();
              setStreaming(null);
            }
            setActiveSession((prev) => (prev && prev.id === sessionId ? applyCommittedMessage(prev, msg) : prev));
          } else if (type === 'a2ui.surface') {
            setActiveSession((prev) =>
              prev && prev.id === sessionId ? applyA2uiSurfaceEvent(prev, seq, rawData as A2UIV1Message) : prev,
            );
            void onRefreshBadgeRef.current();
          } else if (type === 'compliance.annotate') {
            const payload = (rawData ?? {}) as { readonly annotations?: ComplianceAnnotationItem[] };
            setActiveSession((prev) =>
              prev && prev.id === sessionId
                ? applyComplianceAnnotateEvent(prev, payload.annotations ?? [])
                : prev,
            );
          } else if (type === 'async_inbox.updated') {
            const inbox = rawData as import('@lingshu/shared').AsyncInboxUpdatedEventPayload;
            // 只替换主线程收件箱，孙任务的通知不能覆盖主会话。
            setActiveSession((prev) => (prev?.id === sessionId ? applyAsyncInboxUpdatedEvent(prev, inbox) : prev));
          } else if (type === 'turn.state') {
            const payload = rawData as TurnStateEventPayload;
            if (payload.status === 'QUEUED') {
              // 原位重试重新入队时清除历史错误条（修正 F-07）
              setStreaming((prev) => (prev ? { ...prev, turnId: payload.turnId, errorMessage: null } : prev));
            } else if (
              payload.status === 'COMPLETED' ||
              payload.status === 'CANCELLED' ||
              payload.status === 'WAITING' ||
              payload.status === 'PAUSED'
            ) {
              clearPreviewBuffers();
              setStreaming(null);
              void loadSessions();
              void onRefreshBadgeRef.current();
            } else if (payload.status === 'FAILED') {
              clearPreviewBuffers();
              setStreaming((prev) => ({
                turnId: payload.turnId || prev?.turnId || '',
                thinking: prev?.thinking ?? '',
                content: prev?.content ?? '',
                steps: prev?.steps ?? [],
                a2uiSurfaces: prev?.a2uiSurfaces ?? [],
                annotations: prev?.annotations ?? [],
                reconnectingAttempt: 0,
                errorMessage: prev?.errorMessage ?? '本轮执行失败，请重试发送',
              }));
              void loadSessions();
              void onRefreshBadgeRef.current();
            }
            setActiveSession((prev) => (prev && prev.id === sessionId ? applyTurnStateEvent(prev, payload) : prev));
          } else if (type === 'card.state') {
            setActiveSession((prev) =>
              prev && prev.id === sessionId
                ? applyCardStateEvent(prev, rawData as CardStateEventPayload)
                : prev,
            );
            void onRefreshBadgeRef.current();
          } else if (type === 'error') {
            clearPreviewBuffers();
            const payload = (rawData ?? {}) as { readonly message?: string; readonly turnId?: string };
            setStreaming((prev) => ({
              turnId: payload.turnId || prev?.turnId || '',
              thinking: prev?.thinking ?? '',
              content: prev?.content ?? '',
              steps: prev?.steps ?? [],
              a2uiSurfaces: prev?.a2uiSurfaces ?? [],
              annotations: prev?.annotations ?? [],
              reconnectingAttempt: 0,
              errorMessage: String(payload.message ?? '生成中断，请稍后重试'),
            }));
            void loadSessions();
          }
        },
      });
    },
    [stopSse, loadSessions],
  );

  const startNewSession = useCallback(() => {
    stopSse();
    activeSessionIdRef.current = null;
    initialLoadedSessionRef.current = null;
    onActiveSessionChangeRef.current?.(null);
    setActiveSession(null);
    setStreaming(null);
    setConnectionStatus('connected');
    setComposerMode('queue');
    setDraft(draftsRef.current.get('__new__') ?? EMPTY_DRAFT);
  }, [stopSse]);

  const applyDelegationPrefill = useCallback(
    (prompt: string, skillCodes?: readonly string[]) => {
      startNewSession();
      const base = draftsRef.current.get('__new__') ?? EMPTY_DRAFT;
      const matchedSkills: AgentSkillItemDto[] = [];
      const unmatchedCodes: string[] = [];
      for (const code of skillCodes ?? []) {
        const found = availableSkills.find((s) => s.skillCode === code);
        if (found) matchedSkills.push(found);
        else unmatchedCodes.push(code);
      }
      pendingPrefillSkillCodesRef.current = unmatchedCodes;
      const nextSkills = matchedSkills.length > 0
        ? matchedSkills.reduce(
            (acc, item) => (acc.some((s) => s.skillCode === item.skillCode) ? acc : [...acc, item]),
            [...base.skills],
          )
        : base.skills;
      // 试用只填充空白或尚未编辑的示例，保留用户手写内容及附件。
      const mayPrefill = !base.text.trim() || base.suggested?.text === base.text;
      const next: ComposerDraft = {
        ...base, text: mayPrefill ? prompt : base.text, skills: nextSkills,
        suggested: mayPrefill && skillCodes?.length === 1 && skillCodes[0] ? { code: skillCodes[0], text: prompt } : undefined,
      };
      draftsRef.current.set('__new__', next);
      setDraft(next);
    },
    [startNewSession, availableSkills],
  );

  const selectSession = useCallback(
    async (sessionId: SessionId) => {
      stopSse();
      setStreaming(null);
      setConnectionStatus('connected');
      setComposerMode('queue');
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
        if (detail.agentCode !== AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE) {
          startNewSession();
          toast.error('找不到这条对话');
          return;
        }
        setActiveSession(detail);
        onActiveSessionChangeRef.current?.(sessionId);
        subscribeSession(sessionId, detail.snapshotSeq);
      } catch (err) {
        if (activeSessionIdRef.current !== sessionId) return;
        const apiErr = err as { readonly httpStatus?: number; readonly code?: string } | null;
        if (
          apiErr?.httpStatus === 404 ||
          apiErr?.httpStatus === 403 ||
          apiErr?.code === 'AGENT_SESSION_NOT_FOUND'
        ) {
          startNewSession();
          toast.error('找不到这条对话');
          return;
        }
        toast.error(err instanceof Error ? err.message : '加载对话详情失败');
      }
    },
    [stopSse, subscribeSession, startNewSession],
  );

  const reconnectSession = useCallback(() => {
    if (!activeSession?.id) return;
    const seq = lastCommittedSeqRef.current || activeSession.snapshotSeq;
    subscribeSession(activeSession.id, seq);
  }, [activeSession?.id, activeSession?.snapshotSeq, subscribeSession]);

  const loadEarlierMessages = useCallback(async () => {
    if (!activeSession || !activeSession.hasEarlier || !activeSession.oldestSeq || loadingEarlier) return;
    setLoadingEarlier(true);
    const targetSessionId = activeSession.id;
    try {
      const page = await merchantAgentApi.listSessionMessages(targetSessionId, {
        beforeSeq: activeSession.oldestSeq,
        limit: 30,
      });
      setActiveSession((prev) => {
        if (!prev || prev.id !== targetSessionId) return prev;
        const existingSeqs = new Set(prev.messages.map((m) => `${m.seq}_${m.role}`));
        const prepended = page.messages.filter((m) => !existingSeqs.has(`${m.seq}_${m.role}`));
        return {
          ...prev,
          messages: [...prepended, ...prev.messages],
          oldestSeq: page.oldestSeq ?? prev.oldestSeq,
          hasEarlier: page.hasEarlier,
        };
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载更早消息失败');
    } finally {
      setLoadingEarlier(false);
    }
  }, [activeSession, loadingEarlier]);

  useEffect(() => {
    if (!initialSessionId || !currentStoreId) return;
    if (initialLoadedSessionRef.current !== initialSessionId) {
      initialLoadedSessionRef.current = initialSessionId;
      if (activeSessionIdRef.current !== initialSessionId) void selectSession(initialSessionId);
    }
  }, [initialSessionId, currentStoreId, selectSession]);

  // 多店切换防呆：当前会话属于其他门店时立即断开 SSE 并切回空态（BR-07）
  useEffect(() => {
    if (shouldResetWorkbenchOnStoreSwitch(activeSession?.storeId, currentStoreId)) {
      startNewSession();
    }
  }, [activeSession?.storeId, currentStoreId, startNewSession]);

  useEffect(
    () => () => {
      stopSse();
      for (const cancel of activeOAuthWatchersRef.current.values()) {
        cancel();
      }
      activeOAuthWatchersRef.current.clear();
    },
    [stopSse],
  );

  const sendMessage = useCallback(
    async (override?: {
      readonly content?: string;
      readonly fileIds?: readonly FileId[];
      readonly attachments?: readonly UploadedAttachmentItem[];
      readonly skillCodes?: readonly string[];
      readonly a2uiAction?: A2UIUserAction;
      readonly reuseClientRequestId?: string;
      readonly connectorMode?: 'AUTO' | 'CUSTOM';
      readonly connectorIds?: readonly ConnectorId[];
      readonly thinkingMode?: AgentThinkingMode;
      readonly webSearchMode?: WebSearchMode;
      readonly attachmentMetas?: readonly {
        readonly fileId: FileId;
        readonly declaredDurationSeconds?: number;
      }[];
      readonly suppressOptimisticBubble?: boolean;
    }) => {
      const content = (override?.content ?? draft.text).trim();
      const snapshotDraft = draft;
      const pendingAttachments = override?.attachments
        ? override.attachments
        : override?.a2uiAction
          ? []
          : snapshotDraft.attachments;
      const pendingFileIds = override?.fileIds
        ? [...override.fileIds]
        : pendingAttachments.map((a) => a.fileId);
      // 放行纯附件直发（BR-12）：仅当文本与附件均为空时拦截
      if (!content && pendingFileIds.length === 0) return;

      // 运行中「插入纠偏」模式：向当前活跃 Turn 发送 Steer，成功后自动复位为 queue 模式
      if (
        !override?.a2uiAction &&
        composerMode === 'steer' &&
        activeSession?.activeTurn &&
        activeSession.activeTurn.status !== 'CANCELLING'
      ) {
        setSending(true);
        try {
          await merchantAgentApi.steerTurn(activeSession.activeTurn.turnId, {
            steerId: makeClientKey('steer'),
            text: content,
          });
          setComposerMode('queue');
          draftsRef.current.set(activeSession.id, { ...EMPTY_DRAFT, thinkingMode: snapshotDraft.thinkingMode });
          setDraft({ ...EMPTY_DRAFT, thinkingMode: snapshotDraft.thinkingMode });
          toast.success('已向当前任务插入纠偏指令');
        } catch (err) {
          toast.error(err instanceof Error ? err.message : '插入纠偏失败，请重试');
        } finally {
          setSending(false);
        }
        return;
      }

      let targetSessionId = activeSession?.id ?? null;
      let optimisticSeq: number | null = null;
      setSending(true);
      try {
        const fileIds = pendingFileIds;
        const attachmentMetas = override?.attachmentMetas
          ? [...override.attachmentMetas]
          : pendingAttachments
              .filter((a) => a.durationSeconds !== undefined)
              .map((a) => ({ fileId: a.fileId, declaredDurationSeconds: a.durationSeconds }));
        const skillCodes = override?.skillCodes
          ? [...override.skillCodes]
          : override?.a2uiAction
            ? []
            : snapshotDraft.skills.map((s) => s.skillCode);
        const connectorMode = override?.connectorMode ?? snapshotDraft.connectorMode;
        const connectorIds = override?.connectorIds ?? snapshotDraft.selectedConnectorIds;
        const thinkingMode = override?.thinkingMode ?? snapshotDraft.thinkingMode;
        const webSearchMode = override?.webSearchMode ?? snapshotDraft.webSearchMode;
        const clientRequestId = override?.reuseClientRequestId ?? makeClientKey('msg');
        const submitSnapshot: WorkbenchSubmitSnapshot = {
          clientRequestId,
          content,
          fileIds,
          skillCodes,
          ...(override?.a2uiAction ? { a2uiAction: override.a2uiAction } : {}),
          connectorMode,
          connectorIds: [...connectorIds],
          thinkingMode,
          webSearchMode,
          attachmentMetas,
          attachments: pendingAttachments,
        };
        lastSubmittedRef.current.set(targetSessionId ?? '__new__', submitSnapshot);
        persistWorkbenchSubmitSnapshot(targetSessionId ?? undefined, submitSnapshot);

        if (!targetSessionId) {
          const created = await merchantAgentApi.createSession({});
          targetSessionId = created.id;
          lastSubmittedRef.current.delete('__new__');
          lastSubmittedRef.current.set(created.id, submitSnapshot);
          promoteWorkbenchSubmitSnapshot(created.id);
          activeSessionIdRef.current = created.id;
          onActiveSessionChangeRef.current?.(created.id);
          setActiveSession({
            ...created,
            primaryThreadId: null,
            snapshotSeq: 0,
            oldestSeq: null,
            hasEarlier: false,
            messages: [],
            activeTurn: null,
            queuedTurns: [],
          });
          setSessions((prev) => [created, ...prev]);
          subscribeSession(created.id, 0);
        }

        // 仅当无活跃 Turn 时乐观追加用户气泡；存在活跃 Turn 时由排队条承接（避免排队消息提前落入对话流）
        const hasInFlightTurn = Boolean(activeSession?.activeTurn);
        if (!hasInFlightTurn && !override?.suppressOptimisticBubble) {
          optimisticSeq = Date.now();
          const optimisticMsg: ProjectedSessionMessage = {
            seq: optimisticSeq,
            role: 'user',
            content,
            ...(fileIds.length > 0 ? { fileIds } : {}),
            ...(pendingAttachments.length > 0
              ? {
                  attachments: pendingAttachments.map((a) => ({
                    fileId: a.fileId,
                    fileName: a.fileName,
                    mimeType: a.mimeType,
                    modality: inferModalityFromMime(a.mimeType),
                    sizeBytes: a.sizeBytes,
                    ...(a.durationSeconds !== undefined ? { durationSeconds: a.durationSeconds } : {}),
                  })),
                }
              : {}),
            ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
            createdAt: new Date().toISOString(),
          };
          setActiveSession((prev) => (prev ? { ...prev, messages: [...prev.messages, optimisticMsg] } : prev));
        }

        if (!override?.reuseClientRequestId && !override?.a2uiAction && !override?.fileIds && !override?.attachments) {
          draftsRef.current.set(targetSessionId, EMPTY_DRAFT);
          draftsRef.current.set('__new__', EMPTY_DRAFT);
          setDraft(EMPTY_DRAFT);
        }

        const archiveSignal=archiveScope.current.signal;
        const receipt = await merchantAgentApi.sendMessage(targetSessionId, {
          content,
          ...(fileIds.length > 0 ? { fileIds } : {}),
          ...(attachmentMetas.length > 0 ? { attachmentMetas } : {}),
          ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
          ...(connectorMode === 'CUSTOM' ? { selectedConnectorIds: [...connectorIds] } : {}),
          ...(override?.a2uiAction ? { a2uiAction: override.a2uiAction } : {}),
          thinkingMode,
          webSearchMode,
          idempotencyKey: clientRequestId,
        });

        if(!archiveSignal.aborted&&pendingAttachments.length&&fileIds.length){
          void archiveAttachments(pendingAttachments,fileIds,currentStoreId,archiveSignal).then(({saved,total})=>{
            if(archiveSignal.aborted||!total)return;
            if(saved===total)toast.success('已存入素材库，未扣积分');
            else toast.info('已存入 '+saved+' / '+total+' 份素材，请检查剩余容量及文件限制');
          });
        }
        if (receipt.coalesced) {
          toast.info(`消息已合并到当前待处理任务（共 ${receipt.segmentCount} 条片段）`);
        }
        subscribeSession(targetSessionId, lastCommittedSeqRef.current);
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
          setActiveSession((prev) => {
            if (!prev || prev.messages.some(messageHasCreditInsufficientCard)) return prev;
            return { ...prev, messages: [...prev.messages, creditMsg] };
          });
          setStreaming(null);
        } else {
          const displayError = isConcurrencyLimited
            ? `${errMsg}（可稍后重试，或前往「订阅与账本」升级套餐解锁更高并发）`
            : errMsg;
          setStreaming({
            turnId: makeClientKey('err_send'),
            thinking: '',
            content: '',
            steps: [],
            a2uiSurfaces: [],
            annotations: [],
            reconnectingAttempt: 0,
            errorMessage: displayError,
          });
          if (optimisticSeq !== null && !override?.reuseClientRequestId && !override?.a2uiAction && !override?.fileIds) {
            draftsRef.current.set(targetSessionId, snapshotDraft);
            if (activeSessionIdRef.current === targetSessionId) setDraft(snapshotDraft);
          }
        }
      } finally {
        setSending(false);
      }
    },
    [currentStoreId, activeSession, composerMode, draft, subscribeSession, loadSessions],
  );

  const pauseActiveTurn = useCallback(async () => {
    const turnId = activeSession?.activeTurn?.turnId;
    if (!turnId) return;
    setTurnBusyAction('pause');
    try {
      await merchantAgentApi.pauseTurn(turnId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '暂停任务失败');
    } finally {
      setTurnBusyAction(null);
    }
  }, [activeSession?.activeTurn?.turnId]);

  const resumeActiveTurn = useCallback(async () => {
    const turnId = activeSession?.activeTurn?.turnId;
    if (!turnId) return;
    setTurnBusyAction('resume');
    try {
      await merchantAgentApi.resumeTurn(turnId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复任务失败');
    } finally {
      setTurnBusyAction(null);
    }
  }, [activeSession?.activeTurn?.turnId]);

  const cancelActiveTurn = useCallback(async () => {
    const turnId = activeSession?.activeTurn?.turnId;
    if (!turnId) return;
    setTurnBusyAction('cancel');
    try {
      await merchantAgentApi.cancelTurn(turnId);
      setStreaming(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停止任务失败');
    } finally {
      setTurnBusyAction(null);
    }
  }, [activeSession?.activeTurn?.turnId]);

  const editQueuedTurn = useCallback(
    async (turnId: AgentTurnId, nextText: string) => {
      setQueueBusyTurnId(turnId);
      try {
        await merchantAgentApi.editQueuedTurn(turnId, { text: nextText });
      } catch (err) {
        if (isConflictError(err)) {
          toast.info('该消息已开始处理，如需调整请使用插入纠偏或停止');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        } else {
          toast.error(err instanceof Error ? err.message : '修改排队消息失败');
        }
      } finally {
        setQueueBusyTurnId(null);
      }
    },
    [activeSession?.id, refreshSessionDetail],
  );

  const withdrawQueuedTurn = useCallback(
    async (turnId: AgentTurnId) => {
      setQueueBusyTurnId(turnId);
      try {
        await merchantAgentApi.withdrawQueuedTurn(turnId);
      } catch (err) {
        if (isConflictError(err)) {
          toast.info('该消息已开始处理，如需调整请使用插入纠偏或停止');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        } else {
          toast.error(err instanceof Error ? err.message : '撤回排队消息失败');
        }
      } finally {
        setQueueBusyTurnId(null);
      }
    },
    [activeSession?.id, refreshSessionDetail],
  );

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
      return {
        preferenceCreatedId: res.preferenceCreatedId ?? null,
      };
    },
    [],
  );

  const actionSessionId = (activeSession?.id ?? null) as SessionId | null;
  const {trigger:triggerAsset,dialog:assetConsent}=useAssetConsent([currentStoreId,actionSessionId].join('/'));
  const directApiHandlers = useMemo(
    () =>
      ({
        'compliance.rewrite': async (payload: Record<string, unknown>) => {
          const fields = Array.isArray(payload.fields)
            ? (payload.fields as Array<{ key: string; text: string }>)
            : [];
          const channel =
            typeof payload.channel === 'string' && payload.channel
              ? (payload.channel as import('@lingshu/shared').ComplianceChannel)
              : 'GENERAL';
          const industry =
            typeof payload.industry === 'string' && payload.industry
              ? (payload.industry as import('@lingshu/shared').TenantIndustry)
              : undefined;
          const rewritten: Record<string, string> = {};
          const fieldDecisions: Record<string, 'PASS' | 'NEED_CONFIRM' | 'REJECTED'> = {};
          const fieldAnnotations: Record<string, ComplianceAnnotationItem[]> = {};
          for (const f of fields) {
            const r = await merchantComplianceApi.rewrite({
              mode: 'auto',
              channel,
              ...(industry ? { industry } : {}),
              text: f.text,
            });
            rewritten[f.key] = r.rewrittenText ?? f.text;
            fieldDecisions[f.key] =
              r.decision === 'BLOCK' ? 'REJECTED' : r.decision === 'WARN' ? 'NEED_CONFIRM' : 'PASS';
            fieldAnnotations[f.key] = (r.remainingFields ?? []).flatMap((rf) =>
              rf.hits.map((h) => ({
                start: h.start,
                end: h.end,
                matchedText: h.matchedText,
                severity: h.severity,
                reason: h.legalBasis,
                suggestedReplacement: h.suggestedReplacement ?? undefined,
              })),
            );
          }
          return { rewritten, fieldDecisions, fieldAnnotations };
        },
        'compliance.check': async (payload: Record<string, unknown>) => {
          const text = String(payload.text ?? '');
          const channel =
            typeof payload.channel === 'string' && payload.channel
              ? (payload.channel as import('@lingshu/shared').ComplianceChannel)
              : 'GENERAL';
          const industry =
            typeof payload.industry === 'string' && payload.industry
              ? (payload.industry as import('@lingshu/shared').TenantIndustry)
              : undefined;
          const check = await merchantComplianceApi.check({
            channel,
            ...(industry ? { industry } : {}),
            text,
          });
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
        'turn.reconcile_decide': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const turnId = String(payload.turnId ?? '') as AgentTurnId;
          const entryId = String(payload.entryId ?? '') as AgentLedgerEntryId;
          const decision = String(payload.decision ?? 'ABORT') as ReconcileDecision;
          const idempotencyKey = meta?.idempotencyKey ?? `reconcile_${entryId}_${decision}`;
          try {
            return await merchantAgentApi.decideReconcile(turnId, entryId, {
              idempotencyKey,
              decision,
              ...(typeof payload.externalRef === 'string' ? { externalRef: payload.externalRef } : {}),
              ...(typeof payload.note === 'string' ? { note: payload.note } : {}),
            });
          } catch (err) {
            if (isConflictError(err)) {
              toast.info('该异常核实已由其他端处理');
              if (actionSessionId) void refreshSessionDetail(actionSessionId);
              return { conflictResolved: true };
            }
            throw err;
          }
        },
        'delegation.retry': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const delegationId = String(payload.delegationId ?? '');
          const idempotencyKey = meta?.idempotencyKey ?? `dlg_retry_${delegationId}_${Date.now()}`;
          const res = await merchantAgentApi.retryDelegation(delegationId, idempotencyKey);
          toast.success('已安排重新执行该协同子任务');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res;
        },
        'delegation.cancel': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const delegationId = String(payload.delegationId ?? '');
          const idempotencyKey = meta?.idempotencyKey ?? `dlg_cancel_${delegationId}_${Date.now()}`;
          const reason = typeof payload.reason === 'string' ? payload.reason : undefined;
          const res = await merchantAgentApi.cancelDelegation(delegationId, idempotencyKey, reason);
          toast.info('已发送取消协同子任务指令');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res;
        },
        'memory.undo_personal': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const memoryId = String(payload.memoryId ?? '');
          const idempotencyKey = meta?.idempotencyKey ?? `undo_pm_${memoryId}`;
          const res = await merchantAgentApi.undoPersonalMemory(memoryId, idempotencyKey);
          toast.success('已撤销该条个人偏好');
          return res;
        },
        'routine.pause': async (payload: Record<string, unknown>) => {
          const routineId = String(payload.routineId ?? '') as import('@lingshu/shared').ProactiveRoutineId;
          try {
            const res = await merchantAgentApi.pauseRoutine(routineId);
            toast.success('已暂停该主动托管任务');
            return res;
          } catch (err) {
            const code = (err as { code?: string })?.code;
            if (code === 'ROUTINE_NOT_FOUND') {
              toast.info('该托管任务已删除');
              throw new Error('该托管任务已删除');
            }
            throw err;
          }
        },
        'routine.resume': async (payload: Record<string, unknown>) => {
          const routineId = String(payload.routineId ?? '') as import('@lingshu/shared').ProactiveRoutineId;
          try {
            const res = await merchantAgentApi.resumeRoutine(routineId);
            toast.success('已恢复该主动托管任务');
            return res;
          } catch (err) {
            const code = (err as { code?: string })?.code;
            if (code === 'ROUTINE_NOT_FOUND') {
              toast.info('该托管任务已删除');
              throw new Error('该托管任务已删除');
            }
            throw err;
          }
        },
        'lead.retry_handoff': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const leadId = String(payload.leadId ?? '') as import('@lingshu/shared').LeadId;
          const cardRefId = typeof payload.cardRefId === 'string' ? payload.cardRefId : undefined;
          const targetAgentCode =
            typeof payload.targetAgentCode === 'string' ? payload.targetAgentCode : undefined;
          const res = await merchantLeadApi.dispatchHandoff(leadId, {
            targetAgentCode,
            sourceSessionId: actionSessionId ?? undefined,
            cardRefId,
            idempotencyKey: meta?.idempotencyKey ?? `retry_${leadId}_${Date.now()}`,
          });
          const refKey = cardRefId ?? (typeof payload.handoffId === 'string' ? payload.handoffId : '');
          if (refKey) {
            setActiveSession((prev) =>
              prev
                ? applyCardStateEvent(prev, {
                    cardKind: 'lead_handoff',
                    refId: refKey,
                    status: res.handoffState,
                    leadHandoffPatch: {
                      status: res.handoffState === 'DEGRADED' ? 'DEGRADED' : 'DISPATCHED',
                      handoffId: (res.handoffId as import('@lingshu/shared').HandoffId | null) ?? null,
                      toAgentCode: res.toAgentCode ?? undefined,
                      toAgentName: res.toAgentName ?? undefined,
                      summary:
                        res.handoffState === 'DEGRADED'
                          ? (res.degradedReasonZh ?? '重试交接失败，请稍后再试')
                          : `已重新派发给「${res.toAgentName ?? res.toAgentCode}」承接跟进`,
                      degradedCode:
                        (res.degradedCode as import('@lingshu/shared').LeadHandoffDegradedCode | null) ?? null,
                      degradedReasonZh: res.degradedReasonZh,
                      canRetry: res.handoffState === 'DEGRADED',
                    },
                  })
                : prev,
            );
          }
          if (res.handoffState === 'DEGRADED') {
            toast.warning(res.degradedReasonZh ?? '重试交接暂未成功');
          } else {
            toast.success(`已重新派发给「${res.toAgentName ?? res.toAgentCode}」`);
          }
          return res;
        },
        'desktop.cancel_execution': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const executionId = String(payload.executionId ?? '');
          try {
            const res = await merchantFetch<{ status?: string }>(
              `/api/v1/merchant/desktop/executions/${encodeURIComponent(executionId)}/cancel`,
              {
                method: 'POST',
                headers: meta?.idempotencyKey ? { 'idempotency-key': meta.idempotencyKey } : undefined,
                body: JSON.stringify({ reason: '用户在工作台手动中止' }),
              },
            );
            const cancelStatus = res?.status;
            if (cancelStatus === 'UNREACHABLE') {
              toast.warning('桌面端当前离线或任务已转人工核实，暂无法直接中止');
              return res;
            }
            if (cancelStatus === 'ALREADY_COMPLETED') {
              setActiveSession((prev) =>
                prev
                  ? applyCardStateEvent(prev, {
                      cardKind: 'desktop_execution',
                      refId: executionId,
                      status: 'COMPLETED',
                      desktopPatch: { lifecycle: 'COMPLETED', stepLabel: '任务已完成' },
                    })
                  : prev,
              );
              toast.info('任务已完成，无需中止');
              return res;
            }
            setActiveSession((prev) =>
              prev
                ? applyCardStateEvent(prev, {
                    cardKind: 'desktop_execution',
                    refId: executionId,
                    status: 'CANCELLED',
                    desktopPatch: { lifecycle: 'CANCELLED', stepLabel: '已中止执行' },
                  })
                : prev,
            );
            toast.success('已中止桌面任务执行');
            return res;
          } catch (err) {
            toast.error(err instanceof Error ? err.message : '中止桌面任务失败，请稍后重试');
            return { ok: false };
          }
        },
        'media.cancel_job': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const executionId = String(payload.executionId ?? '') as AgentLedgerEntryId;
          const idempotencyKey = meta?.idempotencyKey ?? `media_cancel_${executionId}_${Date.now()}`;
          const res = await merchantAgentApi.cancelMediaJob(executionId, idempotencyKey);
          setActiveSession((prev) =>
            prev
              ? applyCardStateEvent(prev, {
                  cardKind: 'media_generation',
                  refId: executionId,
                  status: res.mediaPatch.status,
                  mediaPatch: res.mediaPatch,
                })
              : prev,
          );
          toast.info(res.status === 'ALREADY_COMPLETED' ? '素材已生成完成' : '已取消生成，未扣除积分');
          return res;
        },
        'assets.trigger_understand':triggerAsset,
        'assets.save_from_media':async(payload:Record<string,unknown>,meta?:LiquidDirectApiMeta)=>
          merchantFetch('/api/v1/merchant/assets/import',{method:'POST',body:JSON.stringify({
            source:'OPEN_MEDIA',fileId:payload.fileId,storeId:currentStoreId??undefined,
            idempotencyKey:meta?.idempotencyKey??crypto.randomUUID(),
          })}),
        'media.download_url': async (payload: Record<string, unknown>) => {
          const fileId = String(payload.fileId ?? '') as FileId;
          const res = await fileApi.downloadUrl(fileId);
          const link = document.createElement('a');
          link.href = res.downloadUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.download = '';
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          return { ok: true };
        },
        'connector.oauth_start': async (payload: Record<string, unknown>) => {
          const connectorId = String(payload.connectorId ?? '') as ConnectorId;
          const authRequestId = payload.authRequestId
            ? (String(payload.authRequestId) as ConnectorAuthRequestId)
            : undefined;
          const extraScopes = Array.isArray(payload.extraScopes)
            ? payload.extraScopes.map(String)
            : undefined;
          const originSessionId = actionSessionId;
          const mode = payload.mode === 'poll_once' ? 'poll_once' : 'open';

          const pollAuthRequest = async () =>
            authRequestId ? merchantCapabilityApi.getAuthRequestStatus(authRequestId) : null;

          if (mode === 'poll_once') {
            const latest = await pollAuthRequest();
            if (latest && latest.status !== 'PENDING') {
              setOAuthFallback((current) => (current?.watchKey === authRequestId ? null : current));
              if (originSessionId && activeSessionIdRef.current === originSessionId) {
                void refreshSessionDetail(originSessionId);
              }
            }
            return latest ?? { status: 'PENDING' };
          }

          const watchKey = authRequestId ?? connectorId;
          activeOAuthWatchersRef.current.get(watchKey)?.();

          const session = await startOAuthPopupSession({
            authorize: () =>
              merchantCapabilityApi.authorizeOAuth(connectorId, { authRequestId, extraScopes }),
            pollStatus: authRequestId ? pollAuthRequest : undefined,
          });

          activeOAuthWatchersRef.current.set(watchKey, session.cancel);
          if (session.fallbackUrl && originSessionId) {
            setOAuthFallback({ sessionId: originSessionId, watchKey, href: session.fallbackUrl });
          } else {
            setOAuthFallback((current) => (current?.watchKey === watchKey ? null : current));
          }
          void session.completion.then((terminal) => {
            if (activeOAuthWatchersRef.current.get(watchKey) !== session.cancel) return;
            activeOAuthWatchersRef.current.delete(watchKey);
            setOAuthFallback((current) => (current?.watchKey === watchKey ? null : current));
            if (terminal.status === 'AUTHORIZED') void refreshConnectors();
            if (terminal.status !== 'PENDING' && originSessionId && activeSessionIdRef.current === originSessionId) {
              void refreshSessionDetail(originSessionId);
            }
          });

          return { status: 'PENDING', popupBlocked: session.popupBlocked };
        },
        'connector.complete_key': async (payload: Record<string, unknown>) => {
          const connectorId = String(payload.connectorId ?? '') as ConnectorId;
          const authRequestId = String(payload.authRequestId ?? '') as ConnectorAuthRequestId;
          const secret = (payload.secret ?? {}) as {
            readonly apiKey?: string;
            readonly bearerToken?: string;
            readonly username?: string;
            readonly password?: string;
          };
          await merchantCapabilityApi.upsertCredential(connectorId, secret);
          const resumed = await merchantCapabilityApi.completeApiKeyAuthRequest(authRequestId);
          void refreshConnectors();
          return resumed;
        },
        'connector.auth_cancel': async (payload: Record<string, unknown>) => {
          const authRequestId = String(payload.authRequestId ?? '') as ConnectorAuthRequestId;
          activeOAuthWatchersRef.current.get(authRequestId)?.();
          activeOAuthWatchersRef.current.delete(authRequestId);
          setOAuthFallback((current) => (current?.watchKey === authRequestId ? null : current));
          return merchantCapabilityApi.cancelAuthRequest(authRequestId);
        },
        'desktop.refresh_verify_media': async (payload: Record<string, unknown>) => {
          const executionId = String(payload.executionId ?? '');
          const res = await geoApi.refreshVerifyMedia(executionId);
          toast.info('已通知桌面端刷新扫码二维码');
          return res.data;
        },
        'geo.submit_backlink': async (payload: Record<string, unknown>) => {
          const contentId = String(payload.contentId ?? '');
          const publishedUrl = String(payload.publishedUrl ?? '');
          const res = await geoApi.submitBacklink(contentId, publishedUrl);
          toast.success('已回填外部发布链接，系统将自动追踪收录效果');
          return res.data;
        },
        'geo.save_variant_edit': async (payload: Record<string, unknown>) => {
          const contentId = String(payload.contentId ?? '');
          const res = await geoApi.updateVariant(contentId, {
            ...(typeof payload.title === 'string' ? { title: payload.title } : {}),
            ...(typeof payload.bodyMarkdown === 'string' ? { bodyMarkdown: payload.bodyMarkdown } : {}),
            ...(Array.isArray(payload.tags) ? { tags: payload.tags.map(String) } : {}),
            expectedUpdatedAt:
              typeof payload.expectedUpdatedAt === 'string'
                ? payload.expectedUpdatedAt
                : new Date().toISOString(),
          });
          toast.success('已保存稿件修改并重新完成合规检测');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res.data;
        },
        'geo.regenerate_infocards': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const contentId = String(payload.contentId ?? '');
          const res = await geoApi.regenerateInfoCards(contentId, meta?.idempotencyKey);
          toast.success('已重新生成 3:4 干货信息卡');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res.data;
        },
        // Feature 931：工作台 A2UI 追爆发布状态卡 DIRECT_API 接线（P0-7）
        'viral.retry_publish': async (payload: Record<string, unknown>) => {
          const publishItemId = String(payload.publishItemId ?? '');
          const res = await viralApi.retryPublishItem(publishItemId);
          toast.success('已重新发起追爆发布任务');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res;
        },
        'viral.reconcile_publish': async (payload: Record<string, unknown>) => {
          const publishItemId = String(payload.publishItemId ?? '');
          const conclusion =
            payload.conclusion === 'CONFIRMED_PUBLISHED' ||
            payload.conclusion === 'CONFIRMED_UNSUBMITTED' ||
            payload.conclusion === 'STILL_UNKNOWN'
              ? payload.conclusion
              : 'STILL_UNKNOWN';
          const res = await viralApi.reconcilePublishItem(publishItemId, {
            action: 'MANUAL_CONFIRM',
            conclusion,
            evidenceRef:
              payload.evidenceRef && typeof payload.evidenceRef === 'object'
                ? (payload.evidenceRef as Record<string, string>)
                : undefined,
          });
          if (conclusion === 'STILL_UNKNOWN') {
            toast.info('当前任务仍处于防重发保护态，请前往追爆中心核对平台作品并提交核实凭证');
          } else {
            toast.success('已完成人工核实登记');
          }
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res;
        },
        'viral.refresh_metrics': async (payload: Record<string, unknown>) => {
          const publishItemId = String(payload.publishItemId ?? '');
          const res = await viralApi.refreshWorkMetrics(publishItemId);
          toast.success('已触发互动数据刷新');
          if (actionSessionId) void refreshSessionDetail(actionSessionId);
          return res;
        },
      }) as const,
    [triggerAsset,currentStoreId, actionSessionId, refreshConnectors, refreshSessionDetail],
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
    connectionStatus,
    loadingEarlier,
    sending,
    composerMode,
    setComposerMode,
    turnBusyAction,
    queueBusyTurnId,
    draft,
    updateDraft,
    availableSkills,
    skillsLoadError,
    availableConnectors,
    refreshConnectors,
    unreadSessionIds,
    oauthFallbackUrl: oauthFallback?.sessionId === activeSession?.id ? oauthFallback?.href : undefined,
    loadMoreSessions: () => (nextCursor ? void loadSessions(nextCursor) : undefined),
    loadEarlierMessages,
    selectSession,
    startNewSession,
    applyDelegationPrefill,
    reconnectSession,
    sendMessage,
    stopGeneration: cancelActiveTurn,
    pauseActiveTurn,
    resumeActiveTurn,
    cancelActiveTurn,
    editQueuedTurn,
    withdrawQueuedTurn,
    retryLast: () => {
      const snap = lastSubmittedRef.current.get(activeSession?.id ?? '__new__')
        ?? readWorkbenchSubmitSnapshot(activeSession?.id);
      const plan = planWorkbenchRetry(streaming?.turnId ?? activeSession?.activeTurn?.turnId, snap);
      if (plan.kind === 'retryTurn' && activeSession?.id) {
        void merchantAgentApi
          .retryTurn(plan.turnId as AgentTurnId)
          .then(() => {
            setStreaming((prev) => (prev ? { ...prev, errorMessage: null } : prev));
            subscribeSession(activeSession.id, lastCommittedSeqRef.current);
          })
          .catch((err) => {
            toast.error(err instanceof Error ? err.message : '重试发送失败，请稍后再试');
          });
        return;
      }
      if (plan.kind !== 'resend') return;
      void sendMessage({
        content: plan.snap.content,
        fileIds: plan.snap.fileIds,
        skillCodes: plan.snap.skillCodes,
        attachments: plan.snap.attachments,
        ...(plan.snap.a2uiAction ? { a2uiAction: plan.snap.a2uiAction } : {}),
        reuseClientRequestId: plan.snap.clientRequestId,
        connectorMode: plan.snap.connectorMode,
        connectorIds: plan.snap.connectorIds,
        thinkingMode: plan.snap.thinkingMode,
        webSearchMode: plan.snap.webSearchMode,
        attachmentMetas: plan.snap.attachmentMetas,
        suppressOptimisticBubble: true,
      });
    },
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
    assetConsent,
    directApiHandlers,
  };
}
