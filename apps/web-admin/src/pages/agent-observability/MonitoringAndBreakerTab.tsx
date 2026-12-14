import { useAdminSession } from '../../session/admin-session';
import { OFFICIAL_AI_AGENT_CATALOG, type AgentCircuitBreakerTarget } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  DataTable,
  EmptyState,
  Heading,
  MetricCapsule,
  SelectInput,
  Skeleton,
  StatusBadge,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  adminAgentObservabilityApi,
  type ActiveCircuitBreakerDto,
  type AdminObservabilityResponse,
} from '../../api/agent-observability-api';

const AGENT_OPTIONS = Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(([code, meta]) => ({
  value: code,
  label: meta.name,
}));

export function MonitoringAndBreakerTab({
  onDrillDown,
}: {
  readonly onDrillDown: (filter: { readonly agentCode?: string; readonly hasError?: boolean }) => void;
}) {
  const canManage = useAdminSession().permissions.includes('admin.agent.manage');
  const [windowDays, setWindowDays] = useState<'1' | '7' | '30'>('7');
  const [loading, setLoading] = useState(true);
  const [obs, setObs] = useState<AdminObservabilityResponse | null>(null);
  const [breakers, setBreakers] = useState<readonly ActiveCircuitBreakerDto[]>([]);

  const [targetType, setTargetType] = useState<AgentCircuitBreakerTarget>('AGENT_PRESET');
  const [targetId, setTargetId] = useState('orchestrator');
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    readonly targetType: AgentCircuitBreakerTarget;
    readonly targetId: string;
    readonly enabled: boolean;
    readonly reason: string;
    readonly label: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - Number(windowDays) * 24 * 60 * 60 * 1_000);
      const [obsData, cbData] = await Promise.all([
        adminAgentObservabilityApi.getObservability({
          from: from.toISOString(),
          to: to.toISOString(),
          granularity: windowDays === '1' ? 'hour' : 'day',
        }),
        adminAgentObservabilityApi.listCircuitBreakers(),
      ]);
      setObs(obsData);
      setBreakers(cbData);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载 Agent 运行监控失败');
    } finally {
      setLoading(false);
    }
  }, [windowDays]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleConfirmBreaker = async () => {
    if (!canManage || !pendingAction) return;
    try {
      await adminAgentObservabilityApi.setCircuitBreaker({
        targetType: pendingAction.targetType,
        targetId: pendingAction.targetId,
        enabled: pendingAction.enabled,
        reason: pendingAction.reason,
      });
      toast.success(pendingAction.enabled ? '已开启熔断保护' : '已解除熔断保护');
      setReason('');
      setConfirmOpen(false);
      setPendingAction(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新熔断开关失败');
    }
  };

  const s = obs?.summary;
  // 零调用显「—」不显「100%」
  const successRateText =
    !s || s.totalRuns === 0 ? '—' : `${((s.completedRuns / s.totalRuns) * 100).toFixed(1)}%`;
  const toolSuccessRateText =
    !s || s.totalToolCalls === 0 ? '—' : `${((s.totalToolSuccesses / s.totalToolCalls) * 100).toFixed(1)}%`;
  const ttftText = !s || s.totalRuns === 0 ? '—' : `${s.ttftP95Ms} ms`;
  const creditsText = !s ? '—' : `${s.totalConsumedCredits}`;

  const agentColumns: DataTableColumn<AdminObservabilityResponse['topAnomalies']['agents'][number]>[] = [
    {
      key: 'agentName',
      header: '数字员工',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body" weight="medium">
            {r.agentName}
          </Text>
          <Text size="label" tone="muted" mono>
            {r.agentCode}
          </Text>
        </div>
      ),
    },
    {
      key: 'failedOrAbortedRuns',
      header: '异常 / 总轮次',
      cell: (r) => (
        <Text size="body" className="tabular-nums">
          {r.failedOrAbortedRuns} / {r.totalRuns}
        </Text>
      ),
    },
    {
      key: 'errorRateBps',
      header: '异常率',
      cell: (r) => (
        <StatusBadge tone={r.errorRateBps >= 2000 ? 'red' : 'orange'}>
          {(r.errorRateBps / 100).toFixed(1)}%
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDrillDown({ agentCode: r.agentCode, hasError: true })}
        >
          查看异常会话
        </Button>
      ),
    },
  ];

  const toolColumns: DataTableColumn<AdminObservabilityResponse['topAnomalies']['tools'][number]>[] = [
    {
      key: 'toolName',
      header: '工具名称',
      cell: (r) => (
        <Text size="body" mono>
          {r.toolName}
        </Text>
      ),
    },
    {
      key: 'failedCalls',
      header: '失败 / 总调用',
      cell: (r) => (
        <Text size="body" className="tabular-nums">
          {r.failedCalls} / {r.totalCalls}
        </Text>
      ),
    },
    {
      key: 'failureRateBps',
      header: '失败率',
      cell: (r) => (
        <StatusBadge tone={r.failureRateBps >= 2000 ? 'red' : 'orange'}>
          {(r.failureRateBps / 100).toFixed(1)}%
        </StatusBadge>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading level={3}>运行健康总览</Heading>
        <div className="flex items-center gap-2">
          <SelectInput
            aria-label="统计时间范围"
            value={windowDays}
            onValueChange={(val) => setWindowDays(val as '1' | '7' | '30')}
            options={[
              { value: '1', label: '近 24 小时' },
              { value: '7', label: '近 7 天' },
              { value: '30', label: '近 30 天' },
            ]}
          />
          <Button variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新
          </Button>
        </div>
      </div>

      {loading && !obs ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCapsule label="任务完成率" value={successRateText} subText={`总执行 ${s?.totalRuns ?? 0} 轮`} />
          <MetricCapsule label="工具成功率" value={toolSuccessRateText} subText={`总调用 ${s?.totalToolCalls ?? 0} 次`} />
          <MetricCapsule label="首字响应 P95" value={ttftText} subText={`中位数 ${s?.ttftP50Ms ?? 0} ms`} />
          <MetricCapsule label="累计消耗积分" value={creditsText} subText={`无效损耗 ${s?.totalWastedCredits ?? 0} 点`} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <div className="space-y-3">
            <Heading level={4}>异常数字员工排行</Heading>
            {obs && obs.topAnomalies.agents.length > 0 ? (
              <DataTable
                label="异常数字员工排行"
                columns={agentColumns}
                rows={[...obs.topAnomalies.agents]}
                getRowKey={(r) => r.agentCode}
              />
            ) : (
              <EmptyState title="暂无异常数字员工" description="所选时间窗内全部数字员工运行稳定。" />
            )}
          </div>
        </Card>

        <Card>
          <div className="space-y-3">
            <Heading level={4}>异常工具调用排行</Heading>
            {obs && obs.topAnomalies.tools.length > 0 ? (
              <DataTable
                label="异常工具调用排行"
                columns={toolColumns}
                rows={[...obs.topAnomalies.tools]}
                getRowKey={(r) => r.toolName}
              />
            ) : (
              <EmptyState title="暂无异常工具" description="所选时间窗内工具执行未发生异常。" />
            )}
          </div>
        </Card>
      </div>

      <Card>
        <div className="space-y-4">
          <Heading level={4}>紧急熔断开关</Heading>
          {canManage && <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <SelectInput
              aria-label="熔断目标类型"
              value={targetType}
              onValueChange={(val) => {
                const next = val as AgentCircuitBreakerTarget;
                setTargetType(next);
                setTargetId(next === 'AGENT_PRESET' ? 'orchestrator' : '');
              }}
              options={[
                { value: 'AGENT_PRESET', label: '按数字员工熔断' },
                { value: 'TENANT', label: '按企业租户熔断' },
              ]}
            />
            {targetType === 'AGENT_PRESET' ? (
              <SelectInput
                aria-label="选择数字员工"
                value={targetId}
                onValueChange={setTargetId}
                options={AGENT_OPTIONS}
              />
            ) : (
              <TextInput
                aria-label="输入目标租户编号"
                placeholder="输入租户 ID（如 tn_xxx）"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              />
            )}
            <TextInput
              aria-label="熔断原因说明"
              placeholder="填写熔断原因（必填，写入审计日志）"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <Button
              variant="danger"
              size="sm"
              disabled={!targetId.trim() || !reason.trim()}
              onClick={() => {
                setPendingAction({
                  targetType,
                  targetId: targetId.trim(),
                  enabled: true,
                  reason: reason.trim(),
                  label: targetType === 'AGENT_PRESET'
                    ? AGENT_OPTIONS.find((option) => option.value === targetId)?.label ?? '所选数字员工'
                    : `租户 ${targetId.trim()}`,
                });
                setConfirmOpen(true);
              }}
            >
              开启熔断
            </Button>
          </div>}

          {breakers.length > 0 ? (
            <div className="space-y-2">
              <Text size="label" tone="muted">
                当前生效中的熔断开关（{breakers.length}）
              </Text>
              <div className="space-y-2">
                {breakers.map((b) => (
                  <div
                    key={`${b.targetType}:${b.targetId}`}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2">
                      <StatusBadge tone="red">熔断中</StatusBadge>
                      <Text size="body" weight="medium">
                        {b.targetName}
                      </Text>
                      <Text size="label" tone="muted" mono>
                        {b.targetId}
                      </Text>
                      {b.reason ? (
                        <Text size="label" tone="subtle">
                          · {b.reason}
                        </Text>
                      ) : null}
                    </div>
                    <Button
                      disabled={!canManage}
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setPendingAction({
                          targetType: b.targetType,
                          targetId: b.targetId,
                          enabled: false,
                          reason: '运维确认恢复正常',
                          label: b.targetName,
                        });
                        setConfirmOpen(true);
                      }}
                    >
                      解除熔断
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <Text size="label" tone="muted">
              当前没有生效中的熔断开关。
            </Text>
          )}
        </div>
      </Card>

      <AlertDialog
        open={canManage && confirmOpen}
        onOpenChange={setConfirmOpen}
        tone={pendingAction?.enabled ? 'danger' : 'default'}
        title={pendingAction?.enabled ? '确认开启实时熔断？' : '确认解除熔断？'}
        description={
          pendingAction?.enabled
            ? `开启后将立即阻断「${pendingAction.label}」的新增 Agent 执行请求，该操作会记录至平台审计日志。`
            : `解除后「${pendingAction?.label ?? ''}」将立即恢复正常执行。`
        }
        confirmLabel={pendingAction?.enabled ? '确认开启熔断' : '确认解除'}
        onConfirm={() => void handleConfirmBreaker()}
      />
    </div>
  );
}
