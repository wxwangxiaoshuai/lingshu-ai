import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Store, Trash2 } from 'lucide-react';
import {
  Button,
  DirectoryBlank,
  DirectoryCell,
  DirectoryCount,
  DirectoryIdentity,
  DirectoryNotice,
  DirectoryRow,
  DirectorySheet,
  DirectoryToolbar,
  FormField,
  InlineCallout,
  Modal,
  PageSkeleton,
  StatusMark,
  Text,
  TextInput,
  linkClassName,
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

function storePlace(store: StoreManageItemDto): string {
  const city = store.city.trim();
  const address = store.address.trim();
  if (city && address && !address.startsWith(city)) return `${city} · ${address}`;
  return address || city || '地址未填写';
}

export function StoresSettingsPage() {
  const queryClient = useQueryClient();
  const { tenant, refreshSession } = useMerchantSession();
  const isReadOnlyFrozen = Boolean(tenant?.isFrozen || tenant?.status === 'FROZEN_READONLY');

  const [storeModalOpen, setStoreModalOpen] = useState(false);
  const [editingStore, setEditingStore] = useState<StoreManageItemDto | null>(null);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();

  const [freezeTarget, setFreezeTarget] = useState<StoreManageItemDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StoreManageItemDto | null>(null);
  const [deleteBlockedMsg, setDeleteBlockedMsg] = useState<{ message: string; hasMembers: boolean } | null>(null);

  const storesQuery = useQuery({
    queryKey: ['merchant-stores-manage'],
    queryFn: () => merchantStoresApi.list(),
  });

  const invalidateAll = async () => {
    await refreshSession();
    await queryClient.invalidateQueries({ queryKey: ['merchant-stores-manage'] });
  };

  const openCreateModal = () => {
    setEditingStore(null);
    setName('');
    setCity('');
    setAddress('');
    setNameError(undefined);
    setFormError(undefined);
    setStoreModalOpen(true);
  };

  const openEditModal = (store: StoreManageItemDto) => {
    setEditingStore(store);
    setName(store.name);
    setCity(store.city);
    setAddress(store.address);
    setNameError(undefined);
    setFormError(undefined);
    setStoreModalOpen(true);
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
      setStoreModalOpen(false);
      await invalidateAll();
    },
    onError: (err) => {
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
    const message = storesQuery.error instanceof MerchantApiError
      ? storesQuery.error.message
      : '加载门店列表失败';
    return (
      <DirectoryBlank
        title={message}
        action={(
          <Button type="button" variant="secondary" onClick={() => void storesQuery.refetch()}>
            重试
          </Button>
        )}
      />
    );
  }

  const { items, activeCount } = storesQuery.data;

  return (
    <div>
      <DirectoryToolbar
        leading={<DirectoryCount label="营业中门店" value={activeCount} unit="家" />}
        actions={(
          <Button
            type="button"
            variant="primary"
            disabled={isReadOnlyFrozen}
            title={isReadOnlyFrozen ? '当前企业处于只读冻结状态，无法新建门店' : undefined}
            onClick={openCreateModal}
          >
            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            新建门店
          </Button>
        )}
      />

      {isReadOnlyFrozen ? <DirectoryNotice>企业账户已冻结，当前仅可查看。</DirectoryNotice> : null}

      {items.length === 0 ? (
        <DirectoryBlank
          title="暂无门店"
          action={(
            <Button type="button" variant="primary" disabled={isReadOnlyFrozen} onClick={openCreateModal}>
              新建门店
            </Button>
          )}
        />
      ) : (
        <DirectorySheet
          label="门店管理列表"
          variant="stores"
          columns={['门店名称 / 地址', '营业状态', '关联成员', '操作']}
        >
          {items.map((store) => (
            <DirectoryRow key={store.id}>
              <DirectoryCell>
                <DirectoryIdentity
                  mark={<Store strokeWidth={1.75} aria-hidden="true" />}
                  title={store.name}
                  badge={store.isPrimary ? '总店' : undefined}
                  meta={storePlace(store)}
                />
              </DirectoryCell>
              <DirectoryCell>
                <StatusMark tone={store.status === 'ACTIVE' ? 'live' : 'dim'}>
                  {store.status === 'ACTIVE' ? '营业中' : '已冻结'}
                </StatusMark>
              </DirectoryCell>
              <DirectoryCell>{store.totalMemberCount} 人</DirectoryCell>
              <DirectoryCell ops>
                {isReadOnlyFrozen ? (
                  <Text tone="muted">—</Text>
                ) : (
                  <>
                    <Button type="button" variant="brand-outline" size="sm" onClick={() => openEditModal(store)}>
                      编辑
                    </Button>
                    {store.status === 'ACTIVE' ? (
                      <Button type="button" variant="danger-outline" size="sm" onClick={() => setFreezeTarget(store)}>
                        冻结
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="brand-outline"
                        size="sm"
                        loading={restoreMutation.isPending && restoreMutation.variables?.id === store.id}
                        onClick={() => restoreMutation.mutate(store)}
                      >
                        恢复
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="icon"
                      aria-label={`删除门店 ${store.name}`}
                      onClick={() => {
                        setDeleteBlockedMsg(null);
                        setDeleteTarget(store);
                      }}
                    >
                      <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                  </>
                )}
              </DirectoryCell>
            </DirectoryRow>
          ))}
        </DirectorySheet>
      )}

      {/* 新建 / 编辑门店弹窗 */}
      <Modal
        open={storeModalOpen}
        onOpenChange={(open) => {
          if (!saveMutation.isPending) setStoreModalOpen(open);
        }}
        title={editingStore ? '编辑门店' : '新建门店'}
        description={editingStore ? '修改门店基础资料，保存后同步更新侧边栏门店列表' : '新增营业中门店，创建后可分配店长与运营成员'}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={saveMutation.isPending}
              onClick={() => setStoreModalOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="store-manage-form"
              variant="primary"
              disabled={!name.trim()}
              loading={saveMutation.isPending}
            >
              {editingStore ? '保存门店' : '创建门店'}
            </Button>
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
      </Modal>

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
            <Button
              type="button"
              variant="secondary"
              disabled={freezeMutation.isPending}
              onClick={() => setFreezeTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={freezeMutation.isPending}
              onClick={() => {
                if (freezeTarget) freezeMutation.mutate(freezeTarget);
              }}
            >
              确认冻结
            </Button>
          </div>
        }
      >
        <Text as="p" size="label" tone="muted">
          冻结后可随时恢复营业。
        </Text>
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
            <Button
              type="button"
              variant="secondary"
              disabled={deleteMutation.isPending}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteBlockedMsg(null);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) deleteMutation.mutate(deleteTarget);
              }}
            >
              确认删除
            </Button>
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
                  className={linkClassName({ underline: 'always', className: 'inline-block' })}
                  onClick={() => setDeleteTarget(null)}
                >
                  前往团队成员
                </Link>
              ) : null}
            </div>
          </InlineCallout>
        ) : (
          <Text as="p" size="label" tone="muted">
            企业至少需保留 1 家营业中门店，删除前系统将自动校验关联成员与活跃门店数。
          </Text>
        )}
      </Modal>
    </div>
  );
}
