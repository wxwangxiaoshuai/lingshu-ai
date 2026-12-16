import {
  AGENT_MEMORY_CATEGORY_LABELS,
  AGENT_MEMORY_SOURCE_LABELS,
  AGENT_MEMORY_TOKEN_BUDGET,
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
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { merchantAgentApi, type AgentMemoryItemDto } from '../../api/agent-api';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';
import { estimateMemoryTokens, resolveMemoryPermission } from './workbench-rules';

type EditableCategory = Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;

export interface AiPreferenceModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly highlightMemoryId?: string | null;
}

const CATEGORY_TABS: readonly { readonly value: 'ALL' | EditableCategory; readonly label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'TONE', label: AGENT_MEMORY_CATEGORY_LABELS.TONE },
  { value: 'TABOO', label: AGENT_MEMORY_CATEGORY_LABELS.TABOO },
  { value: 'HABIT', label: AGENT_MEMORY_CATEGORY_LABELS.HABIT },
  { value: 'PROFILE', label: AGENT_MEMORY_CATEGORY_LABELS.PROFILE },
];

/** 工作台顶栏「AI 偏好」居中弹窗：三角色权限控制 + 1000 Token 注入容量估算 + 审批沉淀高亮定位 */
export function AiPreferenceModal({
  open,
  onOpenChange,
  role,
  isSingleStore,
  stores,
  currentStoreId,
  highlightMemoryId,
}: AiPreferenceModalProps) {
  const perm = resolveMemoryPermission({ role, isSingleStore });
  const [items, setItems] = useState<AgentMemoryItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeCategory, setActiveCategory] = useState<'ALL' | EditableCategory>('ALL');
  const [creating, setCreating] = useState(false);
  const [newScope, setNewScope] = useState<TenantAgentMemoryScope>(perm.defaultCreateScope);
  const [newCategory, setNewCategory] = useState<EditableCategory>('TONE');
  const [newKey, setNewKey] = useState('');
  const [newContent, setNewContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantAgentApi.listMemories();
      setItems(res.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载 AI 偏好失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setNewScope(perm.defaultCreateScope);
    void loadMemories();
  }, [open, perm.defaultCreateScope, loadMemories]);

  const storeNameMap = useMemo(() => new Map(stores.map((s) => [s.id, s.name])), [stores]);
  const enabledTokens = useMemo(
    () => estimateMemoryTokens(items.filter((i) => i.enabled).map((i) => i.content)),
    [items],
  );
  const tokenPercent = Math.min(100, Math.round((enabledTokens / AGENT_MEMORY_TOKEN_BUDGET) * 100));

  const filtered = useMemo(
    () => (activeCategory === 'ALL' ? items : items.filter((i) => i.category === activeCategory)),
    [items, activeCategory],
  );

  function canEditItem(item: AgentMemoryItemDto): boolean {
    if (item.scope === 'TENANT') return perm.canWriteTenantScope;
    return perm.canWriteStoreScope;
  }

  async function handleCreate() {
    if (!newKey.trim() || !newContent.trim()) return;
    setSaving(true);
    try {
      await merchantAgentApi.createMemory({
        scope: newScope,
        storeId: newScope === 'STORE' ? (currentStoreId ?? undefined) : undefined,
        category: newCategory,
        memoryKey: newKey.trim(),
        content: newContent.trim(),
      });
      toast.success('已保存偏好记忆');
      setCreating(false);
      setNewKey('');
      setNewContent('');
      await loadMemories();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存偏好记忆失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(item: AgentMemoryItemDto, enabled: boolean) {
    try {
      await merchantAgentApi.updateMemory(item.id, { enabled });
      setItems((prev) => prev.map((m) => (m.id === item.id ? { ...m, enabled } : m)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    }
  }

  async function handleDelete() {
    if (!deletingId) return;
    setSaving(true);
    try {
      await merchantAgentApi.deleteMemory(deletingId);
      setItems((prev) => prev.filter((m) => m.id !== deletingId));
      setDeletingId(null);
      toast.success('已删除偏好记忆');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title="AI 偏好记忆"
        description="已启用的偏好将自动注入数字员工上下文，让表达风格与门店禁忌持续对齐。"
        size="lg"
        viewport="stable"
        scroll="pane"
        footer={
          <div className="flex items-center justify-between gap-2">
            <div>
              {perm.canCreate && !creating ? (
                <Button type="button" variant="primary" size="sm" onClick={() => setCreating(true)}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  新增偏好
                </Button>
              ) : null}
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="shrink-0 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">
                当前已启用注入容量估算
              </Text>
              <Text size="label" mono>
                约 {enabledTokens} / {AGENT_MEMORY_TOKEN_BUDGET} Token
              </Text>
            </div>
            <Progress aria-label="偏好记忆注入容量" value={tokenPercent} />
            {enabledTokens > AGENT_MEMORY_TOKEN_BUDGET ? (
              <InlineCallout tone="warn">
                已启用偏好接近或超出单轮注入预算，建议精简低频条目以防末尾记忆被截断。
              </InlineCallout>
            ) : null}
          </div>

          {!perm.canCreate ? (
            <InlineCallout tone="info">
              当前账号为只读查看权限；如需调整品牌或门店偏好，请联系店长或企业主理人。
            </InlineCallout>
          ) : null}

          <Tabs
            ariaLabel="按分类筛选偏好记忆"
            value={activeCategory}
            onChange={(v) => setActiveCategory(v as 'ALL' | EditableCategory)}
            items={CATEGORY_TABS}
          />
          </div>
          <ScrollArea ariaLabel="偏好记忆" className="min-h-0 flex-1">
          <div className="space-y-2.5">
          {creating ? (
            <Surface padding="md" className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SelectInput
                  aria-label="偏好分类"
                  value={newCategory}
                  onValueChange={(v) => setNewCategory(v as EditableCategory)}
                  options={[
                    { value: 'TONE', label: AGENT_MEMORY_CATEGORY_LABELS.TONE },
                    { value: 'TABOO', label: AGENT_MEMORY_CATEGORY_LABELS.TABOO },
                    { value: 'HABIT', label: AGENT_MEMORY_CATEGORY_LABELS.HABIT },
                    { value: 'PROFILE', label: AGENT_MEMORY_CATEGORY_LABELS.PROFILE },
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
              <TextInput
                aria-label="偏好简称"
                placeholder="例如：小红书语气要求、价格表述红线…"
                value={newKey}
                maxLength={100}
                onChange={(e) => setNewKey(e.target.value)}
              />
              <Textarea
                aria-label="偏好详细说明"
                rows={3}
                placeholder="例如：面向社区老客多用亲切自然的口吻，避免出现夸张促销词…"
                value={newContent}
                maxLength={2000}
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
                  onClick={() => void handleCreate()}
                >
                  {saving ? '保存中…' : '保存偏好'}
                </Button>
              </div>
            </Surface>
          ) : null}
            {loading ? <Text tone="muted">正在加载偏好记忆…</Text> : null}
            {!loading && filtered.length === 0 ? (
              <EmptyState title="暂无偏好记忆" description="可点击左下角新增偏好，或在审批改稿时勾选自动沉淀。" />
            ) : null}
            {filtered.map((item) => {
              const editable = canEditItem(item);
              const isHighlighted = highlightMemoryId === item.id;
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
                        {item.memoryKey}
                      </Text>
                      <StatusBadge tone="blue">{AGENT_MEMORY_CATEGORY_LABELS[item.category]}</StatusBadge>
                      <StatusBadge tone="gray">{AGENT_MEMORY_SOURCE_LABELS[item.sourceType]}</StatusBadge>
                      {!isSingleStore ? (
                        <StatusBadge tone="gray">
                          {item.scope === 'TENANT'
                            ? '品牌通用'
                            : (item.storeId ? storeNameMap.get(item.storeId as StoreId) : null) ?? '当前门店'}
                        </StatusBadge>
                      ) : null}
                      {isHighlighted ? <StatusBadge tone="green">刚沉淀</StatusBadge> : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        aria-label={`启用偏好 ${item.memoryKey}`}
                        checked={item.enabled}
                        disabled={!editable}
                        onCheckedChange={(checked) => void handleToggle(item, checked)}
                      />
                      {editable ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`删除偏好 ${item.memoryKey}`}
                          onClick={() => setDeletingId(item.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <Text size="label" tone="muted">
                    {item.content}
                  </Text>
                </Surface>
              );
            })}
          </div>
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
    </>
  );
}
