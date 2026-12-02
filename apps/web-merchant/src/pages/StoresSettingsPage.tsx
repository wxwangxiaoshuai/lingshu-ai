import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus } from 'lucide-react';
import {
  Drawer,
  EmptyState,
  FeishuButton,
  FormField,
  InlineCallout,
  LarkCard,
  LightTable,
  Modal,
  PageSkeleton,
  Popover,
  StatusBadge,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  MerchantApiError,
  merchantStoresApi,
  type StoreManageItemDto,
} from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

function truncateText(text: string, max = 30): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function StoresSettingsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tenant, refreshSession } = useMerchantSession();
  const isReadOnlyFrozen = Boolean(tenant?.isFrozen || tenant?.status === 'FROZEN_READONLY');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingStore, setEditingStore] = useState<StoreManageItemDto | null>(null);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();

  const [freezeTarget, setFreezeTarget] = useState<StoreManageItemDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StoreManageItemDto | null>(null);
  const [deleteBlockedMsg, setDeleteBlockedMsg] = useState<{ message: string; hasMembers: boolean } | null>(null);
  const [quotaModalMsg, setQuotaModalMsg] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const storesQuery = useQuery({
    queryKey: ['merchant-stores-manage'],
    queryFn: () => merchantStoresApi.list(),
  });

  const invalidateAll = async () => {
    await refreshSession();
    await queryClient.invalidateQueries({ queryKey: ['merchant-stores-manage'] });
  };

  const openCreateDrawer = () => {
    setEditingStore(null);
    setName('');
    setCity('');
    setAddress('');
    setNameError(undefined);
    setFormError(undefined);
    setDrawerOpen(true);
  };

  const openEditDrawer = (store: StoreManageItemDto) => {
    setEditingStore(store);
    setName(store.name);
    setCity(store.city);
    setAddress(store.address);
    setNameError(undefined);
    setFormError(undefined);
    setDrawerOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: name.trim(),
        city: city.trim(),
        address: address.trim(),
      };
      if (editingStore) {
        return merchantStoresApi.update(editingStore.id, payload);
      }
      return merchantStoresApi.create(payload);
    },
    onSuccess: async () => {
      toast.success(editingStore ? '门店信息已更新' : '门店创建成功');
      setDrawerOpen(false);
      await invalidateAll();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && err.code === 'QUOTA_EXCEEDED') {
        setDrawerOpen(false);
        setQuotaModalMsg(err.message);
        return;
      }
      setFormError(err instanceof MerchantApiError ? err.message : '保存失败，请稍后重试');
    },
  });

  const freezeMutation = useMutation({
    mutationFn: (store: StoreManageItemDto) => merchantStoresApi.freeze(store.id),
    onSuccess: async (res) => {
      toast.success(
        res.revokedSessions > 0
          ? `门店已冻结，已强制下线 ${res.revokedSessions} 个关联会话`
          : '门店已冻结',
      );
      setFreezeTarget(null);
      await invalidateAll();
    },
    onError: (err) => {
      toast.error(err instanceof MerchantApiError ? err.message : '冻结失败，请稍后重试');
      setFreezeTarget(null);
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (store: StoreManageItemDto) => merchantStoresApi.restore(store.id),
    onSuccess: async () => {
      toast.success('门店已恢复营业');
      await invalidateAll();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && err.code === 'QUOTA_EXCEEDED') {
        setQuotaModalMsg(err.message);
        return;
      }
      toast.error(err instanceof MerchantApiError ? err.message : '恢复失败，请稍后重试');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (store: StoreManageItemDto) => merchantStoresApi.remove(store.id),
    onSuccess: async () => {
      toast.success('门店已删除');
      setDeleteTarget(null);
      setDeleteBlockedMsg(null);
      await invalidateAll();
    },
    onError: (err) => {
      if (err instanceof MerchantApiError && (err.code === 'STORE_HAS_MEMBERS' || err.code === 'LAST_ACTIVE_STORE_PROTECTED')) {
        setDeleteBlockedMsg({
          message: err.message,
          hasMembers: err.code === 'STORE_HAS_MEMBERS',
        });
        return;
      }
      toast.error(err instanceof MerchantApiError ? err.message : '删除失败，请稍后重试');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 40) {
      setNameError('门店名称需为 2~40 字');
      return;
    }
    setNameError(undefined);
    saveMutation.mutate();
  };

  if (storesQuery.isPending) {
    return <PageSkeleton variant="table" label="正在加载门店列表" />;
  }

  if (storesQuery.isError) {
    return (
      <LarkCard className="space-y-3">
        <InlineCallout tone="error">
          {storesQuery.error instanceof MerchantApiError
            ? storesQuery.error.message
            : '加载门店列表失败，请稍后重试'}
        </InlineCallout>
        <div>
          <FeishuButton type="button" variant="secondary" onClick={() => void storesQuery.refetch()}>
            重试
          </FeishuButton>
        </div>
      </LarkCard>
    );
  }

  const { items, quota } = storesQuery.data;
  const isQuotaFull = quota.activeCount >= quota.maxStores;

  return (
    <div className="space-y-4">
      <LarkCard className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex flex-wrap items-center gap-3 text-body">
          <span className="text-content-muted">
            营业中门店{' '}
            <strong className="font-mono font-semibold text-content">
              {quota.activeCount} / {quota.maxStores}
            </strong>{' '}
            家 · {quota.planName}
          </span>
          {isQuotaFull ? (
            <Link
              to="/settings/billing"
              className="text-label font-medium text-warning hover:underline"
            >
              升级套餐
            </Link>
          ) : null}
        </div>
        <FeishuButton
          type="button"
          variant="primary"
          disabled={isReadOnlyFrozen}
          title={isReadOnlyFrozen ? '当前企业处于只读冻结状态，无法新建门店' : undefined}
          onClick={openCreateDrawer}
        >
          <span className="inline-flex items-center gap-1.5">
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>新建门店</span>
          </span>
        </FeishuButton>
      </LarkCard>

      {items.length === 0 ? (
        <EmptyState
          title="暂无门店"
          description="新建门店后即可配置专属团队成员与经营任务。"
          action={
            <FeishuButton
              type="button"
              variant="primary"
              disabled={isReadOnlyFrozen}
              onClick={openCreateDrawer}
            >
              新建门店
            </FeishuButton>
          }
        />
      ) : (
        <LarkCard className="overflow-hidden p-0">
          <LightTable label="门店管理列表">
            <thead className="bg-surface-subtle text-content-muted">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">门店名称</th>
                <th scope="col" className="px-5 py-3 font-medium">所在城市</th>
                <th scope="col" className="px-5 py-3 font-medium">详细地址</th>
                <th scope="col" className="px-5 py-3 font-medium">营业状态</th>
                <th scope="col" className="px-5 py-3 font-medium">关联成员</th>
                <th scope="col" className="px-5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {items.map((store) => (
                <tr key={store.id} className="h-12 hover:bg-surface-subtle/50">
                  <td className="px-5 font-medium text-content">
                    <div className="flex items-center gap-2">
                      <span>{store.name}</span>
                      {store.isPrimary ? <StatusBadge tone="gray">总店</StatusBadge> : null}
                    </div>
                  </td>
                  <td className="px-5 text-content-muted">{store.city || '—'}</td>
                  <td className="max-w-60 truncate px-5 text-content-muted" title={store.address || undefined}>
                    {store.address || '—'}
                  </td>
                  <td className="px-5">
                    <StatusBadge tone={store.status === 'ACTIVE' ? 'green' : 'orange'}>
                      {store.status === 'ACTIVE' ? '营业中' : '已冻结'}
                    </StatusBadge>
                  </td>
                  <td className="px-5 font-mono text-content">{store.totalMemberCount} 人</td>
                  <td className="px-5 text-right">
                    <div className="inline-flex items-center justify-end gap-2">
                      <FeishuButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isReadOnlyFrozen}
                        onClick={() => openEditDrawer(store)}
                      >
                        编辑
                      </FeishuButton>
                      {store.status === 'ACTIVE' ? (
                        <FeishuButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isReadOnlyFrozen}
                          onClick={() => setFreezeTarget(store)}
                        >
                          冻结
                        </FeishuButton>
                      ) : (
                        <FeishuButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isReadOnlyFrozen}
                          loading={restoreMutation.isPending && restoreMutation.variables?.id === store.id}
                          onClick={() => restoreMutation.mutate(store)}
                        >
                          恢复
                        </FeishuButton>
                      )}
                      <Popover
                        open={openMenuId === store.id}
                        onOpenChange={(open) => setOpenMenuId(open ? store.id : null)}
                        align="end"
                        contentClassName="w-32 p-1"
                        trigger={
                          <button
                            type="button"
                            disabled={isReadOnlyFrozen}
                            aria-label={`更多操作：${store.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-outline bg-surface text-content-muted transition-colors hover:bg-surface-hover hover:text-content disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        }
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuId(null);
                            setDeleteBlockedMsg(null);
                            setDeleteTarget(store);
                          }}
                          className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-label font-medium text-danger transition-colors hover:bg-danger-subtle"
                        >
                          删除门店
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

      {/* 新建 / 编辑门店抽屉 */}
      <Drawer
        mode="form"
        open={drawerOpen}
        onOpenChange={(open) => {
          if (!saveMutation.isPending) setDrawerOpen(open);
        }}
        title={editingStore ? '编辑门店' : '新建门店'}
        description={editingStore ? '修改门店基础资料，保存后同步更新侧边栏门店列表' : '新增营业中门店，创建后可分配店长与运营成员'}
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={saveMutation.isPending}
              onClick={() => setDrawerOpen(false)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="submit"
              form="store-manage-form"
              variant="primary"
              loading={saveMutation.isPending}
            >
              {editingStore ? '保存门店' : '创建门店'}
            </FeishuButton>
          </div>
        }
      >
        <form id="store-manage-form" onSubmit={handleSubmit} className="space-y-4" noValidate>
          {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

          <FormField label="门店名称" error={nameError}>
            {(control) => (
              <TextInput
                {...control}
                maxLength={40}
                disabled={saveMutation.isPending}
                placeholder="请输入 2~40 字门店名称"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(undefined);
                }}
              />
            )}
          </FormField>

          <FormField label="所在城市（选填）">
            {(control) => (
              <TextInput
                {...control}
                maxLength={30}
                disabled={saveMutation.isPending}
                placeholder="如：杭州、上海"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              />
            )}
          </FormField>

          <FormField label="详细地址（选填）">
            {(control) => (
              <TextInput
                {...control}
                maxLength={120}
                disabled={saveMutation.isPending}
                placeholder="请输入门店详细经营地址"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            )}
          </FormField>
        </form>
      </Drawer>

      {/* 冻结门店确认弹窗 */}
      <Modal
        open={freezeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !freezeMutation.isPending) setFreezeTarget(null);
        }}
        title="确认冻结该门店？"
        description={
          freezeTarget
            ? `冻结后，门店「${truncateText(freezeTarget.name)}」将暂停使用，绑定该门店的 ${freezeTarget.totalMemberCount} 名成员将被立即强制下线且无法登录。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={freezeMutation.isPending}
              onClick={() => setFreezeTarget(null)}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="danger"
              loading={freezeMutation.isPending}
              onClick={() => {
                if (freezeTarget) freezeMutation.mutate(freezeTarget);
              }}
            >
              确认冻结
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">
          冻结期间该门店不占用营业中门店配额，您随时可恢复营业。
        </p>
      </Modal>

      {/* 删除门店确认弹窗 */}
      <Modal
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) {
            setDeleteTarget(null);
            setDeleteBlockedMsg(null);
          }
        }}
        title="确认删除该门店？"
        description={
          deleteTarget
            ? `删除门店「${truncateText(deleteTarget.name)}」后不可恢复，请确认该门店已无关联成员。`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton
              type="button"
              variant="secondary"
              disabled={deleteMutation.isPending}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteBlockedMsg(null);
              }}
            >
              取消
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="danger"
              loading={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) deleteMutation.mutate(deleteTarget);
              }}
            >
              确认删除
            </FeishuButton>
          </div>
        }
      >
        {deleteBlockedMsg ? (
          <InlineCallout tone="error">
            <div className="space-y-1.5">
              <p>{deleteBlockedMsg.message}</p>
              {deleteBlockedMsg.hasMembers ? (
                <Link
                  to="/settings/team"
                  className="inline-block font-medium text-brand underline"
                  onClick={() => setDeleteTarget(null)}
                >
                  前往团队成员
                </Link>
              ) : null}
            </div>
          </InlineCallout>
        ) : (
          <p className="text-label text-content-muted">
            企业至少需保留 1 家营业中门店，删除前系统将自动校验关联成员与活跃门店数。
          </p>
        )}
      </Modal>

      {/* 配额超限升级引导弹窗 */}
      <Modal
        open={quotaModalMsg !== null}
        onOpenChange={(open) => {
          if (!open) setQuotaModalMsg(null);
        }}
        title="门店配额已达上限"
        description={quotaModalMsg ?? undefined}
        footer={
          <div className="flex items-center justify-end gap-2">
            <FeishuButton type="button" variant="secondary" onClick={() => setQuotaModalMsg(null)}>
              我知道了
            </FeishuButton>
            <FeishuButton
              type="button"
              variant="primary"
              onClick={() => {
                setQuotaModalMsg(null);
                void navigate('/settings/billing');
              }}
            >
              前往升级套餐
            </FeishuButton>
          </div>
        }
      >
        <p className="text-label text-content-muted">
          当前已用{' '}
          <strong className="font-mono text-content">
            {quota.activeCount} / {quota.maxStores}
          </strong>{' '}
          家营业中门店（{quota.planName}）。升级套餐或增购门店配额后即可继续新建或恢复门店。
        </p>
      </Modal>
    </div>
  );
}
