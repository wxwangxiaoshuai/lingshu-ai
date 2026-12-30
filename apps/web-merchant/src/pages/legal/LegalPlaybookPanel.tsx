import { useCallback, useEffect, useState } from 'react';
import {
  LEGAL_COPY,
  type LegalPlaybookListDto,
  type LegalPlaybookRuleDto,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Heading,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Plus, Trash2 } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';

/** Feature 903：/legal Tab 4「词库与法务底线 — 企业法务底线（Playbook）」 */
export function LegalPlaybookPanel() {
  const [data, setData] = useState<LegalPlaybookListDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newRuleText, setNewRuleText] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LegalPlaybookRuleDto | null>(null);
  const [editingParams, setEditingParams] = useState<Record<string, string>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantLegalApi.listPlaybooks();
      setData(res);
      const paramMap: Record<string, string> = {};
      for (const p of res.presets) {
        if (p.paramValue !== null) paramMap[p.id] = p.paramValue;
      }
      setEditingParams(paramMap);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载企业法务底线失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleToggle = async (rule: LegalPlaybookRuleDto, enabled: boolean) => {
    if (!data?.canEdit) return;
    try {
      await merchantLegalApi.updatePlaybook(rule.id, { enabled });
      toast.success(enabled ? `已启用底线「${rule.title}」` : `已停用底线「${rule.title}」`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新底线状态失败');
    }
  };

  const handleSaveParam = async (rule: LegalPlaybookRuleDto) => {
    if (!data?.canEdit) return;
    const nextVal = editingParams[rule.id]?.trim();
    if (!nextVal) return;
    try {
      await merchantLegalApi.updatePlaybook(rule.id, { paramValue: nextVal });
      toast.success(`已更新「${rule.title}」参数`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新参数失败');
    }
  };

  const handleCreateCustom = async () => {
    if (!newTitle.trim() || newRuleText.trim().length < 4) {
      toast.error('请填写底线标题和至少 4 个字的规则描述');
      return;
    }
    setSaving(true);
    try {
      await merchantLegalApi.createPlaybook({
        title: newTitle.trim(),
        ruleText: newRuleText.trim(),
        contractTypes: ['ALL'],
        source: 'MANUAL',
      });
      toast.success('已添加企业自定义法务底线，后续合同审查与模板起草将自动生效');
      setCreateOpen(false);
      setNewTitle('');
      setNewRuleText('');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '新增底线失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!deleteTarget) return;
    try {
      await merchantLegalApi.deletePlaybook(deleteTarget.id);
      toast.success('已删除自定义法务底线');
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除底线失败');
    }
  };

  if (loading && !data) {
    return <Text size="label" tone="muted">正在加载企业法务底线…</Text>;
  }
  if (!data) return null;

  const reachedLimit = data.customCount >= data.maxCustomCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <Heading level={4}>企业法务底线记忆（Playbook）</Heading>
          <Text size="label" tone="muted">
            生效中的底线将自动注入后续「合同深度审查」与「15 套模板 AI 定制」，不回溯改写历史已审记录。
          </Text>
        </div>
        <div className="flex items-center gap-3">
          <Text size="label" tone="muted">
            已配置 <Text mono>{data.usedCount} / {data.maxTotalCount}</Text> 条
          </Text>
          {data.canEdit && (
            <Button
              variant="primary"
              size="sm"
              disabled={reachedLimit}
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={14} aria-hidden="true" />
              新增自定义底线
            </Button>
          )}
        </div>
      </div>

      {!data.canEdit && (
        <InlineCallout tone="info">
          <Text size="label">当前账号为只读权限，仅企业管理员（老板）可修改或新增企业法务底线。</Text>
        </InlineCallout>
      )}

      {data.canEdit && reachedLimit && (
        <InlineCallout tone="warn">
          <Text size="label">{LEGAL_COPY.PLAYBOOK_LIMIT_REACHED}</Text>
        </InlineCallout>
      )}

      {/* 8 条预置高频底线快捷区 */}
      <div className="space-y-2">
        <Text size="label" weight="semibold">高频预置底线（{data.presets.length} 条）</Text>
        {data.presets.map((rule) => (
          <Surface key={rule.id} tone="plain" border="hairline" radius="md" padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Text size="body" weight="medium">{rule.title}</Text>
                  <StatusBadge tone={rule.enabled ? 'blue' : 'gray'}>
                    {rule.enabled ? '生效中' : '已停用'}
                  </StatusBadge>
                </div>
                <Text as="p" size="label" tone="muted">{rule.ruleText}</Text>
              </div>
              <div className="flex items-center gap-2">
                {rule.paramLabel && data.canEdit && (
                  <div className="flex items-center gap-1.5">
                    <TextInput
                      controlSize="md"
                      name={`playbookParam_${rule.id}`}
                      aria-label={rule.paramLabel}
                      autoComplete="off"
                      value={editingParams[rule.id] ?? ''}
                      onChange={(e) =>
                        setEditingParams((prev) => ({ ...prev, [rule.id]: e.target.value }))
                      }
                      placeholder={rule.paramPlaceholder ?? undefined}
                      className="w-36"
                    />
                    <Button variant="secondary" size="sm" onClick={() => void handleSaveParam(rule)}>
                      保存
                    </Button>
                  </div>
                )}
                <Switch
                  checked={rule.enabled}
                  disabled={!data.canEdit}
                  onCheckedChange={(checked) => void handleToggle(rule, checked)}
                  aria-label={`切换 ${rule.title}`}
                />
              </div>
            </div>
          </Surface>
        ))}
      </div>

      {/* 自定义底线列表（上限 12 条） */}
      <div className="space-y-2">
        <Text size="label" weight="semibold">
          企业自定义底线（{data.customCount} / {data.maxCustomCount} 条）
        </Text>
        {data.customRules.length === 0 ? (
          <Surface tone="plain" border="hairline" radius="md" padding="md">
            <Text size="label" tone="muted">
              暂未添加自定义底线。您可点击右上角「新增自定义底线」，或在合同审阅台采纳风险后顺手点击「记住为公司底线」。
            </Text>
          </Surface>
        ) : (
          data.customRules.map((rule) => (
            <Surface key={rule.id} tone="plain" border="hairline" radius="md" padding="sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Text size="body" weight="medium">{rule.title}</Text>
                    <StatusBadge tone="gray">
                      {rule.source === 'REVIEW_PROMOTED' ? '审阅台沉淀' : '手动添加'}
                    </StatusBadge>
                  </div>
                  <Text as="p" size="label" tone="muted">{rule.ruleText}</Text>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={rule.enabled}
                    disabled={!data.canEdit}
                    onCheckedChange={(checked) => void handleToggle(rule, checked)}
                    aria-label={`切换 ${rule.title}`}
                  />
                  {data.canEdit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`删除 ${rule.title}`}
                      onClick={() => setDeleteTarget(rule)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            </Surface>
          ))
        )}
      </div>

      <Modal
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新增企业自定义法务底线"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button variant="primary" loading={saving} onClick={() => void handleCreateCustom()}>
              保存底线
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <Text size="label" weight="medium">底线标题 *</Text>
            <TextInput
              controlSize="md"
              name="playbookTitle"
              aria-label="底线标题"
              autoComplete="off"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="如：装修合同必须留 10% 质保金…"
            />
          </div>
          <div className="space-y-1">
            <Text size="label" weight="medium">大白话规则说明 *</Text>
            <Textarea
              name="playbookRuleText"
              aria-label="大白话规则说明"
              rows={3}
              value={newRuleText}
              onChange={(e) => setNewRuleText(e.target.value)}
              placeholder="如：门店装修合同必须预留至少 10% 质保金，竣工验收满 1 年无质量问题再付尾款…"
            />
          </div>
        </div>
      </Modal>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="确认删除该自定义底线？"
        description="删除后仅影响后续新发起的审查与起草，不会改动历史已审合同记录。"
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleDeleteCustom()}
      />
    </div>
  );
}
