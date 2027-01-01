import {useAssetConsent} from './useAssetConsent';
import { merchantFetch } from '../../api-client';
import {
  AGENT_KERNEL_INVARIANTS,
  formatAgentToolStepLabel,
  inferModalityFromMime,
  INVITE_SECRET_MASK_COPY,
  type A2UIUserAction,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type AgentThinkingMode,
  type AgentTurnId,
  type AssetId,
  type CardStateEventPayload,
  type ComplianceAnnotationItem,
  type ConnectorAuthRequestId,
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
import { merchantLegalApi } from '../../api/legal-api';
import { merchantCreditApi } from '../../api/credit-api';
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
  type A2uiSurfaceFramePayload,
} from './workbench-sse-reducer';
import { EMPTY_DRAFT, useWorkbenchDraft, type ComposerDraft } from './useWorkbenchDraft';
import { useWorkbenchCatalog } from './useWorkbenchCatalog';

function makeClientKey(prefix: string): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function isConflictError(err: unknown): boolean {
  const apiErr = err as { readonly httpStatus?: number; readonly code?: string } | null;
  return apiErr?.httpStatus === 409 || apiErr?.code === 'RESOURCE_CONFLICT';
}

/** 与后端 buildImmediateSessionTitle 保持完全同口径，首轮发送后即时刷新左侧与顶栏标题 */
function buildImmediateTitle(raw: string): string {
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/[#>*`[\]()]/g, '')
    .trim();
  if (!cleaned) return '新对话';
  return cleaned.slice(0, AGENT_KERNEL_INVARIANTS.IMMEDIATE_TITLE_MAX_CHARS);
}

export interface CrossStoreSessionNotice {
  readonly sessionId: SessionId;
  readonly targetStoreId: StoreId | null;
  readonly message: string;
}

/** 商家端多会话 AI 工作台核心控制器（L4 Session 双轨 SSE、上翻分页、运行中控制面与排队编辑撤回） */
export function useWorkbenchController(opts: {
  readonly tenantId?: string | null;
  readonly userId?: string | null;
  readonly currentStoreId: StoreId | null;
  readonly initialSkillCode?: string | null;
  readonly initialSessionId?: SessionId | null;
  readonly onActiveSessionChange?: (sessionId: SessionId | null) => void;
  readonly onRefreshPendingBadge: () => Promise<void>;
}) {
  const { tenantId, userId, currentStoreId, initialSkillCode, initialSessionId } = opts;
  const archiveScope=useRef(new AbortController());
  useEffect(()=>{
    const next=new AbortController();
    archiveScope.current=next;
    return ()=>next.abort();
  },[currentStoreId, tenantId, userId]);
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
  const [turnBusyAction, setTurnBusyAction] = useState<'pause' | 'resume' | 'cancel' | null>(null);
  const [queueBusyTurnId, setQueueBusyTurnId] = useState<AgentTurnId | null>(null);
  const { availableSkills, skillsLoadError, availableConnectors, refreshConnectors } =
    useWorkbenchCatalog(`${tenantId ?? ''}:${userId ?? ''}:${currentStoreId ?? 'global'}`);
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => new Set());
  const [oauthFallback, setOAuthFallback] = useState<{
    sessionId: SessionId;
    watchKey: string;
    href: string;
  } | null>(null);
  const activeOAuthWatchersRef = useRef<Map<string, () => void>>(new Map());
  const initialSkillAppliedRef = useRef<string | null>(null);
  const pendingPrefillSkillCodesRef = useRef<readonly string[]>([]);

  const [crossStoreNotice, setCrossStoreNotice] = useState<CrossStoreSessionNotice | null>(null);
  const { draft, setDraft, updateDraft, readScopedDraft, makeScopedMemoryKey, rememberDraft } = useWorkbenchDraft({
    tenantId, userId, storeId: currentStoreId, sessionKey: activeSession?.id ?? '__new__',
    skills: availableSkills, connectors: availableConnectors,
  });
  const sseAbortRef = useRef<AbortController | null>(null);
  const subscribedSessionRef = useRef<SessionId | null>(null);
  const lastCommittedSeqRef = useRef<number>(0);
  const activeSessionIdRef = useRef<SessionId | null>(null);
  const selectRequestIdRef = useRef<number>(0);
  const lastSubmittedRef = useRef(new Map<string, WorkbenchSubmitSnapshot>());

  // 换账号、换企业或切门店时立即中止旧 SSE 连接并重新加载对应主体的隔离草稿（AC-09 / D-10）
  useEffect(() => {
    sseAbortRef.current?.abort();
    sseAbortRef.current = null;
    subscribedSessionRef.current = null;
    setDraft(readScopedDraft(activeSessionIdRef.current ?? '__new__'));
    setCrossStoreNotice(null);
  }, [tenantId, userId, currentStoreId, readScopedDraft]);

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
        if (!Array.isArray(res?.items)) throw new Error('会话列表暂时不可用，请稍后再试');
        setSessions((prev) => (cursor ? [...prev, ...res.items] : res.items));
        if (!cursor) {
          const currentId = activeSessionIdRef.current;
          const latest = currentId ? res.items.find((s) => s.id === currentId) : undefined;
          if (latest) {
            setActiveSession((prev) =>
              prev && prev.id === latest.id && (prev.title !== latest.title || prev.titleSource !== latest.titleSource)
                ? { ...prev, title: latest.title, titleSource: latest.titleSource }
                : prev,
            );
          }
        }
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
    if (!initialSkillCode) {
      initialSkillAppliedRef.current = null;
      return;
    }
    if (initialSkillAppliedRef.current === initialSkillCode) return;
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
    const base = readScopedDraft('__new__');
    const mergedSkills = matched.reduce(
      (acc, item) => (acc.some((s) => s.skillCode === item.skillCode) ? acc : [...acc, item]),
      [...base.skills],
    );
    const next: ComposerDraft = { ...base, skills: mergedSkills };
    rememberDraft('__new__', next);
    if (activeSessionIdRef.current === null) {
      setDraft(next);
    }
  }, [availableSkills, rememberDraft, readScopedDraft, setDraft]);

  const detailGeneration = useRef(0);
  const clearPendingPreview = useRef<(() => void) | null>(null);
  const stopSse = useCallback(() => {
    detailGeneration.current++;
    sseAbortRef.current?.abort();
    sseAbortRef.current = null;
    subscribedSessionRef.current = null;
    lastCommittedSeqRef.current = 0;
  }, []);

  const refreshSessionDetail = useCallback(async (sessionId: SessionId) => {
    if (activeSessionIdRef.current !== sessionId) return;
    const request = ++detailGeneration.current;
    const detail = await merchantAgentApi.getSessionDetail(sessionId).catch(() => null);
    if (detail && request === detailGeneration.current && activeSessionIdRef.current === sessionId &&
        detail.snapshotSeq >= lastCommittedSeqRef.current) {
      if (!detail.activeTurn) {
        clearPendingPreview.current?.();
        setStreaming(prev => prev?.errorMessage ? prev : null);
      }
      setActiveSession(prev => {
        if (!prev || prev.id !== sessionId || !detail.hasEarlier || detail.oldestSeq == null ||
            !prev.oldestSeq || prev.oldestSeq >= detail.oldestSeq) return detail;
        const earlier = prev.messages.filter(m => m.seq < detail.oldestSeq!);
        return { ...detail, messages: [...earlier, ...detail.messages], oldestSeq: prev.oldestSeq, hasEarlier: prev.hasEarlier };
      });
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
      let pendingTurnId = '';
      let rafId: number | null = null;

      const clearPreviewBuffers = () => {
        pendingText = '';
        pendingThinking = '';
        pendingTurnId = '';
        if (rafId !== null && globalThis.cancelAnimationFrame) {
          globalThis.cancelAnimationFrame(rafId);
        }
        rafId = null;
      };

      clearPendingPreview.current = clearPreviewBuffers;
      abort.signal.addEventListener('abort', clearPreviewBuffers, { once: true });
      const flushDeltas = () => {
        rafId = null;
        if (!pendingText && !pendingThinking) return;
        const textChunk = pendingText;
        const thinkChunk = pendingThinking;
        const nextTurnId = pendingTurnId;
        pendingText = '';
        pendingThinking = '';
        pendingTurnId = '';
        setStreaming((prev) => ({
          turnId: nextTurnId || prev?.turnId || '',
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

      const stripInviteCopyFromSurface = (surface: A2UIV1Message): A2UIV1Message => {
        if (!('updateComponents' in surface)) return surface;
        let changed = false;
        const comps = surface.updateComponents.components.map((comp) => {
          if (comp.component !== 'system_op_confirm' || comp.props['mode'] !== 'RECEIPT') return comp;
          if (!comp.props['inviteId'] && !comp.props['copyableLink']) return comp;
          changed = true;
          const { inviteId: _id, copyableLink: _link, copyableLinkLabel: _label, ...rest } = comp.props;
          return {
            ...comp,
            props: {
              ...rest,
              receiptSummary: INVITE_SECRET_MASK_COPY,
            },
          };
        });
        return changed ? { ...surface, updateComponents: { ...surface.updateComponents, components: comps } } : surface;
      };

      const stripLocalInviteCopy = () => {
        setActiveSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) =>
              m.a2uiSurfaces?.length
                ? { ...m, a2uiSurfaces: m.a2uiSurfaces.map(stripInviteCopyFromSurface) }
                : m,
            ),
          };
        });
        setStreaming((prev) =>
          prev && prev.a2uiSurfaces.length > 0
            ? { ...prev, a2uiSurfaces: prev.a2uiSurfaces.map(stripInviteCopyFromSurface) }
            : prev,
        );
      };

      void consumeAgentSessionSse({
        sessionId,
        initialLastEventSeq,
        signal: abort.signal,
        onReconnecting: () => {
          if (sseAbortRef.current !== abort) return;
          detailGeneration.current++;
          if (activeSessionIdRef.current === sessionId) {
            setConnectionStatus('reconnecting');
            stripLocalInviteCopy();
          }
        },
        onReconnected: () => {
          if (sseAbortRef.current !== abort) return;
          if (activeSessionIdRef.current === sessionId) {
            setConnectionStatus('connected');
            // P1-06：瞬时重连成功后只读刷新当前会话投影，恢复合法老板在 onReconnecting 中被保守收起的复制入口
            void refreshSessionDetail(sessionId);
          }
        },
        onFatalError: (err) => {
          if (sseAbortRef.current !== abort) return;
          detailGeneration.current++;
          sseAbortRef.current = null;
          subscribedSessionRef.current = null;
          clearPreviewBuffers();
          if (activeSessionIdRef.current !== sessionId) return;
          setConnectionStatus('disconnected');
          if (err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 404) {
            stripLocalInviteCopy();
            toast.error(err.message);
            return;
          }
          // 仅当连接失活且重连耗尽时，只读拉取一次已投影快照核对进度
          void refreshSessionDetail(sessionId);
        },
        onPreviewEvent: (type, rawData) => {
          if (activeSessionIdRef.current !== sessionId) return;
          const payload = (rawData ?? {}) as Record<string, unknown>;
          const turnId = typeof payload.turnId === 'string' ? payload.turnId : '';
          if (type === 'text.delta') {
            if (turnId) pendingTurnId = turnId;
            pendingText += String(payload.delta ?? '');
            scheduleFlush();
          } else if (type === 'thinking.delta') {
            if (turnId) pendingTurnId = turnId;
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
          if (sseAbortRef.current !== abort || activeSessionIdRef.current !== sessionId) return;
          if (type === 'snapshot.reset') {
            if ((rawData as SessionSnapshotPayload).snapshotSeq < lastCommittedSeqRef.current) return;
            detailGeneration.current++;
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
              prev && prev.id === sessionId
                ? applyA2uiSurfaceEvent(prev, seq, rawData as A2uiSurfaceFramePayload)
                : prev,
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
            // 终态对齐跨帧的工具结果、引用采用情况及账本，避免刷新后内容变化。
            if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(payload.status)) void refreshSessionDetail(sessionId);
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
    selectRequestIdRef.current += 1;
    stopSse();
    activeSessionIdRef.current = null;
    initialLoadedSessionRef.current = null;
    onActiveSessionChangeRef.current?.(null);
    setActiveSession(null);
    setCrossStoreNotice(null);
    setStreaming(null);
    setConnectionStatus('connected');
    setDraft(readScopedDraft('__new__'));
  }, [stopSse, readScopedDraft]);

  const applyDelegationPrefill = useCallback(
    (prompt: string, skillCodes?: readonly string[]) => {
      startNewSession();
      const base = readScopedDraft('__new__');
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
      rememberDraft('__new__', next);
      setDraft(next);
    },
    [startNewSession, availableSkills, readScopedDraft, rememberDraft, setDraft],
  );

  const selectSession = useCallback(
    async (sessionId: SessionId) => {
      const reqId = ++selectRequestIdRef.current;
      setCrossStoreNotice(null);
      try {
        // B2-P1-02：先校验跨店与合法性，确认可打开后再 stopSse 与切换 activeSessionIdRef，确保点「返回」原会话不断流
        const detail = await merchantAgentApi.getSessionDetail(sessionId);
        if (selectRequestIdRef.current !== reqId) return;
        if (detail.agentCode !== AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE) {
          startNewSession();
          toast.error('找不到这条对话');
          return;
        }
        // FR-08 / COPY-14：跨店历史不静默开空白新会话，提示切换门店并保留返回路径
        if (detail.storeId && currentStoreId && detail.storeId !== currentStoreId) {
          setCrossStoreNotice({
            sessionId,
            targetStoreId: detail.storeId as StoreId,
            message: '该对话属于其他门店，切换后可打开',
          });
          return;
        }
        stopSse();
        setStreaming(null);
        setConnectionStatus('connected');
        activeSessionIdRef.current = sessionId;
        setUnreadSessionIds((prev) => {
          if (!prev.has(sessionId)) return prev;
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
        setDraft(readScopedDraft(sessionId));
        setActiveSession(detail);
        onActiveSessionChangeRef.current?.(sessionId);
        subscribeSession(sessionId, detail.snapshotSeq);
      } catch (err) {
        if (selectRequestIdRef.current !== reqId) return;
        const apiErr = err as { readonly httpStatus?: number; readonly code?: string } | null;
        if (apiErr?.code === 'STORE_CONTEXT_MISMATCH' || apiErr?.httpStatus === 409) {
          setCrossStoreNotice({
            sessionId,
            targetStoreId: null,
            message: '该对话属于其他门店，切换后可打开',
          });
          return;
        }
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
    [stopSse, subscribeSession, startNewSession, readScopedDraft, currentStoreId],
  );

  const reconnectSession = useCallback(() => {
    if (!activeSession?.id) return;
    const seq = lastCommittedSeqRef.current || activeSession.snapshotSeq;
    subscribeSession(activeSession.id, seq);
    void refreshSessionDetail(activeSession.id);
  }, [activeSession?.id, activeSession?.snapshotSeq, subscribeSession, refreshSessionDetail]);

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
      const pendingSelectedAssets = override?.a2uiAction ? [] : snapshotDraft.selectedAssets;
      const pendingSelectedAssetIds = pendingSelectedAssets.map((a) => a.assetId);
      // 放行纯附件或纯企业素材直发（BR-03 / BR-12）：仅当文本、附件与素材均为空时拦截
      if (!content && pendingFileIds.length === 0 && pendingSelectedAssetIds.length === 0) return false;

      let targetSessionId = activeSession?.id ?? null;
      const originScope = archiveScope.current;
      const selection = selectRequestIdRef.current;
      const stillHere = () => !originScope.signal.aborted && activeSessionIdRef.current === targetSessionId &&
        (targetSessionId !== null || selection === selectRequestIdRef.current);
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
        const submitScope = { tenantId, userId, storeId: currentStoreId };
        lastSubmittedRef.current.set(makeScopedMemoryKey(targetSessionId ?? '__new__'), submitSnapshot);
        persistWorkbenchSubmitSnapshot(targetSessionId ?? undefined, submitSnapshot, submitScope);

        if (!targetSessionId) {
          const created = await merchantAgentApi.createSession({});
          if (!stillHere()) return false;
          targetSessionId = created.id;
          lastSubmittedRef.current.delete(makeScopedMemoryKey('__new__'));
          lastSubmittedRef.current.set(makeScopedMemoryKey(created.id), submitSnapshot);
          promoteWorkbenchSubmitSnapshot(created.id, submitScope);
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

        // 仅当无活跃 Turn 且无待处理排队消息时乐观追加用户气泡；否则由排队条承接（避免排队消息与上方气泡重复）
        const hasInFlightTurn = Boolean(
          activeSession?.activeTurn || (activeSession?.queuedTurns?.length ?? 0) > 0,
        );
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
            ...(pendingSelectedAssetIds.length > 0
              ? {
                  selectedAssetIds: pendingSelectedAssetIds,
                  selectedAssets: pendingSelectedAssets.map((a) => ({
                    assetId: a.assetId,
                    title: a.title,
                    mediaType: a.mediaType,
                    light: a.light,
                  })),
                }
              : {}),
            ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
            createdAt: new Date().toISOString(),
          };
          setActiveSession((prev) => (prev ? { ...prev, messages: [...prev.messages, optimisticMsg] } : prev));
        }

        if (!override?.reuseClientRequestId && !override?.a2uiAction && !override?.fileIds && !override?.attachments) {
          // FR-09：发送成功后恢复该用户该企业的思考/联网偏好，绝不写回 AUTO
          const keptPrefsDraft: ComposerDraft = {
            ...EMPTY_DRAFT,
            thinkingMode: snapshotDraft.thinkingMode,
            webSearchMode: snapshotDraft.webSearchMode,
          };
          rememberDraft(targetSessionId, keptPrefsDraft);
          if (!activeSession) rememberDraft('__new__', keptPrefsDraft);
          setDraft(keptPrefsDraft);
        }

        const receipt = await merchantAgentApi.sendMessage(targetSessionId, {
          content,
          ...(fileIds.length > 0 ? { fileIds } : {}),
          ...(pendingSelectedAssetIds.length > 0 ? { selectedAssetIds: pendingSelectedAssetIds } : {}),
          ...(attachmentMetas.length > 0 ? { attachmentMetas } : {}),
          ...(skillCodes.length > 0 ? { selectedSkillCodes: skillCodes } : {}),
          ...(connectorMode === 'CUSTOM' ? { selectedConnectorIds: [...connectorIds] } : {}),
          ...(override?.a2uiAction ? { a2uiAction: override.a2uiAction } : {}),
          thinkingMode,
          webSearchMode,
          idempotencyKey: clientRequestId,
        });

        if (!stillHere()) return true;
        // 同步刷新左侧会话列表与画布顶栏的即时标题（避免首轮发完仍显示「新对话」需刷新）
        const fallbackTitleSource =
          content || pendingAttachments[0]?.fileName || pendingSelectedAssets[0]?.title || '附件对话';
        const immediateTitle = buildImmediateTitle(fallbackTitleSource);
        setActiveSession((prev) =>
          prev && prev.id === targetSessionId && prev.title === '新对话' && prev.titleSource === 'TRUNCATED'
            ? { ...prev, title: immediateTitle }
            : prev,
        );
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId && s.title === '新对话' && s.titleSource === 'TRUNCATED'
              ? { ...s, title: immediateTitle }
              : s,
          ),
        );
        // 方案 A：对话流发送的截图/本地附件仅作本轮上下文，不自动静默写入企业素材库；
        // 用户可在附件预览弹窗中按需显式点击「存入素材库」。
        if (receipt.coalesced) {
          toast.info(`消息已合并到当前待处理任务（共 ${receipt.segmentCount} 条片段）`);
        }
        subscribeSession(targetSessionId, lastCommittedSeqRef.current);
        void loadSessions();
        return true;
      } catch (err) {
        if (!stillHere()) return false;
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

        const isAssetValidationFailed =
          apiErr?.code === 'ASSET_NOT_ACCESSIBLE' ||
          apiErr?.code === 'ASSET_UNAVAILABLE' ||
          apiErr?.code === 'ASSET_COMPLIANCE_BLOCKED';

        if (!targetSessionId) {
          if (!override?.a2uiAction && !override?.fileIds) {
            const invalidAssetIds = Array.isArray(apiErr?.meta?.invalidAssetIds)
              ? (apiErr.meta.invalidAssetIds as AssetId[])
              : undefined;
            const restored: ComposerDraft = invalidAssetIds ? { ...snapshotDraft, invalidAssetIds } : snapshotDraft;
            rememberDraft('__new__', restored);
            setDraft(restored);
          }
          toast.error(errMsg);
        } else if (isAssetValidationFailed) {
          // 920：所选素材刚被删除/违规下线/跨店越权时，回撤乐观气泡、保留草稿并标红失效胶囊供一键移除
          if (optimisticSeq !== null) {
            setActiveSession((prev) =>
              prev ? { ...prev, messages: prev.messages.filter((m) => m.seq !== optimisticSeq) } : prev,
            );
          }
          const invalidAssetIds = Array.isArray(apiErr?.meta?.invalidAssetIds)
            ? (apiErr.meta.invalidAssetIds as AssetId[])
            : undefined;
          const restored: ComposerDraft = invalidAssetIds ? { ...snapshotDraft, invalidAssetIds } : snapshotDraft;
          rememberDraft(targetSessionId, restored);
          setDraft(restored);
          toast.error(errMsg);
        } else if (isCreditInsufficient) {
          // FR-07：402 余额不足时恢复原文、附件与技能草稿，不丢失用户输入
          if (!override?.a2uiAction && !override?.fileIds) {
            rememberDraft(targetSessionId, snapshotDraft);
            setDraft(snapshotDraft);
          }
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
            if (!prev) return prev;
            const immediateTitle = buildImmediateTitle(
              content || pendingAttachments[0]?.fileName || pendingSelectedAssets[0]?.title || '附件对话',
            );
            const nextTitle =
              prev.title === '新对话' && prev.titleSource === 'TRUNCATED' ? immediateTitle : prev.title;
            const nextMessages = prev.messages.some(messageHasCreditInsufficientCard)
              ? prev.messages
              : [...prev.messages, creditMsg];
            return { ...prev, title: nextTitle, messages: nextMessages };
          });
          {
            const immediateTitle = buildImmediateTitle(
              content || pendingAttachments[0]?.fileName || pendingSelectedAssets[0]?.title || '附件对话',
            );
            setSessions((prev) =>
              prev.map((s) =>
                s.id === targetSessionId && s.title === '新对话' && s.titleSource === 'TRUNCATED'
                  ? { ...s, title: immediateTitle }
                  : s,
              ),
            );
          }
          setStreaming(null);
          void loadSessions();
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
            rememberDraft(targetSessionId, snapshotDraft);
            if (activeSessionIdRef.current === targetSessionId) setDraft(snapshotDraft);
          }
        }
        return false;
      } finally {
        setSending(false);
      }
    },
    [tenantId, userId, currentStoreId, activeSession, draft, makeScopedMemoryKey, rememberDraft, setDraft, subscribeSession, loadSessions],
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
        return true;
      } catch (err) {
        if (isConflictError(err)) {
          toast.info('该消息已开始处理，如需调整请补充到当前任务或停止');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        } else {
          toast.error(err instanceof Error ? err.message : '修改排队消息失败');
        }
        return false;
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
          toast.info('该消息已开始处理，如需调整请补充到当前任务或停止');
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

  // 双发裁决：先将纯文字补充到当前活跃轮次，成功后再撤回原排队消息（避免撤回成功但补充失败导致丢消息）
  const steerQueuedTurn = useCallback(
    async (turnId: AgentTurnId, text: string) => {
      const targetTurn = activeSession?.activeTurn;
      const trimmed = text.trim();
      if (!targetTurn || targetTurn.status === 'CANCELLING' || !trimmed) return;
      setQueueBusyTurnId(turnId);
      try {
        await merchantAgentApi.steerTurn(targetTurn.turnId, {
          steerId: makeClientKey('steer'),
          text: trimmed,
        });
      } catch (err) {
        if (isConflictError(err)) {
          toast.info('当前任务已结束，该消息将保留在队列中依次执行');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        } else {
          toast.error(err instanceof Error ? err.message : '补充到当前任务失败，原排队消息已保留');
        }
        setQueueBusyTurnId(null);
        return;
      }

      try {
        await merchantAgentApi.withdrawQueuedTurn(turnId);
        toast.success('已补充到当前任务');
      } catch (err) {
        if (isConflictError(err)) {
          toast.success('已补充到当前任务');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        } else {
          toast.info('已补充到当前任务，同步清理队列时遇到网络波动，正在刷新进度');
          if (activeSession?.id) void refreshSessionDetail(activeSession.id);
        }
      } finally {
        setQueueBusyTurnId(null);
      }
    },
    [activeSession?.activeTurn, activeSession?.id, refreshSessionDetail],
  );

  const inFlightApprovalsRef = useRef<Set<string>>(new Set());
  const resolvedApprovalsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    inFlightApprovalsRef.current.clear();
    resolvedApprovalsRef.current.clear();
  }, [activeSession?.id]);

  const handleHitlDecide = useCallback(
    async (input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>) => {
      // FR-16：前端提交中 / 已终态双锁防重入，杜绝双击或模态框与原卡并发重复提交
      if (
        inFlightApprovalsRef.current.has(input.approvalId) ||
        resolvedApprovalsRef.current.has(input.approvalId)
      ) {
        return { preferenceCreatedId: null };
      }
      inFlightApprovalsRef.current.add(input.approvalId);
      try {
        const res = await merchantAgentApi.decideApproval(input.approvalId, {
          decision: input.decision,
          editedArgs: input.editedArgs,
          reason: input.reason,
          rememberPreference: input.rememberPreference,
          preferenceSummary: input.preferenceSummary,
          autoApproveFuture: input.autoApproveFuture,
          idempotencyKey: input.idempotencyKey,
        });
        resolvedApprovalsRef.current.add(input.approvalId);
        // 立即消费 decide 回执中的 turnStatus，消除批准后页面仍停在 WAITING 的错位感
        const decidedTurnStatus = res.turnStatus;
        if (res.turnId && decidedTurnStatus) {
          setActiveSession((prev) => {
            if (!prev || !prev.activeTurn || prev.activeTurn.turnId !== res.turnId) return prev;
            if (
              decidedTurnStatus === 'COMPLETED' ||
              decidedTurnStatus === 'CANCELLED' ||
              decidedTurnStatus === 'FAILED'
            ) {
              return { ...prev, activeTurn: null, hasActiveRun: prev.queuedTurns.length > 0 };
            }
            return {
              ...prev,
              activeTurn: {
                ...prev.activeTurn,
                status: decidedTurnStatus,
                waitKind:
                  decidedTurnStatus === 'QUEUED' || decidedTurnStatus === 'RUNNING'
                    ? null
                    : prev.activeTurn.waitKind,
              },
            };
          });
        }
        void onRefreshBadgeRef.current();
        if (activeSessionIdRef.current) {
          void refreshSessionDetail(activeSessionIdRef.current);
        }
        return {
          preferenceCreatedId: res.preferenceCreatedId ?? null,
        };
      } catch (err) {
        // 409 冲突（如另一窗口已处理）：锁入终态集合并只读刷新快照追平，不引导用户重复批准
        const status = (err as { httpStatus?: number; status?: number } | null)?.httpStatus ??
          (err as { status?: number } | null)?.status;
        if (status === 409) {
          resolvedApprovalsRef.current.add(input.approvalId);
          void onRefreshBadgeRef.current();
          if (activeSessionIdRef.current) {
            void refreshSessionDetail(activeSessionIdRef.current);
          }
          return {
            preferenceCreatedId: null,
            conflictSynced: true,
          };
        }
        throw err;
      } finally {
        inFlightApprovalsRef.current.delete(input.approvalId);
      }
    },
    [refreshSessionDetail],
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
          const fieldDecisions: Record<string, import('@lingshu/shared').ComplianceDecision> = {};
          const fieldAnnotations: Record<string, ComplianceAnnotationItem[]> = {};
          for (const f of fields) {
            const r = await merchantComplianceApi.rewrite({
              mode: 'auto',
              channel,
              ...(industry ? { industry } : {}),
              text: f.text,
            });
            rewritten[f.key] = r.rewrittenText ?? f.text;
            // 保留合规枚举，审批状态无法用于判断文案是否通过复检。
            fieldDecisions[f.key] = r.decision;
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
        'desktop.trigger_folder_sync': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const folderId = typeof payload.folderId === 'string' ? payload.folderId : undefined;
          const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId : undefined;
          const res = await merchantFetch<{ executionId: string; batchId: string; status: string }>(
            '/api/v1/merchant/desktop/asset-folders/sync',
            {
              method: 'POST',
              headers: meta?.idempotencyKey ? { 'idempotency-key': meta.idempotencyKey } : undefined,
              body: JSON.stringify({
                ...(folderId ? { folderId } : {}),
                ...(deviceId ? { deviceId } : {}),
              }),
            },
          );
          toast.success('已通知桌面端开始增量同步素材');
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
        'wecom.feedback.ignore': async (payload: Record<string, unknown>) => {
          const insightId = typeof payload.insightId === 'string' ? payload.insightId : '';
          if (!insightId) throw new Error('缺少洞察标识');
          return merchantFetch(`/api/v1/merchant/scrm/feedback/insights/${encodeURIComponent(insightId)}/ignore`, {
            method: 'POST',
            body: JSON.stringify({}),
          });
        },
        'comment_mining.ingest_lead': async (payload: Record<string, unknown>) => {
          const res = await merchantFetch<{ ingestedCount: number; skippedLockedCount: number }>(
            '/api/v1/merchant/comment-mining/items/ingest',
            {
              method: 'POST',
              body: JSON.stringify(payload),
            },
          );
          toast.success(
            res.ingestedCount > 0
              ? `已将 ${res.ingestedCount} 条公域评论线索加入线索池`
              : '所选评论已在线索池中',
          );
          return res;
        },
        'comment_mining.mark_replied': async (payload: Record<string, unknown>) => {
          const itemId = typeof payload.itemId === 'string' ? payload.itemId : '';
          if (!itemId) throw new Error('缺少评论标识');
          const res = await merchantFetch(
            `/api/v1/merchant/comment-mining/items/${encodeURIComponent(itemId)}/status`,
            {
              method: 'POST',
              body: JSON.stringify({ actionStatus: 'REPLIED' }),
            },
          );
          toast.success('已标记为已回复');
          return res;
        },
        'comment_mining.ignore_item': async (payload: Record<string, unknown>) => {
          const itemId = typeof payload.itemId === 'string' ? payload.itemId : '';
          if (!itemId) throw new Error('缺少评论标识');
          const res = await merchantFetch(
            `/api/v1/merchant/comment-mining/items/${encodeURIComponent(itemId)}/status`,
            {
              method: 'POST',
              body: JSON.stringify({ actionStatus: 'IGNORED' }),
            },
          );
          toast.info('已忽略该条评论');
          return res;
        },
        'comment_mining.recheck_reply': async (payload: Record<string, unknown>) => {
          const itemId = typeof payload.itemId === 'string' ? payload.itemId : '';
          const replyText = typeof payload.replyText === 'string' ? payload.replyText : '';
          if (!itemId || !replyText) throw new Error('缺少话术内容');
          const res = await merchantFetch<{ passed: boolean; finalText: string; blockedReasons: string[] }>(
            `/api/v1/merchant/comment-mining/items/${encodeURIComponent(itemId)}/recheck-reply`,
            {
              method: 'POST',
              body: JSON.stringify({ replyText }),
            },
          );
          if (res.passed) {
            toast.success('已通过防吞评与合规复检并保存');
          } else {
            toast.warning(`已自动替换敏感引流词：${res.blockedReasons.join('、')}`);
          }
          return res;
        },
        'comment_mining.prefill_reply': async (payload: Record<string, unknown>) => {
          const itemId = typeof payload.itemId === 'string' ? payload.itemId : '';
          if (!itemId) throw new Error('缺少评论标识');
          const res = await merchantFetch<{
            prefilled: boolean;
            fallbackToLightCopy: boolean;
            replyText: string;
            targetUrl: string;
            reasonZh?: string;
          }>(`/api/v1/merchant/comment-mining/items/${encodeURIComponent(itemId)}/prefill-reply`, {
            method: 'POST',
            body: JSON.stringify({
              replyText: typeof payload.replyText === 'string' ? payload.replyText : undefined,
            }),
          });
          if (res.prefilled) {
            toast.success('已在桌面端为您定位并填入草稿，请核对后手动点击发送');
          } else {
            try {
              await navigator.clipboard?.writeText(res.replyText);
            } catch {
              // 剪贴板不可用时静默降级
            }
            toast.info(res.reasonZh ?? '已自动复制安全话术，请点「去评论区」手动粘贴回复');
          }
          return res;
        },
        'comment_mining.update_reply_mode': async (payload: Record<string, unknown>) => {
          const res = await merchantFetch('/api/v1/merchant/comment-mining/preferences/reply-mode', {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          toast.success(
            payload.replyMode === 'DESKTOP_PREFILL'
              ? '已切换为电脑助手辅助定位预填'
              : '已切换为轻路径一键复制模式',
          );
          return res;
        },
        'billing.check_credits': async () => {
          const summary = await merchantCreditApi.getSummary({ skipAuthRedirect: true });
          const net =
            typeof summary.signedNetAvailablePoints === 'number'
              ? summary.signedNetAvailablePoints
              : summary.availablePoints;
          return { availablePoints: Math.max(0, net) };
        },
        'legal.export_docx': async (payload: Record<string, unknown>) => {
          const reviewId = typeof payload.reviewId === 'string' ? payload.reviewId : '';
          const format = (payload.format as 'DOCX_REDLINE' | 'DOCX_CLEAN' | 'REPORT_DOCX' | 'LAWYER_PACK') ?? 'DOCX_REDLINE';
          if (!reviewId) throw new Error('缺少合同审查 ID');
          const res = await merchantLegalApi.exportContract(reviewId, format);
          const a = document.createElement('a');
          a.href = res.downloadUrl;
          a.download = res.fileName;
          a.click();
          toast.success(`已导出 ${res.fileName}`);
          return res;
        },
        'legal.export_case_docx': async (payload: Record<string, unknown>) => {
          const caseId = typeof payload.caseId === 'string' ? payload.caseId : '';
          if (!caseId) throw new Error('缺少法务研判档案 ID');
          const res = await merchantLegalApi.exportDisputeCase(caseId, 'DOCX_DRAFT');
          const a = document.createElement('a');
          a.href = res.downloadUrl;
          a.download = res.fileName;
          a.click();
          toast.success(`已导出 ${res.fileName}`);
          return res;
        },
        'legal.export_lawyer_pack': async (payload: Record<string, unknown>) => {
          const caseId = typeof payload.caseId === 'string' ? payload.caseId : '';
          if (!caseId) throw new Error('缺少法务研判档案 ID');
          const res = await merchantLegalApi.exportDisputeCase(caseId, 'LAWYER_PACK');
          const a = document.createElement('a');
          a.href = res.downloadUrl;
          a.download = res.fileName;
          a.click();
          toast.success(`已导出 ${res.fileName}`);
          return res;
        },
        'legal.company_refresh': async (payload: Record<string, unknown>) => {
          const checkId = typeof payload.checkId === 'string' ? payload.checkId : '';
          if (!checkId) throw new Error('缺少合作方背调 ID');
          const res = await merchantLegalApi.refreshCompanyCheck(checkId);
          toast.success('已强制刷新对方最新工商与司法信息');
          return res;
        },
        'legal.marketing_push_words': async (payload: Record<string, unknown>) => {
          const auditId = typeof payload.auditId === 'string' ? payload.auditId : '';
          const words = Array.isArray(payload.words)
            ? payload.words.filter((w): w is string => typeof w === 'string')
            : [];
          if (!auditId || words.length === 0) throw new Error('缺少待反哺的企业禁用词');
          const res = await merchantLegalApi.pushWordsToCompliance(auditId, words);
          toast.success(`已写入 ${res.addedCount} 个企业禁用词`);
          return res;
        },
        'map.batch_import_leads': async (payload: Record<string, unknown>, meta?: LiquidDirectApiMeta) => {
          const batchId = typeof payload.batchId === 'string' ? payload.batchId : '';
          const poiFingerprints = Array.isArray(payload.poiFingerprints)
            ? payload.poiFingerprints.filter((x): x is string => typeof x === 'string')
            : [];
          if (!batchId || poiFingerprints.length === 0) {
            throw new Error('缺少待入池的地图找客批次或商户清单');
          }
          const res = await merchantFetch<{
            importedCount: number;
            skippedDuplicateCount: number;
            importedPoiKeys: string[];
          }>(`/api/v1/merchant/map/batches/${encodeURIComponent(batchId)}/import-leads`, {
            method: 'POST',
            body: JSON.stringify({
              poiFingerprints,
              storeId: currentStoreId ?? undefined,
              idempotencyKey: meta?.idempotencyKey ?? crypto.randomUUID(),
              sourceSessionId: activeSession?.id ?? undefined,
            }),
          });
          toast.success(
            res.skippedDuplicateCount > 0
              ? `已入线索池 ${res.importedCount} 家（自动跳过重复 ${res.skippedDuplicateCount} 家）`
              : `已一键入线索池 ${res.importedCount} 家`,
          );
          return res;
        },
        'assets.save_from_media':async(payload:Record<string,unknown>,meta?:LiquidDirectApiMeta)=>
          merchantFetch('/api/v1/merchant/assets/import',{method:'POST',body:JSON.stringify({
            source:'OPEN_MEDIA',fileId:payload.fileId,storeId:currentStoreId??undefined,
            idempotencyKey:meta?.idempotencyKey??crypto.randomUUID(),
          })}),
        'team.copy_invite_link': async (payload: Record<string, unknown>) => {
          const inviteId = typeof payload.inviteId === 'string' ? payload.inviteId : '';
          if (!inviteId) {
            const msg = '邀请记录不可用';
            toast.error(msg);
            throw new Error(msg);
          }
          const stripSurfaceCopy = (s: A2UIV1Message): A2UIV1Message => {
            if (!('updateComponents' in s)) return s;
            return {
              ...s,
              updateComponents: {
                ...s.updateComponents,
                components: s.updateComponents.components.map((c) => {
                  if (c.component !== 'system_op_confirm' || c.props['mode'] !== 'RECEIPT') return c;
                  const { inviteId: _i, copyableLink: _l, copyableLinkLabel: _lb, ...rest } = c.props;
                  return { ...c, props: { ...rest, receiptSummary: INVITE_SECRET_MASK_COPY } };
                }),
              },
            };
          };
          const stripOnAuthFailure = () => {
            setActiveSession((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.a2uiSurfaces?.length
                    ? { ...m, a2uiSurfaces: m.a2uiSurfaces.map(stripSurfaceCopy) }
                    : m,
                ),
              };
            });
            setStreaming((prev) =>
              prev && prev.a2uiSurfaces.length > 0
                ? { ...prev, a2uiSurfaces: prev.a2uiSurfaces.map(stripSurfaceCopy) }
                : prev,
            );
          };
          const isAuthRevokedError = (err: unknown): boolean => {
            const status =
              err && typeof err === 'object' && 'httpStatus' in err
                ? (err as { httpStatus?: unknown }).httpStatus
                : undefined;
            return status === 401 || status === 403 || status === 404;
          };
          const currentSessionId = activeSessionIdRef.current;
          // 1. 若处于会话中，先做会话可读性校验（仅判 HTTP 200，不扫 50 条消息窗口，历史翻页完全可用）
          if (currentSessionId) {
            try {
              await merchantAgentApi.getSessionDetail(currentSessionId);
            } catch (err) {
              if (isAuthRevokedError(err)) {
                stripOnAuthFailure();
                const msg = '当前无权查看该会话或复制邀请链接';
                toast.error(msg);
                throw new Error(msg);
              }
              const msg = err instanceof Error ? err.message : '网络异常，请稍后重试';
              toast.error(msg);
              throw err;
            }
          }
          // 2. 复用现有受 team.manage 保护的 GET /api/v1/merchant/team/invites 实时拉取有效邀请
          let items: Array<{ readonly id: string; readonly invitePath?: string; readonly status?: string }> = [];
          try {
            const res = await merchantFetch<{
              readonly items: Array<{ readonly id: string; readonly invitePath?: string; readonly status?: string }>;
            }>('/api/v1/merchant/team/invites');
            items = res.items ?? [];
          } catch (err) {
            if (isAuthRevokedError(err)) {
              stripOnAuthFailure();
              const msg = '当前角色无权复制邀请链接';
              toast.error(msg);
              throw new Error(msg);
            }
            const msg = err instanceof Error ? err.message : '获取邀请链接失败，请稍后重试';
            toast.error(msg);
            throw err;
          }
          const target = items.find((item) => item.id === inviteId);
          // R3-01：严格校验邀请状态为 ACTIVE，拒绝已撤销或已过期邀请
          if (!target || target.status !== 'ACTIVE' || !target.invitePath) {
            const msg = '该邀请链接已撤销或已过期，无法复制';
            toast.error(msg);
            throw new Error(msg);
          }
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          const fullUrl = target.invitePath.startsWith('http')
            ? target.invitePath
            : `${origin}${target.invitePath.startsWith('/') ? target.invitePath : `/${target.invitePath}`}`;
          try {
            await navigator.clipboard.writeText(fullUrl);
          } catch {
            const msg = '写入剪贴板失败，请检查浏览器权限';
            toast.error(msg);
            throw new Error(msg);
          }
          return { ok: true };
        },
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
    steerQueuedTurn,
    retryLast: (failedTurnId?: string) => {
      const scope = archiveScope.current;
      const sessionKey = activeSession?.id ?? '__new__';
      const submitScope = { tenantId, userId, storeId: currentStoreId };
      const snap = lastSubmittedRef.current.get(makeScopedMemoryKey(sessionKey))
        ?? readWorkbenchSubmitSnapshot(activeSession?.id, submitScope);
      const plan = planWorkbenchRetry(failedTurnId ?? streaming?.turnId ?? activeSession?.activeTurn?.turnId, snap);
      const clearMatchingDraft = (sentContent: string) => {
        setDraft((prev) => {
          if (scope.signal.aborted || (activeSessionIdRef.current ?? '__new__') !== sessionKey ||
              prev !== draft || prev.text.trim() !== sentContent.trim() || !snap ||
              JSON.stringify(prev.attachments) !== JSON.stringify(snap.attachments ?? []) ||
              JSON.stringify(prev.skills.map((s) => s.skillCode)) !== JSON.stringify(snap.skillCodes) ||
              prev.connectorMode !== snap.connectorMode ||
              JSON.stringify(prev.selectedConnectorIds) !== JSON.stringify(snap.connectorIds)) return prev;
          const cleared: ComposerDraft = {
            ...EMPTY_DRAFT,
            thinkingMode: prev.thinkingMode,
            webSearchMode: prev.webSearchMode,
          };
          rememberDraft(sessionKey, cleared);
          return cleared;
        });
      };
      if (plan.kind === 'retryTurn' && activeSession?.id) {
        const retrySessionId = activeSession.id;
        setStreaming((prev) =>
          prev
            ? { ...prev, turnId: plan.turnId, errorMessage: null }
            : {
                turnId: plan.turnId,
                thinking: '',
                content: '',
                steps: [],
                a2uiSurfaces: [],
                annotations: [],
                reconnectingAttempt: 0,
                errorMessage: null,
              },
        );
        void merchantAgentApi
          .retryTurn(plan.turnId as AgentTurnId)
          .then(() => {
            if (scope.signal.aborted || activeSessionIdRef.current !== retrySessionId) return;
            if (snap?.content) clearMatchingDraft(snap.content);
            subscribeSession(retrySessionId, lastCommittedSeqRef.current);
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : '重试发送失败，请稍后再试';
            setStreaming((prev) =>
              prev && prev.turnId === plan.turnId ? { ...prev, errorMessage: msg } : prev,
            );
            toast.error(msg);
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
      }).then((ok) => {
        if (ok) clearMatchingDraft(plan.snap.content);
      });
    },
    crossStoreNotice,
    dismissCrossStoreNotice: () => setCrossStoreNotice(null),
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
