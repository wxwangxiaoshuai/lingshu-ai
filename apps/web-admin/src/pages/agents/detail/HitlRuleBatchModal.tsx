import type { HitlActionCatalogDto, HitlActionCatalogItemDto, HitlLevel } from '@lingshu/shared';
import {
  Button,
  Checkbox,
  FormField,
  Modal,
  RadioGroup,
  ScrollArea,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { HITL_LEVEL_OPTIONS, HITL_LEVEL_SHORT_LABELS } from './agent-category';

export interface HitlRuleBatchModalProps {
  readonly open: boolean;
  readonly catalog: HitlActionCatalogDto | null;
  readonly existingOverrides: Readonly<Record<string, HitlLevel>>;
  readonly onClose: () => void;
  readonly onApply: (additions: Readonly<Record<string, HitlLevel>>) => void;
}

interface ActionGroupView {
  readonly id: string;
  readonly title: string;
  readonly items: readonly HitlActionCatalogItemDto[];
}

const CUSTOM_ACTION_KEY_RE = /^[a-z0-9][a-z0-9._*-]{1,119}$/;

/** 批量添加分级 HITL 审批覆写规则弹窗（AC-13：跨组搜索保留勾选、组内全选未配项、范围通配独立成组、自定义动作键） */
export function HitlRuleBatchModal({
  open,
  catalog,
  existingOverrides,
  onClose,
  onApply,
}: HitlRuleBatchModalProps) {
  const [keyword, setKeyword] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [targetLevel, setTargetLevel] = useState<HitlLevel>('L2_INLINE_CONFIRM');
  const [customKeyInput, setCustomKeyInput] = useState('');
  const [customKeyError, setCustomKeyError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKeyword('');
    setSelectedKeys(new Set());
    setTargetLevel('L2_INLINE_CONFIRM');
    setCustomKeyInput('');
    setCustomKeyError(null);
  }, [open]);

  const handleAddCustomKey = () => {
    const trimmed = customKeyInput.trim();
    if (!trimmed) {
      setCustomKeyError('请输入自定义动作键');
      return;
    }
    if (!CUSTOM_ACTION_KEY_RE.test(trimmed)) {
      setCustomKeyError('仅支持小写字母、数字、点、下划线、短横线或通配符 *（2~120 位）');
      return;
    }
    if (existingOverrides[trimmed]) {
      setCustomKeyError('该动作键已在当前版本规则列表中');
      return;
    }
    setCustomKeyError(null);
    setSelectedKeys((prev) => new Set(prev).add(trimmed));
    setCustomKeyInput('');
  };

  const allGroups = useMemo<readonly ActionGroupView[]>(() => {
    if (!catalog) return [];
    const groups: ActionGroupView[] = [];
    if (catalog.builtinActions.length > 0) {
      groups.push({ id: 'builtin', title: '平台内置治理动作', items: catalog.builtinActions });
    }
    const scopeWildcards: HitlActionCatalogItemDto[] = [
      ...catalog.categoryWildcards,
      ...catalog.connectorGroups.map((cg) => ({
        actionKey: cg.wildcardKey,
        label: `${cg.connectorName} · 全部工具`,
        description: `对连接器「${cg.connectorName}」下全部工具生效（优先级低于精确规则）`,
        defaultLevel: 'L2_INLINE_CONFIRM' as const,
        isExternalWrite: true,
        isHardRedline: false,
        matchScope: 'CONNECTOR_WILDCARD' as const,
      })),
    ];
    if (scopeWildcards.length > 0) {
      groups.push({ id: 'wildcards', title: '范围通配规则（连接器 / 全局写操作）', items: scopeWildcards });
    }
    for (const cg of catalog.connectorGroups) {
      if (cg.actions.length > 0) {
        groups.push({
          id: `conn_${cg.connectorId}`,
          title: `连接器：${cg.connectorName}`,
          items: cg.actions,
        });
      }
    }
    return groups;
  }, [catalog]);

  const filteredGroups = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return allGroups;
    return allGroups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (item) =>
            item.label.toLowerCase().includes(kw) ||
            item.actionKey.toLowerCase().includes(kw) ||
            item.description.toLowerCase().includes(kw),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [allGroups, keyword]);

  const toggleKey = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectGroupUnconfigured = (items: readonly HitlActionCatalogItemDto[]) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (!existingOverrides[item.actionKey]) {
          next.add(item.actionKey);
        }
      }
      return next;
    });
  };

  const handleConfirm = () => {
    if (selectedKeys.size === 0) return;
    const additions: Record<string, HitlLevel> = {};
    for (const key of selectedKeys) {
      additions[key] = targetLevel;
    }
    onApply(additions);
    onClose();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="批量添加审批覆写规则"
      description="从内置动作、已启用外部连接器与范围通配规则中勾选动作，统一设定审批等级。"
      size="lg"
      viewport="stable"
      scroll="pane"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={selectedKeys.size === 0}
            onClick={handleConfirm}
          >
            添加 {selectedKeys.size} 条规则
          </Button>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <FormField label="目标审批等级">
          {() => (
            <RadioGroup
              value={targetLevel}
              onValueChange={(v) => setTargetLevel(v as HitlLevel)}
              options={HITL_LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          )}
        </FormField>

        <TextInput
          value={keyword}
          prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
          placeholder="搜索动作名称、连接器或规则键（跨组搜索保留已勾选）…"
          aria-label="搜索审批动作"
          onChange={(e) => setKeyword(e.target.value)}
        />

        <ScrollArea ariaLabel="审批动作列表" className="min-h-0 flex-1">
        <div className="space-y-3">
          {filteredGroups.length === 0 ? (
            <Text as="p" size="label" tone="muted" className="py-6 text-center">
              未找到匹配的审批动作
            </Text>
          ) : (
            filteredGroups.map((group) => {
              const unconfiguredCount = group.items.filter((i) => !existingOverrides[i.actionKey]).length;
              return (
                <Surface key={group.id} tone="plain" border="hairline" radius="md" padding="sm" className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Text as="span" size="label" weight="semibold">
                      {group.title}
                    </Text>
                    {unconfiguredCount > 0 ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => selectGroupUnconfigured(group.items)}
                      >
                        全选未配项（{unconfiguredCount}）
                      </Button>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    {group.items.map((item) => {
                      const alreadyConfigured = Boolean(existingOverrides[item.actionKey]);
                      const checked = selectedKeys.has(item.actionKey);
                      return (
                        <div
                          key={item.actionKey}
                          className="flex items-start justify-between gap-3 py-1"
                        >
                          <div className="min-w-0 flex-1">
                            <Checkbox
                              checked={checked}
                              disabled={alreadyConfigured}
                              label={item.label}
                              onCheckedChange={(c) => toggleKey(item.actionKey, Boolean(c))}
                            />
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 pl-6">
                              <Text as="span" size="label" mono tone="muted">
                                {item.actionKey}
                              </Text>
                              <Tag tone="gray">默认：{HITL_LEVEL_SHORT_LABELS[item.defaultLevel]}</Tag>
                              {item.isHardRedline ? (
                                <StatusBadge tone="red">硬红线（不可降级）</StatusBadge>
                              ) : null}
                            </div>
                          </div>
                          {alreadyConfigured ? (
                            <StatusBadge tone="gray">已配置</StatusBadge>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </Surface>
              );
            })
          )}
        </div>
        </ScrollArea>

        {/* 手动输入自定义合法动作键 */}
        <FormField
          label="手动添加自定义动作键（可选）"
          error={customKeyError ?? undefined}
          description="适用于尚未在目录列出的连接器工具或范围通配键，如 connector.custom.send_msg"
        >
          {(control) => (
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <TextInput
                  {...control}
                  value={customKeyInput}
                  spellCheck={false}
                  placeholder="例如：connector.custom.send_msg…"
                  onChange={(e) => {
                    setCustomKeyInput(e.target.value);
                    if (customKeyError) setCustomKeyError(null);
                  }}
                />
              </div>
              <Button type="button" variant="secondary" size="sm" onClick={handleAddCustomKey}>
                加入待选
              </Button>
            </div>
          )}
        </FormField>
      </div>
    </Modal>
  );
}
