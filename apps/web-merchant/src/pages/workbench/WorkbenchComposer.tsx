import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  type ActiveTurnViewDto,
  type AgentCapabilitiesDto,
  type AgentThinkingMode,
  type AgentTurnId,
  type FileId,
  type ModalityKey,
  type QueuedTurnViewDto,
  type WebSearchMode,
} from '@lingshu/shared';
import {
  AiChatComposer,
  AudioRecorderBar,
  Button,
  InlineCallout,
  StatusBadge,
  Text,
  Tooltip,
  TooltipProvider,
  toast,
  WorkbenchPlusCascadeMenu,
  WorkbenchQueueStrip,
  WorkbenchThinkingPill,
  WorkbenchTurnControlBar,
  WorkbenchWebSearchPopover,
  type AiChatComposerCapsule,
  type AiChatComposerHandle,
  type OffscreenTaskSummary,
  type WorkbenchConnectionStatus,
  type WorkbenchConnectorPanelProps,
  type WorkbenchUploadTypeEntry,
} from '@lingshu/ui';
import { Mic } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentSkillItemDto } from '../../api/agent-api';
import { fileApi } from '../../api/file-api';
import { evaluateDraftAttachmentCompatibility } from '../../hooks/use-agent-capabilities';
import { useAudioRecorder, type RecordedAudioPayload } from '../../hooks/use-audio-recorder';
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
  /** FR-19：供 `+` 级联菜单「连接器」项与独立连接器按钮共用同一面板 */
  readonly connectorPanelProps?: WorkbenchConnectorPanelProps | null;
  readonly connectionStatus?: WorkbenchConnectionStatus;
  readonly turnBusyAction?: 'pause' | 'resume' | 'cancel' | null;
  readonly queueBusyTurnId?: AgentTurnId | null;
  readonly composerMode?: 'queue' | 'steer';
  readonly onComposerModeChange?: (mode: 'queue' | 'steer') => void;
  readonly onPauseTurn?: () => void;
  readonly onResumeTurn?: () => void;
  readonly onCancelTurn?: () => void;
  readonly onJumpToPendingApproval?: () => void;
  readonly onReconnect?: () => void;
  readonly onEditQueuedTurn?: (turnId: AgentTurnId, nextText: string) => Promise<void> | void;
  readonly onWithdrawQueuedTurn?: (turnId: AgentTurnId) => Promise<void> | void;
  readonly onSteerQueuedTurn?: (turnId: AgentTurnId, text: string) => Promise<void> | void;
  readonly disabledReason?: string | null;
  readonly sending: boolean;
  /** 预留 968 连接器快选扩展槽位（零改动挂接） */
  readonly connectorLeadingSlot?: ReactNode;
  /** 仅当用户显式固定或屏蔽连接器时展示的紧凑范围胶囊 */
  readonly connectorScopeCapsule?: { readonly label: string; readonly onReset: () => void } | null;
  /** 递增时将输入框聚焦到文本末尾（供团队页预填引导语使用） */
  readonly focusEndToken?: number;
  readonly onSend: () => Promise<void>;
  readonly onStop: () => Promise<void>;
}

function formatShortDuration(sec?: number): string | undefined {
  if (sec === undefined || sec <= 0) return undefined;
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/** 商家工作台业务输入装配器：按有效能力契约动态渲染多模态上传、一键录音、三态深度思考与防呆拦截 */
export function WorkbenchComposer(props: WorkbenchComposerProps) {
  const [uploading, setUploading] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const composerRef = useRef<AiChatComposerHandle | null>(null);

  const capabilities = props.capabilities?.modalities ? props.capabilities : null;
  const capabilitiesPendingOrError = !capabilities && (props.capabilitiesStatus === 'loading' || props.capabilitiesStatus === 'error');
  const maxAttachments = capabilities?.maxAttachmentsPerMessage ?? MAX_CHAT_ATTACHMENTS;

  const {
    acceptMimes,
    maxPickerSizeBytes,
    anyAttachmentEnabled,
    audioStatus,
    audioDegradedReason,
    audioMaxDuration,
    audioAllowedMimes,
  } = useMemo(() => {
    if (!capabilities) {
      return {
        acceptMimes: [
          ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
          ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
        ],
        maxPickerSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
        anyAttachmentEnabled: !capabilitiesPendingOrError,
        audioStatus: 'OFF' as const,
        audioDegradedReason: undefined as string | undefined,
        audioMaxDuration: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxDurationSeconds,
        audioAllowedMimes: [] as readonly string[],
      };
    }
    const mimes: string[] = [];
    let maxBytes = 0;
    for (const mod of ['image', 'audio', 'video', 'document'] as const satisfies readonly ModalityKey[]) {
      const rule = capabilities.modalities[mod];
      if (rule && (rule.status === 'NATIVE' || rule.status === 'BRIDGE')) {
        mimes.push(...rule.allowedMimeTypes);
        if (rule.maxSizeBytes > maxBytes) maxBytes = rule.maxSizeBytes;
      }
    }
    const audioRule = capabilities.modalities.audio;
    return {
      acceptMimes: mimes,
      maxPickerSizeBytes: maxBytes || CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
      anyAttachmentEnabled: mimes.length > 0,
      audioStatus: audioRule?.status ?? ('OFF' as const),
      audioDegradedReason: audioRule?.degradedReason,
      audioMaxDuration: audioRule?.maxDurationSeconds ?? CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxDurationSeconds,
      audioAllowedMimes: audioRule?.allowedMimeTypes ?? [],
    };
  }, [capabilities, capabilitiesPendingOrError]);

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
  const canSwitchSteer = hasActiveRunningTurn && Boolean(props.onComposerModeChange);
  const isSteerMode = canSwitchSteer && props.composerMode === 'steer';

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
    if (isSteerMode) {
      toast.info('补充当前任务仅支持纯文本，如需附带文件请切回「下一条执行」');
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

  function handleSlashKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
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
  const steerHasDraftFiles = isSteerMode && props.attachments.length > 0;
  const sendBlocked = uploading || hasIncompatibleAttachments || steerHasDraftFiles;

  const handleSelectWebMode = (nextMode: WebSearchMode) => {
    if (props.onSelectWebSearchMode) {
      props.onSelectWebSearchMode(nextMode);
    } else if (props.onCycleWebSearchMode && nextMode !== (props.webSearchMode ?? 'AUTO')) {
      props.onCycleWebSearchMode();
    }
  };

  const hasControlBarContent =
    props.connectionStatus === 'reconnecting' ||
    props.connectionStatus === 'disconnected' ||
    Boolean(props.offscreenTask) ||
    Boolean(
      props.activeTurn &&
        props.activeTurn.status !== 'COMPLETED' &&
        props.activeTurn.status !== 'CANCELLED' &&
        props.activeTurn.status !== 'FAILED' &&
        props.activeTurn.status !== 'QUEUED',
    );
  const queuedCount = props.queuedTurns?.length ?? 0;
  // 空闲会话下刚发出的首条消息在后台认领窗口内（< 8s）已在上方对话流展示，不闪现「排队中 · 1 条」；
  // 仅在有运行中任务、积压多条排队消息、或超过 8s 未被后台接管（stalled）时才展示排队条。
  const showQueueStrip =
    queuedCount > 0 && (hasActiveRunningTurn || queuedCount > 1 || queueStalled);

  const topTrayNode =
    hasControlBarContent || showQueueStrip ? (
      <div className="space-y-2">
        <WorkbenchTurnControlBar
          embedded
          activeTurn={props.activeTurn ?? null}
          agentName={props.agentName}
          currentProgressLabel={props.currentProgressLabel}
          pendingApprovalCount={props.pendingApprovalCount}
          offscreenTask={props.offscreenTask}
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
        {showQueueStrip ? (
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
            onEdit={props.onEditQueuedTurn}
            onWithdraw={props.onWithdrawQueuedTurn}
            onSteer={props.onSteerQueuedTurn}
          />
        ) : null}
      </div>
    ) : undefined;

  // FR-19：按当前模型网关实际支持的能力直列具体上传类型（图片/文档/表格/音频），像素级对齐原型二级面板
  const uploadTypeEntries = useMemo<readonly WorkbenchUploadTypeEntry[]>(() => {
    const entries: WorkbenchUploadTypeEntry[] = [];
    const mods = capabilities?.modalities;
    const isModAvailable = (status?: 'OFF' | 'DEGRADED' | 'NATIVE' | 'BRIDGE') =>
      status === 'NATIVE' || status === 'BRIDGE';
    if (!mods || isModAvailable(mods.image?.status)) {
      entries.push({
        key: 'image',
        title: '图片',
        desc: 'PNG、JPG、WebP，支持直接识别内容',
        accept: ['image/jpeg', 'image/png', 'image/webp'],
      });
    }
    if (!mods || isModAvailable(mods.document?.status)) {
      entries.push({
        key: 'doc',
        title: '文档',
        desc: 'PDF、Word、TXT、Markdown',
        accept: ['.pdf', '.doc', '.docx', '.txt', '.md'],
      });
      entries.push({
        key: 'sheet',
        title: '表格',
        desc: 'Excel、CSV 经营明细或对账单',
        accept: ['.xlsx', '.xls', '.csv'],
      });
    }
    if (isModAvailable(mods?.audio?.status)) {
      entries.push({
        key: 'audio',
        title: '音频',
        desc: 'MP3、WAV、M4A 录音文件',
        accept: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/webm'],
      });
    }
    return entries;
  }, [capabilities?.modalities]);

  return (
    <TooltipProvider>
    <div className="space-y-2">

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

      {steerHasDraftFiles ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>补充当前任务仅支持纯文本，如需附带当前附件请切回「下一条执行」。</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => props.onComposerModeChange?.('queue')}>
              切回下一条执行
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {props.disabledReason ? (
        <div className="space-y-2">
          {topTrayNode}
          <InlineCallout tone="info">{props.disabledReason}</InlineCallout>
        </div>
      ) : (
        <AiChatComposer
          composerRef={composerRef}
          ariaLabel="输入经营目标"
          placeholder={
            isSteerMode
              ? props.activeTurn?.status === 'PAUSED'
                ? '补充要求给当前任务（点击继续执行后生效）…'
                : props.activeTurn?.status === 'WAITING'
                  ? '补充要求以调整当前方案…'
                  : '补充要求给当前执行中的任务…'
              : props.selectedSkills.length === 1
                ? `使用「${props.selectedSkills[0]?.title}」，请补充你的具体要求…`
                : '描述你想推进的经营目标，输入 / 唤起专业技能…'
          }
          value={props.value}
          onChange={props.onChange}
          onSend={props.onSend}
          onStop={props.onStop}
          isStreaming={props.activeTurn ? false : props.isStreaming}
          sendLabel={isSteerMode ? '发送补充' : '发送'}
          sending={props.sending}
          sendDisabled={sendBlocked || props.activeTurn?.status === 'CANCELLING'}
          allowEmptyTextSend={!isSteerMode && props.attachments.length > 0}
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
          onPasteFiles={anyAttachmentEnabled && !isSteerMode ? (files) => void uploadFiles(files) : undefined}
          onDropFiles={anyAttachmentEnabled && !isSteerMode ? (files) => void uploadFiles(files) : undefined}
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
          sendModeToggle={
            canSwitchSteer
              ? {
                  mode: isSteerMode ? 'steer' : 'queue',
                  onChange: (next) => props.onComposerModeChange?.(next),
                  pausedHint: props.activeTurn?.status === 'PAUSED',
                  disabled: props.sending,
                }
              : undefined
          }
          leadingTools={
            <>
              <WorkbenchPlusCascadeMenu
                uploadEntries={uploadTypeEntries}
                uploadLoadingText={
                  capabilitiesPendingOrError
                    ? props.capabilitiesStatus === 'error'
                      ? '能力同步失败，请稍后重试'
                      : '正在同步支持的文件类型…'
                    : null
                }
                uploadDisabledReason={
                  isSteerMode
                    ? '插入补充模式仅支持纯文本，可切回排队发送后上传'
                    : props.attachments.length >= maxAttachments
                      ? `最多添加 ${maxAttachments} 个附件`
                      : null
                }
                onSelectUploadFile={(file) => void uploadFiles([file])}
                skills={props.availableSkills.map((s) => ({
                  skillCode: s.skillCode,
                  title: s.title,
                  description: s.summary,
                }))}
                skillsLoadError={props.skillsLoadError}
                onSelectSkill={(code) => {
                  const found = props.availableSkills.find((s) => s.skillCode === code);
                  if (found) props.onAddSkill(found);
                  composerRef.current?.focus();
                }}
                connectorPanelProps={props.connectorPanelProps ?? null}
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

              <WorkbenchThinkingPill
                control={thinkingControl === 'LOCKED_ON' ? 'LOCKED_ON' : thinkingControl === 'TOGGLEABLE' ? 'TOGGLEABLE' : 'HIDDEN'}
                active={props.thinkingMode === 'DEEP'}
                onToggle={props.onToggleThinkingMode}
              />

              {props.capabilities?.webSearch ? (
                <WorkbenchWebSearchPopover
                  mode={props.webSearchMode ?? 'AUTO'}
                  enabled={props.capabilities.webSearch.enabled}
                  unavailableReason={props.capabilities.webSearch.unavailableReason}
                  onSelectMode={handleSelectWebMode}
                />
              ) : null}
            </>
          }
          trailingActions={
            recorder.supported && audioStatus !== 'OFF' ? (
              <Tooltip
                content={
                  isSteerMode
                    ? '补充当前任务模式暂不支持录音'
                    : audioStatus === 'DEGRADED'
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
                      uploading ||
                      isSteerMode ||
                      audioStatus === 'DEGRADED' ||
                      props.attachments.length >= maxAttachments
                    }
                    onClick={() => void recorder.start()}
                  >
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </span>
              </Tooltip>
            ) : undefined
          }
        />
      )}
    </div>
    </TooltipProvider>
  );
}
