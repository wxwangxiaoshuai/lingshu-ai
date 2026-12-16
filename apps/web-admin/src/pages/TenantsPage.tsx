import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TenantId, TenantStatus } from '@lingshu/shared';
import { TENANT_INDUSTRIES, TENANT_INDUSTRY_LABELS } from '@lingshu/shared/enums';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Button,
  FormField,
  InlineCallout,
  Modal,
  OpsEntityCell,
  OpsKvRow,
  OpsStateDot,
  PageContainer,
  PageSkeleton,
  Pagination,
  SelectInput,
  ScrollArea,
  Tabs,
  Textarea,
  TextInput,
  toast,
  Text,
  type DataTableColumn,
} from '@lingshu/ui';
import { hasPermission } from '@lingshu/shared/permissions';
import { useAdminSession } from '../session/admin-session';
import { AdminTenantCreditPanel } from './credits/AdminTenantCreditPanel';
import { CalibrateBalanceModal } from './credits/AdminCreditActionModals';
import { AdminTenantSubscriptionPanel } from './tenants/AdminTenantSubscriptionPanel';
import {
  adminAuthApi,
  adminTenantsApi,
  ApiHttpError,
  type AdminTenantSummaryDto,
} from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';
import { TENANT_STATUS_LABELS, formatDateTime, tenantStatusTone } from './tenant-labels';

function truncateTenantName(name: string): string {
  return name.length > 30 ? `${name.slice(0, 30)}…` : name;
}

export function TenantsPage() {
  const queryClient = useQueryClient();
  const { user } = useAdminSession();
  const canAdjustCredits = Boolean(user && hasPermission(user.role, 'admin.billing.adjust'));

  // 筛选：草稿 / 已提交分离，对齐原型「查询」才发请求
  const [draftKeyword, setDraftKeyword] = useState('');
  const [draftStatus, setDraftStatus] = useState('');
  const [draftFrozen, setDraftFrozen] = useState<'all' | 'true' | 'false'>('all');
  const [draftIndustry, setDraftIndustry] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [isFrozenFilter, setIsFrozenFilter] = useState<'all' | 'true' | 'false'>('all');
  const [industryFilter, setIndustryFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // 详情弹窗与操作弹窗
  const [detailTenantId, setDetailTenantId] = useState<TenantId | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'credits' | 'subscription'>('overview');
  const [freezeAction, setFreezeAction] = useState<{
    mode: 'freeze' | 'unfreeze';
    tenant: { id: TenantId; name: string; status: TenantStatus };
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [kickTarget, setKickTarget] = useState<AdminTenantSummaryDto | null>(null);
  /** 列表级「手动账务校准」：先选租户，再打开校准弹窗 */
  const [calibratePickerOpen, setCalibratePickerOpen] = useState(false);
  const [calibrateTenantId, setCalibrateTenantId] = useState<string>('');
  const [calibrateTarget, setCalibrateTarget] = useState<{ id: TenantId; name: string } | null>(null);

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

  const calibrateOptions = (tenants.data?.items ?? []).map((t) => ({
    value: t.id,
    label: `${t.name}（${t.id}）`,
  }));

  const applyFilters = (event?: FormEvent) => {
    event?.preventDefault();
    setKeyword(draftKeyword.trim());
    setStatusFilter(draftStatus);
    setIsFrozenFilter(draftFrozen);
    setIndustryFilter(draftIndustry);
    setPage(1);
  };

  const resetFilters = () => {
    setDraftKeyword('');
    setDraftStatus('');
    setDraftFrozen('all');
    setDraftIndustry('');
    setKeyword('');
    setStatusFilter('');
    setIsFrozenFilter('all');
    setIndustryFilter('');
    setPage(1);
  };

  const columns: readonly DataTableColumn<AdminTenantSummaryDto>[] = [
    {
      key: 'name',
      header: '商家名称',
      sticky: 'left',
      cell: (row) => (
        <OpsEntityCell
          markName={row.name}
          name={
            <Button
              type="button"
              variant="link"
              className="text-left font-semibold"
              onClick={() => {
                setDetailTab('overview');
                setDetailTenantId(row.id);
              }}
            >
              {row.name}
            </Button>
          }
          sub={row.id}
        />
      ),
    },
    { key: 'industry', header: '行业', cell: (row) => row.industry },
    { key: 'plan', header: '套餐', cell: (row) => row.planName ?? row.planCode },
    {
      key: 'status',
      header: '业务状态',
      cell: (row) => (
        <OpsStateDot tone={tenantStatusTone(row.status)}>
          {TENANT_STATUS_LABELS[row.status] ?? row.status}
        </OpsStateDot>
      ),
    },
    {
      key: 'frozen',
      header: '风控状态',
      cell: (row) => (
        <OpsStateDot tone={row.isFrozen ? 'bad' : 'ok'}>
          {row.isFrozen ? '已冻结' : '正常'}
        </OpsStateDot>
      ),
    },
    {
      key: 'scale',
      header: '门店 / 成员',
      cell: (row) => (
        <Text size="label" mono>
          {row.storeCount ?? 0} / {row.memberCount ?? 0}
        </Text>
      ),
    },
    {
      key: 'balance',
      header: '双账本余额',
      cell: (row) => (
        <Text size="label" mono>
          {row.creditBalance.toLocaleString()} · ¥{microsToYuanString(row.telecomBalanceMicros)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (row) => (
        <div className="admin-ops-acts">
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="text" size="sm" aria-label={`更多操作：${row.name}`}>
                更多
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              <DropdownMenuItem
                onSelect={() => {
                  setDetailTab('credits');
                  setDetailTenantId(row.id);
                }}
              >
                积分管理
              </DropdownMenuItem>
              {row.status !== 'ARCHIVED' ? (
                <DropdownMenuItem
                  onSelect={() => {
                    setActionReason('');
                    setReasonError(undefined);
                    setFreezeAction({
                      mode: row.isFrozen ? 'unfreeze' : 'freeze',
                      tenant: { id: row.id, name: row.name, status: row.status },
                    });
                  }}
                >
                  {row.isFrozen ? '解冻租户' : '风控冻结'}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem tone="danger" onSelect={() => setKickTarget(row)}>
                强制下线
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    },
  ];

  const listTotal = tenants.data?.pagination.total ?? 0;

  return (
    <PageContainer
      title="租户管理"
      description="按商家查找订阅、积分与风控记录。"
      width="workspace"
    >
      <div className="admin-ops">
        <section className="admin-ops-panel">
          <div className="admin-ops-panel-head">
            <h2>
              全部租户 <small>· {tenants.isPending ? '…' : listTotal}</small>
            </h2>
            {canAdjustCredits ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setCalibrateTenantId('');
                  setCalibratePickerOpen(true);
                }}
              >
                手动账务校准
              </Button>
            ) : null}
          </div>

          <form className="admin-ops-query" onSubmit={applyFilters} onReset={resetFilters}>
            <div className="admin-ops-search">
              <TextInput
                aria-label="商家名称或主理人手机号"
                placeholder="商家名称或主理人手机号"
                value={draftKeyword}
                onChange={(e) => setDraftKeyword(e.target.value)}
              />
            </div>
            <div className="admin-ops-filter">
              <SelectInput
                aria-label="业务状态"
                value={draftStatus}
                onValueChange={setDraftStatus}
                options={[
                  { value: '', label: '全部业务状态' },
                  ...(Object.keys(TENANT_STATUS_LABELS) as TenantStatus[]).map((st) => ({
                    value: st,
                    label: TENANT_STATUS_LABELS[st],
                  })),
                ]}
              />
            </div>
            <div className="admin-ops-filter">
              <SelectInput
                aria-label="风控状态"
                value={draftFrozen}
                onValueChange={(v) => setDraftFrozen(v as 'all' | 'true' | 'false')}
                options={[
                  { value: 'all', label: '全部风控状态' },
                  { value: 'false', label: '正常' },
                  { value: 'true', label: '已冻结' },
                ]}
              />
            </div>
            <div className="admin-ops-filter">
              <SelectInput
                aria-label="行业"
                value={draftIndustry}
                onValueChange={setDraftIndustry}
                options={[
                  { value: '', label: '全部行业' },
                  ...TENANT_INDUSTRIES.map((ind) => ({
                    value: ind,
                    label: TENANT_INDUSTRY_LABELS[ind],
                  })),
                ]}
              />
            </div>
            <Button type="submit" variant="secondary">
              查询
            </Button>
            <Button type="reset" variant="text">
              重置
            </Button>
          </form>

          {tenants.isPending ? (
            <PageSkeleton variant="table" label="正在加载租户列表" />
          ) : tenants.isError ? (
            <AdminApiErrorPage
              error={tenants.error}
              isFetching={tenants.isFetching}
              onRetry={() => void tenants.refetch()}
            />
          ) : tenants.data.items.length === 0 ? (
            <EmptyState
              title="暂无匹配的租户"
              description={
                keyword || statusFilter || isFrozenFilter !== 'all' || industryFilter
                  ? '未找到匹配结果，请调整筛选条件。'
                  : '新注册的租户将自动出现在此处。'
              }
            />
          ) : (
            <DataTable
              label="全部租户"
              rows={tenants.data.items}
              getRowKey={(row) => row.id}
              columns={columns}
            />
          )}

          {listTotal > 0 ? (
            <div className="mt-3">
              <Pagination
                aria-label="租户分页"
                page={page}
                pageSize={pageSize}
                total={listTotal}
                onPageChange={setPage}
                onPageSizeChange={(next) => {
                  setPageSize(next);
                  setPage(1);
                }}
              />
            </div>
          ) : null}
        </section>
      </div>

      {/* 租户详情：对齐原型居中宽弹窗 dialog.ops.wide */}
      <Modal
        open={detailTenantId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailTenantId(null);
        }}
        size="lg"
        viewport="stable"
        scroll="pane"
        title="租户详情"
        description={
          detailQuery.data
            ? `${detailQuery.data.tenant.name} · ${detailQuery.data.tenant.id}`
            : '加载租户治理信息…'
        }
      >
        {detailQuery.isPending ? (
          <PageSkeleton variant="table" label="正在加载租户详情" />
        ) : detailQuery.isError || !detailQuery.data ? (
          <InlineCallout tone="error">加载租户详情失败，请关闭后重试</InlineCallout>
        ) : (
          <div className="admin-ops flex min-h-0 flex-1 flex-col gap-4">
            <div className="shrink-0">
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
            </div>
            <ScrollArea ariaLabel="租户详情当前视图" className="min-h-0 flex-1">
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
              <div>
                <OpsKvRow label="行业" value={detailQuery.data.tenant.industry} />
                <OpsKvRow
                  label="套餐"
                  value={`${detailQuery.data.quota.planName}（${detailQuery.data.quota.planCode}）`}
                />
                <OpsKvRow
                  label="业务状态"
                  value={
                    <OpsStateDot tone={tenantStatusTone(detailQuery.data.tenant.status)}>
                      {TENANT_STATUS_LABELS[detailQuery.data.tenant.status]}
                    </OpsStateDot>
                  }
                />
                <OpsKvRow
                  label="风控状态"
                  value={
                    <OpsStateDot tone={detailQuery.data.tenant.isFrozen ? 'bad' : 'ok'}>
                      {detailQuery.data.tenant.isFrozen ? '已冻结' : '正常'}
                    </OpsStateDot>
                  }
                />
                <OpsKvRow
                  label="门店 / 成员"
                  value={`${detailQuery.data.usage.activeStoreCount} / ${detailQuery.data.quota.maxStores} · ${detailQuery.data.usage.activeSubAccountCount} / ${detailQuery.data.quota.maxSubAccounts}`}
                  mono
                />
                <OpsKvRow
                  label="双账本余额"
                  value={`${detailQuery.data.balances.creditPoints.toLocaleString()} · ¥${microsToYuanString(detailQuery.data.balances.telecomMicros)}`}
                  mono
                />
                <OpsKvRow
                  label="创建时间"
                  value={formatDateTime(detailQuery.data.tenant.createdAt)}
                  mono
                />
                {detailQuery.data.tenant.isFrozen ? (
                  <InlineCallout tone="error">
                    冻结时间：{formatDateTime(detailQuery.data.tenant.frozenAt)}；原因：
                    {detailQuery.data.tenant.frozenReason ?? '—'}
                  </InlineCallout>
                ) : null}

                {detailQuery.data.stores.length > 0 ? (
                  <section className="admin-ops-block">
                    <h3>下属门店（{detailQuery.data.stores.length}）</h3>
                    {detailQuery.data.stores.map((st) => (
                      <OpsKvRow
                        key={st.id}
                        label={`${st.name} · ${st.city || '未填城市'}`}
                        value={st.status === 'ACTIVE' ? '营业中' : '已冻结'}
                      />
                    ))}
                  </section>
                ) : null}

                {detailQuery.data.members.length > 0 ? (
                  <section className="admin-ops-block">
                    <h3>团队成员（{detailQuery.data.members.length}）</h3>
                    {detailQuery.data.members.map((m) => (
                      <OpsKvRow
                        key={m.id}
                        label={`${m.displayName} · ${m.roleLabel}`}
                        value={m.status === 'ACTIVE' ? '正常' : '已停用'}
                      />
                    ))}
                  </section>
                ) : null}

                {detailQuery.data.tenant.status !== 'ARCHIVED' ? (
                  <div className="admin-ops-end-ops">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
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
                      {detailQuery.data.tenant.isFrozen ? '解冻' : '风控冻结'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        const row = tenants.data?.items.find((t) => t.id === detailQuery.data!.tenant.id);
                        if (row) setKickTarget(row);
                        else {
                          setKickTarget({
                            id: detailQuery.data!.tenant.id,
                            name: detailQuery.data!.tenant.name,
                            industry: detailQuery.data!.tenant.industry,
                            planCode: detailQuery.data!.quota.planCode,
                            planName: detailQuery.data!.quota.planName,
                            status: detailQuery.data!.tenant.status,
                            creditBalance: detailQuery.data!.balances.creditPoints,
                            telecomBalanceMicros: detailQuery.data!.balances.telecomMicros,
                          });
                        }
                      }}
                    >
                      强制下线
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
            </ScrollArea>
          </div>
        )}
      </Modal>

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

      {/* 列表级手动账务校准：对齐原型 callout + 目标租户选择 */}
      <Modal
        open={calibratePickerOpen}
        onOpenChange={(open) => {
          if (!open) setCalibratePickerOpen(false);
        }}
        title="手动账务校准"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCalibratePickerOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!calibrateTenantId}
              onClick={() => {
                const hit = (tenants.data?.items ?? []).find((t) => t.id === calibrateTenantId);
                if (!hit) return;
                setCalibratePickerOpen(false);
                setCalibrateTarget({ id: hit.id, name: hit.name });
              }}
            >
              执行账务校准
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <InlineCallout tone="info">
            当 Redis 热缓存余额与 PG 复式账本存在冷启动偏差时，可按租户执行安全只读对账并同步缓存版本。
          </InlineCallout>
          <FormField label="目标租户">
            {(control) => (
              <SelectInput
                id={control.id}
                aria-label="选择目标租户"
                value={calibrateTenantId}
                placeholder={calibrateOptions.length === 0 ? '请先加载租户列表' : '选择要校准的租户…'}
                options={calibrateOptions}
                onValueChange={setCalibrateTenantId}
                disabled={calibrateOptions.length === 0}
              />
            )}
          </FormField>
          <FormField label="校准说明">
            {(control) => (
              <TextInput
                {...control}
                name="calibrateNote"
                autoComplete="off"
                placeholder="例行账务一致性校验"
                defaultValue="例行账务一致性校验"
              />
            )}
          </FormField>
        </div>
      </Modal>

      {calibrateTarget ? (
        <CalibrateBalanceModal
          open
          tenantId={calibrateTarget.id}
          tenantName={calibrateTarget.name}
          onOpenChange={(open) => {
            if (!open) setCalibrateTarget(null);
          }}
          onSucceeded={() => void invalidateAll()}
        />
      ) : null}
    </PageContainer>
  );
}
