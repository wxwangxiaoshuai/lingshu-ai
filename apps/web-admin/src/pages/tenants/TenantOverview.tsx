import { LibraryCapacity } from '@lingshu/ui';
import { Copy } from 'lucide-react';
import { microsToYuanString } from '@lingshu/shared/money';
import { Button, InlineCallout, LightTable, OpsEntityMark, OpsStateDot, Surface, Text, toast } from '@lingshu/ui';
import type { AdminTenantDetailDto } from '../../api-client';
import { formatDateTime, TENANT_STATUS_LABELS, tenantStatusTone } from '../tenant-labels';

type Props = { data: AdminTenantDetailDto };

export function TenantIdentity({ data: { tenant, quota } }: Props) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-1">
        <OpsEntityMark name={tenant.name} />
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <Text as="p" size="section" weight="semibold">{tenant.name}</Text>
          <div className="flex flex-wrap items-center gap-1">
            <Text size="label" tone="muted" mono>{tenant.id}</Text>
            <Button variant="text" size="sm" aria-label="复制租户 ID" onClick={async () => {
              try {
                await navigator.clipboard.writeText(tenant.id);
                toast.success('租户 ID 已复制');
              } catch {
                toast.error('复制失败，请手动复制');
              }
            }}>
              <Copy className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
      <div className="space-y-1">
        <Text size="body" weight="medium">{quota.planName}</Text>
        <div className="flex flex-wrap gap-3">
          <OpsStateDot tone={tenantStatusTone(tenant.status)}>{TENANT_STATUS_LABELS[tenant.status]}</OpsStateDot>
          <OpsStateDot tone={tenant.isFrozen ? 'bad' : 'ok'}>{tenant.isFrozen ? '已冻结' : '风控正常'}</OpsStateDot>
        </div>
      </div>
    </div>
  );
}

export function TenantOverview({ data: { tenant, balances, usage } }: Props) {
  const metrics = [
    ['营业门店', String(usage.activeStoreCount)],
    ['启用子账号', String(usage.activeSubAccountCount)],
    ['算力积分', `${balances.creditPoints.toLocaleString()} 点`],
    ['通讯余额', `¥${microsToYuanString(balances.telecomMicros)}`],
  ];
  return (
    <div className="space-y-4">
      {tenant.isFrozen && (
        <InlineCallout tone="error">
          {formatDateTime(tenant.frozenAt)} 冻结 · {tenant.frozenReason || '未填写原因'}
        </InlineCallout>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Text size="body">{tenant.industry}</Text>
        <Text size="label" tone="muted">创建于 {formatDateTime(tenant.createdAt)}</Text>
      </div>
      <Surface border="hairline" radius="md" className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label} className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <Text size="label" tone="muted">{label}</Text>
            <Text as="p" size="section" weight="semibold" mono>{value}</Text>
          </div>
        ))}
      </Surface>
      {usage.assetCapacity && <section aria-label="素材库容量" className="grid gap-2">
        <Text weight="medium">素材库容量</Text>
        <LibraryCapacity quota={usage.assetCapacity}/>
      </section>}
      <Text as="p" size="label" tone="muted">
        团队共 {usage.totalMemberCount} 人。
      </Text>
    </div>
  );
}

export function TenantDirectory({ data: { stores, members } }: Props) {
  return (
    <div className="admin-ops-directory space-y-6">
      <section className="space-y-1">
        <Text as="h3" size="body" weight="semibold">下属门店 <Text size="label" tone="muted">{stores.length} 家</Text></Text>
        {stores.length ? (
          <LightTable label="下属门店">
            <thead><tr><th>门店名称</th><th className="sm:w-36">城市</th><th className="sm:w-24">状态</th></tr></thead>
            <tbody>{stores.map((store) => (
              <tr key={store.id}>
                <td>{store.name}</td><td>{store.city || '—'}</td>
                <td><OpsStateDot tone={store.status === 'ACTIVE' ? 'ok' : 'bad'}>
                  {store.status === 'ACTIVE' ? '营业中' : '已冻结'}
                </OpsStateDot></td>
              </tr>
            ))}</tbody>
          </LightTable>
        ) : <Text tone="muted">暂无门店</Text>}
      </section>
      <section className="space-y-1">
        <Text as="h3" size="body" weight="semibold">团队成员 <Text size="label" tone="muted">{members.length} 人</Text></Text>
        {members.length ? (
          <LightTable label="团队成员">
            <thead><tr><th>成员</th><th>角色</th><th className="sm:w-36">门店</th><th className="sm:w-24">状态</th></tr></thead>
            <tbody>{members.map((member) => (
              <tr key={member.id}>
                <td>{member.displayName}<Text as="p" size="label" tone="muted" mono>{member.mobile}</Text></td>
                <td>{member.roleLabel}</td><td>{member.storeName || '—'}</td>
                <td><OpsStateDot tone={member.status === 'ACTIVE' ? 'ok' : 'bad'}>
                  {member.status === 'ACTIVE' ? '正常' : '已停用'}
                </OpsStateDot></td>
              </tr>
            ))}</tbody>
          </LightTable>
        ) : <Text tone="muted">暂无成员</Text>}
      </section>
    </div>
  );
}
