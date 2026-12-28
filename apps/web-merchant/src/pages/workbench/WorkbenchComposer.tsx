import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  WORKBENCH_MAX_SELECTED_ASSETS,
  resolveChatAttachmentPicker,
  type ActiveTurnViewDto,
  type AgentCapabilitiesDto,
  type AgentThinkingMode,
  type AgentTurnId,
  type AssetId,
  type FileId,
  type QueuedTurnViewDto,
  type WebSearchMode,
} from '@lingshu/shared';
import {
  AiChatComposer,
  AudioRecorderBar,
  Button,
  InlineCallout,
  PulseStrip,
  StatusBadge,
  Text,
  Tooltip,
  TooltipProvider,
  toast,
  WorkbenchHomeNotice,
  WorkbenchRestoreDraft,
  WorkbenchPlusCascadeMenu,
  WorkbenchSkillsPill,
  WorkbenchQueueStrip,
  WorkbenchThinkingPill,
  WorkbenchTaskControls,
  WorkbenchTurnControlBar,
  WorkbenchWebSearchPopover,
  type AiChatComposerCapsule,
  type AiChatComposerHandle,
  type OffscreenTaskSummary,
  type PulseStripItem,
  type WorkbenchConnectionStatus,
  type WorkbenchConnectorPanelProps,
} from '@lingshu/ui';
import { Mic } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentSkillItemDto } from '../../api/agent-api';
import { fileApi } from '../../api/file-api';
import { evaluateDraftAttachmentCompatibility } from '../../hooks/use-agent-capabilities';
import { useAudioRecorder, type RecordedAudioPayload } from '../../hooks/use-audio-recorder';
import {
  buildAssetPreviewThumbUrl,
  type SelectedWorkbenchAsset,
} from './WorkbenchAssetPickerModal';
import {
  MAX_CHAT_ATTACHMENTS,
  buildAttachmentCapabilitiesSummary,
  probeBrowserMediaDuration,
  validateChatAttachmentFile,
} from './workbench-rules';

export interface UploadedAttachmentItem {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationSeconds?: number;
  readonly previewUrl?: string;
}

export interface WorkbenchComposerProps {
  readonly homeCredit?: boolean;
  readonly homePulses?: readonly PulseStripItem[];
  readonly onRecharge?: (() => void) | undefined;
  readonly onRestoreDraft?: (() => void) | undefined;
  readonly value: string;
  readonly onChange: (val: string) => void;
  readonly capabilities?: AgentCapabilitiesDto | null;
  readonly capabilitiesStatus?: 'loading' | 'ready' | 'error';
  readonly onRefreshCapabilities?: () => void;
  readonly selectedSkills: readonly AgentSkillItemDto[];
  readonly onAddSkill: (skill: AgentSkillItemDto) => void;
  readonly onReplaceSkill?: (code: string, next: AgentSkillItemDto) => void;
  readonly onRemoveSkill: (skillCode: string) => void;
  readonly availableSkills: readonly AgentSkillItemDto[];
  /** 技能列表加载失败标志：/ 菜单据此给出可感知空态而非静默不弹 */
  readonly skillsLoadError?: boolean;
  readonly attachments: readonly UploadedAttachmentItem[];
  readonly onAddAttachment: (att: UploadedAttachmentItem) => void;
  readonly onRemoveAttachment: (fileId: FileId) => void;
  readonly onRemoveAttachments?: (fileIds: ReadonlySet<FileId>) => void;
  /** Feature 920：输入坞直选的企业素材库胶囊 */
  readonly selectedAssets?: readonly SelectedWorkbenchAsset[];
  readonly invalidAssetIds?: readonly AssetId[];
  readonly onRemoveSelectedAsset?: (assetId: AssetId) => void;
  readonly onPreviewSelectedAsset?: (assetId: AssetId) => void;
  readonly onSendVoiceDirect?: (att: UploadedAttachmentItem) => Promise<void>;
  readonly thinkingMode: AgentThinkingMode;
  readonly onToggleThinkingMode: () => void;
  readonly webSearchMode?: WebSearchMode;
  readonly onCycleWebSearchMode?: () => void;
  readonly onSelectWebSearchMode?: (mode: WebSearchMode) => void;
  readonly isStreaming: boolean;
  readonly activeTurn?: ActiveTurnViewDto | null;
  readonly queuedTurns?: readonly QueuedTurnViewDto[];
  readonly agentName?: string;
  readonly currentProgressLabel?: string | null;
  readonly pendingApprovalCount?: number;
  readonly offscreenTask?: OffscreenTaskSummary | null;
  readonly onInspectOffscreenTask?: (task: OffscreenTaskSummary) => void;
  readonly onLocateOffscreenTask?: (task: OffscreenTaskSummary) => void;
  readonly onOpenConnectorPicker?: () => void;
  /** Feature 909：`+` 菜单「从素材库挑选」回调 */
  readonly onOpenAssetLibrary?: () => void;
  /** Feature 909：点击首屏场景卡回填时递增，触发输入胶囊柔和蓝光提示 */
  readonly prefillFlashToken?: number;
  /** FR-19：供 `+` 级联菜单「连接器」项与独立连接器按钮共用同一面板 */
  readonly connectorPanelProps?: WorkbenchConnectorPanelProps | null;
  readonly connectionStatus?: WorkbenchConnectionStatus;
  readonly turnBusyAction?: 'pause' | 'resume' | 'cancel' | null;
  readonly queueBusyTurnId?: AgentTurnId | null;
  readonly onPauseTurn?: () => void;
  readonly onResumeTurn?: () => void;
  readonly onCancelTurn?: () => void;
  readonly onJumpToPendingApproval?: () => void;
  readonly onReconnect?: () => void;
  readonly onEditQueuedTurn?: (turnId: AgentTurnId, nextText: string) => Promise<boolean | void> | boolean | void;
  readonly onWithdrawQueuedTurn?: (turnId: AgentTurnId) => Promise<void> | void;
  readonly onSteerQueuedTurn?: (turnId: AgentTurnId, text: string) => Promise<void> | void;
  readonly disabledReason?: string | null;
  readonly sending: boolean;
  /** 已进入会话时使用「继续追问」占位，空白首页使用「想先聊点什么」 */
  readonly conversationMode?: boolean;
  /** 预留 968 连接器快选扩展槽位（零改动挂接） */
  readonly connectorLeadingSlot?: ReactNode;
  /** 仅当用户显式固定或屏蔽连接器时展示的紧凑范围胶囊 */
  readonly connectorScopeCapsule?: { readonly label: string; readonly onReset: () => void } | null;
  /** 递增时将输入框聚焦到文本末尾（供团队页预填引导语使用） */
  readonly focusEndToken?: number;
  readonly onSend: () => Promise<void>;
  readonly onStop: () => Promise<void>;
}

const FALLBACK_PICKER_CAPABILITIES = {
  modalities: {
    image: {
      status: 'NATIVE' as const,
      allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
      maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
    },
    audio: { status: 'OFF' as const, allowedMimeTypes: [] as readonly string[], maxSizeBytes: 0 },
    video: { status: 'OFF' as const, allowedMimeTypes: [] as readonly string[], maxSizeBytes: 0 },
    document: {
      status: 'BRIDGE' as const,
      allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
      maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
    },
  },
};

function formatShortDuration(sec?: number): string | undefined {
  if (sec === undefined || sec <= 0) return undefined;
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/** 商家工作台业务输入装配器：按有效能力契约动态渲染多模态上传、一键录音、三态深度思考与防呆拦截 */
export function WorkbenchComposer(props: WorkbenchComposerProps) {
  const [offline, setOffline] = useState(() => !navigator.onLine);
  useEffect(() => {
    if (props.conversationMode) return;
    const syncNetwork = () => setOffline(!navigator.onLine);
    syncNetwork();
    window.addEventListener('online', syncNetwork);
    window.addEventListener('offline', syncNetwork);
    return () => {
      window.removeEventListener('online', syncNetwork);
      window.removeEventListener('offline', syncNetwork);
    };
  }, [props.conversationMode]);
  const homeOffline = !props.conversationMode && offline;
  const homeWarning = homeOffline || props.homeCredit;
  const pulses = !props.conversationMode && props.homePulses?.length ? <PulseStrip items={props.homePulses} /> : null;
  const reconnect = () => {
    if (!navigator.onLine) return toast.warning('请检查网络连接，恢复后可继续发送');
    setOffline(false);
    props.onRefreshCapabilities?.();
  };
  const [uploading, setUploading] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [prefillFlash, setPrefillFlash] = useState(false);
  const composerRef = useRef<AiChatComposerHandle | null>(null);

  useEffect(() => {
    if (!props.prefillFlashToken) return;
    setPrefillFlash(true);
    const timer = window.setTimeout(() => setPrefillFlash(false), 680);
    return () => window.clearTimeout(timer);
  }, [props.prefillFlashToken]);

  const capabilities = props.capabilities?.modalities ? props.capabilities : null;
  const capabilitiesPendingOrError = !capabilities && (props.capabilitiesStatus === 'loading' || props.capabilitiesStatus === 'error');
  const maxAttachments = capabilities?.maxAttachmentsPerMessage ?? MAX_CHAT_ATTACHMENTS;

  const pickerSpec = useMemo(
    () => resolveChatAttachmentPicker(capabilities ?? (capabilitiesPendingOrError ? null : FALLBACK_PICKER_CAPABILITIES)),
    [capabilities, capabilitiesPendingOrError],
  );

  const {
    anyAttachmentEnabled,
    audioStatus,
    audioDegradedReason,
    audioMaxDuration,
    audioAllowedMimes,
  } = useMemo(() => {
    if (!capabilities) {
      return {
        anyAttachmentEnabled: pickerSpec.enabled,
        audioStatus: 'OFF' as const,
        audioDegradedReason: undefined as string | undefined,
        audioMaxDuration: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxDurationSeconds,
        audioAllowedMimes: [] as readonly string[],
      };
    }
    const audioRule = capabilities.modalities.audio;
    return {
      anyAttachmentEnabled: pickerSpec.enabled,
      audioStatus: audioRule?.status ?? ('OFF' as const),
      audioDegradedReason: audioRule?.degradedReason,
      audioMaxDuration: audioRule?.maxDurationSeconds ?? CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxDurationSeconds,
      audioAllowedMimes: audioRule?.allowedMimeTypes ?? [],
    };
  }, [capabilities, pickerSpec.enabled]);

  const incompatibleMap = useMemo(
    () => evaluateDraftAttachmentCompatibility(props.attachments, capabilities),
    [props.attachments, capabilities],
  );
  const hasIncompatibleAttachments = incompatibleMap.size > 0;

  const hasActiveRunningTurn =
    Boolean(props.activeTurn) &&
    (props.activeTurn?.status === 'RUNNING' ||
      props.activeTurn?.status === 'WAITING' ||
      props.activeTurn?.status === 'PAUSED');
  const [editingQueuedTurnId, setEditingQueuedTurnId] = useState<AgentTurnId | null>(null);
  const savedDraftTextRef = useRef('');

  // 若会话当前空闲但队首消息超过 8 秒仍未被后台执行服务认领，明确告警，避免误导用户以为在正常排队
  const firstQueuedTurn = props.queuedTurns?.[0];
  const [queueStalled, setQueueStalled] = useState(false);
  useEffect(() => {
    if (hasActiveRunningTurn || !firstQueuedTurn) {
      setQueueStalled(false);
      return;
    }
    const createdMs = Date.parse(firstQueuedTurn.createdAt);
    const elapsedMs = Number.isFinite(createdMs) ? Math.max(0, Date.now() - createdMs) : 0;
    const thresholdMs = 8_000;
    if (elapsedMs >= thresholdMs) {
      setQueueStalled(true);
      return;
    }
    setQueueStalled(false);
    const timer = window.setTimeout(() => {
      setQueueStalled(true);
    }, thresholdMs - elapsedMs);
    return () => window.clearTimeout(timer);
  }, [hasActiveRunningTurn, firstQueuedTurn?.turnId, firstQueuedTurn?.createdAt]);

  const slashMatch = /(?:^|\s)\/([^\s/]*)$/.exec(props.value);
  const slashQuery = slashMatch ? (slashMatch[1] ?? '').toLowerCase() : null;
  const matchedSkills = useMemo(() => {
    if (slashQuery === null) return [];
    const selectedSet = new Set(props.selectedSkills.map((s) => s.skillCode));
    return props.availableSkills
      .filter((s) => !selectedSet.has(s.skillCode))
      .filter(
        (s) =>
          !slashQuery ||
          s.title.toLowerCase().includes(slashQuery) ||
          s.skillCode.toLowerCase().includes(slashQuery),
      )
      .slice(0, 6);
  }, [props.availableSkills, props.selectedSkills, slashQuery]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  useEffect(() => {
    if (!props.focusEndToken || props.disabledReason) return;
    composerRef.current?.focusEnd();
  }, [props.focusEndToken, props.disabledReason]);

  async function uploadSingleFile(
    file: File,
    presetDurationSeconds?: number,
    previewUrl?: string,
  ): Promise<UploadedAttachmentItem | null> {
    const durationSeconds = presetDurationSeconds ?? (await probeBrowserMediaDuration(file));
    const check = validateChatAttachmentFile(file, props.attachments.length, capabilities, durationSeconds);
    if (!check.ok) {
      toast.warning(check.reason);
      return null;
    }
    const idempotencyKey = `chat_att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const presign = await fileApi.presign({
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      declaredSizeBytes: file.size,
      idempotencyKey,
    });
    if (presign.uploadUrl) {
      const putRes = await fetch(presign.uploadUrl, {
        method: presign.method ?? 'PUT',
        headers: presign.headers ?? { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error(`上传「${file.name}」失败`);
      }
      await fileApi.confirm(presign.fileId);
    }
    return {
      fileId: presign.fileId as FileId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(previewUrl ? { previewUrl } : {}),
    };
  }

  async function uploadFiles(files: readonly File[]) {
    if (props.disabledReason) return;
    if (editingQueuedTurnId) {
      toast.info('正在编辑排队消息，保存或取消后再添加附件');
      return;
    }
    setUploading(true);
    try {
      for (const file of files) {
        const uploaded = await uploadSingleFile(file);
        if (uploaded) {
          props.onAddAttachment(uploaded);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '附件上传失败，请重试');
    } finally {
      setUploading(false);
    }
  }

  async function handleRecordedPayload(payload: RecordedAudioPayload, directSend: boolean) {
    setUploading(true);
    try {
      const uploaded = await uploadSingleFile(payload.file, payload.durationSeconds, payload.previewUrl);
      if (!uploaded) {
        URL.revokeObjectURL(payload.previewUrl);
        return;
      }
      if (directSend && props.onSendVoiceDirect) {
        await props.onSendVoiceDirect(uploaded);
        URL.revokeObjectURL(payload.previewUrl);
      } else {
        props.onAddAttachment(uploaded);
      }
    } catch (err) {
      URL.revokeObjectURL(payload.previewUrl);
      toast.error(err instanceof Error ? err.message : '语音上传失败，请重试');
    } finally {
      setUploading(false);
    }
  }

  const recorder = useAudioRecorder({
    maxDurationSeconds: audioMaxDuration,
    allowedMimeTypes: audioAllowedMimes,
    onMaxDurationReached: (payload) => {
      toast.info(`已达 ${Math.ceil(audioMaxDuration / 60)} 分钟录音上限，已自动保存至草稿附件`);
      void handleRecordedPayload(payload, false);
    },
    onError: (msg) => toast.warning(msg),
  });

  function pickSkill(skill: AgentSkillItemDto) {
    props.onAddSkill(skill);
    props.onChange(props.value.replace(/(?:^|\s)\/[^\s/]*$/, (m) => (m.startsWith(' ') ? ' ' : '')));
    composerRef.current?.focus();
  }

  function startQueueEdit(turnId: AgentTurnId) {
    const item = props.queuedTurns?.find((entry) => entry.turnId === turnId);
    if (!item || editingQueuedTurnId) return;
    savedDraftTextRef.current = props.value;
    setEditingQueuedTurnId(turnId);
    props.onChange(item.text);
    composerRef.current?.focusEnd();
  }

  function cancelQueueEdit() {
    if (!editingQueuedTurnId) return;
    props.onChange(savedDraftTextRef.current);
    setEditingQueuedTurnId(null);
    composerRef.current?.focus();
  }

  async function handleComposerSend() {
    if (!editingQueuedTurnId) {
      await props.onSend();
      return;
    }
    const nextText = props.value.trim();
    if (!nextText || !props.onEditQueuedTurn) return;
    const saved = await props.onEditQueuedTurn(editingQueuedTurnId, nextText);
    if (saved === false) return;
    props.onChange(savedDraftTextRef.current);
    setEditingQueuedTurnId(null);
  }

  function handleSlashKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape' && editingQueuedTurnId) {
      e.preventDefault();
      cancelQueueEdit();
      return;
    }
    if (matchedSkills.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSlashIndex((i) => (i + 1) % matchedSkills.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSlashIndex((i) => (i - 1 + matchedSkills.length) % matchedSkills.length);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const picked = matchedSkills[slashIndex];
      if (picked) pickSkill(picked);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      props.onChange(props.value.replace(/\/[^\s/]*$/, ''));
    }
  }

  function removeIncompatibleAttachments() {
    if (props.onRemoveAttachments) {
      props.onRemoveAttachments(new Set(incompatibleMap.keys()));
      return;
    }
    for (const fid of incompatibleMap.keys()) {
      props.onRemoveAttachment(fid);
    }
  }

  const selectedAssets = props.selectedAssets ?? [];
  const invalidAssetSet = useMemo(() => new Set(props.invalidAssetIds ?? []), [props.invalidAssetIds]);

  const capsules: AiChatComposerCapsule[] = [
    ...(props.connectorScopeCapsule
      ? [
          {
            id: 'connector_scope_override',
            label: props.connectorScopeCapsule.label,
            kind: 'connector' as const,
            onRemove: props.connectorScopeCapsule.onReset,
          },
        ]
      : []),
    ...props.selectedSkills.map((s) => ({
      id: `skill_${s.skillCode}`,
      label: s.title,
      skillIcon: s.icon,
      choices: props.onReplaceSkill ? props.availableSkills
        .filter((item) => !props.selectedSkills.some((chosen) => chosen.skillCode === item.skillCode))
        .map((item) => ({
          code: item.skillCode,
          label: item.title,
          icon: item.icon,
          select: () => props.onReplaceSkill?.(s.skillCode, item),
        })) : [],
      kind: 'skill' as const,
      onRemove: () => props.onRemoveSkill(s.skillCode),
    })),
    ...selectedAssets.map((asset) => {
      const isInvalid = invalidAssetSet.has(asset.assetId);
      const isWarn = !isInvalid && asset.light === 'WARNING';
      return {
        id: `asset_${asset.assetId}`,
        label: asset.title,
        kind: 'asset' as const,
        tone: isInvalid ? ('danger' as const) : isWarn ? ('warning' as const) : ('default' as const),
        subtitle: isInvalid ? '已失效' : isWarn ? '需留意' : '素材库',
        hint: isInvalid
          ? '该素材已删除、下线或不属于当前门店，请移除后重试'
          : isWarn
            ? `${asset.title}（含合规需留意项）`
            : asset.title,
        thumbUrl: buildAssetPreviewThumbUrl(asset.assetId, asset.mediaType),
        mediaType: asset.mediaType,
        onPreview: props.onPreviewSelectedAsset
          ? () => props.onPreviewSelectedAsset?.(asset.assetId)
          : undefined,
        onRemove: () => props.onRemoveSelectedAsset?.(asset.assetId),
      };
    }),
    ...props.attachments.map((a) => {
      const badReason = incompatibleMap.get(a.fileId);
      return {
        id: `file_${a.fileId}`,
        label: a.fileName,
        kind: 'file' as const,
        tone: badReason ? ('danger' as const) : ('default' as const),
        subtitle: formatShortDuration(a.durationSeconds),
        hint: badReason,
        audioPreviewUrl: a.previewUrl,
        onRemove: () => {
          if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
          props.onRemoveAttachment(a.fileId);
        },
      };
    }),
  ];

  const thinkingControl = capabilities?.thinkingControl ?? 'TOGGLEABLE';
  const sendBlocked = uploading || hasIncompatibleAttachments || homeOffline;

  useEffect(() => {
    if (!editingQueuedTurnId) return;
    const stillQueued = (props.queuedTurns ?? []).some((item) => item.turnId === editingQueuedTurnId);
    if (stillQueued) return;
    props.onChange(savedDraftTextRef.current);
    setEditingQueuedTurnId(null);
  }, [editingQueuedTurnId, props.queuedTurns, props.onChange]);

  const handleSelectWebMode = (nextMode: WebSearchMode) => {
    if (props.onSelectWebSearchMode) {
      props.onSelectWebSearchMode(nextMode);
    } else if (props.onCycleWebSearchMode && nextMode !== (props.webSearchMode ?? 'AUTO')) {
      props.onCycleWebSearchMode();
    }
  };

  const liveTurn =
    Boolean(props.activeTurn) &&
    props.activeTurn?.status !== 'COMPLETED' &&
    props.activeTurn?.status !== 'CANCELLED' &&
    props.activeTurn?.status !== 'FAILED' &&
    props.activeTurn?.status !== 'QUEUED';
  const connectionBroken =
    props.connectionStatus === 'reconnecting' || props.connectionStatus === 'disconnected';
  // 连通时把暂停/停止收进输入坞工具行；断线、离屏待审批、运行中离屏计划与只读仍走顶部状态条
  const showTurnTray = Boolean(props.disabledReason) || connectionBroken;
  const isTurnRunning = props.activeTurn?.status === 'RUNNING';
  const effectiveOffscreenTask =
    props.offscreenTask?.kind === 'active_plan' && !isTurnRunning
      ? null
      : (props.offscreenTask ?? null);
  const hasControlBarContent =
    connectionBroken || Boolean(effectiveOffscreenTask) || (showTurnTray && liveTurn);
  const queuedCount = props.queuedTurns?.length ?? 0;
  // 空闲会话下刚发出的首条消息在后台认领窗口内（< 8s）已在上方对话流展示，不闪现「排队中 · 1 条」；
  // 仅在有运行中任务、积压多条排队消息、或超过 8s 未被后台接管（stalled）时才展示排队条。
  const showQueueStrip =
    queuedCount > 0 && (hasActiveRunningTurn || queuedCount > 1 || queueStalled);

  // Feature 909：输入框上方状态槽按优先级收口，有断线或离屏高优条时不同时堆叠排队条防叠罗汉
  const showTurnStatusRow = showTurnTray || Boolean(effectiveOffscreenTask) || connectionBroken;
  const showQueueRow = showQueueStrip;
  const topTrayNode =
    showTurnStatusRow || showQueueRow ? (
      <div className="space-y-2">
        {showTurnStatusRow ? (
          <WorkbenchTurnControlBar
            embedded
            activeTurn={showTurnTray || effectiveOffscreenTask?.kind === 'active_plan' ? (props.activeTurn ?? null) : null}
            agentName={props.agentName}
            currentProgressLabel={props.currentProgressLabel}
            pendingApprovalCount={props.pendingApprovalCount}
            offscreenTask={effectiveOffscreenTask}
            onInspectOffscreenTask={props.onInspectOffscreenTask}
            onLocateOffscreenTask={props.onLocateOffscreenTask}
            connectionStatus={props.connectionStatus}
            busyAction={props.turnBusyAction}
            readonlyMode={Boolean(props.disabledReason)}
            onPause={props.onPauseTurn}
            onResume={props.onResumeTurn}
            onCancel={props.onCancelTurn}
            onJumpToPendingApproval={props.onJumpToPendingApproval}
            onReconnect={props.onReconnect}
          />
        ) : null}
        {showQueueRow ? (
          <WorkbenchQueueStrip
            embedded
            items={props.queuedTurns ?? []}
            busyTurnId={props.queueBusyTurnId}
            readonlyMode={Boolean(props.disabledReason)}
            hasActiveRun={Boolean(props.activeTurn && props.activeTurn.status !== 'CANCELLING')}
            stalledNotice={
              queueStalled
                ? '当前没有正在执行的任务，但消息长时间未被后台执行服务接管，可能任务服务暂不可用。你可以稍候，或先撤回该消息。'
                : null
            }
            editingTurnId={editingQueuedTurnId}
            onEdit={props.onEditQueuedTurn ? startQueueEdit : undefined}
            onCancelEdit={cancelQueueEdit}
            onWithdraw={props.onWithdrawQueuedTurn}
            onSteer={props.onSteerQueuedTurn}
          />
        ) : null}
      </div>
    ) : undefined;

  const uploadHint =
    pickerSpec.modalityLabels.length > 0 ? pickerSpec.modalityLabels.join('、') : '当前仅支持文字';
  const uploadDisabledReason = capabilitiesPendingOrError
    ? props.capabilitiesStatus === 'error'
      ? '能力同步失败，请稍后重试'
      : '正在同步支持的文件类型…'
    : editingQueuedTurnId
      ? '正在编辑排队消息，保存或取消后再添加附件'
      : props.attachments.length >= maxAttachments
        ? `最多添加 ${maxAttachments} 个附件`
        : !pickerSpec.enabled
          ? '当前仅支持文字'
          : null;

  return (
    <TooltipProvider>
    <div className="space-y-2" data-prefill-flash={prefillFlash ? 'true' : undefined}>

      {hasIncompatibleAttachments ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              有 {incompatibleMap.size} 个草稿附件与当前数字员工能力不兼容或服务暂时繁忙，请移除后再发送。
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={removeIncompatibleAttachments}>
              一键移除不兼容附件
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {props.disabledReason ? (
        <div className="space-y-2">
          {pulses}
          {topTrayNode}
          <InlineCallout tone="info">{props.disabledReason}</InlineCallout>
        </div>
      ) : (
        <AiChatComposer
          composerRef={composerRef}
          ariaLabel={editingQueuedTurnId ? '编辑排队消息' : '消息'}
          placeholder={
            editingQueuedTurnId
              ? '编辑排队消息…'
              : liveTurn
                ? '继续输入，发送后排队…'
                : props.selectedSkills.length === 1
                  ? `使用「${props.selectedSkills[0]?.title}」，请补充你的具体要求…`
                  : props.conversationMode
                    ? '继续追问，或输入 / 选择技能…'
                    : '比如「怎么连接电脑助手？」或「帮我做张周末活动海报」…'
          }
          value={props.value}
          onChange={props.onChange}
          onSend={handleComposerSend}
          onStop={props.onStop}
          isStreaming={props.activeTurn ? false : props.isStreaming}
          sendLabel={editingQueuedTurnId ? '保存修改' : liveTurn ? '发送并排队' : '发送消息'}
          shortcutHint={!props.conversationMode && !homeWarning && props.value.trim() ? '回车发送' : ''}
          sending={props.sending}
          sendDisabled={
            sendBlocked ||
            props.activeTurn?.status === 'CANCELLING' ||
            (!props.value.trim() &&
              (Boolean(editingQueuedTurnId) || (props.attachments.length === 0 && selectedAssets.length === 0)))
          }
          allowEmptyTextSend={!editingQueuedTurnId && (props.attachments.length > 0 || selectedAssets.length > 0)}
          recorderBar={
            recorder.recording ? (
              <AudioRecorderBar
                elapsedSeconds={recorder.elapsedSeconds}
                maxSeconds={audioMaxDuration}
                uploading={uploading}
                onCancel={recorder.cancel}
                onAttach={() => {
                  void recorder.stopAndCapture().then((p) => {
                    if (p) void handleRecordedPayload(p, false);
                  });
                }}
                onSend={() => {
                  void recorder.stopAndCapture().then((p) => {
                    if (p) void handleRecordedPayload(p, true);
                  });
                }}
              />
            ) : undefined
          }
          capsules={capsules}
          onKeyDown={handleSlashKeyDown}
          onPasteFiles={anyAttachmentEnabled && !editingQueuedTurnId ? (files) => void uploadFiles(files) : undefined}
          onDropFiles={anyAttachmentEnabled && !editingQueuedTurnId ? (files) => void uploadFiles(files) : undefined}
          activeDescendantId={
            slashQuery !== null && matchedSkills.length > 0 ? `slash-skill-opt-${slashIndex}` : undefined
          }
          slashMenu={
            slashQuery !== null ? (
              matchedSkills.length > 0 ? (
                <div role="listbox" aria-label="选择技能" className="space-y-1">
                  {matchedSkills.map((skill, idx) => (
                    <Button
                      key={skill.skillCode}
                      id={`slash-skill-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={idx === slashIndex}
                      variant={idx === slashIndex ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() => pickSkill(skill)}
                      className="w-full justify-between"
                    >
                      <span className="truncate">{skill.title}</span>
                      <StatusBadge tone={skill.scope === 'TENANT' ? 'green' : 'blue'}>
                        {skill.scope === 'TENANT' ? '企业技能' : '官方'}
                      </StatusBadge>
                    </Button>
                  ))}
                </div>
              ) : (
                <div className="px-2 py-3 text-center">
                  <Text size="label" tone="muted">
                    {props.skillsLoadError ? '技能列表加载失败，请稍后重试' : '没有匹配的技能'}
                  </Text>
                </div>
              )
            ) : null
          }
          topTray={topTrayNode}
          bottomTray={!props.conversationMode ? (
            <>
              <WorkbenchHomeNotice credit={Boolean(props.homeCredit)}
                hasDraft={Boolean(props.value.trim() || props.attachments.length || selectedAssets.length)}
                onReconnect={homeOffline ? reconnect : undefined}
                onRecharge={props.onRecharge} onRestore={props.onRestoreDraft} />
              {pulses}
            </>
          ) : null}
          taskControls={
            liveTurn && !props.disabledReason && !connectionBroken ? (
              <WorkbenchTaskControls
                activeTurn={props.activeTurn ?? null}
                busyAction={props.turnBusyAction}
                onPause={props.onPauseTurn}
                onResume={props.onResumeTurn}
                onCancel={props.onCancelTurn}
                onJumpToPendingApproval={props.onJumpToPendingApproval}
              />
            ) : null
          }
          leadingTools={
            <>
              <WorkbenchPlusCascadeMenu
                accept={pickerSpec.accept}
                uploadHint={uploadHint}
                uploadDisabledReason={uploadDisabledReason}
                onSelectUploadFiles={(files) => void uploadFiles(files)}
                onOpenAssetLibrary={props.onOpenAssetLibrary}
                assetLibraryHint={
                  selectedAssets.length > 0
                    ? `已选 ${selectedAssets.length}/${WORKBENCH_MAX_SELECTED_ASSETS} 项，点击继续挑选`
                    : '选用门店实拍图与海报'
                }
                assetLibraryDisabledReason={
                  editingQueuedTurnId ? '正在编辑排队消息，保存或取消后再挑选素材' : null
                }
              />

              {!capabilities && props.capabilitiesStatus === 'error' && props.onRefreshCapabilities ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={props.onRefreshCapabilities}
                >
                  重试能力同步
                </Button>
              ) : null}

              {props.connectorLeadingSlot}

              <WorkbenchSkillsPill
                skills={props.availableSkills.map((s) => ({
                  skillCode: s.skillCode,
                  title: s.title,
                  description: s.summary,
                }))}
                selectedCodes={props.selectedSkills.map((s) => s.skillCode)}
                skillsLoadError={props.skillsLoadError}
                onSelectSkill={(code) => {
                  const found = props.availableSkills.find((s) => s.skillCode === code);
                  if (found) props.onAddSkill(found);
                  composerRef.current?.focus();
                }}
              />

              <WorkbenchThinkingPill
                control={thinkingControl === 'LOCKED_ON' ? 'LOCKED_ON' : thinkingControl === 'TOGGLEABLE' ? 'TOGGLEABLE' : 'HIDDEN'}
                active={props.thinkingMode === 'DEEP'}
                onToggle={props.onToggleThinkingMode}
              />

              {props.capabilities?.webSearch ? (
                <WorkbenchWebSearchPopover
                  home={!props.conversationMode}
                  mode={props.webSearchMode ?? 'AUTO'}
                  enabled={props.capabilities.webSearch.enabled}
                  unavailableReason={props.capabilities.webSearch.unavailableReason}
                  onSelectMode={handleSelectWebMode}
                />
              ) : null}
            </>
          }
          trailingActions={
            <>
            {homeWarning && props.onRestoreDraft && <WorkbenchRestoreDraft onRestore={props.onRestoreDraft} />}
            {recorder.supported ? (
              <Tooltip
                content={
                  editingQueuedTurnId
                    ? '正在编辑排队消息，保存或取消后再录音'
                    : audioStatus === 'OFF' || audioStatus === 'DEGRADED'
                      ? (audioDegradedReason || '语音识别服务暂时不可用，请稍后重试')
                      : `按住或点击录制语音（最长 ${Math.ceil(audioMaxDuration / 60)} 分钟）`
                }
              >
                <span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="语音输入"
                    disabled={
                      homeOffline ||
                      uploading ||
                      Boolean(editingQueuedTurnId) ||
                      audioStatus === 'OFF' ||
                      audioStatus === 'DEGRADED' ||
                      props.attachments.length >= maxAttachments
                    }
                    onClick={() => void recorder.start()}
                  >
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </span>
              </Tooltip>
            ) : undefined}
            </>
          }
        />
      )}
    </div>
    </TooltipProvider>
  );
}
