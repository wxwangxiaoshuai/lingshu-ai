import {
  HANDOFF_STATUS_LABELS,
  type AdminTaskGraphNodeDto,
  type AdminTaskGraphStepDto,
  type ForkEvidenceMode,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  Heading,
  InlineCallout,
  SegmentedControl,
  Skeleton,
  StatusBadge,
  Surface,
  Text,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  adminAgentObservabilityApi,
  type AdminForkSandboxResultDto,
  type AdminSessionReplayV2Dto,
} from '../../api/agent-observability-api';
import { useAdminSession } from '../../session/admin-session';
import { ForkSandboxPanel } from './ForkSandboxPanel';
import { SessionConversationView } from './SessionConversationView';
import { SessionReplayHeaderBar } from './SessionReplayHeaderBar';
import { StepInspectorPanel } from './StepInspectorPanel';
import { TaskTimeline } from './TaskTimeline';
import { findStepInTaskGraphs, resolveAgentDisplay } from './observability-helpers';

export function SessionReplayDetailView({
  sessionId,
  tenantId,
  onBack,
}: {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly onBack: () => void;
}) {
  const canManage = useAdminSession().permissions.includes('admin.agent.manage');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [replay, setReplay] = useState<AdminSessionReplayV2Dto | null>(null);
  const [leftView, setLeftView] = useState<'conversation' | 'timeline'>('conversation');
  const [rightTab, setRightTab] = useState<'evidence' | 'sandbox'>('evidence');
  const [selectedNode, setSelectedNode] = useState<AdminTaskGraphNodeDto | null>(null);
  const [selectedStep, setSelectedStep] = useState<AdminTaskGraphStepDto | null>(null);
  const [evidenceMode, setEvidenceMode] = useState<ForkEvidenceMode>('PINNED_EVIDENCE');
  const [overrideUserText, setOverrideUserText] = useState('');
  const [forkRunning, setForkRunning] = useState(false);
  const [forkResult, setForkResult] = useState<AdminForkSandboxResultDto | null>(null);
  const [killOpen, setKillOpen] = useState(false);
  const [killing, setKilling] = useState(false);
  const reqSeqRef = useRef(0);

  const loadReplay = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await adminAgentObservabilityApi.getSessionReplay(sessionId, tenantId);
      if (seq !== reqSeqRef.current) return;
      setReplay(data);
      const firstNode = data.taskGraphsByTurn[0] ?? null;
      setSelectedNode(firstNode);
      setSelectedStep(firstNode?.steps[0] ?? null);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      const msg = err instanceof Error ? err.message : '加载会话回放失败';
      setLoadError(msg);
      toast.error(msg);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [sessionId, tenantId]);

  useEffect(() => {
    void loadReplay();
  }, [loadReplay]);

  const activeRun = replay?.runs.find((r) => r.status === 'RUNNING') ?? null;
  const primaryTraceId = replay?.traceIds[0] ?? '';

  const runSummary = useMemo(() => {
    const runs = replay?.runs ?? [];
    const totalCredits = runs.reduce((acc, r) => acc + r.consumedCredits, 0);
    const wastedCredits = runs.reduce((acc, r) => acc + r.wastedCredits, 0);
    const totalMs = runs.reduce((acc, r) => acc + (r.totalDurationMs ?? 0), 0);
    const failedCount = runs.filter(
      (r) => r.status === 'FAILED' || r.status === 'ABORTED' || (r.turnEndReason && r.turnEndReason !== 'COMPLETED'),
    ).length;
    return { runCount: runs.length, totalCredits, wastedCredits, totalMs, failedCount };
  }, [replay?.runs]);

  const handleRunFork = async () => {
    if (!canManage || !replay || !selectedNode || forkRunning) return;
    setForkResult(null);
    setForkRunning(true);
    try {
      const res = await adminAgentObservabilityApi.forkSession(sessionId, {
        tenantId,
        turnId: selectedNode.turnId,
        threadId: selectedNode.threadId,
        fromStepSeq: selectedStep?.stepSeq ?? 0,
        evidenceMode,
        overrideUserText: overrideUserText.trim() || undefined,
      });
      setForkResult(res);
      if (res.status === 'COMPLETED') toast.success('沙箱复现完成');
      else toast.error(res.status === 'FAILED' ? '沙箱复现失败' : '沙箱复现已中止');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '沙箱复现失败');
    } finally {
      setForkRunning(false);
    }
  };

  const handleKillRun = async () => {
    if (!canManage || !activeRun || killing) return;
    setKilling(true);
    try {
      await adminAgentObservabilityApi.killRun(activeRun.id, {
        tenantId,
        reason: '运维平台手动紧急强杀',
      });
      toast.success('已下发紧急强杀指令');
      setKillOpen(false);
      await loadReplay();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '强杀失败');
    } finally {
      setKilling(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-2/3" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (loadError || !replay) {
    return (
      <EmptyState
        title="无法加载会话回放"
        description={loadError ?? '会话不存在或链接参数无效，请返回列表重新选择。'}
        action={<Button variant="secondary" size="sm" onClick={onBack}>返回会话列表</Button>}
      />
    );
  }

  const agentMeta = resolveAgentDisplay(replay.session.agentCode, replay.sessionMeta.agentName);

  return (
    <div className="space-y-4">
      <SessionReplayHeaderBar
        sessionId={sessionId}
        tenantId={tenantId}
        tenantName={replay.sessionMeta.tenantName}
        storeName={replay.sessionMeta.storeName}
        agentDisplayName={agentMeta.displayName}
        title={replay.session.title}
        runCount={runSummary.runCount}
        failedCount={runSummary.failedCount}
        totalMs={runSummary.totalMs}
        totalCredits={runSummary.totalCredits}
        wastedCredits={runSummary.wastedCredits}
        primaryTraceId={primaryTraceId}
        canManage={canManage}
        hasActiveRun={Boolean(activeRun)}
        onBack={onBack}
        onRequestKill={() => setKillOpen(true)}
      />

      {replay.session.coldArchived ? (
        <InlineCallout tone="warn">
          该会话热表事件已冷归档清理，当前仅展示元信息与血缘记录，不支持在线 Fork 沙箱复现。
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Card>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Heading level={4}>{leftView === 'conversation' ? '对话流还原' : '执行时间线'}</Heading>
                <SegmentedControl
                  aria-label="切换回放视角"
                  size="sm"
                  value={leftView}
                  onValueChange={(v) => setLeftView(v as 'conversation' | 'timeline')}
                  options={[
                    { value: 'conversation', label: '对话流' },
                    { value: 'timeline', label: '时间线' },
                  ]}
                />
              </div>

              <div className="lg:max-h-[calc(100vh-280px)] lg:overflow-y-auto lg:pr-1">
                {leftView === 'conversation' ? (
                <SessionConversationView
                  events={replay.events ?? []}
                  activeToolCallId={selectedStep?.toolCallId}
                  onSwitchToTimeline={() => setLeftView('timeline')}
                  onSelectToolEvent={(entry) => {
                    const matched = findStepInTaskGraphs(replay.taskGraphsByTurn, {
                      toolCallId: entry.toolCallId,
                      turnId: entry.turnId,
                      toolName: entry.toolName,
                    });
                    if (matched) {
                      setSelectedNode(matched.node);
                      setSelectedStep(matched.step);
                      setRightTab('evidence');
                    } else {
                      toast.info('未在执行账本中找到该工具的详细步骤记录');
                    }
                  }}
                />
              ) : replay.taskGraphsByTurn.length > 0 ? (
                replay.taskGraphsByTurn.map((node) => (
                  <TaskTimeline
                    key={node.turnId}
                    node={node}
                    selected={selectedStep}
                    busy={forkRunning}
                    onSelect={(target, step) => {
                      setSelectedNode(target);
                      setSelectedStep(step);
                      setForkResult(null);
                    }}
                  />
                ))
              ) : (
                <EmptyState title="暂无执行记录" description="会话开始执行后，步骤会显示在这里。" />
              )}
              </div>
            </div>
          </Card>

          {replay.handoffs.length > 0 ? (
            <Card>
              <div className="space-y-2">
                <Heading level={4}>跨会话交接血缘链</Heading>
                {replay.handoffs.map((h) => (
                  <Surface key={h.handoffId} tone="plain" border="hairline" padding="sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Text size="body">{h.fromAgentName} → {h.toAgentName}</Text>
                      <StatusBadge tone={h.status === 'COMPLETED' ? 'green' : 'blue'}>
                        {HANDOFF_STATUS_LABELS[h.status]} · 第 {h.hopCount} 跳
                      </StatusBadge>
                    </div>
                  </Surface>
                ))}
              </div>
            </Card>
          ) : null}
        </div>

        <div className="lg:col-span-7">
          <Card>
            <div className="space-y-4">
              {canManage ? (
                <UnderlineTabs
                  ariaLabel="详情面板切换"
                  value={rightTab}
                  onChange={(k) => setRightTab(k as 'evidence' | 'sandbox')}
                  items={[
                    { value: 'evidence', label: '步骤体检' },
                    { value: 'sandbox', label: '沙箱复现' },
                  ]}
                />
              ) : (
                <Heading level={4}>步骤体检</Heading>
              )}

              {!canManage || rightTab === 'evidence' ? (
                <StepInspectorPanel node={selectedNode} step={selectedStep} approvals={replay.approvals ?? []} />
              ) : (
                <ForkSandboxPanel
                  evidenceMode={evidenceMode}
                  onEvidenceModeChange={setEvidenceMode}
                  overrideUserText={overrideUserText}
                  onOverrideUserTextChange={setOverrideUserText}
                  running={forkRunning}
                  disabled={Boolean(replay.session.coldArchived) || !selectedNode}
                  result={forkResult}
                  onRun={() => void handleRunFork()}
                />
              )}
            </div>
          </Card>
        </div>
      </div>

      <AlertDialog
        open={canManage && killOpen}
        onOpenChange={(open) => {
          if (!killing) setKillOpen(open);
        }}
        tone="danger"
        title="确认紧急强杀该运行？"
        description="强杀后将立即中断当前运行中的数字员工任务，操作将记录至平台审计日志。"
        confirmLabel={killing ? '强杀中…' : '确认强杀'}
        onConfirm={() => void handleKillRun()}
      />
    </div>
  );
}
