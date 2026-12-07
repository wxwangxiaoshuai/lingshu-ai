import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import type { TenantId, TenantStatus } from '@lingshu/shared';
import { TENANT_INDUSTRIES, TENANT_INDUSTRY_LABELS } from '@lingshu/shared/enums';
import {
  Drawer, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, Button, FormField, InlineCallout, Card, LightTable, Modal, PageContainer, PageSkeleton, Pagination, SelectInput, StatusBadge, Tabs, Textarea, TextInput, toast, Text, Surface,
} from '@lingshu/ui';
import { hasPermission } from '@lingshu/shared/permissions';
import { useAdminSession } from '../session/admin-session';
import { AdminTenantCreditPanel } from './credits/AdminTenantCreditPanel';
import { AdminTenantSubscriptionPanel } from './tenants/AdminTenantSubscriptionPanel';
import {
  adminAuthApi,
  adminTenantsApi,
  ApiHttpError,
  type AdminTenantSummaryDto,
} from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';
import { TENANT_STATUS_LABELS, formatDateTime } from './tenant-labels';

function truncateTenantName(name: string): string {
  return name.length > 30 ? `${name.slice(0, 30)}…` : name;
}

export function TenantsPage() {
  const queryClient = useQueryClient();
  const { user } = useAdminSession();
  const canAdjustCredits = Boolean(user && hasPermission(user.role, 'admin.billing.adjust'));

  // 4 项筛选栏 + 分页状态（默认 10 条/页）
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [isFrozenFilter, setIsFrozenFilter] = useState<'all' | 'true' | 'false'>('all');
  const [industryFilter, setIndustryFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // 详情抽屉与操作弹窗
  const [detailTenantId, setDetailTenantId] = useState<TenantId | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'credits' | 'subscription'>('overview');
  const [freezeAction, setFreezeAction] = useState<{
    mode: 'freeze' | 'unfreeze';
    tenant: { id: TenantId; name: string; status: TenantStatus };
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [kickTarget, setKickTarget] = useState<AdminTenantSummaryDto | null>(null);

  const tenants = useQuery({
    queryKey: ['admin-tenants', keyword, statusFilter, isFrozenFilter, industryFilter, page, pageSize],
    queryFn: () =>
      adminTenantsApi.list({
        page,
        pageSize,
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
      description="按多条件筛选商家租户、查看组织与双账本详情，并执行风控治理与算力积分管理"
    >
      {/* 顶部筛选栏（≤4 项） */}
      <Card className="mb-4 flex flex-wrap items-center gap-3 py-3.5">
        <div className="w-60">
          <TextInput
            aria-label="搜索商家名称或主理人手机号"
            placeholder="搜索商家名称 / 主理人手机号"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按业务状态筛选"
            value={statusFilter}
            onValueChange={(v) => {
              setStatusFilter(v);
              setPage(1);
            }}
            options={[
              { value: '', label: '全部业务状态' },
              ...(Object.keys(TENANT_STATUS_LABELS) as TenantStatus[]).map((st) => ({
                value: st,
                label: TENANT_STATUS_LABELS[st],
              })),
            ]}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按风控状态筛选"
            value={isFrozenFilter}
            onValueChange={(v) => {
              setIsFrozenFilter(v as 'all' | 'true' | 'false');
              setPage(1);
            }}
            options={[
              { value: 'all', label: '全部风控态' },
              { value: 'false', label: '风控正常' },
              { value: 'true', label: '已风控冻结' },
            ]}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按行业筛选"
            value={industryFilter}
            onValueChange={(v) => {
              setIndustryFilter(v);
              setPage(1);
            }}
            options={[
              { value: '', label: '全部行业' },
              ...TENANT_INDUSTRIES.map((ind) => ({
                value: ind,
                label: TENANT_INDUSTRY_LABELS[ind],
              })),
            ]}
          />
        </div>
        {hasFilters ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            onClick={() => {
              setKeyword('');
              setStatusFilter('');
              setIsFrozenFilter('all');
              setIndustryFilter('');
              setPage(1);
            }}
          >
            重置
          </Button>
        ) : null}
      </Card>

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
        <Card className="overflow-hidden p-0">
          <Surface border="bottom-hairline" className="flex items-center justify-between px-5 py-4">
            <Text as="h2" size="body" weight="semibold" tone="default">商家租户与风控治理</Text>
            <Text size="label" tone="muted">
              共 {tenants.data.pagination.total} 家租户
            </Text>
          </Surface>
          <LightTable label="商家租户">
            <thead>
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
            <tbody>
              {tenants.data.items.map((row) => (
                <tr key={row.id} className="h-12">
                  <td className="px-5">
                    <Button
                      type="button"
                      variant="link"
                      className="text-left font-medium"
                      onClick={() => setDetailTenantId(row.id)}
                    >
                      {row.name}
                    </Button>
                    {row.ownerMobile ? (
                      <Text as="div" mono size="label" tone="muted">{row.ownerMobile}</Text>
                    ) : null}
                  </td>
                  <td className="px-5">{row.industry}</td>
                  <td className="px-5 font-mono">{row.planCode}</td>
                  <td className="px-5">
                    <StatusBadge
                      tone={row.status === 'ACTIVE' ? 'green' : row.status === 'INACTIVE' ? 'orange' : 'blue'}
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
                  <td className="px-5 font-mono">
                    {row.storeCount ?? 0} 店 / {row.memberCount ?? 0} 人
                  </td>
                  <td className="px-5 font-mono">
                    <div>{row.creditBalance.toLocaleString()} 点</div>
                    <Text as="div" size="label" tone="muted">
                      ¥{(row.telecomBalanceMicros / 1_000_000).toFixed(2)}
                    </Text>
                  </td>
                  <td className="px-5 text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => {
                          setDetailTab('overview');
                          setDetailTenantId(row.id);
                        }}
                      >
                        详情
                      </Button>
                      {row.status !== 'ARCHIVED' ? (
                        <Button
                          type="button"
                          variant={row.isFrozen ? 'text' : 'danger-outline'}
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
                        </Button>
                      ) : null}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="text"
                            size="icon"
                            aria-label={`更多操作：${row.name}`}
                          >
                            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-32">
                          <DropdownMenuItem
                            onSelect={() => {
                              setDetailTab('credits');
                              setDetailTenantId(row.id);
                            }}
                          >
                            积分管理
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            tone="danger"
                            onSelect={() => setKickTarget(row)}
                          >
                            强制下线
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </LightTable>
          {tenants.data.pagination.total > 0 ? (
            <div className="px-5 py-3">
              <Pagination
                aria-label="商家租户分页"
                page={page}
                pageSize={pageSize}
                total={tenants.data.pagination.total}
                onPageChange={setPage}
                onPageSizeChange={(next) => {
                  setPageSize(next);
                  setPage(1);
                }}
              />
            </div>
          ) : null}
        </Card>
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
              <Button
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
              </Button>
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
            <Tabs
              ariaLabel="租户详情视图切换"
              value={detailTab}
              onChange={(v) => setDetailTab(v as 'overview' | 'credits' | 'subscription')}
              items={[
                { value: 'overview', label: '基本信息' },
                { value: 'credits', label: '算力积分' },
                { value: 'subscription', label: '订阅与权益' },
              ]}
            />

            {detailTab === 'credits' ? (
              <AdminTenantCreditPanel
                tenantId={detailQuery.data.tenant.id}
                tenantName={detailQuery.data.tenant.name}
                canAdjust={canAdjustCredits}
                onMutated={() => void invalidateAll()}
              />
            ) : detailTab === 'subscription' ? (
              <AdminTenantSubscriptionPanel
                tenantId={detailQuery.data.tenant.id}
                tenantName={detailQuery.data.tenant.name}
                canAdjust={canAdjustCredits}
                onMutated={() => void invalidateAll()}
              />
            ) : (
              <>
            {/* 区块 1：基础信息与风控记录 */}
            <Surface radius="lg" border="outline" className="space-y-2.5 p-4">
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
              <Text as="div" size="label" tone="muted" className="grid grid-cols-2 gap-2">
                <div>行业：<Text tone="default">{detailQuery.data.tenant.industry}</Text></div>
                <div>创建时间：<Text mono tone="default">{formatDateTime(detailQuery.data.tenant.createdAt)}</Text></div>
              </Text>
              {detailQuery.data.tenant.isFrozen ? (
                <InlineCallout tone="error">
                  冻结时间：{formatDateTime(detailQuery.data.tenant.frozenAt)}；原因：
                  {detailQuery.data.tenant.frozenReason ?? '—'}
                </InlineCallout>
              ) : null}
            </Surface>

            {/* 区块 2：套餐配额与双账本 */}
            <Surface radius="lg" border="outline" className="space-y-2 p-4">
              <Text as="h3" size="body" weight="semibold" tone="default">套餐配额与双账本</Text>
              <Text as="div" size="label" className="grid grid-cols-2 gap-3">
                <Surface radius="lg" tone="subtle" className="p-3">
                  <Text as="div" tone="muted">当前套餐</Text>
                  <Text as="div" weight="medium" tone="default">
                    {detailQuery.data.quota.planName} ({detailQuery.data.quota.planCode})
                  </Text>
                </Surface>
                <Surface radius="lg" tone="subtle" className="p-3">
                  <Text as="div" tone="muted">门店 / 子账号用量</Text>
                  <Text as="div" mono tone="default">
                    {detailQuery.data.usage.activeStoreCount} / {detailQuery.data.quota.maxStores} 店 ·{' '}
                    {detailQuery.data.usage.activeSubAccountCount} / {detailQuery.data.quota.maxSubAccounts} 人
                  </Text>
                </Surface>
                <Surface radius="lg" tone="subtle" className="p-3">
                  <Text as="div" tone="muted">算力积分余额</Text>
                  <Text as="div" mono tone="default">
                    {detailQuery.data.balances.creditPoints.toLocaleString()} 点
                  </Text>
                </Surface>
                <Surface radius="lg" tone="subtle" className="p-3">
                  <Text as="div" tone="muted">独立通讯余额</Text>
                  <Text as="div" mono tone="default">
                    ¥{(detailQuery.data.balances.telecomMicros / 1_000_000).toFixed(2)}
                  </Text>
                </Surface>
              </Text>
            </Surface>

            {/* 区块 3：门店只读列表 */}
            <div className="space-y-2">
              <Text as="h3" size="body" weight="semibold" tone="default">
                下属门店（{detailQuery.data.stores.length}）
              </Text>
              <Surface divided radius="lg" border="outline">
                {detailQuery.data.stores.map((st) => (
                  <Text as="div" size="label" key={st.id} className="flex items-center justify-between px-3.5 py-2.5">
                    <div>
                      <Text as="div" weight="medium" tone="default">{st.name}</Text>
                      <Text as="div" tone="muted">{st.city || '未填写城市'}</Text>
                    </div>
                    <StatusBadge tone={st.status === 'ACTIVE' ? 'green' : 'orange'}>
                      {st.status === 'ACTIVE' ? '营业中' : '已冻结'}
                    </StatusBadge>
                  </Text>
                ))}
              </Surface>
            </div>

            {/* 区块 4：成员只读列表 */}
            <div className="space-y-2">
              <Text as="h3" size="body" weight="semibold" tone="default">
                团队成员（{detailQuery.data.members.length}）
              </Text>
              <Surface divided radius="lg" border="outline">
                {detailQuery.data.members.map((m) => (
                  <Text as="div" size="label" key={m.id} className="flex items-center justify-between px-3.5 py-2.5">
                    <div>
                      <Text as="div" weight="medium" tone="default">
                        {m.displayName} · <Text mono tone="muted">{m.mobile}</Text>
                      </Text>
                      <Text as="div" tone="muted">
                        {m.roleLabel} · {m.storeName ?? '—'}
                      </Text>
                    </div>
                    <StatusBadge tone={m.status === 'ACTIVE' ? 'green' : 'gray'}>
                      {m.status === 'ACTIVE' ? '正常' : '已停用'}
                    </StatusBadge>
                  </Text>
                ))}
              </Surface>
            </div>
              </>
            )}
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
            <Button
              type="button"
              variant="secondary"
              disabled={freezeMutation.isPending}
              onClick={() => setFreezeAction(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant={freezeAction?.mode === 'freeze' ? 'danger' : 'primary'}
              loading={freezeMutation.isPending}
              onClick={handleConfirmFreezeToggle}
            >
              {freezeAction?.mode === 'freeze' ? '确认冻结' : '确认解冻'}
            </Button>
          </div>
        }
      >
        <FormField
          label={freezeAction?.mode === 'freeze' ? '冻结原因（必填，2~200 字）' : '解冻原因（必填，2~200 字）'}
          error={reasonError}
        >
          {(control) => (
            <Textarea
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
            <Button
              type="button"
              variant="secondary"
              disabled={kickMutation.isPending}
              onClick={() => setKickTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={kickMutation.isPending}
              onClick={() => {
                if (kickTarget) kickMutation.mutate(kickTarget.id);
              }}
            >
              确认强制下线
            </Button>
          </div>
        }
      >
        <Text as="p" size="label" tone="muted">
          该操作会立即清除 Redis 中的全部活跃会话并写入平台审计日志。
        </Text>
      </Modal>
    </PageContainer>
  );
}
