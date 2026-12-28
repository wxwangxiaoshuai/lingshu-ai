import {
  AGENT_MEMORY_TOKEN_BUDGET,
  BUSINESS_PROFILE_KEYS,
  type BusinessProfileKey,
  type BusinessProfileViewDto,
  type MemoryTokenBreakdownDto,
  type StoreId,
  type TenantAgentMemoryCategory,
  type TenantAgentMemoryScope,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  InlineCallout,
  Modal,
  ScrollArea,
  SegmentedMeter,
  Tabs,
  Text,
  toast,
} from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { merchantAgentApi, type AgentMemoryItemDto } from '../../api/agent-api';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';
import { BusinessProfileTab } from './BusinessProfileTab';
import { MemoryEntriesPanel } from './MemoryEntriesPanel';
import { ProactiveRoutinesTab } from './ProactiveRoutinesTab';
import { estimateMemoryTokens, resolveMemoryPermission } from './workbench-rules';

export type MemoryManagerTab = 'profile' | 'team' | 'personal' | 'routines';
type TeamRuleCategory = Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;

export interface AiPreferenceModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly highlightMemoryId?: string | null;
  readonly initialTab?: MemoryManagerTab;
  readonly onStartProfileChat?: () => void;
  readonly onStartRoutineChat?: () => void;
  readonly onRoutinesChanged?: () => void;
}

const MODAL_TABS: readonly { readonly value: MemoryManagerTab; readonly label: string }[] = [
  { value: 'profile', label: '经营画像' },
  { value: 'team', label: '团队规范' },
  { value: 'personal', label: '个人偏好' },
  { value: 'routines', label: '主动托管' },
];

const TAB_VALUE_HINTS: Readonly<Record<MemoryManagerTab, string>> = {
  profile: '填得越准，管家写文案、答客户、做推广时越像你亲手写的。',
  team: '全店通用的话术口吻和红线规则，所有数字员工都会遵守。',
  personal: '只对你自己生效的交流习惯（比如回复简短一点、先给结论）。',
  routines: '设好时间后，管家会自动帮你盯经营、查搜店、发周报到「管家播报」。',
};

function buildProfileDraft(
  profile: BusinessProfileViewDto | null,
  scope: 'TENANT' | 'STORE',
  isSingleStore: boolean,
): Record<BusinessProfileKey, string> {
  const out = {} as Record<BusinessProfileKey, string>;
  for (const key of BUSINESS_PROFILE_KEYS) {
    // 单店折叠门店概念：对话可能把门店覆写写入 STORE，表单必须回显当前生效值
    const val = isSingleStore
      ? profile?.effectiveProfile[key]
      : scope === 'STORE'
        ? profile?.storeProfile[key]
        : profile?.brandProfile[key];
    out[key] = val ?? '';
  }
  return out;
}

function resolveDefaultProfileScope(
  role: MerchantRole,
  isSingleStore: boolean,
): 'TENANT' | 'STORE' {
  if (role === 'tenant_owner') return 'TENANT';
  if (role === 'store_manager') return 'STORE';
  return isSingleStore ? 'TENANT' : 'STORE';
}

/** 工作台顶栏「管家设置」固定视口四 Tab 居中弹窗（经营画像 / 团队规范 / 个人偏好 / 主动托管，零抽屉） */
export function AiPreferenceModal({
  open,
  onOpenChange,
  role,
  isSingleStore,
  stores,
  currentStoreId,
  highlightMemoryId,
  initialTab = 'profile',
  onStartProfileChat,
  onStartRoutineChat,
  onRoutinesChanged,
}: AiPreferenceModalProps) {
  const perm = resolveMemoryPermission({ role, isSingleStore });
  const [activeTab, setActiveTab] = useState<MemoryManagerTab>(initialTab);
  const [items, setItems] = useState<AgentMemoryItemDto[]>([]);
  const [breakdown, setBreakdown] = useState<MemoryTokenBreakdownDto | null>(null);
  const [profile, setProfile] = useState<BusinessProfileViewDto | null>(null);
  const [profileScope, setProfileScope] = useState<'TENANT' | 'STORE'>(
    resolveDefaultProfileScope(role, isSingleStore),
  );
  const [profileStoreId, setProfileStoreId] = useState<StoreId | null>(currentStoreId);
  const [profileDraft, setProfileDraft] = useState<Record<BusinessProfileKey, string>>(() =>
    buildProfileDraft(null, 'TENANT', isSingleStore),
  );
  const [profileDirty, setProfileDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newScope, setNewScope] = useState<TenantAgentMemoryScope>(perm.defaultCreateScope);
  const [newCategory, setNewCategory] = useState<TeamRuleCategory>('TONE');
  const [newKey, setNewKey] = useState('');
  const [newContent, setNewContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');

  const refreshMemories = useCallback(async () => {
    const memRes = await merchantAgentApi.listMemories();
    setItems(memRes.items);
    setBreakdown(memRes.tokenBreakdown ?? null);
  }, []);

  const loadAll = useCallback(
    async (targetStoreId: StoreId | null, targetScope: 'TENANT' | 'STORE') => {
      setLoading(true);
      try {
        const [memRes, profRes] = await Promise.all([
          merchantAgentApi.listMemories(),
          merchantAgentApi.getBusinessProfile(targetStoreId ? { storeId: targetStoreId } : undefined),
        ]);
        setItems(memRes.items);
        setBreakdown(memRes.tokenBreakdown ?? null);
        setProfile(profRes);
        setProfileDraft(buildProfileDraft(profRes, targetScope, isSingleStore));
        setProfileDirty(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载画像与偏好失败');
      } finally {
        setLoading(false);
      }
    },
    [isSingleStore],
  );

  useEffect(() => {
    if (!open) return;
    const defaultScope = resolveDefaultProfileScope(role, isSingleStore);
    setActiveTab(highlightMemoryId ? 'team' : initialTab);
    setProfileScope(defaultScope);
    setProfileStoreId(currentStoreId);
    setCreating(false);
    setEditingId(null);
    setEditingContent('');
    setNewScope(perm.defaultCreateScope);
    void loadAll(currentStoreId, defaultScope);
  }, [open, highlightMemoryId, initialTab, isSingleStore, role, currentStoreId, perm.defaultCreateScope, loadAll]);

  const storeNameMap = useMemo(() => new Map(stores.map((s) => [s.id, s.name])), [stores]);
  const teamItems = useMemo(
    () => items.filter((i) => i.scope !== 'USER' && !i.memoryKey.startsWith('profile.')),
    [items],
  );
  const personalItems = useMemo(() => items.filter((i) => i.scope === 'USER'), [items]);

  const tokenStats = useMemo<MemoryTokenBreakdownDto>(() => {
    if (breakdown) return breakdown;
    const total = estimateMemoryTokens(items.filter((i) => i.enabled).map((i) => i.content));
    return { profile: 0, team: total, personal: 0, total, budget: AGENT_MEMORY_TOKEN_BUDGET };
  }, [breakdown, items]);
  const tokenPercent = Math.min(100, Math.round((tokenStats.total / tokenStats.budget) * 100));

  const canEditProfileScope =
    profileScope === 'TENANT' ? Boolean(profile?.canEditBrand) : Boolean(profile?.canEditStore);

  function guardDirty(action: () => void) {
    if (activeTab === 'profile' && profileDirty) {
      setPendingAction(() => action);
      return;
    }
    action();
  }

  async function handleSaveProfile() {
    if (!canEditProfileScope) return;
    setSaving(true);
    try {
      const fields: Partial<Record<BusinessProfileKey, string | null>> = {};
      for (const key of BUSINESS_PROFILE_KEYS) {
        const val = profileDraft[key]?.trim() ?? '';
        fields[key] = val.length > 0 ? val : null;
      }
      const saved = await merchantAgentApi.upsertBusinessProfile({
        scope: profileScope,
        storeId: profileScope === 'STORE' ? profileStoreId : null,
        fields,
      });
      setProfile(saved);
      setProfileDraft(buildProfileDraft(saved, profileScope, isSingleStore));
      setProfileDirty(false);
      toast.success('已保存经营画像，全部数字员工已同步');
      const memRes = await merchantAgentApi.listMemories();
      setItems(memRes.items);
      if (memRes.tokenBreakdown) setBreakdown(memRes.tokenBreakdown);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存经营画像失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateMemory() {
    if (!newKey.trim() || !newContent.trim()) return;
    const isPersonal = activeTab === 'personal';
    setSaving(true);
    try {
      await merchantAgentApi.createMemory({
        scope: isPersonal ? 'USER' : newScope,
        storeId: !isPersonal && newScope === 'STORE' ? (currentStoreId ?? undefined) : undefined,
        category: isPersonal ? 'HABIT' : newCategory,
        memoryKey: newKey.trim(),
        content: newContent.trim(),
      });
      toast.success(isPersonal ? '已保存个人偏好' : '已保存团队规范');
      setCreating(false);
      setNewKey('');
      setNewContent('');
      await loadAll(profileStoreId, profileScope);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(item: AgentMemoryItemDto, enabled: boolean) {
    try {
      await merchantAgentApi.updateMemory(item.id, { enabled });
      setItems((prev) => prev.map((m) => (m.id === item.id ? { ...m, enabled } : m)));
      await refreshMemories();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    }
  }

  async function handleSaveEdit(item: AgentMemoryItemDto) {
    const trimmed = editingContent.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await merchantAgentApi.updateMemory(item.id, { content: trimmed });
      setEditingId(null);
      setEditingContent('');
      toast.success(item.scope === 'USER' ? '已更新个人偏好' : '已更新团队规范');
      await refreshMemories();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deletingId) return;
    setSaving(true);
    try {
      await merchantAgentApi.deleteMemory(deletingId);
      setItems((prev) => prev.filter((m) => m.id !== deletingId));
      if (editingId === deletingId) {
        setEditingId(null);
        setEditingContent('');
      }
      setDeletingId(null);
      toast.success('已删除偏好记忆');
      await refreshMemories();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setSaving(false);
    }
  }

  function canEditItem(item: AgentMemoryItemDto): boolean {
    if (item.scope === 'USER') return true;
    if (item.scope === 'TENANT') return perm.canWriteTenantScope;
    return perm.canWriteStoreScope;
  }

  const activeList = activeTab === 'personal' ? personalItems : teamItems;
  const canCreateInCurrentTab = activeTab === 'personal' || (activeTab === 'team' && perm.canCreate);

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            guardDirty(() => onOpenChange(false));
          } else {
            onOpenChange(true);
          }
        }}
        title="管家设置"
        size="lg"
        viewport="stable"
        scroll="pane"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Text size="label" tone="muted">
              {activeTab === 'routines'
                ? '保存后立即生效，结果将按时送达「管家播报」'
                : activeTab === 'profile'
                  ? canEditProfileScope
                    ? '修改后点击右侧「保存设置」生效'
                    : '当前角色在此视图仅支持查看'
                  : '开关与编辑会自动生效，无需额外点保存'}
            </Text>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => guardDirty(() => onOpenChange(false))}
              >
                {activeTab === 'profile' && profileDirty ? '取消' : '关闭'}
              </Button>
              {activeTab === 'profile' && canEditProfileScope ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={saving || !profileDirty}
                  onClick={() => void handleSaveProfile()}
                >
                  {saving ? '保存中…' : '保存设置'}
                </Button>
              ) : null}
              {activeTab !== 'profile' && activeTab !== 'routines' && canCreateInCurrentTab && !creating ? (
                <Button type="button" variant="primary" size="sm" onClick={() => setCreating(true)}>
                  {activeTab === 'personal' ? '新增个人偏好' : '新增团队规范'}
                </Button>
              ) : null}
            </div>
          </div>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="shrink-0 space-y-2.5">
            <Tabs
              ariaLabel="切换管家设置分区"
              value={activeTab}
              onChange={(v) => {
                const next = v as MemoryManagerTab;
                guardDirty(() => {
                  setActiveTab(next);
                  setCreating(false);
                  setEditingId(null);
                  setEditingContent('');
                });
              }}
              items={MODAL_TABS}
            />
            <Text as="p" size="label" tone="muted">
              {TAB_VALUE_HINTS[activeTab]}
            </Text>
            {activeTab !== 'routines' ? (
              <div className="space-y-1">
                <SegmentedMeter
                  aria-label="管家记忆容量"
                  budget={tokenStats.budget}
                  totalLabel={`管家记忆容量：已用 ${tokenPercent}%`}
                  segments={[
                    { key: 'profile', label: '经营画像', value: tokenStats.profile, tone: 'brand' },
                    { key: 'team', label: '团队规范', value: tokenStats.team, tone: 'accent' },
                    { key: 'personal', label: '个人偏好', value: tokenStats.personal, tone: 'muted' },
                  ]}
                />
                {tokenPercent >= 85 ? (
                  <InlineCallout tone="warn">
                    管家记住的内容快满了（已用 {tokenPercent}%），建议删掉或关闭不常用的旧规则，避免影响新偏好生效。
                  </InlineCallout>
                ) : null}
              </div>
            ) : null}
          </div>

          <ScrollArea ariaLabel="管家设置内容" className="min-h-0 flex-1">
            {activeTab === 'routines' ? (
              <ProactiveRoutinesTab
                role={role}
                isSingleStore={isSingleStore}
                stores={stores}
                currentStoreId={currentStoreId}
                onAskOrchestratorSetup={() => {
                  onOpenChange(false);
                  onStartRoutineChat?.();
                }}
                onChanged={onRoutinesChanged}
              />
            ) : activeTab === 'profile' ? (
              <BusinessProfileTab
                profile={profile}
                loading={loading}
                isSingleStore={isSingleStore}
                stores={stores}
                selectedScope={profileScope}
                selectedStoreId={profileStoreId}
                onChangeScope={(nextScope, nextStoreId) => {
                  guardDirty(() => {
                    setProfileScope(nextScope);
                    setProfileStoreId(nextStoreId);
                    void loadAll(nextStoreId, nextScope);
                  });
                }}
                draft={profileDraft}
                onChangeField={(key, val) => {
                  setProfileDraft((prev) => ({ ...prev, [key]: val }));
                  setProfileDirty(true);
                }}
                onRestoreInherit={(key) => {
                  setProfileDraft((prev) => ({ ...prev, [key]: '' }));
                  setProfileDirty(true);
                }}
                canEditCurrentScope={canEditProfileScope}
                onStartProfileChat={
                  onStartProfileChat
                    ? () => {
                        onOpenChange(false);
                        onStartProfileChat();
                      }
                    : undefined
                }
              />
            ) : (
              <MemoryEntriesPanel
                tab={activeTab === 'personal' ? 'personal' : 'team'}
                loading={loading}
                creating={creating}
                saving={saving}
                items={activeList}
                highlightMemoryId={highlightMemoryId}
                editingId={editingId}
                editingContent={editingContent}
                newCategory={newCategory}
                newScope={newScope}
                newKey={newKey}
                newContent={newContent}
                isSingleStore={isSingleStore}
                canWriteTenantScope={perm.canWriteTenantScope}
                storeNameMap={storeNameMap}
                canEditItem={canEditItem}
                onNewCategory={setNewCategory}
                onNewScope={setNewScope}
                onNewKey={setNewKey}
                onNewContent={setNewContent}
                onCancelCreate={() => setCreating(false)}
                onSubmitCreate={() => void handleCreateMemory()}
                onToggle={(item, checked) => void handleToggle(item, checked)}
                onStartEdit={(item) => {
                  setEditingId(item.id);
                  setEditingContent(item.content);
                }}
                onCancelEdit={() => {
                  setEditingId(null);
                  setEditingContent('');
                }}
                onEditingContent={setEditingContent}
                onSaveEdit={(item) => void handleSaveEdit(item)}
                onDelete={setDeletingId}
              />
            )}
          </ScrollArea>
        </div>
      </Modal>

      <AlertDialog
        open={Boolean(deletingId)}
        onOpenChange={(v) => {
          if (!v) setDeletingId(null);
        }}
        title="删除这条偏好记忆？"
        description="删除后数字员工将不再引用该偏好。"
        confirmLabel="确认删除"
        tone="danger"
        loading={saving}
        onConfirm={() => void handleDelete()}
      />

      <AlertDialog
        open={Boolean(pendingAction)}
        onOpenChange={(v) => {
          if (!v) setPendingAction(null);
        }}
        title="当前经营画像有未保存修改，确定离开吗？"
        description="离开后当前未保存的经营画像改动将会丢失。"
        confirmLabel="放弃修改并离开"
        tone="danger"
        onConfirm={() => {
          const fn = pendingAction;
          setPendingAction(null);
          setProfileDirty(false);
          fn?.();
        }}
      />
    </>
  );
}
