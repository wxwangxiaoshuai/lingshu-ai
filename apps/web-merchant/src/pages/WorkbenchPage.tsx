import {
  AGENT_VISIBILITY_LABELS,
  OFFICIAL_AI_AGENT_CATALOG,
  type SessionId,
} from '@lingshu/shared';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AgentConversationCanvas,
  Button,
  InlineCallout,
  Modal,
  PulseStrip,
  StatusBadge,
  Text,
  toast,
  type LiquidActionHostAdapter,
  type PulseStripItem,
} from '@lingshu/ui';
import { PanelLeft, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { previewUploadedFile } from '../api/file-api';
import { useMerchantSession } from '../session/merchant-session';
import { AiPreferenceModal } from './workbench/AiPreferenceModal';
import { ApprovalInspectModal } from './workbench/ApprovalInspectModal';
import { ConnectorQuickPicker } from './workbench/ConnectorQuickPicker';
import { WorkbenchComposer } from './workbench/WorkbenchComposer';
import { WorkbenchEmptyCanvas } from './workbench/WorkbenchEmptyCanvas';
import { WorkbenchMessageFeed } from './workbench/WorkbenchMessageFeed';
import { WorkbenchSidebarPanel } from './workbench/WorkbenchSidebarPanel';
import { useWorkbenchController } from './workbench/useWorkbenchController';

/** 商家端 /workbench 多会话画布式 AI 工作台（工作台零抽屉，重型配置/检视统一居中 Modal） */
export function WorkbenchPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    user,
    tenant,
    stores,
    currentStoreId,
    pendingApprovalCount,
    refreshPendingApprovalCount,
  } = useMerchantSession();

  const role = user?.role ?? 'store_operator';
  const isSingleStore = stores.length <= 1;
  const urlAgentCode = searchParams.get('agentCode');
  const urlSkillCode = searchParams.get('skillCode');
  const urlSessionId = searchParams.get('sessionId') as SessionId | null;

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [prefOpen, setPrefOpen] = useState(false);
  const [highlightMemoryId, setHighlightMemoryId] = useState<string | null>(null);
  const [inspectApprovalId, setInspectApprovalId] = useState<string | null>(
    () => searchParams.get('approvalId'),
  );
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  const ctrl = useWorkbenchController({
    currentStoreId,
    initialAgentCode: urlAgentCode,
    initialSkillCode: urlSkillCode,
    initialSessionId: urlSessionId,
    onActiveSessionChange: (sessionId) => {
      if (sessionId === urlSessionId) return;
      const next = new URLSearchParams(searchParams);
      if (sessionId) next.set('sessionId', sessionId);
      else next.delete('sessionId');
      setSearchParams(next, { replace: true });
    },
    onRefreshPendingBadge: refreshPendingApprovalCount,
  });

  const activeAgentCode = ctrl.activeSession?.agentCode ?? urlAgentCode ?? 'orchestrator';
  const agentLabel =
    ctrl.activeSession?.agentName ??
    OFFICIAL_AI_AGENT_CATALOG[activeAgentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG]?.name ??
    'AI 经营总管家';

  const canApprove = hasAnyPermission(role, ['content.publish', 'lead.handoff']);
  const disabledReason = tenant?.isFrozen
    ? '企业账户已冻结，仅支持只读查看历史对话。'
    : ctrl.activeSession?.status === 'ARCHIVED'
      ? '该对话已归档，如需继续请先在左侧恢复会话。'
      : ctrl.activeSession && ctrl.activeSession.canWrite === false
        ? '您当前以只读权限查看该会话，无法发送新消息。'
        : null;

  /** 危险告警上移页头；软脉搏留在空态画布，避免切在输入舞台正中 */
  const { headerPulseItems, canvasPulseItems } = useMemo(() => {
    const header: PulseStripItem[] = [];
    const canvas: PulseStripItem[] = [];
    if (tenant?.isFrozen || (typeof tenant?.creditBalance === 'number' && tenant.creditBalance <= 0)) {
      header.push({
        id: 'credits_low',
        tone: 'danger',
        label: tenant.isFrozen ? '企业账户已冻结' : '算力积分不足',
        actionLabel: '前往订阅与账本',
        onClick: () => navigate('/settings/billing'),
      });
    }
    if (canApprove && pendingApprovalCount > 0) {
      canvas.push({
        id: 'pending_approvals',
        tone: 'warning',
        label: `有 ${pendingApprovalCount} 条业务操作待您拍板`,
        actionLabel: '前往审批',
        onClick: () => navigate('/approvals'),
      });
    }
    const runningSession = ctrl.sessions.find((s) => s.hasActiveRun);
    if (runningSession) {
      canvas.push({
        id: 'active_run',
        tone: 'info',
        label: `「${runningSession.title}」正在执行中`,
        actionLabel: '查看进度',
        onClick: () => void ctrl.selectSession(runningSession.id),
      });
    }
    return { headerPulseItems: header, canvasPulseItems: canvas };
  }, [canApprove, pendingApprovalCount, ctrl.sessions, ctrl.selectSession, tenant, navigate]);

  const a2uiAdapter = useMemo<LiquidActionHostAdapter>(
    () => ({
      canDecide: canApprove,
      readonlyMode: Boolean(disabledReason),
      onSafeNavigate: (path) => navigate(path),
      onInspectModal: (req) => {
        if (req.modalKind === 'approval_diff') {
          setInspectApprovalId(req.refId);
        } else if (req.modalKind === 'preference_highlight') {
          setHighlightMemoryId(req.refId);
          setPrefOpen(true);
        } else if (req.modalKind === 'image') {
          void previewUploadedFile(req.refId)
            .then((url) => setPreviewImageUrl(url))
            .catch(() => toast.error('无法加载附件预览'));
        }
      },
      onAgentContinue: async (action, readableIntent) => {
        await ctrl.sendMessage({ content: readableIntent, a2uiAction: action });
      },
      directApiHandlers: ctrl.directApiHandlers,
      onHitlDecide: ctrl.handleHitlDecide,
    }),
    [canApprove, disabledReason, navigate, ctrl.sendMessage, ctrl.directApiHandlers, ctrl.handleHitlDecide],
  );

  const composerElement = (
    <WorkbenchComposer
      value={ctrl.draft.text}
      onChange={(text) => ctrl.updateDraft((prev) => ({ ...prev, text }))}
      selectedSkills={ctrl.draft.skills}
      onAddSkill={(skill) =>
        ctrl.updateDraft((prev) => ({
          ...prev,
          skills: prev.skills.some((s) => s.skillCode === skill.skillCode) ? prev.skills : [...prev.skills, skill],
        }))
      }
      onRemoveSkill={(code) =>
        ctrl.updateDraft((prev) => ({ ...prev, skills: prev.skills.filter((s) => s.skillCode !== code) }))
      }
      availableSkills={ctrl.availableSkills}
      skillsLoadError={ctrl.skillsLoadError}
      attachments={ctrl.draft.attachments}
      onAddAttachment={(att) => ctrl.updateDraft((prev) => ({ ...prev, attachments: [...prev.attachments, att] }))}
      onRemoveAttachment={(fileId) =>
        ctrl.updateDraft((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => a.fileId !== fileId) }))
      }
      thinkingMode={ctrl.draft.thinkingMode}
      onToggleThinkingMode={() =>
        ctrl.updateDraft((prev) => ({ ...prev, thinkingMode: prev.thinkingMode === 'DEEP' ? 'AUTO' : 'DEEP' }))
      }
      isStreaming={Boolean(ctrl.streaming && !ctrl.streaming.errorMessage)}
      activeTurn={ctrl.activeSession?.activeTurn ?? null}
      queuedTurns={ctrl.activeSession?.queuedTurns ?? []}
      agentName={agentLabel}
      connectionStatus={ctrl.connectionStatus}
      turnBusyAction={ctrl.turnBusyAction}
      queueBusyTurnId={ctrl.queueBusyTurnId}
      composerMode={ctrl.composerMode}
      onComposerModeChange={ctrl.setComposerMode}
      onPauseTurn={() => void ctrl.pauseActiveTurn()}
      onResumeTurn={() => void ctrl.resumeActiveTurn()}
      onCancelTurn={() => void ctrl.cancelActiveTurn()}
      onReconnect={ctrl.reconnectSession}
      onEditQueuedTurn={ctrl.editQueuedTurn}
      onWithdrawQueuedTurn={ctrl.withdrawQueuedTurn}
      disabledReason={disabledReason}
      sending={ctrl.sending}
      connectorLeadingSlot={
        <ConnectorQuickPicker
          connectors={ctrl.availableConnectors}
          mode={ctrl.draft.connectorMode}
          selectedIds={ctrl.draft.selectedConnectorIds}
          onChangeSelection={(connectorMode, selectedConnectorIds) =>
            ctrl.updateDraft((prev) => ({ ...prev, connectorMode, selectedConnectorIds }))
          }
          onRefreshConnectors={() => void ctrl.refreshConnectors()}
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
      onSend={() => ctrl.sendMessage()}
      onStop={ctrl.stopGeneration}
    />
  );

  return (
    <>
      <AgentConversationCanvas
        identity={{ agentCode: activeAgentCode, name: agentLabel }}
        headerTitle={ctrl.activeSession?.title ?? agentLabel}
        sidebarOpen={sidebarOpen}
        sidebar={
          <WorkbenchSidebarPanel
            sessions={ctrl.sessions}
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
            onCreateNew={ctrl.startNewSession}
            onSelectSession={(id) => void ctrl.selectSession(id)}
            onLoadMore={ctrl.loadMoreSessions}
            onRename={ctrl.renameSession}
            onChangeVisibility={ctrl.changeVisibility}
            onArchiveToggle={ctrl.toggleArchiveSession}
            onDelete={ctrl.deleteSession}
          />
        }
        headerLeading={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={sidebarOpen ? '收起历史会话栏' : '展开历史会话栏'}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
        }
        headerMeta={
          ctrl.activeSession ? (
            <StatusBadge tone="gray">{AGENT_VISIBILITY_LABELS[ctrl.activeSession.visibilityScope]}</StatusBadge>
          ) : null
        }
        headerActions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setHighlightMemoryId(null);
              setPrefOpen(true);
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            AI 偏好
          </Button>
        }
        topCallout={
          headerPulseItems.length > 0 ? <PulseStrip items={headerPulseItems} density="compact" /> : null
        }
        hasMessages={Boolean(ctrl.activeSession)}
        emptyCanvas={
          <WorkbenchEmptyCanvas
            userName={user?.name}
            role={role}
            agentLabel={agentLabel}
            composerSlot={composerElement}
            pulseItems={canvasPulseItems}
            onPickStarter={(prompt) => ctrl.updateDraft((prev) => ({ ...prev, text: prompt }))}
          />
        }
        messageStream={
          ctrl.activeSession ? (
            <WorkbenchMessageFeed
              agentLabel={agentLabel}
              messages={ctrl.activeSession.messages}
              hasEarlier={ctrl.activeSession.hasEarlier}
              loadingEarlier={ctrl.loadingEarlier}
              onLoadEarlier={ctrl.loadEarlierMessages}
              streaming={ctrl.streaming}
              adapter={a2uiAdapter}
              onPreviewAttachment={(fileId) =>
                void previewUploadedFile(fileId)
                  .then((url) => setPreviewImageUrl(url))
                  .catch(() => toast.error('无法加载附件预览'))
              }
              onRefillPrompt={(content) => ctrl.updateDraft((prev) => ({ ...prev, text: content }))}
              onRetryLast={ctrl.retryLast}
            />
          ) : null
        }
        composer={composerElement}
        composerNotice={
          ctrl.oauthFallbackUrl ? (
            <InlineCallout tone="warn">
              <Button asChild variant="link">
                <a href={ctrl.oauthFallbackUrl} target="_blank" rel="noopener noreferrer">
                  打开授权页面（新标签页）
                </a>
              </Button>
            </InlineCallout>
          ) : null
        }
      />

      <AiPreferenceModal
        open={prefOpen}
        onOpenChange={setPrefOpen}
        role={role}
        isSingleStore={isSingleStore}
        stores={stores}
        currentStoreId={currentStoreId}
        highlightMemoryId={highlightMemoryId}
      />

      <ApprovalInspectModal
        approvalId={inspectApprovalId}
        onClose={() => setInspectApprovalId(null)}
        onDecide={ctrl.handleHitlDecide}
        onNavigate={(path) => navigate(path)}
      />

      <Modal
        open={Boolean(previewImageUrl)}
        onOpenChange={(open) => {
          if (!open) setPreviewImageUrl(null);
        }}
        title="附件预览"
        size="lg"
      >
        {previewImageUrl ? (
          <div className="flex flex-col items-center gap-3">
            <img
              src={previewImageUrl}
              alt="对话附件预览"
              width={800}
              height={600}
              className="max-h-[70vh] w-auto max-w-full object-contain"
            />
            <Text size="label" tone="muted">
              如需下载原文件，可右键图片另存为。
            </Text>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
