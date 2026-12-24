import {
  AGENT_MEMORY_CATEGORY_LABELS,
  AGENT_MEMORY_SOURCE_LABELS,
  type StoreId,
  type TenantAgentMemoryCategory,
  type TenantAgentMemoryScope,
} from '@lingshu/shared';
import {
  Button,
  EmptyState,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@lingshu/ui';
import { Pencil, Trash2 } from 'lucide-react';
import type { AgentMemoryItemDto } from '../../api/agent-api';

type TeamRuleCategory = Exclude<TenantAgentMemoryCategory, 'PROGRESSIVE_TRUST'>;

export interface MemoryEntriesPanelProps {
  readonly tab: 'team' | 'personal';
  readonly loading: boolean;
  readonly creating: boolean;
  readonly saving: boolean;
  readonly items: readonly AgentMemoryItemDto[];
  readonly highlightMemoryId?: string | null;
  readonly editingId: string | null;
  readonly editingContent: string;
  readonly newCategory: TeamRuleCategory;
  readonly newScope: TenantAgentMemoryScope;
  readonly newKey: string;
  readonly newContent: string;
  readonly isSingleStore: boolean;
  readonly canWriteTenantScope: boolean;
  readonly storeNameMap: ReadonlyMap<StoreId, string>;
  readonly canEditItem: (item: AgentMemoryItemDto) => boolean;
  readonly onNewCategory: (value: TeamRuleCategory) => void;
  readonly onNewScope: (value: TenantAgentMemoryScope) => void;
  readonly onNewKey: (value: string) => void;
  readonly onNewContent: (value: string) => void;
  readonly onCancelCreate: () => void;
  readonly onSubmitCreate: () => void;
  readonly onToggle: (item: AgentMemoryItemDto, enabled: boolean) => void;
  readonly onStartEdit: (item: AgentMemoryItemDto) => void;
  readonly onCancelEdit: () => void;
  readonly onEditingContent: (value: string) => void;
  readonly onSaveEdit: (item: AgentMemoryItemDto) => void;
  readonly onDelete: (id: string) => void;
}

/** 管家设置 · 团队规范 / 个人偏好条目列表（原型 mem-row：标签 + 正文 + 行内操作） */
export function MemoryEntriesPanel({
  tab,
  loading,
  creating,
  saving,
  items,
  highlightMemoryId,
  editingId,
  editingContent,
  newCategory,
  newScope,
  newKey,
  newContent,
  isSingleStore,
  canWriteTenantScope,
  storeNameMap,
  canEditItem,
  onNewCategory,
  onNewScope,
  onNewKey,
  onNewContent,
  onCancelCreate,
  onSubmitCreate,
  onToggle,
  onStartEdit,
  onCancelEdit,
  onEditingContent,
  onSaveEdit,
  onDelete,
}: MemoryEntriesPanelProps) {
  return (
    <div className="flex flex-col gap-2.5">
      {tab === 'personal' ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <Text size="label" tone="muted">
            个人偏好仅对您本人发起的会话及委派的数字员工生效，不会影响其他同事（单用户活跃上限 20 条，同主题自动更新不重复堆叠）。
          </Text>
        </Surface>
      ) : null}

      {creating ? (
        <Surface border="hairline" radius="md" padding="md" className="space-y-3">
          {tab === 'team' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SelectInput
                aria-label="规范分类"
                value={newCategory}
                onValueChange={(v) => onNewCategory(v as TeamRuleCategory)}
                options={[
                  { value: 'TONE', label: AGENT_MEMORY_CATEGORY_LABELS.TONE },
                  { value: 'TABOO', label: AGENT_MEMORY_CATEGORY_LABELS.TABOO },
                  { value: 'HABIT', label: AGENT_MEMORY_CATEGORY_LABELS.HABIT },
                ]}
              />
              {!isSingleStore && canWriteTenantScope ? (
                <SelectInput
                  aria-label="生效范围"
                  value={newScope}
                  onValueChange={(v) => onNewScope(v as TenantAgentMemoryScope)}
                  options={[
                    { value: 'TENANT', label: '品牌通用（全企生效）' },
                    { value: 'STORE', label: '仅当前门店生效' },
                  ]}
                />
              ) : null}
            </div>
          ) : null}
          <TextInput
            aria-label={tab === 'personal' ? '偏好主题' : '规范简称'}
            name="memoryKey"
            autoComplete="off"
            placeholder={tab === 'personal' ? '例如：汇报格式、回复长度…' : '例如：小红书语气要求、价格表述红线…'}
            value={newKey}
            maxLength={64}
            onChange={(e) => onNewKey(e.target.value)}
          />
          <Textarea
            aria-label="详细内容"
            name="memoryContent"
            autoComplete="off"
            rows={3}
            placeholder={
              tab === 'personal'
                ? '例如：每次汇报先给结论，最多列 3 条重点…'
                : '例如：面向老客多用亲切自然口吻，避免夸张促销词…'
            }
            value={newContent}
            maxLength={tab === 'personal' ? 300 : 2000}
            onChange={(e) => onNewContent(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onCancelCreate}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={saving || !newKey.trim() || !newContent.trim()}
              onClick={onSubmitCreate}
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </Surface>
      ) : null}

      {loading ? <Text tone="muted">正在加载…</Text> : null}
      {!loading && items.length === 0 && !creating ? (
        <EmptyState
          title={tab === 'personal' ? '暂无个人偏好' : '暂无团队规范'}
          description={
            tab === 'personal'
              ? '个人偏好仅对您本人生效，可在对话中随口交代或点击底部新增。'
              : '可点击底部新增团队规范，或在审批改稿时勾选自动沉淀。'
          }
        />
      ) : null}

      {items.map((item) => {
        const editable = canEditItem(item);
        const isHighlighted = highlightMemoryId === item.id;
        const isEditing = editingId === item.id;
        const displayKey = item.memoryKey.replace(/^pref\./, '');
        return (
          <Surface
            key={item.id}
            tone={isHighlighted ? 'selected' : 'plain'}
            border="hairline"
            radius="md"
            padding="sm"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {tab === 'personal' ? (
                    <StatusBadge tone="blue">个人偏好</StatusBadge>
                  ) : (
                    <StatusBadge tone={item.category === 'TABOO' ? 'orange' : 'blue'}>
                      {AGENT_MEMORY_CATEGORY_LABELS[item.category]}
                    </StatusBadge>
                  )}
                  {item.scope !== 'USER' && !isSingleStore ? (
                    <StatusBadge tone="gray">
                      {item.scope === 'TENANT'
                        ? '品牌通用'
                        : (item.storeId ? storeNameMap.get(item.storeId as StoreId) : null) ?? '当前门店'}
                    </StatusBadge>
                  ) : null}
                  <Text size="label" tone="muted">
                    来源：{AGENT_MEMORY_SOURCE_LABELS[item.sourceType]}
                  </Text>
                  {isHighlighted ? <StatusBadge tone="green">刚沉淀</StatusBadge> : null}
                </div>
                {isEditing ? (
                  <div className="space-y-2 pt-1">
                    <Textarea
                      aria-label={`编辑 ${displayKey} 内容`}
                      rows={2}
                      maxLength={item.scope === 'USER' ? 300 : 2000}
                      value={editingContent}
                      onChange={(e) => onEditingContent(e.target.value)}
                    />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="secondary" size="sm" onClick={onCancelEdit}>
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={saving || !editingContent.trim()}
                        onClick={() => onSaveEdit(item)}
                      >
                        {saving ? '保存中…' : '保存'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Text size="body">{item.content}</Text>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {tab === 'team' ? (
                  <StatusBadge tone={item.enabled ? 'green' : 'gray'}>
                    {item.enabled ? '已启用' : '已停用'}
                  </StatusBadge>
                ) : null}
                <Switch
                  aria-label={`启用 ${displayKey}`}
                  checked={item.enabled}
                  disabled={!editable}
                  onCheckedChange={(checked) => onToggle(item, checked)}
                />
                {editable ? (
                  <>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      aria-label={`编辑 ${displayKey}`}
                      onClick={() => (isEditing ? onCancelEdit() : onStartEdit(item))}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      aria-label={`删除 ${displayKey}`}
                      onClick={() => onDelete(item.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          </Surface>
        );
      })}
    </div>
  );
}
