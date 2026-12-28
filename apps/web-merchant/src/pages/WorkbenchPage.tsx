import {AssetPreview} from './workbench/AssetPreview';
import {AssetIdSchema,FileIdSchema,OpenMediaKindSchema,SurfaceIdSchema,type AssetId} from '@lingshu/shared';
import { GeoVariantEditor } from './workbench/GeoVariantEditor';
import {
  AGENT_KERNEL_INVARIANTS,
  AGENT_VISIBILITY_LABELS,
  type FileId,
  type KbCitationItem,
  type OpenMediaKind,
  type ProactiveBroadcastSummaryDto,
  type SessionId,
  type StoreId,
  type WebSearchMode,
} from '@lingshu/shared';
import { hasAnyPermission, hasPermission } from '@lingshu/shared/permissions';
import {
  AgentConversationCanvas,
  AlertDialog,
  GeoVariantUpdates,
  AsyncInboxCapsule,
  Button,
  Divider,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Heading,
  InlineCallout,
  Modal,
  StatusBadge,
  Text,
  TopBanner,
  toast,
  type LiquidActionHostAdapter,
  type PulseStripItem,
  type WorkbenchOnboardingStepItem,
} from '@lingshu/ui';
import { Bell, Check, ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { merchantAgentApi } from '../api/agent-api';
import {GeoPreview} from './growth/GeoAnchor';
import { geoApi, type GeoAnchorPageItemDto, type GeoProbeEvidenceDto } from '../api/geo-api';
import { viralApi, type ViralTaskDetailResponse, type ViralTaskSummaryView } from '../api/viral';
import { previewUploadedFile } from '../api/file-api';
import { merchantFetch } from '../api-client';
import { scrmApi, type ScrmChannelEntryDto } from './scrm/scrm.api';
import { ScrmQrPosterModal } from './scrm/ScrmQrPosterModal';
import { ViralStoryboardModal } from './viral/ViralStoryboardModal';
import { useMerchantTopbarSlot } from '../layout/merchant-topbar-context';
import { useMerchantSession } from '../session/merchant-session';
import { AiPreferenceModal, type MemoryManagerTab } from './workbench/AiPreferenceModal';
import { ApprovalInspectModal } from './workbench/ApprovalInspectModal';
import { ScrmFeedbackApplyModal } from './scrm/ScrmFeedbackApplyModal';
import { CommentPrefillRiskModal } from './workbench/CommentPrefillRiskModal';
import { MapRoutePlannerModal } from './workbench/MapRoutePlannerModal';
import { ScrmMomentsModal } from './scrm/ScrmMomentsModal';
import { ScrmWakeupDetailModal } from './scrm/ScrmWakeupDetailModal';
import {
  AsyncInboxPreviewModal,
  HandoffDetailModal,
  SubagentResultModal,
  findTaskSummary,
} from './workbench/CollabInspectModals';
import { ConnectorQuickPicker, useWorkbenchConnectorPanelProps } from './workbench/ConnectorQuickPicker';
import { MediaPreviewModal, type MediaPreviewTarget } from './workbench/MediaPreviewModal';
import { ProactiveBroadcastView } from './workbench/ProactiveBroadcastView';
import { WorkbenchCanvasChrome } from './workbench/WorkbenchCanvasChrome';
import { WorkbenchComposer } from './workbench/WorkbenchComposer';
import { WorkbenchEmptyCanvas } from './workbench/WorkbenchEmptyCanvas';
import { WorkbenchAssetPickerModal } from './workbench/WorkbenchAssetPickerModal';
import { WorkbenchMessageFeed } from './workbench/WorkbenchMessageFeed';
import { getSessionVisibilityOptions } from './workbench/workbench-rules';
import { groupMessagesIntoTurns, isSurfacePendingApproval } from './workbench/workbench-turn-grouping';
import { WorkbenchSidebarPanel } from './workbench/WorkbenchSidebarPanel';
import { useAgentCapabilities } from '../hooks/use-agent-capabilities';
import { useWorkbenchController } from './workbench/useWorkbenchController';

/** 商家端 /workbench 多会话画布式 AI 工作台（工作台仅居中 Modal，重型配置/检视统一居中 Modal） */
export function WorkbenchPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    user,
    tenant,
    stores,
    currentStoreId,
    setCurrentStoreId,
    pendingApprovalCount,
    refreshPendingApprovalCount,
  } = useMerchantSession();

  const role = user?.role ?? 'store_operator';
  const isSingleStore = stores.length <= 1;
  const hasLegacyAgentCode = searchParams.has('agentCode');
  const urlSkillCode = searchParams.get('skillCode');
  const urlSessionId = searchParams.get('sessionId') as SessionId | null;
  const [focusEndToken, setFocusEndToken] = useState(0);
  const [prefillFlashToken, setPrefillFlashToken] = useState(0);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [qrPosterEntry, setQrPosterEntry] = useState<ScrmChannelEntryDto | null>(null);
  const [viralStoryboardState, setViralStoryboardState] = useState<{
    readonly task: ViralTaskSummaryView;
    readonly detail: ViralTaskDetailResponse | null;
    readonly initialDraftId: string;
    readonly loading: boolean;
  } | null>(null);
  const onboardingDismissKey = `ls_wb_onboarding_dismissed_${tenant?.id ?? 'default'}_${user?.id ?? 'anon'}`;
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(onboardingDismissKey) === '1';
    } catch {
      return false;
    }
  });
  const [hasBusinessProfile, setHasBusinessProfile] = useState<boolean | null>(null);
  const [businessIndustry, setBusinessIndustry] = useState<string | null>(null);

  useEffect(() => {
    const qs = currentStoreId ? `?storeId=${encodeURIComponent(currentStoreId)}` : '';
    void merchantFetch<{
      readonly effectiveProfile?: Partial<Record<string, string>>;
    }>(`/api/v1/merchant/agent/business-profile${qs}`, {
      skipAuthRedirect: true,
    })
      .then((prof) => {
        const vals = Object.values(prof?.effectiveProfile ?? {});
        setHasBusinessProfile(vals.some((v) => typeof v === 'string' && v.trim().length > 0));
        setBusinessIndustry(prof?.effectiveProfile?.['industry'] ?? null);
      })
      .catch(() => {
        setHasBusinessProfile(null);
        setBusinessIndustry(null);
      });
  }, [currentStoreId]);

  // FR-01：工作台固定绑定总管家，忽略并清理旧链接残留的 agentCode 参数
  useEffect(() => {
    if (!hasLegacyAgentCode) return;
    const next = new URLSearchParams(searchParams);
    next.delete('agentCode');
    setSearchParams(next, { replace: true });
  }, [hasLegacyAgentCode, searchParams, setSearchParams]);

  // 桌面端默认展开会话栏（直接进入聊天），窄屏默认收起并在缩窄时自动收起，避免轨道盖住对话
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === 'undefined' || typeof window.matchMedia !== 'function'
      ? true
      : !window.matchMedia('(max-width: 639px)').matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const closeOnNarrow = () => {
      if (mq.matches) setSidebarOpen(false);
    };
    mq.addEventListener('change', closeOnNarrow);
    return () => mq.removeEventListener('change', closeOnNarrow);
  }, []);
  const [prefOpen, setPrefOpen] = useState(false);
  const [prefInitialTab, setPrefInitialTab] = useState<MemoryManagerTab>('profile');
  const [highlightMemoryId, setHighlightMemoryId] = useState<string | null>(null);
  const [broadcastViewOpen, setBroadcastViewOpen] = useState(false);
  const [broadcastSummary, setBroadcastSummary] = useState<ProactiveBroadcastSummaryDto | null>(null);

  const refreshBroadcastSummary = useCallback(() => {
    void merchantAgentApi
      .getBroadcastSummary()
      .then((res) => setBroadcastSummary(res))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshBroadcastSummary();
  }, [refreshBroadcastSummary]);
  const [inspectApprovalId, setInspectApprovalId] = useState<string | null>(
    () => searchParams.get('approvalId'),
  );
  const [inspectPlanBoard, setInspectPlanBoard] = useState<import('@lingshu/shared').PlanBoardCardProps | null>(null);
  const [cancelPlanTarget, setCancelPlanTarget] = useState<{ readonly planId: string; readonly goal: string } | null>(null);
  const [cancellingPlan, setCancellingPlan] = useState(false);
  const [offscreenTask, setOffscreenTask] = useState<import('@lingshu/ui').OffscreenTaskSummary | null>(null);
  const [connectorPickerOpen, setConnectorPickerOpen] = useState(false);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef<number | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<{
    readonly fileId?: FileId;
    readonly url: string;
  } | null>(null);
  const [savingPreviewToAsset, setSavingPreviewToAsset] = useState(false);
  const [savedPreviewAssetIds, setSavedPreviewAssetIds] = useState<ReadonlySet<string>>(() => new Set());
  const [inspectKbCitation, setInspectKbCitation] = useState<KbCitationItem | null>(null);
  const [inspectSubagentId, setInspectSubagentId] = useState<string | null>(null);
  const [inspectHandoffId, setInspectHandoffId] = useState<string | null>(null);
  const [wecomWakeupModalId, setWecomWakeupModalId] = useState<string | null>(null);
  const [wecomMomentsModalId, setWecomMomentsModalId] = useState<string | null>(null);
  const [wecomFeedbackModalId, setWecomFeedbackModalId] = useState<string | null>(null);
  const [commentPrefillRiskOpen, setCommentPrefillRiskOpen] = useState(false);
  const [mapRouteBatchId, setMapRouteBatchId] = useState<string | null>(null);
  const previewScope=[tenant?.id,user?.id,user?.role,currentStoreId].join('/');
  const [assetPreview,setAssetPreview]=useState<{id:AssetId;scope:string}>();
  const previewTrigger=useRef<HTMLElement|null>(null);
  useEffect(()=>{
    setAssetPreview(undefined);
    setMediaPreviewTarget(null);
  },[previewScope]);
  const [mediaPreviewTarget, setMediaPreviewTarget] = useState<MediaPreviewTarget | null>(null);
  const [geoEvidence, setGeoEvidence] = useState<GeoProbeEvidenceDto | null>(null);
  const [variant, setVariant] = useState<import('@lingshu/shared').GeoSyndicateItemDto | null>(null);
  const [variantEdits, setVariantEdits] = useState<Record<string, import('@lingshu/shared').GeoSyndicateItemDto>>({});
  const [savingVariant, setSavingVariant] = useState(false);
  const [geoAnchorPreview, setGeoAnchorPreview] = useState<GeoAnchorPageItemDto | null>(null);
  const mediaUrlCacheRef = useRef<Map<string, { url: string; expiresAtMs: number }>>(new Map());

  const resolveMediaUrl = useCallback(async (fileId: FileId): Promise<string> => {
    const cached = mediaUrlCacheRef.current.get(fileId);
    if (cached && cached.expiresAtMs > Date.now() + 5_000) {
      return cached.url;
    }
    const signed = await previewUploadedFile(fileId);
    mediaUrlCacheRef.current.set(fileId, { url: signed, expiresAtMs: Date.now() + 240_000 });
    return signed;
  }, []);
  const [asyncInboxOpen, setAsyncInboxOpen] = useState(false);

  const ctrl = useWorkbenchController({
    tenantId: tenant?.id ?? null,
    userId: user?.id ?? null,
    currentStoreId,
    initialSkillCode: urlSkillCode,
    initialSessionId: urlSessionId,
    onActiveSessionChange: (sessionId) => {
      setOffscreenTask(null);
      if (sessionId === urlSessionId) return;
      const next = new URLSearchParams(searchParams);
      if (sessionId) next.set('sessionId', sessionId);
      else next.delete('sessionId');
      setSearchParams(next, { replace: true });
    },
    onRefreshPendingBadge: refreshPendingApprovalCount,
  });

  const restoreSavedScrollTop = useCallback(() => {
    const saved = savedScrollTopRef.current;
    if (saved === null) return;
    savedScrollTopRef.current = null;
    requestAnimationFrame(() => {
      if (feedScrollRef.current) {
        feedScrollRef.current.scrollTop = saved;
      }
    });
  }, []);

  const activeSessionPlan = useMemo<import('@lingshu/shared').PlanBoardCardProps | null>(() => {
    const allSurfaces = [
      ...(ctrl.activeSession?.messages.flatMap((m) => m.a2uiSurfaces ?? []) ?? []),
      ...(ctrl.streaming?.a2uiSurfaces ?? []),
    ];
    let latest: import('@lingshu/shared').PlanBoardCardProps | null = null;
    for (const s of allSurfaces) {
      if (!('updateComponents' in s)) continue;
      for (const c of s.updateComponents.components) {
        if (c.component !== 'plan_board') continue;
        latest = c.props as unknown as import('@lingshu/shared').PlanBoardCardProps;
      }
    }
    if (!latest) return null;
    if (latest.status === 'CANCELLED' || latest.status === 'COMPLETED') return null;
    const allDone =
      latest.steps.length > 0 &&
      latest.steps.every((st) => st.status === 'completed' || st.status === 'skipped');
    return allDone ? null : latest;
  }, [ctrl.activeSession?.messages, ctrl.streaming?.a2uiSurfaces]);

  const activePlanPill = useMemo(() => {
    if (!activeSessionPlan) return null;
    const doneCount = activeSessionPlan.steps.filter(
      (s) => s.status === 'completed' || s.status === 'skipped',
    ).length;
    const hasWaiting = activeSessionPlan.steps.some((s) => s.status === 'waiting_approval');
    const hasFailed = activeSessionPlan.steps.some((s) => s.status === 'failed');
    const isRunning = ctrl.activeSession?.activeTurn?.status === 'RUNNING';
    return {
      label: `计划 ${doneCount}/${activeSessionPlan.steps.length}`,
      tooltip: activeSessionPlan.goal,
      tone: (isRunning ? 'blue' : hasWaiting ? 'orange' : hasFailed ? 'red' : 'blue') as 'blue' | 'orange' | 'red',
      pulsing: isRunning,
      onClick: () => {
        if (feedScrollRef.current) {
          savedScrollTopRef.current = feedScrollRef.current.scrollTop;
        }
        setInspectPlanBoard(activeSessionPlan);
      },
    };
  }, [activeSessionPlan, ctrl.activeSession?.activeTurn?.status]);

  const findPlanBoardById = useCallback(
    (planId: string): import('@lingshu/shared').PlanBoardCardProps | null => {
      const allSurfaces = [
        ...(ctrl.activeSession?.messages.flatMap((m) => m.a2uiSurfaces ?? []) ?? []),
        ...(ctrl.streaming?.a2uiSurfaces ?? []),
      ];
      let matched: import('@lingshu/shared').PlanBoardCardProps | null = null;
      for (const s of allSurfaces) {
        if (!('updateComponents' in s)) continue;
        for (const c of s.updateComponents.components) {
          if (c.component !== 'plan_board') continue;
          if (c.props['planId'] === planId) {
            matched = c.props as unknown as import('@lingshu/shared').PlanBoardCardProps;
          }
        }
      }
      return matched;
    },
    [ctrl.activeSession?.messages, ctrl.streaming?.a2uiSurfaces],
  );

  const handleLocateSurface = useCallback((surfaceId: string) => {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(surfaceId) : surfaceId;
    const el = document.querySelector<HTMLElement>(`[data-surface-id="${escaped}"]`);
    if (!el) return;
    el.scrollIntoView({
      behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center',
    });
    el.focus?.({ preventScroll: true });
  }, []);

  const handleInspectOffscreenTask = useCallback(
    (task: import('@lingshu/ui').OffscreenTaskSummary) => {
      if (feedScrollRef.current) {
        savedScrollTopRef.current = feedScrollRef.current.scrollTop;
      }
      if (task.kind === 'pending_approval' && task.approvalId) {
        setInspectApprovalId(task.approvalId);
        return;
      }
      if (task.kind === 'active_plan' && task.planId) {
        const plan = findPlanBoardById(task.planId);
        if (plan) {
          setInspectPlanBoard(plan);
          return;
        }
      }
      handleLocateSurface(task.surfaceId);
    },
    [findPlanBoardById, handleLocateSurface],
  );

  const handleJumpToPendingApproval = useCallback(() => {
    const el = document.querySelector<HTMLElement>('[data-pending-approval="true"]');
    if (!el) return;
    el.scrollIntoView({ behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    el.focus?.({ preventScroll: true });
  }, []);

  const currentProgressLabel = useMemo(() => {
    const active = [...(ctrl.streaming?.steps ?? [])].reverse().find((s) => s.status === 'current');
    return active?.label ?? null;
  }, [ctrl.streaming?.steps]);

  // B2-P1-07：控制条待确认计数仅统计当前会话内未收敛审批卡数量，不混用全租户待审角标
  const sessionPendingApprovalCount = useMemo(() => {
    let count = 0;
    for (const turn of groupMessagesIntoTurns(ctrl.activeSession?.messages ?? [])) {
      if (turn.kind !== 'assistant_turn') continue;
      count += turn.timeline.filter(block => block.kind === 'card' && block.pending).length;
    }
    for (const surface of ctrl.streaming?.a2uiSurfaces ?? []) {
      if (isSurfacePendingApproval(surface)) count += 1;
    }
    return count;
  }, [ctrl.activeSession?.messages, ctrl.streaming?.a2uiSurfaces]);

  // FR-03 / 950 FR-04：消费团队页或职业档案传入的一次性预填引导语与技能胶囊，切回新对话草稿并立即清空导航状态防刷新覆盖
  const navState = location.state as {
    readonly prefillPrompt?: unknown;
    readonly prefillSkillCodes?: unknown;
  } | null;
  const prefillPrompt = navState?.prefillPrompt;
  const prefillSkillCodesKey = Array.isArray(navState?.prefillSkillCodes)
    ? navState.prefillSkillCodes
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .join('\0')
    : '';
  useEffect(() => {
    if (typeof prefillPrompt !== 'string') return;
    const trimmed = prefillPrompt.trim();
    const skillCodes = prefillSkillCodesKey ? prefillSkillCodesKey.split('\0') : undefined;
    if (trimmed.length > 0) {
      ctrl.applyDelegationPrefill(trimmed, skillCodes);
      setFocusEndToken((n) => n + 1);
    }
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [prefillPrompt, prefillSkillCodesKey, ctrl.applyDelegationPrefill, location.pathname, location.search, navigate]);

  const [pendingCrossStoreOpen, setPendingCrossStoreOpen] = useState<{
    readonly sessionId: SessionId;
    readonly targetStoreId: StoreId;
  } | null>(null);

  // B2-P1-02：等待门店上下文切换生效后再打开目标跨店历史会话，避免闭包捕获旧 currentStoreId
  useEffect(() => {
    if (!pendingCrossStoreOpen) return;
    if (currentStoreId !== pendingCrossStoreOpen.targetStoreId) return;
    const { sessionId } = pendingCrossStoreOpen;
    setPendingCrossStoreOpen(null);
    void ctrl.selectSession(sessionId);
  }, [pendingCrossStoreOpen, currentStoreId, ctrl.selectSession]);

  const activeAgentCode = AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
  const {
    capabilities: agentCapabilities,
    status: capabilitiesStatus,
    refresh: refreshCapabilities,
  } = useAgentCapabilities(activeAgentCode, ctrl.activeSession?.id);
  const thinkingControl = agentCapabilities?.thinkingControl;
  const webSearchEnabled = agentCapabilities?.webSearch?.enabled;

  // B2-P1-01：能力契约临时受限时仅派生渲染与提交有效值，绝不改写 draft 与 localStorage 原始偏好
  const effectiveThinkingMode =
    thinkingControl === 'LOCKED_ON'
      ? ('DEEP' as const)
      : thinkingControl === 'HIDDEN'
        ? ('AUTO' as const)
        : ctrl.draft.thinkingMode;
  const effectiveWebSearchMode: WebSearchMode =
    webSearchEnabled === false ? 'OFF' : ctrl.draft.webSearchMode;
  const agentLabel = 'AI 经营总管家';

  const canApprove = hasAnyPermission(role, ['content.publish', 'lead.handoff']);
  const disabledReason = tenant?.isFrozen
    ? '企业账户已冻结，仅支持只读查看历史对话。'
    : ctrl.activeSession?.status === 'ARCHIVED'
      ? '该对话已归档，如需继续请先在左侧恢复会话。'
      : ctrl.activeSession && ctrl.activeSession.canWrite === false
        ? '您当前以只读权限查看该会话，无法发送新消息。'
        : null;

  /** 冻结原因由全局横幅呈现，避免重复提示和误导用户充值 */
  const billingNotice = useMemo(() => {
    if (tenant?.isFrozen) return null;
    const last = ctrl.activeSession?.messages.at(-1);
    const frames = ctrl.streaming?.a2uiSurfaces.length ? ctrl.streaming.a2uiSurfaces : last?.a2uiSurfaces;
    if (frames?.some(frame => 'updateComponents' in frame &&
        frame.updateComponents.components.some(c => c.component === 'credit_insufficient'))) return null;
    if (typeof tenant?.creditBalance === 'number' && tenant.creditBalance <= 0) {
      return '积分不足，充值后可继续对话';
    }
    return null;
  }, [tenant, ctrl.activeSession?.messages, ctrl.streaming?.a2uiSurfaces]);

  const canvasPulseItems = useMemo(() => {
    const canvas: PulseStripItem[] = [];
    if (canApprove && pendingApprovalCount > 0) {
      canvas.push({
        id: 'pending_approvals',
        tone: 'warning',
        label: `${pendingApprovalCount} 项待审批操作`,
        actionLabel: '前往审批',
        onClick: () => navigate('/approvals'),
      });
    }
    const runningSessions = (ctrl.sessions ?? []).filter(
      (s) =>
        s.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE &&
        s.hasActiveRun &&
        s.id !== ctrl.activeSession?.id,
    );
    const runningSession = runningSessions[0];
    if (runningSession) {
      canvas.push({
        id: 'active_run',
        tone: 'info',
        label: `${runningSessions.length} 个后台任务进行中`,
        actionLabel: '查看进度',
        onClick: () => void ctrl.selectSession(runningSession.id),
      });
    }
    return canvas;
  }, [canApprove, pendingApprovalCount, ctrl.sessions, ctrl.activeSession?.id, ctrl.selectSession, navigate]);

  const a2uiAdapter = useMemo<LiquidActionHostAdapter>(
    () => ({
      canDecide: canApprove,
      canGenerate: Boolean(user && hasPermission(user.role, 'content.generate')),
      readonlyMode: Boolean(disabledReason) || ctrl.connectionStatus !== 'connected',
      onSafeNavigate: (path) => navigate(path),
      onDraftChat: (payload) => {
        setBroadcastViewOpen(false);
        ctrl.startNewSession();
        ctrl.updateDraft((prev) => ({
          ...prev,
          text:
            payload.draftPrompt ??
            `围绕「${payload.briefTitle}」进一步分析：\n${payload.briefSummary}\n\n请帮我拆解原因并给出下一步可执行建议。`,
          suggested: undefined,
        }));
        setFocusEndToken((n) => n + 1);
      },
      onInspectModal: (req) => {
        if (req.modalKind === 'approval_diff') {
          setInspectApprovalId(req.refId);
        } else if (req.modalKind === 'preference_highlight') {
          setHighlightMemoryId(req.refId);
          setPrefInitialTab('team');
          setPrefOpen(true);
        } else if (req.modalKind === 'memory_manager') {
          const targetTab: MemoryManagerTab =
            req.refId === 'team' || req.refId === 'personal' || req.refId === 'routines'
              ? req.refId
              : 'profile';
          setHighlightMemoryId(null);
          setPrefInitialTab(targetTab);
          setPrefOpen(true);
        } else if (req.modalKind === 'image') {
          const parsedFileId = FileIdSchema.safeParse(req.refId);
          void previewUploadedFile(req.refId)
            .then((url) =>
              setPreviewAttachment({
                ...(parsedFileId.success ? { fileId: parsedFileId.data } : {}),
                url,
              }),
            )
            .catch(() => toast.error('无法加载附件预览'));
        } else if (req.modalKind === 'subagent_result') {
          setInspectSubagentId(req.refId);
        } else if (req.modalKind === 'handoff_detail') {
          setInspectHandoffId(req.refId);
        } else if (req.modalKind === 'async_inbox_preview') {
          setAsyncInboxOpen(true);
        } else if (req.modalKind === 'media_preview') {
          if(req.source==='asset'){
            const parsed=AssetIdSchema.safeParse(req.refId);
            if(!parsed.success){toast.error('素材不可用');return;}
            previewTrigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
            setAssetPreview({id:parsed.data,scope:previewScope});
            return;
          }
          if(!FileIdSchema.safeParse(req.refId).success){toast.error('素材不可用');return;}
          const allSurfaces = [
            ...(ctrl.activeSession?.messages.flatMap((m) => m.a2uiSurfaces ?? []) ?? []),
            ...(ctrl.streaming?.a2uiSurfaces ?? []),
          ];
          let matchedKind: OpenMediaKind|undefined;
          let matchedPrompt: string | undefined;
          for (const s of allSurfaces) {
            if (!('updateComponents' in s)) continue;
            for (const c of s.updateComponents.components) {
              if (c.component !== 'media_generation') continue;
              const assets = Array.isArray(c.props.outputAssets)
                ? (c.props.outputAssets as Array<{ fileId?: string }>)
                : [];
              if (assets.some((a) => a.fileId === req.refId)) {
                matchedKind = OpenMediaKindSchema.safeParse(c.props.mediaKind).data;
                matchedPrompt = typeof c.props.promptSummary === 'string' ? c.props.promptSummary : undefined;
              }
            }
          }
          if(!matchedKind){toast.error('素材不可用');return;}
          setMediaPreviewTarget({
            fileId: req.refId as FileId,
            mediaKind: matchedKind,
            promptSummary: matchedPrompt,
          });
        } else if (req.modalKind === 'plan_board_detail') {
          if (feedScrollRef.current) {
            savedScrollTopRef.current = feedScrollRef.current.scrollTop;
          }
          const plan = findPlanBoardById(req.refId);
          if (!plan) {
            toast.info('暂未找到对应的任务计划详情');
            return;
          }
          setInspectPlanBoard(plan);
        } else if (req.modalKind === 'plan_board_cancel') {
          const plan = findPlanBoardById(req.refId);
          if (!plan) {
            toast.info('暂未找到对应的任务计划');
            return;
          }
          setCancelPlanTarget({ planId: plan.planId, goal: plan.goal });
        } else if (req.modalKind === 'kb_citation_snippet') {
          const allSurfaces = [
            ...(ctrl.activeSession?.messages.flatMap((m) => m.a2uiSurfaces ?? []) ?? []),
            ...(ctrl.streaming?.a2uiSurfaces ?? []),
          ];
          let matched: KbCitationItem | null = null;
          for (const s of allSurfaces) {
            if (!('updateComponents' in s)) continue;
            for (const c of s.updateComponents.components) {
              if (c.component !== 'kb_citations') continue;
              const items = Array.isArray(c.props.items) ? (c.props.items as readonly KbCitationItem[]) : [];
              const found = items.find((it) => it.citationKey === req.refId);
              if (found) matched = found;
            }
          }
          if (!matched || matched.excerptUnavailableReason || !matched.snippet) {
            toast.info(matched?.excerptUnavailableReason || '当前无权查看或该资料片段已失效');
            return;
          }
          setInspectKbCitation(matched);
        } else if (req.modalKind === 'geo_probe_evidence' || req.modalKind === 'geo_citation_evidence') {
          void geoApi
            .getProbeEvidence(req.refId)
            .then((res) => setGeoEvidence(res.data))
            .catch(() => toast.error('无法加载搜店存证详情'));
        } else if (req.modalKind === 'geo_variant_editor') {
          void geoApi.listSyndicate().then(({ data }) => {
            const item = data.find(row => row.id === req.refId);
            if (!item?.updatedAt) return toast.error('稿件已失效，请刷新后重试');
            setVariant(item);
          }).catch(() => toast.error('无法加载稿件'));
        } else if (req.modalKind === 'geo_anchor_preview') {
          void geoApi
            .listAnchorPages()
            .then((res) => {
              const found = res.data.find((p) => p.id === req.refId) ?? null;
              if (!found) {
                toast.info('暂未找到可预览的托管名片页');
                return;
              }
              setGeoAnchorPreview(found);
            })
            .catch(() => toast.error('无法加载名片页预览'));
        } else if (req.modalKind === 'viral_storyboard_editor') {
          void viralApi
            .listTasks(currentStoreId ?? undefined)
            .then(async (res) => {
              const matched = res.items.find((t) =>
                (t.draftIds ?? []).includes(req.refId),
              ) ?? res.items[0];
              if (!matched) {
                toast.info('暂未找到对应的追爆草稿，可前往追爆中心查看');
                return;
              }
              setViralStoryboardState({
                task: matched,
                detail: null,
                initialDraftId: req.refId,
                loading: true,
              });
              const detail = await viralApi.getTaskDetail(matched.id);
              setViralStoryboardState({
                task: matched,
                detail,
                initialDraftId: req.refId,
                loading: false,
              });
            })
            .catch(() => {
              setViralStoryboardState(null);
              toast.error('无法加载追爆分镜预览，请稍后重试');
            });
        } else if (req.modalKind === 'wecom_wakeup_detail') {
          setWecomWakeupModalId(req.refId);
        } else if (req.modalKind === 'wecom_moments_detail') {
          setWecomMomentsModalId(req.refId);
        } else if (req.modalKind === 'wecom_feedback_apply_confirm') {
          setWecomFeedbackModalId(req.refId);
        } else if (req.modalKind === 'wecom_group_code_poster') {
          void scrmApi
            .listChannelEntries(currentStoreId ?? undefined)
            .then((res) => {
              const found =
                res.items.find((it) => it.id === req.refId) ??
                res.items.find((it) => it.entryType === 'GROUP_JOIN_WAY') ??
                null;
              if (!found) {
                toast.info('暂未找到对应的活码海报，可前往私域中心查看');
                return;
              }
              setQrPosterEntry(found);
            })
            .catch(() => toast.error('无法加载活码海报，请稍后重试'));
        } else if (req.modalKind === 'comment_prefill_risk_confirm') {
          setCommentPrefillRiskOpen(true);
        } else if (req.modalKind === 'map_route_planner') {
          setMapRouteBatchId(req.refId);
        }
      },
      resolveMediaUrl,
      onAgentContinue: async (action, readableIntent) => {
        await ctrl.sendMessage({ content: readableIntent, a2uiAction: action });
      },
      directApiHandlers: ctrl.directApiHandlers,
      onHitlDecide: ctrl.handleHitlDecide,
    }),
    [previewScope, canApprove, disabledReason, navigate, resolveMediaUrl, ctrl.activeSession?.messages, ctrl.streaming?.a2uiSurfaces, ctrl.startNewSession, ctrl.updateDraft, ctrl.sendMessage, ctrl.directApiHandlers, ctrl.handleHitlDecide],
  );

  const connectorPanelProps = useWorkbenchConnectorPanelProps({
    connectors: ctrl.availableConnectors,
    canManageTeam: Boolean(user && hasPermission(user.role, 'connector.manage')),
    mode: ctrl.draft.connectorMode,
    selectedIds: ctrl.draft.selectedConnectorIds,
    onChangeSelection: (connectorMode, selectedConnectorIds) =>
      ctrl.updateDraft((prev) => ({ ...prev, connectorMode, selectedConnectorIds })),
    onRefreshConnectors: () => void ctrl.refreshConnectors(),
  });

  const asyncInboxItems = ctrl.activeSession?.asyncInboxItems ?? [];
  const composerElement = (
    <div className="space-y-2">
      <AsyncInboxCapsule count={asyncInboxItems.length} onPreview={() => setAsyncInboxOpen(true)} />
      <WorkbenchComposer
      conversationMode={Boolean(ctrl.activeSession)}
      value={ctrl.draft.text}
      onChange={(text) => ctrl.updateDraft((prev) => ({ ...prev, text, suggested: undefined }))}
      capabilities={agentCapabilities}
      capabilitiesStatus={capabilitiesStatus}
      onRefreshCapabilities={() => void refreshCapabilities()}
      selectedSkills={ctrl.draft.skills}
      onAddSkill={(skill) =>
        ctrl.updateDraft((prev) => ({
          ...prev,
          skills: prev.skills.some((s) => s.skillCode === skill.skillCode) ? prev.skills : [...prev.skills, skill],
        }))
      }
      onReplaceSkill={(code, next) =>
        ctrl.updateDraft((prev) => ({
          ...prev,
          text: prev.suggested?.code === code && prev.text === prev.suggested.text ? '' : prev.text,
          suggested: prev.suggested?.code === code ? undefined : prev.suggested,
          skills: prev.skills.map((item) => item.skillCode === code ? next : item),
        }))
      }
      onRemoveSkill={(code) =>
        ctrl.updateDraft((prev) => ({
          ...prev,
          text: prev.suggested?.code === code && prev.text === prev.suggested.text ? '' : prev.text,
          suggested: prev.suggested?.code === code ? undefined : prev.suggested,
          skills: prev.skills.filter((s) => s.skillCode !== code),
        }))
      }
      availableSkills={ctrl.availableSkills}
      skillsLoadError={ctrl.skillsLoadError}
      attachments={ctrl.draft.attachments}
      onAddAttachment={(att) => ctrl.updateDraft((prev) => ({ ...prev, attachments: [...prev.attachments, att] }))}
      onRemoveAttachment={(fileId) =>
        ctrl.updateDraft((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => a.fileId !== fileId) }))
      }
      onRemoveAttachments={(fileIds) =>
        ctrl.updateDraft((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => !fileIds.has(a.fileId)) }))
      }
      onSendVoiceDirect={async (att) => {
        await ctrl.sendMessage({
          content: '',
          attachments: [att],
          thinkingMode: effectiveThinkingMode,
          webSearchMode: effectiveWebSearchMode,
        });
      }}
      thinkingMode={effectiveThinkingMode}
      onToggleThinkingMode={() =>
        ctrl.updateDraft((prev) => ({ ...prev, thinkingMode: prev.thinkingMode === 'DEEP' ? 'AUTO' : 'DEEP' }))
      }
      webSearchMode={effectiveWebSearchMode}
      onSelectWebSearchMode={(nextMode) =>
        ctrl.updateDraft((prev) => ({ ...prev, webSearchMode: nextMode }))
      }
      onCycleWebSearchMode={() =>
        ctrl.updateDraft((prev) => {
          const next: WebSearchMode =
            prev.webSearchMode === 'AUTO' ? 'ON' : prev.webSearchMode === 'ON' ? 'OFF' : 'AUTO';
          return { ...prev, webSearchMode: next };
        })
      }
      isStreaming={Boolean(ctrl.streaming && !ctrl.streaming.errorMessage)}
      activeTurn={ctrl.activeSession?.activeTurn ?? null}
      queuedTurns={ctrl.activeSession?.queuedTurns ?? []}
      agentName={agentLabel}
      currentProgressLabel={currentProgressLabel}
      pendingApprovalCount={sessionPendingApprovalCount}
      offscreenTask={offscreenTask}
      onInspectOffscreenTask={handleInspectOffscreenTask}
      onLocateOffscreenTask={(task) => handleLocateSurface(task.surfaceId)}
      onOpenConnectorPicker={() => setConnectorPickerOpen(true)}
      onOpenAssetLibrary={() => setAssetPickerOpen(true)}
      prefillFlashToken={prefillFlashToken}
      connectorPanelProps={connectorPanelProps}
      connectionStatus={ctrl.connectionStatus}
      turnBusyAction={ctrl.turnBusyAction}
      queueBusyTurnId={ctrl.queueBusyTurnId}
      onPauseTurn={() => void ctrl.pauseActiveTurn()}
      onResumeTurn={() => void ctrl.resumeActiveTurn()}
      onCancelTurn={() => void ctrl.cancelActiveTurn()}
      onJumpToPendingApproval={handleJumpToPendingApproval}
      onReconnect={ctrl.reconnectSession}
      onEditQueuedTurn={ctrl.editQueuedTurn}
      onWithdrawQueuedTurn={ctrl.withdrawQueuedTurn}
      onSteerQueuedTurn={ctrl.steerQueuedTurn}
      disabledReason={disabledReason}
      sending={ctrl.sending}
      connectorLeadingSlot={
        <ConnectorQuickPicker
          connectors={ctrl.availableConnectors}
          canManageTeam={Boolean(user && hasPermission(user.role, 'connector.manage'))}
          mode={ctrl.draft.connectorMode}
          selectedIds={ctrl.draft.selectedConnectorIds}
          onChangeSelection={(connectorMode, selectedConnectorIds) =>
            ctrl.updateDraft((prev) => ({ ...prev, connectorMode, selectedConnectorIds }))
          }
          onRefreshConnectors={() => void ctrl.refreshConnectors()}
          open={connectorPickerOpen}
          onOpenChange={setConnectorPickerOpen}
        />
      }
      connectorScopeCapsule={
        ctrl.draft.connectorMode === 'CUSTOM'
          ? {
              label:
                ctrl.draft.selectedConnectorIds.length === 0
                  ? '本轮已屏蔽全部连接器'
                  : `限定 ${ctrl.draft.selectedConnectorIds.length} 个连接器`,
              onReset: () =>
                ctrl.updateDraft((prev) => ({
                  ...prev,
                  connectorMode: 'AUTO',
                  selectedConnectorIds: [],
                })),
            }
          : null
      }
      focusEndToken={focusEndToken}
      onSend={async () => {
        await ctrl.sendMessage({
          thinkingMode: effectiveThinkingMode,
          webSearchMode: effectiveWebSearchMode,
        });
      }}
      onStop={ctrl.stopGeneration}
    />
      {billingNotice ? (
        <TopBanner
          tone="warn"
          appearance="credit"
          message={billingNotice}
          action={
            <Button type="button" size="sm" variant="link" aria-label="去充值，前往订阅与账本" onClick={() => navigate('/settings/billing')}>
              去充值<ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          }
        />
      ) : null}
    </div>
  );

  const headerTitle = ctrl.activeSession?.title ?? agentLabel;

  const visibilityOptions = useMemo(
    () => getSessionVisibilityOptions({ role, isSingleStore }),
    [role, isSingleStore],
  );

  /** 顶栏固定总管家名称与可点击可见范围切换；会话标题与选项落到画布标题栏 */
  const topbarNode = useMemo(
    () => (
      <div className="flex min-w-0 items-center gap-1.5">
        <Heading level={1} size="section" className="max-w-52 truncate max-sm:sr-only">
          {agentLabel}
        </Heading>
        {ctrl.activeSession ? (
          ctrl.activeSession.canWrite !== false ? (
            <span className="max-[840px]:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" aria-label="切换对话可见范围">
                    <span>{AGENT_VISIBILITY_LABELS[ctrl.activeSession.visibilityScope]}</span>
                    <ChevronDown className="h-3 w-3" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {visibilityOptions.map((opt) => {
                    const active = opt.value === ctrl.activeSession?.visibilityScope;
                    return (
                      <DropdownMenuItem
                        key={opt.value}
                        onSelect={() => {
                          if (ctrl.activeSession && !active) {
                            void ctrl.changeVisibility(ctrl.activeSession.id, opt.value);
                          }
                        }}
                      >
                        <span className="flex w-full items-center justify-between gap-2">
                          <span>{opt.label}</span>
                          {active ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                        </span>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          ) : (
            <span className="max-[840px]:hidden">
              <StatusBadge tone="gray">{AGENT_VISIBILITY_LABELS[ctrl.activeSession.visibilityScope]}</StatusBadge>
            </span>
          )
        ) : null}
        <span className="max-sm:hidden"><Divider orientation="vertical" /></span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setHighlightMemoryId(null);
            setPrefInitialTab(
              (broadcastSummary?.pausedAttentionCount ?? 0) > 0 ? 'routines' : 'profile',
            );
            setPrefOpen(true);
          }}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="max-sm:sr-only">管家设置</span>
          {(broadcastSummary?.pausedAttentionCount ?? 0) > 0 ? (
            <StatusBadge tone="orange">{broadcastSummary!.pausedAttentionCount}</StatusBadge>
          ) : null}
        </Button>
        <Button
          type="button"
          variant={broadcastViewOpen ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={broadcastViewOpen}
          onClick={() => setBroadcastViewOpen(true)}
        >
          <Bell className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="max-sm:sr-only">管家播报</span>
          {(broadcastSummary?.unreadCount ?? 0) > 0 ? (
            <StatusBadge tone="blue">
              {broadcastSummary!.unreadCount > 99 ? '99+' : broadcastSummary!.unreadCount}
            </StatusBadge>
          ) : null}
        </Button>
      </div>
    ),
    [agentLabel, ctrl.activeSession, ctrl.changeVisibility, visibilityOptions, broadcastSummary, broadcastViewOpen],
  );
  useMerchantTopbarSlot(topbarNode);

  const onboardingSteps = useMemo<readonly WorkbenchOnboardingStepItem[]>(() => {
    const hasSessions = (ctrl.sessions?.length ?? 0) > 0;
    const hasConnectedTool = ctrl.availableConnectors.some((c) => c.installedEnabled);
    return [
      {
        id: 'step_profile',
        title: '1 分钟认识你的店',
        subtitle: hasBusinessProfile ? '已完善经营画像' : '聊 3 句让文案更懂你',
        done: Boolean(hasBusinessProfile),
        onClick: () => {
          ctrl.updateDraft((prev) => ({
            ...prev,
            text: '帮我梳理一下门店的经营画像（行业品类、主打产品、客单价和目标客群），你一步步问我吧',
            suggested: undefined,
          }));
          setFocusEndToken((n) => n + 1);
          setPrefillFlashToken((n) => n + 1);
        },
      },
      {
        id: 'step_try',
        title: '0 配置试一次真本事',
        subtitle: hasSessions ? '已体验过总管家' : '测测 AI 搜店或文案合规',
        done: hasSessions,
        onClick: () => {
          ctrl.updateDraft((prev) => ({
            ...prev,
            text: '帮我检查这段宣传语能不能发：「全城最好口碑、绝对 100% 满意保证」',
            suggested: undefined,
          }));
          setFocusEndToken((n) => n + 1);
          setPrefillFlashToken((n) => n + 1);
        },
      },
      {
        id: 'step_tools',
        title: '按需连上干活工具',
        subtitle: hasConnectedTool ? '已接通外部工具' : '连电脑助手挖评论自动发',
        done: hasConnectedTool,
        onClick: () => navigate('/settings/desktop'),
      },
    ];
  }, [ctrl.sessions?.length, ctrl.availableConnectors, ctrl.updateDraft, hasBusinessProfile, navigate]);

  const showOnboardingStrip =
    !onboardingDismissed && (hasBusinessProfile === false || (ctrl.sessions?.length ?? 0) === 0);

  return (
    <GeoVariantUpdates.Provider value={variantEdits}>
      <AgentConversationCanvas
        hideHeader
        identity={{ agentCode: activeAgentCode, name: agentLabel }}
        headerTitle={headerTitle}
        canvasBar={
          <WorkbenchCanvasChrome
            session={ctrl.activeSession}
            railOpen={sidebarOpen}
            role={role}
            isSingleStore={isSingleStore}
            activePlanPill={activePlanPill}
            onToggleRail={() => setSidebarOpen((v) => !v)}
            onCreateNew={() => {
              setPendingCrossStoreOpen(null);
              setBroadcastViewOpen(false);
              ctrl.startNewSession();
            }}
            onRename={ctrl.renameSession}
            onChangeVisibility={ctrl.changeVisibility}
            onArchiveToggle={ctrl.toggleArchiveSession}
            onDelete={ctrl.deleteSession}
          />
        }
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        sidebar={
          <WorkbenchSidebarPanel
            sessions={ctrl.sessions ?? []}
            activeSessionId={ctrl.activeSession?.id ?? null}
            unreadSessionIds={ctrl.unreadSessionIds}
            loading={ctrl.sessionsLoading}
            hasMore={ctrl.hasMore}
            statusFilter={ctrl.statusFilter}
            keyword={ctrl.keyword}
            role={role}
            isSingleStore={isSingleStore}
            pageAgentLabel={agentLabel}
            onKeywordChange={ctrl.setKeyword}
            onStatusFilterChange={ctrl.setStatusFilter}
            onCreateNew={() => {
              setPendingCrossStoreOpen(null);
              setBroadcastViewOpen(false);
              ctrl.startNewSession();
            }}
            onCollapse={() => setSidebarOpen(false)}
            onSelectSession={(id) => {
              setPendingCrossStoreOpen(null);
              setBroadcastViewOpen(false);
              void ctrl.selectSession(id);
              if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 639px)').matches) {
                setSidebarOpen(false);
              }
            }}
            onLoadMore={ctrl.loadMoreSessions}
            onRename={ctrl.renameSession}
            onChangeVisibility={ctrl.changeVisibility}
            onArchiveToggle={ctrl.toggleArchiveSession}
            onDelete={ctrl.deleteSession}
          />
        }
        hasMessages={Boolean(ctrl.activeSession)}
        emptyCanvas={
          <WorkbenchEmptyCanvas
            userName={user?.name}
            role={role}
            agentLabel={agentLabel}
            industry={businessIndustry}
            composerSlot={composerElement}
            pulseItems={canvasPulseItems}
            onboarding={
              showOnboardingStrip
                ? {
                    steps: onboardingSteps,
                    onDismiss: () => {
                      setOnboardingDismissed(true);
                      try {
                        window.localStorage.setItem(onboardingDismissKey, '1');
                      } catch {
                        // 本地存储不可用时静默忽略
                      }
                    },
                  }
                : null
            }
            onPickStarter={(prompt) => {
              ctrl.updateDraft((prev) => ({ ...prev, text: prompt }));
              setFocusEndToken((n) => n + 1);
              setPrefillFlashToken((n) => n + 1);
            }}
          />
        }
        messageStream={
          ctrl.activeSession ? (
            <WorkbenchMessageFeed
              agentCode={activeAgentCode}
              agentLabel={agentLabel}
              senderMark={user?.name?.trim().slice(0, 1) || '我'}
              messages={ctrl.activeSession.messages}
              hasEarlier={ctrl.activeSession.hasEarlier}
              loadingEarlier={ctrl.loadingEarlier}
              onLoadEarlier={ctrl.loadEarlierMessages}
              streaming={ctrl.streaming}
              adapter={a2uiAdapter}
              onPreviewAttachment={(fileId) =>
                void previewUploadedFile(fileId)
                  .then((url) => setPreviewAttachment({ fileId: FileIdSchema.parse(fileId), url }))
                  .catch(() => toast.error('无法加载附件预览'))
              }
              onRefillPrompt={(content) => ctrl.updateDraft((prev) => ({ ...prev, text: content }))}
              onRetryLast={disabledReason ? undefined : ctrl.retryLast}
              onOffscreenTaskChange={setOffscreenTask}
              scrollContainerRef={feedScrollRef}
            />
          ) : null
        }
        composer={composerElement}
        composerNotice={
          <div className="space-y-2">
            {ctrl.crossStoreNotice ? (
              <InlineCallout tone="warn">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{ctrl.crossStoreNotice.message}</span>
                  <div className="flex items-center gap-2">
                    {ctrl.crossStoreNotice.targetStoreId ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const targetStoreId = ctrl.crossStoreNotice?.targetStoreId;
                          const targetSessionId = ctrl.crossStoreNotice?.sessionId;
                          if (!targetStoreId || !targetSessionId) return;
                          setPendingCrossStoreOpen({ sessionId: targetSessionId, targetStoreId });
                          ctrl.dismissCrossStoreNotice();
                          setCurrentStoreId(targetStoreId);
                        }}
                      >
                        切换门店并打开
                      </Button>
                    ) : null}
                    <Button type="button" variant="ghost" size="sm" onClick={ctrl.dismissCrossStoreNotice}>
                      返回
                    </Button>
                  </div>
                </div>
              </InlineCallout>
            ) : null}
            {ctrl.oauthFallbackUrl ? (
              <InlineCallout tone="warn">
                <Button asChild variant="link">
                  <a href={ctrl.oauthFallbackUrl} target="_blank" rel="noopener noreferrer">
                    打开授权页面（新标签页）
                  </a>
                </Button>
              </InlineCallout>
            ) : null}
          </div>
        }
      />

      <Modal
        open={broadcastViewOpen}
        onOpenChange={setBroadcastViewOpen}
        title="管家播报"
        size="lg"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setBroadcastViewOpen(false);
                setHighlightMemoryId(null);
                setPrefInitialTab('routines');
                setPrefOpen(true);
              }}
            >
              管理托管
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={() => setBroadcastViewOpen(false)}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="flex max-h-[60vh] min-h-0 flex-col">
          <ProactiveBroadcastView
            embedded
            summary={broadcastSummary}
            adapter={a2uiAdapter}
            onOpenManageRoutines={() => {
              setBroadcastViewOpen(false);
              setHighlightMemoryId(null);
              setPrefInitialTab('routines');
              setPrefOpen(true);
            }}
            onAskOrchestratorSetup={() => {
              setBroadcastViewOpen(false);
              ctrl.startNewSession();
              ctrl.updateDraft((prev) => ({
                ...prev,
                text: '帮我配置一个每周一早上 9 点的经营周报主动托管任务',
                suggested: undefined,
              }));
              setFocusEndToken((n) => n + 1);
            }}
            onSummaryRefresh={refreshBroadcastSummary}
          />
        </div>
      </Modal>

      <AiPreferenceModal
        open={prefOpen}
        onOpenChange={setPrefOpen}
        role={role}
        isSingleStore={isSingleStore}
        stores={stores}
        currentStoreId={currentStoreId}
        highlightMemoryId={highlightMemoryId}
        initialTab={prefInitialTab}
        onStartProfileChat={() => {
          ctrl.updateDraft((prev) => ({
            ...prev,
            text: '帮我梳理一下门店的经营画像（行业品类、主打产品、客单价、目标客群、品牌调性和核心 KPI），你来一步步问我吧',
            suggested: undefined,
          }));
        }}
        onStartRoutineChat={() => {
          setBroadcastViewOpen(false);
          ctrl.startNewSession();
          ctrl.updateDraft((prev) => ({
            ...prev,
            text: '帮我配置一个主动托管任务：每周一早上 9 点给我发一份上周经营周报',
            suggested: undefined,
          }));
          setFocusEndToken((n) => n + 1);
        }}
        onRoutinesChanged={refreshBroadcastSummary}
      />

      <ApprovalInspectModal
        approvalId={inspectApprovalId}
        onClose={() => {
          setInspectApprovalId(null);
          restoreSavedScrollTop();
        }}
        onDecide={async (input) => {
          const res = await ctrl.handleHitlDecide(input);
          ctrl.reconnectSession();
          return res;
        }}
        onNavigate={(path) => navigate(path)}
      />

      <Modal
        open={Boolean(inspectPlanBoard)}
        onOpenChange={(open) => {
          if (!open) {
            setInspectPlanBoard(null);
            restoreSavedScrollTop();
          }
        }}
        title={inspectPlanBoard?.goal || '完整任务计划'}
        size="lg"
      >
        {inspectPlanBoard ? (() => {
          const isPlanCancelled = inspectPlanBoard.status === 'CANCELLED';
          const isPlanCompleted =
            inspectPlanBoard.status === 'COMPLETED' ||
            (inspectPlanBoard.steps.length > 0 &&
              inspectPlanBoard.steps.every((s) => s.status === 'completed' || s.status === 'skipped'));
          const canOperatePlan = !isPlanCancelled && !isPlanCompleted && !disabledReason;
          const runStepIntent = (
            actionName: 'plan.retry_step' | 'plan.skip_step' | 'plan.continue_step',
            step: import('@lingshu/shared').PlanBoardStep,
            readableIntent: string,
          ) => {
            const planId = inspectPlanBoard.planId;
            setInspectPlanBoard(null);
            restoreSavedScrollTop();
            void ctrl.sendMessage({
              content: readableIntent,
              a2uiAction: {
                surfaceId: SurfaceIdSchema.parse(`sfc_plan_${planId}`),
                componentId: 'plan_board_root',
                actionName,
                idempotencyKey: `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                formValues: { planId, stepId: step.stepId },
              },
            });
          };
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="label" tone="muted">
                  按执行时间顺序展示全部 {inspectPlanBoard.steps.length} 个步骤与已交付摘要
                </Text>
                <StatusBadge tone={isPlanCancelled ? 'gray' : isPlanCompleted ? 'green' : 'blue'}>
                  {isPlanCancelled ? '已结束' : isPlanCompleted ? '已完成' : '进行中'}
                </StatusBadge>
              </div>
              {isPlanCancelled && inspectPlanBoard.cancelReason ? (
                <InlineCallout tone="info">{inspectPlanBoard.cancelReason}</InlineCallout>
              ) : null}
              <ol className="max-h-[55vh] space-y-2.5 overflow-y-auto overscroll-contain">
                {inspectPlanBoard.steps.map((step, idx) => (
                  <li key={step.stepId} className="space-y-1.5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Text as="span" size="body" weight="semibold">
                        {idx + 1}. {step.title}
                      </Text>
                      <div className="flex items-center gap-1.5">
                        <Text as="span" size="label" tone="muted">
                          {step.ownerLabel}
                        </Text>
                        <StatusBadge
                          tone={
                            step.status === 'completed'
                              ? 'green'
                              : step.status === 'failed'
                                ? 'red'
                                : step.status === 'waiting_approval'
                                  ? 'orange'
                                  : step.status === 'in_progress'
                                    ? 'blue'
                                    : 'gray'
                          }
                        >
                          {step.status === 'completed'
                            ? '已完成'
                            : step.status === 'failed'
                              ? '失败'
                              : step.status === 'waiting_approval'
                                ? '待确认'
                                : step.status === 'in_progress'
                                  ? '执行中'
                                  : step.status === 'skipped'
                                    ? '已跳过'
                                    : '待执行'}
                        </StatusBadge>
                      </div>
                    </div>
                    {step.summary ? (
                      <Text as="p" size="label" tone="muted">
                        {step.summary}
                      </Text>
                    ) : null}
                    {step.deliveredSummary ? (
                      <Text as="p" size="label">
                        已交付：{step.deliveredSummary}
                      </Text>
                    ) : null}
                    {step.errorMessage ? (
                      <Text as="p" size="label" tone="danger">
                        {step.errorMessage}
                      </Text>
                    ) : null}
                    {canOperatePlan && step.status === 'failed' ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() =>
                            runStepIntent(
                              'plan.retry_step',
                              step,
                              `请重试失败步骤「${step.title}」，保留已完成步骤结果`,
                            )
                          }
                        >
                          重试此步
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() =>
                            runStepIntent(
                              'plan.skip_step',
                              step,
                              `请跳过失败步骤「${step.title}」并继续后续步骤`,
                            )
                          }
                        >
                          跳过继续
                        </Button>
                      </div>
                    ) : null}
                    {canOperatePlan && (step.status === 'waiting_approval' || step.status === 'pending') ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() =>
                            runStepIntent(
                              'plan.continue_step',
                              step,
                              `请继续推进步骤「${step.title}」`,
                            )
                          }
                        >
                          继续推进
                        </Button>
                      </div>
                    ) : null}
                    {idx < inspectPlanBoard.steps.length - 1 ? <Divider /> : null}
                  </li>
                ))}
              </ol>
              <div className="flex items-center justify-between gap-2 pt-1">
                <div>
                  {canOperatePlan ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      onClick={() =>
                        setCancelPlanTarget({
                          planId: inspectPlanBoard.planId,
                          goal: inspectPlanBoard.goal,
                        })
                      }
                    >
                      结束计划
                    </Button>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setInspectPlanBoard(null);
                    restoreSavedScrollTop();
                  }}
                >
                  关闭
                </Button>
              </div>
            </div>
          );
        })() : null}
      </Modal>

      <AlertDialog
        open={Boolean(cancelPlanTarget)}
        onOpenChange={(open) => {
          if (!open && !cancellingPlan) setCancelPlanTarget(null);
        }}
        title="结束当前任务计划？"
        description={
          cancelPlanTarget
            ? `结束「${cancelPlanTarget.goal}」后，已完成步骤的成果会保留，剩余未完成步骤将不再继续推进。`
            : '结束后已完成步骤的成果会保留，剩余未完成步骤将不再继续推进。'
        }
        confirmLabel="确认结束"
        cancelLabel="暂不结束"
        tone="danger"
        loading={cancellingPlan}
        onConfirm={() => {
          const sessionId = ctrl.activeSession?.id;
          const target = cancelPlanTarget;
          if (!sessionId || !target || cancellingPlan) return;
          setCancellingPlan(true);
          void merchantAgentApi
            .cancelSessionPlan(sessionId, { planId: target.planId })
            .then(async () => {
              setCancelPlanTarget(null);
              setInspectPlanBoard(null);
              setOffscreenTask(null);
              await ctrl.selectSession(sessionId);
              toast.success('已结束当前任务计划');
            })
            .catch((err) => {
              toast.error(err instanceof Error ? err.message : '结束计划失败，请稍后重试');
            })
            .finally(() => {
              setCancellingPlan(false);
            });
        }}
      />

      <SubagentResultModal
        open={Boolean(inspectSubagentId)}
        delegationId={inspectSubagentId}
        summary={inspectSubagentId ? findTaskSummary([
          ...(ctrl.activeSession?.messages.flatMap((message) => message.a2uiSurfaces ?? []) ?? []),
          ...(ctrl.streaming?.a2uiSurfaces ?? []),
        ], inspectSubagentId) : null}
        onClose={() => setInspectSubagentId(null)}
      />

      <HandoffDetailModal
        open={Boolean(inspectHandoffId)}
        handoffId={inspectHandoffId}
        onClose={() => setInspectHandoffId(null)}
      />

      <AsyncInboxPreviewModal
        open={asyncInboxOpen}
        items={asyncInboxItems}
        onClose={() => setAsyncInboxOpen(false)}
      />

      {ctrl.assetConsent}
      {assetPreview?.scope===previewScope && <AssetPreview id={assetPreview.id} key={assetPreview.id} close={()=>{
        setAssetPreview(undefined);
        requestAnimationFrame(()=>{(previewTrigger.current?.isConnected?previewTrigger.current:document.getElementById('main-content'))?.focus();});
      }}/>}
      <MediaPreviewModal
        target={mediaPreviewTarget}
        resolveMediaUrl={resolveMediaUrl}
        onDownload={(fileId) => {
          void ctrl.directApiHandlers['media.download_url']?.({ fileId });
        }}
        onClose={() => setMediaPreviewTarget(null)}
      />

      <Modal
        open={Boolean(geoEvidence)}
        onOpenChange={(open) => {
          if (!open) setGeoEvidence(null);
        }}
        title="AI 搜店实测存证"
        size="lg"
      >
        {geoEvidence ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={geoEvidence.brandMentioned ? 'green' : 'orange'}>
                {geoEvidence.status!=='SUCCEEDED'?'未获得有效结果':geoEvidence.brandMentioned ? '已提及本品牌' : '暂未提及本品牌'}
              </StatusBadge>
              {geoEvidence.brandRank ? (
                <Text size="label" tone="muted" className="tabular-nums">
                  推荐位次：第 {geoEvidence.brandRank} 位
                </Text>
              ) : null}
            </div>
            <Text size="body">{geoEvidence.answerSummary || '暂无回答摘要'}</Text>
            {geoEvidence.citedDomains.length > 0 ? (
              <Text size="label" tone="muted">
                主要引用来源：{geoEvidence.citedDomains.join('、')}
              </Text>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(geoAnchorPreview)}
        onOpenChange={(open) => {
          if (!open) setGeoAnchorPreview(null);
        }}
        title="平台托管名片页预览"
        size="lg"
      >
        {geoAnchorPreview ? (
          <div className="flex flex-col gap-3">
            <Heading level={3} size="section">
              {String(
                geoAnchorPreview.publishedSnapshotJson?.['storeName'] ??
                  geoAnchorPreview.draftSnapshotJson?.['storeName'] ??
                  geoAnchorPreview.tenantSlug,
              )}
            </Heading>
            <Text size="label" tone="muted" className="break-all">
              访问路径：/{geoAnchorPreview.tenantSlug}
              {geoAnchorPreview.storeSlug ? `/${geoAnchorPreview.storeSlug}` : ''}
            </Text>
            <Text size="body" tone="muted">
              {String(
                geoAnchorPreview.publishedSnapshotJson?.['mainBusiness'] ??
                  geoAnchorPreview.draftSnapshotJson?.['mainBusiness'] ??
                  '官方核验品牌与门店事实名片。',
              )}
            </Text>
            <div className="flex justify-end">
              <GeoPreview page={geoAnchorPreview}/><Button variant="primary" onClick={() => navigate('/geo?tab=anchors')}>
                前往名片页管理
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(inspectKbCitation)}
        onOpenChange={(open) => {
          if (!open) setInspectKbCitation(null);
        }}
        title={inspectKbCitation?.documentTitle || '企业资料原文片段'}
        size="md"
      >
        {inspectKbCitation ? (
          <div className="space-y-3">
            {inspectKbCitation.pageNo || inspectKbCitation.sectionPath?.length ? (
              <Text size="label" tone="muted">
                {[
                  inspectKbCitation.pageNo ? `第 ${inspectKbCitation.pageNo} 页` : null,
                  inspectKbCitation.sectionPath?.length ? inspectKbCitation.sectionPath.join(' / ') : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
            <div className="max-h-[55vh] overflow-y-auto overscroll-contain">
              <Text size="body" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {inspectKbCitation.snippet || '当前无权查看或该资料片段已失效'}
              </Text>
            </div>
            <div className="flex justify-end">
              <Button type="button" variant="primary" size="sm" onClick={() => setInspectKbCitation(null)}>
                关闭
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(previewAttachment)}
        onOpenChange={(open) => {
          if (!open) setPreviewAttachment(null);
        }}
        title="附件预览"
        size="lg"
        footer={
          previewAttachment ? (
            <div className="flex items-center justify-end gap-2">
              {previewAttachment.fileId ? (
                <Button
                  type="button"
                  variant="secondary"
                  loading={savingPreviewToAsset}
                  disabled={savingPreviewToAsset || savedPreviewAssetIds.has(previewAttachment.fileId)}
                  onClick={() => {
                    const targetFileId = previewAttachment.fileId;
                    if (!targetFileId || savingPreviewToAsset || savedPreviewAssetIds.has(targetFileId)) return;
                    setSavingPreviewToAsset(true);
                    void merchantFetch('/api/v1/merchant/assets/import', {
                      method: 'POST',
                      body: JSON.stringify({
                        source: 'CHAT_UPLOAD',
                        fileId: targetFileId,
                        ...(currentStoreId ? { storeId: currentStoreId } : {}),
                        idempotencyKey: `chat_asset_${targetFileId}`,
                      }),
                    })
                      .then(() => {
                        setSavedPreviewAssetIds((prev) => new Set(prev).add(targetFileId));
                        toast.success('已存入素材库');
                      })
                      .catch((err) => {
                        toast.error(err instanceof Error ? err.message : '存入素材库失败，请稍后重试');
                      })
                      .finally(() => {
                        setSavingPreviewToAsset(false);
                      });
                  }}
                >
                  {savedPreviewAssetIds.has(previewAttachment.fileId) ? '已存入素材库' : '存入素材库'}
                </Button>
              ) : null}
              <Button type="button" variant="primary" onClick={() => setPreviewAttachment(null)}>
                关闭
              </Button>
            </div>
          ) : undefined
        }
      >
        {previewAttachment ? (
          <div className="flex flex-col items-center gap-3">
            <img
              src={previewAttachment.url}
              alt="对话附件预览"
              width={800}
              height={600}
              className="max-h-[70vh] w-auto max-w-full object-contain"
            />
            <Text size="label" tone="muted">
              对话附件默认仅保存在当前会话，如需长期复用可点击下方「存入素材库」；右键图片可另存为。
            </Text>
          </div>
        ) : null}
      </Modal>
      {variant && <GeoVariantEditor key={variant.id} item={variant} onClose={() => setVariant(null)}
        onSaved={row => setVariantEdits(prev => ({ ...prev, [row.id]: row }))} />}
      <ScrmWakeupDetailModal
        open={Boolean(wecomWakeupModalId)}
        campaignId={wecomWakeupModalId}
        canPublish={Boolean(user && hasPermission(user.role, 'content.publish'))}
        allowStaffNudge={Boolean(tenant && (tenant.planCode === 'PRO' || tenant.planCode === 'ENTERPRISE'))}
        onClose={() => setWecomWakeupModalId(null)}
      />
      <ScrmMomentsModal
        open={Boolean(wecomMomentsModalId)}
        task={null}
        taskId={wecomMomentsModalId}
        canPublish={Boolean(user && hasPermission(user.role, 'content.publish'))}
        allowStaffNudge={Boolean(tenant && (tenant.planCode === 'PRO' || tenant.planCode === 'ENTERPRISE'))}
        onClose={() => setWecomMomentsModalId(null)}
      />
      <ScrmFeedbackApplyModal
        open={Boolean(wecomFeedbackModalId)}
        insight={null}
        insightId={wecomFeedbackModalId}
        canApplyKb={Boolean(user && hasPermission(user.role, 'kb.manage'))}
        stores={stores.map((s) => ({ id: s.id, name: s.name }))}
        onClose={() => setWecomFeedbackModalId(null)}
      />
      <CommentPrefillRiskModal
        open={commentPrefillRiskOpen}
        onClose={() => setCommentPrefillRiskOpen(false)}
      />
      <MapRoutePlannerModal
        open={Boolean(mapRouteBatchId)}
        batchId={mapRouteBatchId}
        sourceSessionId={ctrl.activeSession?.id ?? null}
        onClose={() => setMapRouteBatchId(null)}
      />
      <WorkbenchAssetPickerModal
        open={assetPickerOpen}
        onClose={() => setAssetPickerOpen(false)}
        onConfirm={(picked) => {
          if (picked.length === 0) return;
          const refText = `请结合门店素材库中的 ${picked.map((p) => `「${p.title}」`).join('、')} `;
          ctrl.updateDraft((prev) => ({
            ...prev,
            text: prev.text.trim() ? `${prev.text.trim()}\n${refText}` : `${refText}帮我起草一条门店推广内容`,
            suggested: undefined,
          }));
          setFocusEndToken((n) => n + 1);
          setPrefillFlashToken((n) => n + 1);
        }}
      />
      <ScrmQrPosterModal
        entry={qrPosterEntry}
        storeName={stores.find((s) => s.id === qrPosterEntry?.storeId)?.name ?? stores[0]?.name ?? '门店'}
        servicerName="专属顾问"
        onClose={() => setQrPosterEntry(null)}
      />
      <ViralStoryboardModal
        task={viralStoryboardState?.task ?? null}
        detail={viralStoryboardState?.detail ?? null}
        initialDraftId={viralStoryboardState?.initialDraftId ?? null}
        loading={Boolean(viralStoryboardState?.loading)}
        readOnly={Boolean(disabledReason)}
        canPublish={canApprove}
        storeId={currentStoreId ?? undefined}
        onClose={() => setViralStoryboardState(null)}
        onReload={async () => {
          if (!viralStoryboardState?.task.id) return null;
          const refreshed = await viralApi.getTaskDetail(viralStoryboardState.task.id);
          setViralStoryboardState((prev) => (prev ? { ...prev, detail: refreshed, loading: false } : null));
          return refreshed;
        }}
        onNavigate={(path) => {
          setViralStoryboardState(null);
          navigate(path);
        }}
      />
    </GeoVariantUpdates.Provider>
  );
}
