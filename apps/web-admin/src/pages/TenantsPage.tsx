import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import type { TenantId, TenantStatus } from '@lingshu/shared';
import { TENANT_INDUSTRIES, TENANT_INDUSTRY_LABELS } from '@lingshu/shared/enums';
import {
  Drawer,
  EmptyState,
  FeishuButton,
  FormField,
  InlineCallout,
  LarkCard,
  LightTable,
  Modal,
  PageContainer,
  PageSkeleton,
  Popover,
  SelectInput,
  StatusBadge,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminAuthApi,
  adminTenantsApi,
  ApiHttpError,
  type AdminTenantSummaryDto,
} from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';

const TENANT_STATUS_LABELS: Record<TenantStatus, string> = {
  UNVERIFIED: '未认证',
  KYB_TRIAL: '体验期',
  ACTIVE: '正常',
  GRACE_PERIOD: '宽限期',
  FROZEN_READONLY: '只读冻结',
  ARCHIVED: '已归档',
};

function truncateTenantName(name: string): string {
  return name.length > 30 ? `${name.slice(0, 30)}…` : name;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function TenantsPage() {
  const queryClient = useQueryClient();

  // 4 项筛选栏
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [isFrozenFilter, setIsFrozenFilter] = useState<'all' | 'true' | 'false'>('all');
  const [industryFilter, setIndustryFilter] = useState('');

  // 详情抽屉与操作弹窗
  const [detailTenantId, setDetailTenantId] = useState<TenantId | null>(null);
  const [freezeAction, setFreezeAction] = useState<{
    mode: 'freeze' | 'unfreeze';
    tenant: { id: TenantId; name: string; status: TenantStatus };
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [kickTarget, setKickTarget] = useState<AdminTenantSummaryDto | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const tenants = useQuery({
    queryKey: ['admin-tenants', keyword, statusFilter, isFrozenFilter, industryFilter],
    queryFn: () =>
      adminTenantsApi.list({
        page: 1,
        pageSize: 20,
        keyword: keyword.trim() || undefined,
        status: statusFilter || undefined,
        isFrozen: isFrozenFilter,
        industry: industryFilter || undefined,
      }),
  });

  const detailQuery = useQuery({
    queryKey: ['admin-tenant-detail', detailTenantId],
    queryFn: () => adminTenantsApi.getDetail(detailTenantId!),
    enabled: detailTenantId !== null,
  });

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-tenants'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-tenant-detail'] }),
    ]);
  };

  const kickMutation = useMutation({
    mutationFn: (tenantId: TenantId) => adminAuthApi.kickTenant(tenantId, '管理端租户列表强踢'),
    onSuccess: (res) => {
      toast.success(`已强制下线该租户（共吊销 ${res.revokedSessions} 个活跃会话）`);
      setKickTarget(null);
    },
    onError: (err) => {
      toast.error(err instanceof ApiHttpError ? err.message : '强制下线失败，请稍后重试');
    },
  });

  const freezeMutation = useMutation({
    mutationFn: async () => {
      if (!freezeAction) throw new Error('missing target');
      const trimmed = actionReason.trim();
      if (freezeAction.mode === 'freeze') {
        return adminTenantsApi.freeze(freezeAction.tenant.id, trimmed);
      }
      return adminTenantsApi.unfreeze(freezeAction.tenant.id, trimmed);
    },
    onSuccess: async (res) => {
      if (freezeAction?.mode === 'freeze') {
        const revoked = 'revokedSessions' in res ? res.revokedSessions : 0;
        toast.success(`已风控冻结该租户（共强制下线 ${revoked} 个在线会话）`);
      } else {
        toast.success('已解冻该租户，原业务状态无损恢复');
      }
      setFreezeAction(null);
      setActionReason('');
      setReasonError(undefined);
      await invalidateAll();
    },
    onError: (err) => {
      toast.error(err instanceof ApiHttpError ? err.message : '操作失败，请稍后重试');
    },
  });

  const handleConfirmFreezeToggle = () => {
    const trimmed = actionReason.trim();
    if (trimmed.length < 2 || trimmed.length > 200) {
      setReasonError('操作原因需为 2~200 字');
      return;
    }
    setReasonError(undefined);
    freezeMutation.mutate();
  };

  const hasFilters = Boolean(keyword || statusFilter || isFrozenFilter !== 'all' || industryFilter);

  return (
    <PageContainer
      title="商家/租户管理"
      description="按多条件筛选商家租户、查看组织与双账本详情，并执行风控冻结/解冻治理"
    >
      {/* 顶部筛选栏（≤4 项） */}
      <LarkCard className="mb-4 flex flex-wrap items-center gap-3 py-3.5">
        <div className="w-60">
          <TextInput
            aria-label="搜索商家名称或主理人手机号"
            placeholder="搜索商家名称 / 主理人手机号"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按业务状态筛选"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">全部业务状态</option>
            {(Object.keys(TENANT_STATUS_LABELS) as TenantStatus[]).map((st) => (
              <option key={st} value={st}>
                {TENANT_STATUS_LABELS[st]}
              </option>
            ))}
          </SelectInput>
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按风控状态筛选"
            value={isFrozenFilter}
            onChange={(e) => setIsFrozenFilter(e.target.value as 'all' | 'true' | 'false')}
          >
            <option value="all">全部风控态</option>
            <option value="false">风控正常</option>
            <option value="true">已风控冻结</option>
          </SelectInput>
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按行业筛选"
            value={industryFilter}
            onChange={(e) => setIndustryFilter(e.target.value)}
          >
            <option value="">全部行业</option>
            {TENANT_INDUSTRIES.map((ind) => (
              <option key={ind} value={ind}>
                {TENANT_INDUSTRY_LABELS[ind]}
              </option>
            ))}
          </SelectInput>
        </div>
        {hasFilters ? (
          <button
            type="button"
            className="text-label font-medium text-brand hover:underline"
            onClick={() => {
              setKeyword('');
              setStatusFilter('');
              setIsFrozenFilter('all');
              setIndustryFilter('');
            }}
          >
            重置
          </button>
        ) : null}
      </LarkCard>

      {tenants.isPending ? (
        <PageSkeleton variant="table" label="正在加载商家租户列表" />
      ) : tenants.isError ? (
        <AdminApiErrorPage
          error={tenants.error}
          isFetching={tenants.isFetching}
          onRetry={() => void tenants.refetch()}
        />
      ) : tenants.data.items.length === 0 ? (
        <EmptyState
          title="暂无匹配的商家租户"
          description={hasFilters ? '请调整筛选条件后重试。' : '新注册的商家将自动出现在此处。'}
        />
      ) : (
        <LarkCard className="overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
            <h2 className="text-body font-semibold text-content">商家租户与风控治理</h2>
            <span className="text-label text-content-muted">
              共 {tenants.data.pagination.total} 家租户
            </span>
          </div>
          <LightTable label="商家租户">
            <thead className="bg-surface-subtle text-content-muted">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">商家名称</th>
                <th scope="col" className="px-5 py-3 font-medium">行业</th>
                <th scope="col" className="px-5 py-3 font-medium">套餐</th>
                <th scope="col" className="px-5 py-3 font-medium">业务状态</th>
                <th scope="col" className="px-5 py-3 font-medium">风控状态</th>
                <th scope="col" className="px-5 py-3 font-medium">门店 / 成员</th>
                <th scope="col" className="px-5 py-3 font-medium">双账本余额</th>
                <th scope="col" className="px-5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {tenants.data.items.map((row) => (
                <tr key={row.id} className="h-12 hover:bg-surface-subtle/50">
                  <td className="px-5">
                    <button
                      type="button"
                      className="text-left font-medium text-content hover:text-brand hover:underline"
                      onClick={() => setDetailTenantId(row.id)}
                    >
                      {row.name}
                    </button>
                    {row.ownerMobile ? (
                      <div className="font-mono text-label text-content-muted">{row.ownerMobile}</div>
                    ) : null}
                  </td>
                  <td className="px-5 text-content-muted">{row.industry}</td>
                  <td className="px-5 font-mono text-content">{row.planCode}</td>
                  <td className="px-5">
                    <StatusBadge
                      tone={row.status === 'ACTIVE' ? 'green' : row.status === 'UNVERIFIED' ? 'orange' : 'blue'}
                    >
                      {TENANT_STATUS_LABELS[row.status] ?? row.status}
                    </StatusBadge>
                  </td>
                  <td className="px-5">
                    {row.isFrozen ? (
                      <StatusBadge tone="red">已冻结</StatusBadge>
                    ) : (
                      <StatusBadge tone="green">正常</StatusBadge>
                    )}
                  </td>
                  <td className="px-5 font-mono text-content">
                    {row.storeCount ?? 0} 店 / {row.memberCount ?? 0} 人
                  </td>
                  <td className="px-5 font-mono text-content">
                    <div>{row.creditBalance.toLocaleString()} 点</div>
                    <div className="text-label text-content-muted">
                      ¥{(row.telecomBalanceMicros / 1_000_000).toFixed(2)}
                    </div>
                  </td>
                  <td className="px-5 text-right">
                    <div className="inline-flex items-center justify-end gap-2">
                      <FeishuButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setDetailTenantId(row.id)}
                      >
                        详情
                      </FeishuButton>
                      {row.status !== 'ARCHIVED' ? (
                        <FeishuButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setActionReason('');
                            setReasonError(undefined);
                            setFreezeAction({
                              mode: row.isFrozen ? 'unfreeze' : 'freeze',
                              tenant: { id: row.id, name: row.name, status: row.status },
                            });
                          }}
                        >
                          {row.isFrozen ? '解冻' : '冻结'}
                        </FeishuButton>
                      ) : null}
                      <Popover
                        open={openMenuId === row.id}
                        onOpenChange={(open) => setOpenMenuId(open ? row.id : null)}
                        align="end"
                        contentClassName="w-32 p-1"
                        trigger={
                          <button
                            type="button"
                            aria-label={`更多操作：${row.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-outline bg-surface text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
                          >
                            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        }
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuId(null);
                            setKickTarget(row);
                          }}
                          className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-label font-medium text-danger transition-colors hover:bg-danger-subtle"
                        >
                          强制下线
                        </button>
                      </Popover>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </LightTable>
        </LarkCard>
      )}

      {/* 租户详情右侧抽屉（browse 模式无黑蒙层） */}
      <Drawer
        mode="browse"
        open={detailTenantId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailTenantId(null);
        }}
        title={detailQuery.data?.tenant.name ?? '租户详情'}
        description={detailQuery.data ? `租户 ID：${detailQuery.data.tenant.id}` : '加载租户治理信息…'}
        footer={
          detailQuery.data && detailQuery.data.tenant.status !== 'ARCHIVED' ? (
            <div className="flex items-center justify-end gap-2">
              <FeishuButton
                type="button"
                variant={detailQuery.data.tenant.isFrozen ? 'primary' : 'danger'}
                onClick={() => {
                  const t = detailQuery.data!.tenant;
                  setActionReason('');
                  setReasonError(undefined);
                  setFreezeAction({
                    mode: t.isFrozen ? 'unfreeze' : 'freeze',
                    tenant: { id: t.id, name: t.name, status: t.status },
                  });
                }}
              >
                {detailQuery.data.tenant.isFrozen ? '解冻租户' : '冻结租户'}
              </FeishuButton>
            </div>
          ) : undefined
        }
      >
        {detailQuery.isPending ? (
          <PageSkeleton variant="table" label="正在加载租户详情" />
        ) : detailQuery.isError || !detailQuery.data ? (
          <InlineCallout tone="error">加载租户详情失败，请关闭后重试</InlineCallout>
        ) : (
          <div className="space-y-5">
            {/* 区块 1：基础信息与风控记录 */}
            <div className="space-y-2.5 rounded-xl border border-outline p-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone={detailQuery.data.tenant.status === 'ACTIVE' ? 'green' : 'blue'}
                >
                  业务状态：{TENANT_STATUS_LABELS[detailQuery.data.tenant.status]}
                </StatusBadge>
                {detailQuery.data.tenant.isFrozen ? (
                  <StatusBadge tone="red">风控已冻结</StatusBadge>
                ) : (
                  <StatusBadge tone="green">风控正常</StatusBadge>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-label text-content-muted">
                <div>行业：<span className="text-content">{detailQuery.data.tenant.industry}</span></div>
                <div>创建时间：<span className="font-mono text-content">{formatDateTime(detailQuery.data.tenant.createdAt)}</span></div>
              </div>
              {detailQuery.data.tenant.isFrozen ? (
                <InlineCallout tone="error">
                  冻结时间：{formatDateTime(detailQuery.data.tenant.frozenAt)}；原因：
                  {detailQuery.data.tenant.frozenReason ?? '—'}
                </InlineCallout>
              ) : null}
            </div>

            {/* 区块 2：套餐配额与双账本 */}
            <div className="space-y-2 rounded-xl border border-outline p-4">
              <h3 className="text-body font-semibold text-content">套餐配额与双账本</h3>
              <div className="grid grid-cols-2 gap-3 text-label">
                <div className="rounded-lg bg-surface-subtle p-3">
                  <div className="text-content-muted">当前套餐</div>
                  <div className="font-medium text-content">
                    {detailQuery.data.quota.planName} ({detailQuery.data.quota.planCode})
                  </div>
                </div>
                <div className="rounded-lg bg-surface-subtle p-3">
                  <div className="text-content-muted">门店 / 子账号用量</div>
                  <div className="font-mono text-content">
                    {detailQuery.data.usage.activeStoreCount} / {detailQuery.data.quota.maxStores} 店 ·{' '}
                    {detailQuery.data.usage.activeSubAccountCount} / {detailQuery.data.quota.maxSubAccounts} 人
                  </div>
                </div>
                <div className="rounded-lg bg-surface-subtle p-3">
                  <div className="text-content-muted">算力积分余额</div>
                  <div className="font-mono text-content">
                    {detailQuery.data.balances.creditPoints.toLocaleString()} 点
                  </div>
                </div>
                <div className="rounded-lg bg-surface-subtle p-3">
                  <div className="text-content-muted">独立通讯余额</div>
                  <div className="font-mono text-content">
                    ¥{(detailQuery.data.balances.telecomMicros / 1_000_000).toFixed(2)}
                  </div>
                </div>
              </div>
            </div>

            {/* 区块 3：门店只读列表 */}
            <div className="space-y-2">
              <h3 className="text-body font-semibold text-content">
                下属门店（{detailQuery.data.stores.length}）
              </h3>
              <div className="divide-y divide-hairline rounded-xl border border-outline">
                {detailQuery.data.stores.map((st) => (
                  <div key={st.id} className="flex items-center justify-between px-3.5 py-2.5 text-label">
                    <div>
                      <div className="font-medium text-content">{st.name}</div>
                      <div className="text-content-muted">{st.city || '未填写城市'}</div>
                    </div>
                    <StatusBadge tone={st.status === 'ACTIVE' ? 'green' : 'orange'}>
                      {st.status === 'ACTIVE' ? '营业中' : '已冻结'}
                    </StatusBadge>
                  </div>
                ))}
              </div>
            </div>

            {/* 区块 4：成员只读列表 */}
            <div className="space-y-2">
              <h3 className="text-body font-semibold text-content">
                团队成员（{detailQuery.data.members.length}）
              </h3>
              <div className="divide-y divide-hairline rounded-xl border border-outline">
                {detailQuery.data.members.map((m) => (
                  <div key={m.id} className="flex items-center justify-between px-3.5 py-2.5 text-label">
                    <div>
                      <div className="font-medium text-content">
                        {m.displayName} · <span className="font-mono text-content-muted">{m.mobile}</span>
                      </div>
                      <div className="text-content-muted">
                        {m.roleLabel} · {m.storeName ?? '—'}
                      </div>
                    </div>
                    <StatusBadge tone={m.status === 'ACTIVE' ? 'green' : 'gray'}>
                      {m.status === 'ACTIVE' ? '正常' : '已停用'}
                    </StatusBadge>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>

      {/* 冻结 / 解冻高危确认弹窗 */}
      <Modal
        open={freezeAction !== null}
        onOpenChange={(open) => {
          if (!open && !freezeMutation.isPending) {
            setFreezeAction(null);
            setReasonError(undefined);
          }
        }}
        title={freezeAction?.mode === 'freeze' ? '确认冻结该租户？' : '确认解冻该租户？'}
        description={
          freezeAction
            ? freezeAction.mode === 'freeze'
              ? `冻结后，租户「${truncateTenantName(freezeAction.tenant.name)}」全员将被立即强制下线，重登录后仅可只读查看，无法执行任何变更操作（保留原业务状态「${TENANT_STATUS_LABELS[freezeAction.tenant.status]}」不变）。`
              : `解冻后，租户「${truncateTenantName(freezeAction.tenant.name)}」将恢复为原业务状态「${TENANT_STATUS_LABELS[freezeAction.tenant.status]}」并解除只读限制。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={freezeMutation.isPending}
              onClick={() => setFreezeAction(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant={freezeAction?.mode === 'freeze' ? 'danger' : 'primary'}
              loading={freezeMutation.isPending}
              onClick={handleConfirmFreezeToggle}
            >
              {freezeAction?.mode === 'freeze' ? '确认冻结' : '确认解冻'}
            </FeishuButton>
          </div>
        }
      >
        <FormField
          label={freezeAction?.mode === 'freeze' ? '冻结原因（必填，2~200 字）' : '解冻原因（必填，2~200 字）'}
          error={reasonError}
        >
          {(control) => (
            <textarea
              {...control}
              rows={3}
              maxLength={200}
              disabled={freezeMutation.isPending}
              placeholder={
                freezeAction?.mode === 'freeze'
                  ? '请填写风控冻结依据（将写入审计日志并展示给商家）'
                  : '请填写解除限制核查结论（将写入审计日志）'
              }
              value={actionReason}
              onChange={(e) => {
                setActionReason(e.target.value);
                if (reasonError) setReasonError(undefined);
              }}
              className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body text-content focus:border-brand focus:outline-none"
            />
          )}
        </FormField>
      </Modal>

      {/* 强制下线二次确认弹窗 */}
      <Modal
        open={kickTarget !== null}
        onOpenChange={(open) => {
          if (!open && !kickMutation.isPending) {
            setKickTarget(null);
          }
        }}
        title="确认强制下线该租户？"
        description={
          kickTarget
            ? `执行后，租户「${truncateTenantName(kickTarget.name)}」下所有账号的活跃会话将立即失效，成员需重新登录。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={kickMutation.isPending}
              onClick={() => setKickTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="danger"
              loading={kickMutation.isPending}
              onClick={() => {
                if (kickTarget) kickMutation.mutate(kickTarget.id);
              }}
            >
              确认强制下线
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">
          该操作会立即清除 Redis 中的全部活跃会话并写入平台审计日志。
        </p>
      </Modal>
    </PageContainer>
  );
}
