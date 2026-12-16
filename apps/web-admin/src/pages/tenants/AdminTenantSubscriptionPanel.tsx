import { useAdminSession } from '../../session/admin-session';
import { RefundRecovery } from './RefundRecovery';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { AdminSubscriptionDetailViewDto } from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import { getAiAgentDisplay } from '@lingshu/shared/subscription-views';
import {
  Button,
  InlineCallout,
  LightTable,
  OpsKvRow,
  Skeleton,
  StatusBadge,
  Tag,
  Text,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  ADMIN_CYCLE_LABELS,
  ADMIN_PLAN_NAMES,
  ADMIN_SUBSCRIPTION_STATUS_META,
  formatAdminDateTime,
} from '../billing/billing-labels';
import { AdminManualActivateModal, AdminManualExtendModal } from './AdminManualSubscriptionModals';

export interface AdminTenantSubscriptionPanelProps {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly canAdjust: boolean;
  readonly onMutated: () => void;
}

const SCHEDULE_STATUS_LABELS: Readonly<Record<string, { readonly label: string; readonly tone: 'gray' | 'green' | 'orange' }>> = {
  PENDING: { label: '待发放', tone: 'orange' },
  GRANTED: { label: '已发放', tone: 'green' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};

const REFUND_ROLLBACK_LABELS: Readonly<Record<string, { readonly label: string; readonly tone: 'gray' | 'green' | 'orange' | 'red' }>> = {
  PENDING: { label: '处理中', tone: 'orange' },
  ROLLED_BACK: { label: '已回滚权益', tone: 'green' },
  SKIPPED_GOODWILL: { label: '客诉折让未回滚', tone: 'gray' },
  FAILED: { label: '回滚失败', tone: 'red' },
};

/** 管理端 /tenants 租户详情「订阅与权益」Tab（FR-12 / FR-13） */
export function AdminTenantSubscriptionPanel(props: AdminTenantSubscriptionPanelProps) {
  const canRecover = useAdminSession().permissions.includes('admin.orders.manage');
  const [detail, setDetail] = useState<AdminSubscriptionDetailViewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activateOpen, setActivateOpen] = useState(false);
  const [extendOpen, setExtendOpen] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await adminBillingApi.getTenantSubscription(props.tenantId);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载租户订阅详情失败');
    } finally {
      setLoading(false);
    }
  }, [props.tenantId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  if (loading && !detail) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-36 w-full" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <InlineCallout tone="error">
        <div className="flex items-center justify-between gap-2">
          <span>{error ?? '暂无订阅数据'}</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void loadDetail()}>
            重试
          </Button>
        </div>
      </InlineCallout>
    );
  }

  const sub = detail.subscription;
  const statusMeta = ADMIN_SUBSCRIPTION_STATUS_META[sub.status];

  return (
    <div className="admin-ops space-y-4">
      {/* 对齐原型：键值行 + 人工延期 / 线下开通 */}
      <div>
        <OpsKvRow label="当前套餐" value={ADMIN_PLAN_NAMES[sub.planCode]} />
        <OpsKvRow
          label="业务状态"
          value={
            <span className="inline-flex items-center gap-1.5">
              <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
              <Tag tone="gray">{ADMIN_CYCLE_LABELS[sub.billingCycle]}</Tag>
              {detail.isCustomOverride ? <Tag tone="orange">已定制覆写</Tag> : null}
            </span>
          }
        />
        <OpsKvRow
          label="当前周期"
          value={`${formatAdminDateTime(sub.currentPeriodStart)} — ${formatAdminDateTime(sub.currentPeriodEnd)}`}
          mono
        />
        <OpsKvRow
          label="企业定制覆写"
          value={detail.isCustomOverride ? '已人工覆盖数字员工白名单' : '默认标准权益（可人工覆盖数字员工白名单）'}
        />
        {detail.currentPeriodPaidMicros !== null ? (
          <OpsKvRow
            label="当期合同实收"
            value={`¥${microsToYuanString(detail.currentPeriodPaidMicros)}`}
            mono
          />
        ) : null}
        <OpsKvRow
          label="月赠能量点"
          value={`${detail.monthlyGrantPoints.toLocaleString()} 积分`}
          mono
        />
        {props.canAdjust ? (
          <div className="admin-ops-end-ops">
            <Button type="button" size="sm" variant="secondary" onClick={() => setExtendOpen(true)}>
              人工延期
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setActivateOpen(true)}>
              线下开通
            </Button>
          </div>
        ) : null}
      </div>

      <section className="admin-ops-block">
        <h3>在编 AI 员工（{detail.enabledAgents.length}）</h3>
        <div className="flex flex-wrap gap-1.5 py-2">
          {detail.enabledAgents.length === 0 ? (
            <Text size="label" tone="muted">暂无在编员工</Text>
          ) : (
            detail.enabledAgents.map((code) => (
              <Tag key={code} tone="turquoise">{getAiAgentDisplay(code).name}</Tag>
            ))
          )}
        </div>
      </section>

      <section className="admin-ops-block space-y-2">
        <h3>权益发放记录 · 按月发分排期（{detail.creditSchedules.length}）</h3>
        {detail.creditSchedules.length === 0 ? (
          <Text size="label" tone="muted">暂无按月发分排期</Text>
        ) : (
          <LightTable label="租户按月发分排期">
            <thead>
              <tr>
                <th>期次</th>
                <th>发放点数</th>
                <th>计划发放时间</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {detail.creditSchedules.map((item) => {
                const st = SCHEDULE_STATUS_LABELS[item.status] ?? { label: item.status, tone: 'gray' as const };
                return (
                  <tr key={item.id}>
                    <td><Text size="label" mono>第 {item.periodIndex} 期</Text></td>
                    <td><Text size="label" mono weight="medium">{item.grantPoints.toLocaleString()}</Text></td>
                    <td><Text size="label" mono tone="muted">{formatAdminDateTime(item.scheduledAt)}</Text></td>
                    <td><StatusBadge tone={st.tone}>{st.label}</StatusBadge></td>
                  </tr>
                );
              })}
            </tbody>
          </LightTable>
        )}
      </section>

      <section className="admin-ops-block space-y-2">
        <h3>商业退款记录（{detail.refundRecords.length}）</h3>
        {detail.refundRecords.length === 0 ? (
          <Text size="label" tone="muted">暂无商业退款记录</Text>
        ) : (
          <LightTable label="租户商业退款记录">
            <thead>
              <tr>
                <th>退款金额 / 模式</th>
                <th>回滚状态</th>
                <th>时间</th>
                <th>订单</th>
              </tr>
            </thead>
            <tbody>
              {detail.refundRecords.map((rec) => {
                const st = REFUND_ROLLBACK_LABELS[rec.rollbackStatus] ?? {
                  label: rec.rollbackStatus,
                  tone: 'gray' as const,
                };
                return (
                  <tr key={rec.id}>
                    <td>
                      <div className="space-y-0.5">
                        <Text size="label" mono weight="semibold">¥{microsToYuanString(rec.amountMicros)}</Text>
                        <Text as="div" size="label" tone="subtle">
                          {rec.refundMode === 'GOODWILL_ALLOWANCE' ? '客诉折让' : '标准撤销'} · {rec.reason}
                        </Text>
                      </div>
                    </td>
                    <td><StatusBadge tone={st.tone}>{st.label}</StatusBadge></td>
                    <td><Text size="label" mono tone="muted">{formatAdminDateTime(rec.createdAt)}</Text></td>
                    <td>
                      <Button size="sm" variant="ghost" asChild>
                        <Link to={`/orders?orderId=${encodeURIComponent(rec.orderId)}`}>查看订单</Link>
                      </Button>
                      {canRecover && <RefundRecovery tenantId={props.tenantId} record={rec} reload={loadDetail} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </LightTable>
        )}
      </section>

      <AdminManualActivateModal
        open={activateOpen}
        onOpenChange={setActivateOpen}
        tenantId={props.tenantId}
        tenantName={props.tenantName}
        onSucceeded={() => {
          void loadDetail();
          props.onMutated();
        }}
      />

      <AdminManualExtendModal
        open={extendOpen}
        onOpenChange={setExtendOpen}
        tenantId={props.tenantId}
        tenantName={props.tenantName}
        onSucceeded={() => {
          void loadDetail();
          props.onMutated();
        }}
      />
    </div>
  );
}
