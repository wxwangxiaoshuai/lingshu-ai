import type { AgentCircuitBreakerTarget } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  DataTable,
  EmptyState,
  Heading,
  InlineCallout,
  StatusBadge,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useState } from 'react';
import {
  adminAgentObservabilityApi,
  type ActiveCircuitBreakerDto,
} from '../../api/agent-observability-api';
import { useAdminSession } from '../../session/admin-session';
import { CreateCircuitBreakerCard } from './CreateCircuitBreakerCard';

interface PendingBreakerAction {
  readonly targetType: AgentCircuitBreakerTarget;
  readonly targetId: string;
  readonly enabled: boolean;
  readonly reason: string;
  readonly ttlSeconds?: number;
  readonly label: string;
}

export function CircuitBreakerTab({
  breakers,
  loading,
  loadError,
  onMutated,
}: {
  readonly breakers: readonly ActiveCircuitBreakerDto[];
  readonly loading: boolean;
  readonly loadError?: string | null;
  readonly onMutated: () => Promise<void>;
}) {
  const canManage = useAdminSession().permissions.includes('admin.agent.manage');
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingBreakerAction | null>(null);

  const handleConfirm = async () => {
    if (!canManage || !pendingAction || submitting) return;
    setSubmitting(true);
    try {
      await adminAgentObservabilityApi.setCircuitBreaker({
        targetType: pendingAction.targetType,
        targetId: pendingAction.targetId,
        enabled: pendingAction.enabled,
        reason: pendingAction.reason,
        ttlSeconds: pendingAction.ttlSeconds,
      });
      toast.success(pendingAction.enabled ? '已开启熔断保护' : '已解除熔断保护');
      setReason('');
      setConfirmOpen(false);
      setPendingAction(null);
      await onMutated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新熔断开关失败');
    } finally {
      setSubmitting(false);
    }
  };

  const columns: DataTableColumn<ActiveCircuitBreakerDto>[] = [
    {
      key: 'targetName',
      header: '熔断目标',
      cell: (b) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <StatusBadge tone="red">熔断中</StatusBadge>
            <Text size="body" weight="medium">
              {b.targetName}
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted" mono>
              {b.targetType === 'TENANT' ? '企业租户' : '数字员工'} · {b.targetId}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'reason',
      header: '熔断原因',
      cell: (b) => <Text size="body">{b.reason || '未填写原因'}</Text>,
    },
    {
      key: 'updatedAt',
      header: '生效时间',
      cell: (b) => (
        <Text size="label" tone="muted" className="tabular-nums">
          {b.updatedAt ? new Date(b.updatedAt).toLocaleString('zh-CN') : '—'}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (b) =>
        canManage ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`解除「${b.targetName}」熔断`}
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
        ) : (
          <Text size="label" tone="muted">
            只读
          </Text>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <Card>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Heading level={4}>当前生效中的熔断（{breakers.length}）</Heading>
            <Button variant="ghost" size="sm" onClick={() => void onMutated()} disabled={loading}>
              {loading ? '刷新中…' : '刷新'}
            </Button>
          </div>
          {loadError ? <InlineCallout tone="error">{loadError}</InlineCallout> : null}
          {breakers.length > 0 || loading ? (
            <DataTable
              label="生效中的熔断开关列表"
              columns={columns}
              rows={[...breakers]}
              getRowKey={(b) => `${b.targetType}:${b.targetId}`}
              loading={loading}
            />
          ) : (
            <EmptyState title="当前无生效熔断" description="全平台数字员工与企业租户均处于正常放行状态。" />
          )}
        </div>
      </Card>

      <CreateCircuitBreakerCard
        canManage={canManage}
        reason={reason}
        onReasonChange={setReason}
        onRequestEnable={(draft) => {
          setPendingAction({ ...draft, enabled: true });
          setConfirmOpen(true);
        }}
      />

      <AlertDialog
        open={canManage && confirmOpen}
        onOpenChange={(open) => {
          if (!submitting) setConfirmOpen(open);
        }}
        tone={pendingAction?.enabled ? 'danger' : 'default'}
        title={pendingAction?.enabled ? '确认开启实时熔断？' : '确认解除熔断？'}
        description={
          pendingAction?.enabled
            ? `开启后将立即阻断「${pendingAction.label}」的新增 Agent 执行请求，该操作会记录至平台审计日志。`
            : `解除后「${pendingAction?.label ?? ''}」将立即恢复正常执行。`
        }
        confirmLabel={
          submitting ? '提交中…' : pendingAction?.enabled ? '确认开启熔断' : '确认解除'
        }
        onConfirm={() => void handleConfirm()}
      />
    </div>
  );
}
