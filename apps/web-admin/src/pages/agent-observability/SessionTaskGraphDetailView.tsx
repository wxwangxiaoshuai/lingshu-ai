import { useAdminSession } from '../../session/admin-session';
import {
  HANDOFF_STATUS_LABELS,
  type AdminAgentSessionListItemDto,
  type AdminTaskGraphNodeDto,
  type AdminTaskGraphStepDto,
  type ForkEvidenceMode,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  Divider,
  EmptyState,
  Heading,
  InlineCallout,
  SelectInput,
  Skeleton,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { ArrowLeft, Copy, Download, ExternalLink, Play, Square } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  adminAgentObservabilityApi,
  type AdminForkSandboxResultDto,
  type AdminSessionReplayV2Dto,
} from '../../api/agent-observability-api';

import { TaskTimeline, stepLabels } from './TaskTimeline';

export function SessionTaskGraphDetailView({
  sessionItem,
  onBack,
}: {
  readonly sessionItem: AdminAgentSessionListItemDto;
  readonly onBack: () => void;
}) {
  const navigate = useNavigate();
  const canManage = useAdminSession().permissions.includes('admin.agent.manage');
  const [loading, setLoading] = useState(true);
  const [replay, setReplay] = useState<AdminSessionReplayV2Dto | null>(null);
  const [selectedNode, setSelectedNode] = useState<AdminTaskGraphNodeDto | null>(null);
  const [selectedStep, setSelectedStep] = useState<AdminTaskGraphStepDto | null>(null);
  const [rightTab, setRightTab] = useState<'evidence' | 'sandbox'>('evidence');

  const [evidenceMode, setEvidenceMode] = useState<ForkEvidenceMode>('PINNED_EVIDENCE');
  const [overrideUserText, setOverrideUserText] = useState('');
  const [forkRunning, setForkRunning] = useState(false);
  const [forkResult, setForkResult] = useState<AdminForkSandboxResultDto | null>(null);
  const [killOpen, setKillOpen] = useState(false);

  const loadReplay = useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminAgentObservabilityApi.getSessionReplay(
        sessionItem.sessionId,
        sessionItem.tenantId,
      );
      setReplay(data);
      const firstNode = data.taskGraphsByTurn[0] ?? null;
      setSelectedNode(firstNode);
      setSelectedStep(firstNode?.steps[0] ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话回放失败');
    } finally {
      setLoading(false);
    }
  }, [sessionItem.sessionId, sessionItem.tenantId]);

  useEffect(() => {
    void loadReplay();
  }, [loadReplay]);

  const activeRun = replay?.runs.find((r) => r.status === 'RUNNING') ?? null;
  const primaryTraceId = replay?.traceIds[0] ?? sessionItem.lastTraceId ?? '';

  const handleRunFork = async () => {
    if (!canManage || !replay || !selectedNode) return;
    setForkResult(null);
    setForkRunning(true);
    try {
      const res = await adminAgentObservabilityApi.forkSession(sessionItem.sessionId, {
        tenantId: sessionItem.tenantId,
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
    if (!canManage || !activeRun) return;
    try {
      await adminAgentObservabilityApi.killRun(activeRun.id, {
        tenantId: sessionItem.tenantId,
        reason: '运维平台手动紧急强杀',
      });
      toast.success('已下发紧急强杀指令');
      setKillOpen(false);
      await loadReplay();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '强杀失败');
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-1/3" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            返回列表
          </Button>
          <div>
            <Heading level={3}>
              {replay?.sessionMeta.tenantName ?? sessionItem.tenantName} ·{' '}
              {replay?.sessionMeta.agentName ?? sessionItem.agentName}
            </Heading>
            <Text size="label" tone="muted">
              {replay?.session.title ?? sessionItem.title}
            </Text>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {primaryTraceId ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(primaryTraceId);
                  toast.success('已复制 Trace ID');
                }}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                复制 Trace
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  navigate(`/llm-gateway?tab=invocations&traceId=${encodeURIComponent(primaryTraceId)}`)
                }
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                模型日志对账
              </Button>
            </>
          ) : null}

          {canManage && <Button
            variant="secondary"
            size="sm"
            asChild
          >
            <a
              href={adminAgentObservabilityApi.getExportUrl(sessionItem.sessionId, sessionItem.tenantId)}
              download
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              导出脱敏 JSONL
            </a>
          </Button>}

          {canManage && activeRun ? (
            <Button variant="danger" size="sm" onClick={() => setKillOpen(true)}>
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              强杀运行
            </Button>
          ) : null}
        </div>
      </div>

      {replay?.session.coldArchived ? (
        <InlineCallout tone="warn">
          该会话热表事件已冷归档清理，当前仅展示元信息与血缘记录，不支持在线 Fork 沙箱复现。
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Card>
            <div className="space-y-3">
              <Heading level={4}>任务执行时间线</Heading>
              {replay?.taskGraphsByTurn.length ? replay.taskGraphsByTurn.map((node) => (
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
              )) : (
                <EmptyState title="暂无执行记录" description="会话开始执行后，步骤会显示在这里。" />
              )}
            </div>
          </Card>

          {replay && replay.handoffs.length > 0 ? (
            <Card>
              <div className="space-y-3">
                <Heading level={4}>跨会话 Handoff 血缘链</Heading>
                <div className="space-y-2">
                  {replay.handoffs.map((h) => (
                    <Surface key={h.handoffId} tone="plain" border="hairline" padding="sm">
                      <div className="flex items-center justify-between gap-2">
                        <Text size="body">
                          {h.fromAgentName} → {h.toAgentName}
                        </Text>
                        <StatusBadge tone={h.status === 'COMPLETED' ? 'green' : 'blue'}>
                          {HANDOFF_STATUS_LABELS[h.status]} · 第 {h.hopCount} 跳
                        </StatusBadge>
                      </div>
                    </Surface>
                  ))}
                </div>
              </div>
            </Card>
          ) : null}
        </div>

        <div className="lg:col-span-7">
          <Card>
            <div className="space-y-4">
              {canManage && <UnderlineTabs
                ariaLabel="详情面板切换"
                value={rightTab}
                onChange={(k) => setRightTab(k as 'evidence' | 'sandbox')}
                items={[
                  { value: 'evidence', label: '步骤与证据' },
                  { value: 'sandbox', label: '沙箱复现' },
                ]}
              />}

              {!canManage || rightTab === 'evidence' ? (
                selectedStep ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Text size="label" tone="muted">
                          步骤序号
                        </Text>
                        <Text size="body" className="tabular-nums">
                          #{selectedStep.stepSeq}
                        </Text>
                      </div>
                      <div>
                        <Text size="label" tone="muted">
                          工具 / 类型
                        </Text>
                        <Text size="body" mono>
                          {selectedStep.toolName ?? stepLabels[selectedStep.entryKind]}
                        </Text>
                      </div>
                    </div>

                    <Divider />

                    <div className="space-y-2">
                      <Text size="label" tone="muted">
                        固定证据快照（{selectedStep.pinnedEvidences.length}）
                      </Text>
                      {selectedStep.pinnedEvidences.length > 0 ? (
                        selectedStep.pinnedEvidences.map((ev, i) => (
                          <Surface key={`${ev.sourceId}-${i}`} tone="plain" border="hairline" padding="sm">
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <Text size="body" weight="medium">
                                  {ev.sourceTitle}
                                </Text>
                                <Text size="label" tone="muted" mono>
                                  {ev.versionOrHash}
                                </Text>
                              </div>
                              <Text size="label" tone="subtle">
                                {ev.snippetDigest}
                              </Text>
                            </div>
                          </Surface>
                        ))
                      ) : (
                        <Text size="label" tone="muted">
                          当前步骤未记录固定查询证据。
                        </Text>
                      )}
                    </div>
                  </div>
                ) : (
                  <EmptyState title="请选择左侧步骤" description="选择时间线中的步骤查看固定证据与执行详情。" />
                )
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <SelectInput
                      aria-label="选择证据复现模式"
                      value={evidenceMode}
                      onValueChange={(val) => setEvidenceMode(val as ForkEvidenceMode)}
                      options={[
                        { value: 'PINNED_EVIDENCE', label: '固定历史证据（零查库确定性复现）' },
                        { value: 'LIVE_REQUERY', label: '实时只读重查（对比知识库变化）' },
                      ]}
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={forkRunning || Boolean(replay?.session.coldArchived) || !selectedNode}
                      onClick={() => void handleRunFork()}
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      {forkRunning ? '沙箱推演中…' : '开始复现'}
                    </Button>
                  </div>

                  <Textarea
                    aria-label="可选改写用户输入"
                    placeholder="可选：输入改写后的问题或提示词，从选定步骤分叉复现（零外部副作用、零扣商家积分）"
                    value={overrideUserText}
                    onChange={(e) => setOverrideUserText(e.target.value)}
                    rows={3}
                  />

                  {forkResult ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={forkResult.status === 'COMPLETED' ? 'green' : forkResult.status === 'FAILED' ? 'red' : 'orange'}>
                          {forkResult.status === 'COMPLETED' ? '复现完成' : forkResult.status === 'FAILED' ? '复现失败' : '已中止'}
                        </StatusBadge>
                        <Text size="label" tone="muted" className="tabular-nums">
                          拦截写操作 {forkResult.dryRunIntercepts.length} 次 · 证据差异 {forkResult.evidenceDiffs.length} 项 · 模拟积分 {forkResult.estimatedCredits} 点
                        </Text>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <Surface tone="plain" border="hairline" padding="sm">
                          <div className="space-y-1">
                            <Text size="label" tone="muted">
                              原始会话输出摘要
                            </Text>
                            <Text size="body">{forkResult.originalSummary || '无历史文本摘要'}</Text>
                          </div>
                        </Surface>
                        <Surface tone="plain" border="hairline" padding="sm">
                          <div className="space-y-1">
                            <Text size="label" tone="muted">
                              沙箱复现输出
                            </Text>
                            <Text size="body">{forkResult.forkOutput || '沙箱未输出文本'}</Text>
                          </div>
                        </Surface>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      <AlertDialog
        open={canManage && killOpen}
        onOpenChange={setKillOpen}
        tone="danger"
        title="确认紧急强杀该运行？"
        description="强杀后将立即中断当前运行中的数字员工任务，操作将记录至平台审计日志。"
        confirmLabel="确认强杀"
        onConfirm={() => void handleKillRun()}
      />
    </div>
  );
}
