import {
  AGENT_MEMORY_CATEGORY_LABELS,
  AGENT_MEMORY_SOURCE_LABELS,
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
  EmptyState,
  InlineCallout,
  Modal,
  Progress,
  ScrollArea,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tabs,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { merchantAgentApi, type AgentMemoryItemDto } from '../../api/agent-api';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';
import { BusinessProfileTab } from './BusinessProfileTab';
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

const TOKEN_NUMBER_FORMATTER = new Intl.NumberFormat('zh-CN');

function buildProfileDraft(
  profile: BusinessProfileViewDto | null,
  scope: 'TENANT' | 'STORE',
): Record<BusinessProfileKey, string> {
  const out = {} as Record<BusinessProfileKey, string>;
  for (const key of BUSINESS_PROFILE_KEYS) {
    const val = scope === 'STORE' ? profile?.storeProfile[key] : profile?.brandProfile[key];
    out[key] = val ?? '';
  }
  return out;
}

/** 工作台顶栏「画像与偏好」固定视口三 Tab 居中弹窗（UI-04：经营画像 / 团队规范 / 个人偏好，零抽屉） */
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
    isSingleStore || role === 'tenant_owner' ? 'TENANT' : 'STORE',
  );
  const [profileStoreId, setProfileStoreId] = useState<StoreId | null>(currentStoreId);
  const [profileDraft, setProfileDraft] = useState<Record<BusinessProfileKey, string>>(() =>
    buildProfileDraft(null, 'TENANT'),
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
        setProfileDraft(buildProfileDraft(profRes, targetScope));
        setProfileDirty(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载画像与偏好失败');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const defaultScope: 'TENANT' | 'STORE' =
      isSingleStore || role === 'tenant_owner' ? 'TENANT' : 'STORE';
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
      setProfileDraft(buildProfileDraft(saved, profileScope));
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
        description="统一管理企业经营画像、团队规范、个人偏好与 AI 总管家主动托管任务。"
        size="lg"
        viewport="stable"
        scroll="pane"
        footer={
          <div className="flex items-center justify-between gap-2">
            <div>
              {activeTab === 'profile' && canEditProfileScope && profileDirty ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleSaveProfile()}
                >
                  {saving ? '保存中…' : '保存经营画像'}
                </Button>
              ) : null}
              {activeTab !== 'profile' && activeTab !== 'routines' && canCreateInCurrentTab && !creating ? (
                <Button type="button" variant="primary" size="sm" onClick={() => setCreating(true)}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  {activeTab === 'personal' ? '新增个人偏好' : '新增团队规范'}
                </Button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => guardDirty(() => onOpenChange(false))}
            >
              关闭
            </Button>
          </div>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="shrink-0 space-y-2.5">
            {activeTab !== 'routines' ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Text size="label" tone="muted">
                    经营画像 <Text size="label" tone="muted" mono>{TOKEN_NUMBER_FORMATTER.format(tokenStats.profile)}</Text>
                    {' · '}团队规范 <Text size="label" tone="muted" mono>{TOKEN_NUMBER_FORMATTER.format(tokenStats.team)}</Text>
                    {' · '}个人偏好 <Text size="label" tone="muted" mono>{TOKEN_NUMBER_FORMATTER.format(tokenStats.personal)}</Text>
                  </Text>
                  <Text size="label" mono>
                    {TOKEN_NUMBER_FORMATTER.format(tokenStats.total)} / {TOKEN_NUMBER_FORMATTER.format(tokenStats.budget)} Tokens
                  </Text>
                </div>
                <Progress aria-label="记忆注入容量占用" value={tokenPercent} />
                {tokenPercent >= 85 ? (
                  <InlineCallout tone="warn">
                    已启用记忆接近单轮注入上限（{tokenStats.budget} Tokens），建议精简低频条目以防末尾记忆被裁剪。
                  </InlineCallout>
                ) : null}
              </div>
            ) : null}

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
              <div className="space-y-2.5">
                {creating ? (
                  <Surface padding="md" className="space-y-3">
                    {activeTab === 'team' ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <SelectInput
                          aria-label="规范分类"
                          value={newCategory}
                          onValueChange={(v) => setNewCategory(v as TeamRuleCategory)}
                          options={[
                            { value: 'TONE', label: AGENT_MEMORY_CATEGORY_LABELS.TONE },
                            { value: 'TABOO', label: AGENT_MEMORY_CATEGORY_LABELS.TABOO },
                            { value: 'HABIT', label: AGENT_MEMORY_CATEGORY_LABELS.HABIT },
                          ]}
                        />
                        {!isSingleStore && perm.canWriteTenantScope ? (
                          <SelectInput
                            aria-label="生效范围"
                            value={newScope}
                            onValueChange={(v) => setNewScope(v as TenantAgentMemoryScope)}
                            options={[
                              { value: 'TENANT', label: '品牌通用（全企生效）' },
                              { value: 'STORE', label: '仅当前门店生效' },
                            ]}
                          />
                        ) : null}
                      </div>
                    ) : null}
                    <TextInput
                      aria-label={activeTab === 'personal' ? '偏好主题' : '规范简称'}
                      placeholder={
                        activeTab === 'personal'
                          ? '例如：汇报格式、回复长度…'
                          : '例如：小红书语气要求、价格表述红线…'
                      }
                      value={newKey}
                      maxLength={64}
                      onChange={(e) => setNewKey(e.target.value)}
                    />
                    <Textarea
                      aria-label="详细内容"
                      rows={3}
                      placeholder={
                        activeTab === 'personal'
                          ? '例如：每次汇报先给结论，最多列 3 条重点…'
                          : '例如：面向老客多用亲切自然口吻，避免夸张促销词…'
                      }
                      value={newContent}
                      maxLength={activeTab === 'personal' ? 300 : 2000}
                      onChange={(e) => setNewContent(e.target.value)}
                    />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setCreating(false)}>
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={saving || !newKey.trim() || !newContent.trim()}
                        onClick={() => void handleCreateMemory()}
                      >
                        {saving ? '保存中…' : '保存'}
                      </Button>
                    </div>
                  </Surface>
                ) : null}

                {loading ? <Text tone="muted">正在加载…</Text> : null}
                {!loading && activeList.length === 0 ? (
                  <EmptyState
                    title={activeTab === 'personal' ? '暂无个人偏好' : '暂无团队规范'}
                    description={
                      activeTab === 'personal'
                        ? '个人偏好仅对您本人生效，可在对话中随口交代或点击左下角新增。'
                        : '可点击左下角新增团队规范，或在审批改稿时勾选自动沉淀。'
                    }
                  />
                ) : null}

                {activeList.map((item) => {
                  const editable = canEditItem(item);
                  const isHighlighted = highlightMemoryId === item.id;
                  const isEditing = editingId === item.id;
                  const displayKey = item.memoryKey.replace(/^pref\./, '');
                  return (
                    <Surface
                      key={item.id}
                      tone={isHighlighted ? 'selected' : 'plain'}
                      padding="sm"
                      className="space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Text weight="semibold" size="label">
                            {displayKey}
                          </Text>
                          {item.scope !== 'USER' ? (
                            <StatusBadge tone="blue">{AGENT_MEMORY_CATEGORY_LABELS[item.category]}</StatusBadge>
                          ) : null}
                          <StatusBadge tone="gray">{AGENT_MEMORY_SOURCE_LABELS[item.sourceType]}</StatusBadge>
                          {item.scope !== 'USER' && !isSingleStore ? (
                            <StatusBadge tone="gray">
                              {item.scope === 'TENANT'
                                ? '品牌通用'
                                : (item.storeId ? storeNameMap.get(item.storeId as StoreId) : null) ?? '当前门店'}
                            </StatusBadge>
                          ) : null}
                          {isHighlighted ? <StatusBadge tone="green">刚沉淀</StatusBadge> : null}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Switch
                            aria-label={`启用 ${displayKey}`}
                            checked={item.enabled}
                            disabled={!editable}
                            onCheckedChange={(checked) => void handleToggle(item, checked)}
                          />
                          {editable ? (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`编辑 ${displayKey}`}
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingId(null);
                                    setEditingContent('');
                                  } else {
                                    setEditingId(item.id);
                                    setEditingContent(item.content);
                                  }
                                }}
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`删除 ${displayKey}`}
                                onClick={() => setDeletingId(item.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      {isEditing ? (
                        <div className="space-y-2 pt-1">
                          <Textarea
                            aria-label={`编辑 ${displayKey} 内容`}
                            rows={2}
                            maxLength={item.scope === 'USER' ? 300 : 2000}
                            value={editingContent}
                            onChange={(e) => setEditingContent(e.target.value)}
                          />
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingId(null);
                                setEditingContent('');
                              }}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={saving || !editingContent.trim()}
                              onClick={() => void handleSaveEdit(item)}
                            >
                              {saving ? '保存中…' : '保存'}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <Text size="label" tone="muted">
                          {item.content}
                        </Text>
                      )}
                    </Surface>
                  );
                })}
              </div>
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
