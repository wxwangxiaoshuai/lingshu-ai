import { SkillPreparationSchema, type SkillPreparation } from '@lingshu/shared';
import { SkillPreparationEditor } from '@lingshu/ui';
import {
  MERCHANT_VISIBLE_SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  TENANT_AGENT_PINNED_SKILL_MAX,
  type ConnectorDto,
  type MerchantAgentTeamItemDto,
  type MerchantSkillCategory,
} from '@lingshu/shared';
import {
  AssetIconPicker,
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  Modal,
  ModalFormFooter,
  SelectInput,
  StatusBadge,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useMemo, useState } from 'react';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { canUserConnectConnector, isConnectorReady } from './connector-permissions';

interface TenantSkillModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingSkill: AgentSkillItemDto | null;
  readonly presets: readonly MerchantAgentTeamItemDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly canManageConnectors?: boolean;
  readonly onSaved: () => void;
  readonly onJumpConnector?: (connectorId: string) => void;
}

/** 租户自建 Skill 弹窗（含 6 类纯中文业务分类、归属数字员工多选与常用招式置顶上限 2 席） */
export function TenantSkillModal({
  open,
  onOpenChange,
  editingSkill,
  presets,
  connectors,
  canManageConnectors = false,
  onSaved,
  onJumpConnector,
}: TenantSkillModalProps) {
  const [preparation, setPreparation] = useState<SkillPreparation>({});
  const [sampleOutputTitle, setSampleOutputTitle] = useState('');
  const [sampleOutputContent, setSampleOutputContent] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<MerchantSkillCategory>('general');
  const [icon, setIcon] = useState('document');
  const [iconBusy, setIconBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [selectedSlugs, setSelectedSlugs] = useState<readonly string[]>([]);
  const [assignedAgentCodes, setAssignedAgentCodes] = useState<readonly string[]>([]);
  const [pinnedAgentCodes, setPinnedAgentCodes] = useState<readonly string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const specialistPresets = useMemo(
    () => presets.filter((p) => p.interactionMode !== 'orchestrator_hub'),
    [presets],
  );

  useEffect(() => {
    if (!open) return;
    setPreparation(editingSkill?.preparation ?? {});
    setSampleOutputTitle(editingSkill?.sampleOutputTitle ?? '');
    setSampleOutputContent(editingSkill?.sampleOutputContent ?? '');
    setIcon(editingSkill?.icon ?? 'document');
    setIconBusy(false);
    setErrorMsg(null);
    if (editingSkill) {
      setTitle(editingSkill.title);
      setCategory(
        editingSkill.category && editingSkill.category !== 'system_ops'
          ? editingSkill.category
          : 'general',
      );
      setSummary(editingSkill.summary);
      setContent(editingSkill.content ?? '');
      setSelectedSlugs(editingSkill.requiredConnectors ?? []);
      setAssignedAgentCodes(editingSkill.assignedAgentCodes ?? []);
      setPinnedAgentCodes(editingSkill.pinnedAgentCodes ?? []);
      setEnabled(editingSkill.enabled);
    } else {
      setTitle('');
      setCategory('general');
      setSummary('');
      setContent('');
      setSelectedSlugs([]);
      setAssignedAgentCodes([]);
      setPinnedAgentCodes([]);
      setEnabled(true);
    }
  }, [open, editingSkill]);

  const toggleConnector = (connector: ConnectorDto) => {
    setSelectedSlugs((prev) => {
      const isSelected = prev.includes(connector.slug) || prev.includes(connector.id);
      return isSelected
        ? prev.filter((item) => item !== connector.slug && item !== connector.id)
        : [...prev, connector.slug];
    });
  };

  const toggleAssignedAgent = (agentCode: string, checked: boolean) => {
    setAssignedAgentCodes((prev) =>
      checked ? (prev.includes(agentCode) ? prev : [...prev, agentCode]) : prev.filter((c) => c !== agentCode),
    );
    if (!checked) {
      setPinnedAgentCodes((prev) => prev.filter((c) => c !== agentCode));
    }
  };

  const togglePinnedAgent = (agentCode: string, checked: boolean) => {
    if (checked && !assignedAgentCodes.includes(agentCode)) {
      setAssignedAgentCodes((prev) => [...prev, agentCode]);
    }
    setPinnedAgentCodes((prev) =>
      checked ? (prev.includes(agentCode) ? prev : [...prev, agentCode]) : prev.filter((c) => c !== agentCode),
    );
  };

  const handleSubmit = async () => {
    if (!title.trim() || !summary.trim() || !content.trim()) {
      setErrorMsg('请完整填写技能名称、触发场景与操作指令。');
      return;
    }
    const parsed = SkillPreparationSchema.safeParse(preparation);
    if (!parsed.success) {
      setErrorMsg(parsed.error.issues[0]?.message ?? '请检查任务准备信息');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      if (editingSkill) {
        await merchantAgentApi.updateSkill(editingSkill.id, {
          expectedUpdatedAt: editingSkill.updatedAt,
          category,
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          preparation: parsed.data,
          sampleOutputTitle: sampleOutputTitle.trim() || null,
          sampleOutputContent: sampleOutputContent.trim() || null,
          requiredConnectors: selectedSlugs,
          enabled,
          // 停用态技能严禁下发员工绑定字段，避免命中后端停用绑定校验导致无法保存
          ...(enabled ? { assignedAgentCodes, pinnedAgentCodes } : {}),
        });
        toast.success('技能已更新');
      } else {
        const autoSkillCode = `skill_${Date.now().toString(36)}`;
        await merchantAgentApi.createSkill({
          skillCode: autoSkillCode,
          category,
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          preparation: parsed.data,
          sampleOutputTitle: sampleOutputTitle.trim() || null,
          sampleOutputContent: sampleOutputContent.trim() || null,
          requiredConnectors: selectedSlugs,
          ...(enabled ? { assignedAgentCodes, pinnedAgentCodes } : {}),
          enabled,
        });
        toast.success('门店自建技能已创建');
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存技能失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={editingSkill ? '编辑门店技能' : '新建门店技能'}
      description="用自然语言沉淀门店专属工作流，并指定归属的数字员工与常用招式置顶。"
      footer={
        <ModalFormFooter
          onCancel={() => onOpenChange(false)}
          onSubmit={() => void handleSubmit()}
          submitLabel="保存技能"
          loading={saving || iconBusy}
        />
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <AssetIconPicker value={icon} fallback="document" onChange={setIcon} onBusy={setIconBusy} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField id="tenant-skill-title" label="技能名称">
            {(control) => (
              <TextInput
                {...control}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：周末促销活动复盘"
              />
            )}
          </FormField>
          <FormField id="tenant-skill-category" label="技能分类">
            {(control) => (
              <SelectInput
                id={control.id}
                value={category}
                options={MERCHANT_VISIBLE_SKILL_CATEGORIES.map((code) => ({
                  value: code,
                  label: SKILL_CATEGORY_LABELS[code],
                }))}
                onValueChange={(v) => setCategory(v as MerchantSkillCategory)}
              />
            )}
          </FormField>
        </div>

        <FormField id="tenant-skill-content" label="自然语言操作指令">
          {(control) => (
            <Textarea
              {...control}
              rows={6}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="写清楚步骤、口径、输出格式与注意事项…"
            />
          )}
        </FormField>

        <FormField id="tenant-skill-summary" label="触发场景">
          {(control) => (
            <TextInput
              {...control}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="例如：当老板询问活动转化效果或核销数据时使用"
            />
          )}
        </FormField>

        <TextInput aria-label="交付样例标题" placeholder="交付样例标题…" maxLength={120} value={sampleOutputTitle}
          onChange={e => setSampleOutputTitle(e.target.value)} />
        <Textarea aria-label="交付样例正文（Markdown）" placeholder="用 Markdown 填写交付样例…" maxLength={4000} value={sampleOutputContent}
          onChange={e => setSampleOutputContent(e.target.value)} />
        <SkillPreparationEditor value={preparation} onChange={setPreparation} sample={sampleOutputContent}
          title={sampleOutputTitle} />
        {specialistPresets.length > 0 ? (
          <FormField
            label="归属数字员工与常用招式置顶（可选）"
            description={`归属后该员工可调用此技能；开启置顶将优先展示在员工卡片与档案首位（每位员工最多置顶 ${TENANT_AGENT_PINNED_SKILL_MAX} 个私有招式；总管家默认全局可用）。`}
          >
            {() => (
              <div className="space-y-2">
                {specialistPresets.map((agent) => {
                  const isAssigned = assignedAgentCodes.includes(agent.agentCode);
                  const isPinned = pinnedAgentCodes.includes(agent.agentCode);
                  const currentPinnedCount = (agent.featuredSkills ?? []).filter(
                    (s) => s.isPinned && s.skillCode !== editingSkill?.skillCode,
                  ).length;
                  const usedAfter = currentPinnedCount + (isPinned ? 1 : 0);
                  return (
                    <div key={agent.agentCode} className="flex items-center justify-between gap-3">
                      <Checkbox
                        checked={isAssigned}
                        onCheckedChange={(v) => toggleAssignedAgent(agent.agentCode, v === true)}
                        label={agent.name}
                      />
                      <div className="flex items-center gap-2">
                        <Text size="label" tone="muted" mono>
                          置顶 {usedAfter}/{TENANT_AGENT_PINNED_SKILL_MAX}
                        </Text>
                        <Switch
                          checked={isPinned}
                          disabled={!isAssigned}
                          aria-label={`将技能置顶到 ${agent.name} 常用招式`}
                          onCheckedChange={(v) => togglePinnedAgent(agent.agentCode, v)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </FormField>
        ) : null}

        <FormField label="需联动的连接器（可选）" description="勾选该技能执行时需要访问的外部系统。">
          {() =>
            connectors.length === 0 ? (
              <Text as="p" size="label" tone="muted">
                当前暂无可用连接器。
              </Text>
            ) : (
              <div className="space-y-2">
                {connectors.map((c) => {
                  const checked = selectedSlugs.includes(c.slug) || selectedSlugs.includes(c.id);
                  const ready = isConnectorReady(c);
                  const canConnect = canUserConnectConnector(c, canManageConnectors);
                  const statusLabel =
                    c.status === 'SUSPENDED_BY_PLATFORM'
                      ? '平台维护中'
                      : c.status === 'DISABLED' || !c.installedEnabled
                        ? '已停用'
                        : c.authScope === 'PLATFORM_SHARED'
                          ? '平台配置中'
                          : '未连接';
                  return (
                    <div key={c.id} className="flex items-center justify-between gap-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleConnector(c)}
                        label={c.name}
                      />
                      <div className="flex items-center gap-2">
                        {ready ? (
                          <StatusBadge tone="green">已连接</StatusBadge>
                        ) : (
                          <>
                            <StatusBadge tone="orange">{statusLabel}</StatusBadge>
                            {canConnect && onJumpConnector ? (
                              <Button
                                type="button"
                                variant="text"
                                size="sm"
                                onClick={() => {
                                  onOpenChange(false);
                                  onJumpConnector(c.id);
                                }}
                              >
                                去连接
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          }
        </FormField>
        {editingSkill ? (
          <FormField label="启用状态" description="停用后不会对数字员工生效；重新启用后可恢复使用与分配。">
            {() => (
              <Checkbox
                checked={enabled}
                onCheckedChange={(v) => setEnabled(Boolean(v))}
                label={enabled ? '已启用（对已分配数字员工生效）' : '已停用（仅保留配置，不参与对话）'}
              />
            )}
          </FormField>
        ) : null}
      </div>
    </Modal>
  );
}
