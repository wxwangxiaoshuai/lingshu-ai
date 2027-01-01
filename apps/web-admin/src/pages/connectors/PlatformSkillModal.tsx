import { SkillPreparationSchema, type SkillPreparation } from '@lingshu/shared';
import { SkillPreparationEditor } from '@lingshu/ui';
import { AssetIconPicker } from '@lingshu/ui';
import {
  AI_AGENT_CODES,
  getAiAgentDisplay,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  SYSTEM_CAPABILITY_PACK_CODES,
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  type ConnectorDto,
  type SkillCategory,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  Button,
  Checkbox,
  Divider,
  ModalFormFooter,
  Modal,
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';

interface PlatformSkillModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingSkill: AdminSkillDto | null;
  readonly connectors: readonly ConnectorDto[];
  readonly onSaved: () => void;
}

/** 管理端平台/行业 Skill 2.0 弹窗（Modal lg，FR-10：可视化多选关联官方连接器与工具，零裸 JSON 输入） */
export function PlatformSkillModal({
  open,
  onOpenChange,
  editingSkill,
  connectors,
  onSaved,
}: PlatformSkillModalProps) {
  const [scope, setScope] = useState<'PLATFORM' | 'INDUSTRY'>('PLATFORM');
  const [industryCode, setIndustryCode] = useState<TenantIndustry>('local_food');
  const [skillCode, setSkillCode] = useState('');
  const [category, setCategory] = useState<SkillCategory>('general');
  const [preparation, setPreparation] = useState<SkillPreparation>({});
  const [title, setTitle] = useState('');
  const [icon, setIcon] = useState('document');
  const [iconBusy, setIconBusy] = useState(false);
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [sampleOutputTitle, setSampleOutputTitle] = useState('');
  const [sampleOutputContent, setSampleOutputContent] = useState('');
  const [starterPrompt, setStarterPrompt] = useState('');
  const [selectedConnectors, setSelectedConnectors] = useState<readonly string[]>([]);
  const [selectedTools, setSelectedTools] = useState<readonly string[]>([]);
  const [selectedSystemPacks, setSelectedSystemPacks] = useState<readonly string[]>([]);
  const [targetAgentCodes, setTargetAgentCodes] = useState<readonly string[]>([]);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPreparation(editingSkill?.preparation ?? {});
    setIcon(editingSkill?.icon ?? 'document');
    setIconBusy(false);
    setErrorMsg(null);
    if (editingSkill) {
      setScope(editingSkill.scope === 'INDUSTRY' ? 'INDUSTRY' : 'PLATFORM');
      setIndustryCode((editingSkill.industryCode as TenantIndustry | null) ?? 'local_food');
      setSkillCode(editingSkill.skillCode);
      setCategory(editingSkill.category ?? 'general');
      setTitle(editingSkill.title);
      setSummary(editingSkill.summary);
      setContent(editingSkill.content ?? '');
      setSampleOutputTitle(editingSkill.sampleOutputTitle ?? '');
      setSampleOutputContent(editingSkill.sampleOutputContent ?? '');
      setStarterPrompt(editingSkill.starterPrompt ?? '');
      setSelectedConnectors(editingSkill.requiredConnectors ?? []);
      setSelectedTools(editingSkill.requiredTools ?? []);
      setSelectedSystemPacks(editingSkill.requiredSystemPacks ?? []);
      setTargetAgentCodes(editingSkill.targetAgentCodes ?? []);
      setLocked(Boolean(editingSkill.locked));
    } else {
      setScope('PLATFORM');
      setIndustryCode('local_food');
      setSkillCode('');
      setCategory('general');
      setTitle('');
      setSummary('');
      setContent('');
      setSampleOutputTitle('');
      setSampleOutputContent('');
      setStarterPrompt('');
      setSelectedConnectors([]);
      setSelectedTools([]);
      setSelectedSystemPacks([]);
      setTargetAgentCodes([]);
      setLocked(false);
    }
  }, [open, editingSkill]);

  const toggleConnector = (connector: ConnectorDto) => {
    const isSelected = selectedConnectors.includes(connector.slug) || selectedConnectors.includes(connector.id);
    if (isSelected) {
      setSelectedConnectors((prev) => prev.filter((item) => item !== connector.slug && item !== connector.id));
      // 取消勾选连接器时同步清理其下属 requiredTools，防止孤儿工具名入库
      const connToolNames = new Set(
        (connector.toolsSnapshot ?? []).flatMap((t) => [t.rawToolName, t.namespacedToolName]),
      );
      if (connToolNames.size > 0) {
        setSelectedTools((prev) => prev.filter((tool) => !connToolNames.has(tool)));
      }
    } else {
      setSelectedConnectors((prev) => [...prev, connector.slug]);
    }
  };

  const toggleTool = (rawToolName: string, namespacedToolName: string) => {
    setSelectedTools((prev) => {
      const isSelected = prev.includes(rawToolName) || prev.includes(namespacedToolName);
      return isSelected
        ? prev.filter((item) => item !== rawToolName && item !== namespacedToolName)
        : [...prev, rawToolName];
    });
  };

  const linkedConnectors = connectors.filter(
    (c) => selectedConnectors.includes(c.slug) || selectedConnectors.includes(c.id),
  );

  const handleSave = async () => {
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
        await adminCapabilityApi.updateSkill(editingSkill.id, {
          expectedUpdatedAt: editingSkill.updatedAt,
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          preparation: parsed.data,
          category,
          sampleOutputTitle: sampleOutputTitle.trim() || null,
          sampleOutputContent: sampleOutputContent.trim() || null,
          starterPrompt: starterPrompt.trim() || null,
          requiredConnectors: selectedConnectors,
          requiredTools: selectedTools,
          requiredSystemPacks: selectedSystemPacks,
          targetAgentCodes: scope === 'INDUSTRY' ? targetAgentCodes : [],
          ...(scope === 'PLATFORM' ? { locked } : {}),
        });
        toast.success('平台/行业技能已更新');
      } else {
        const finalCode = skillCode.trim() || `skill_${Date.now().toString(36)}`;
        await adminCapabilityApi.createSkill({
          skillCode: finalCode,
          scope,
          industryCode: scope === 'INDUSTRY' ? industryCode : null,
          category,
          title: title.trim(),
          icon,
          summary: summary.trim(),
          content: content.trim(),
          preparation: parsed.data,
          sampleOutputTitle: sampleOutputTitle.trim() || null,
          sampleOutputContent: sampleOutputContent.trim() || null,
          starterPrompt: starterPrompt.trim() || null,
          requiredConnectors: selectedConnectors,
          requiredTools: selectedTools,
          requiredSystemPacks: selectedSystemPacks,
          targetAgentCodes: scope === 'INDUSTRY' ? targetAgentCodes : [],
          ...(scope === 'PLATFORM' ? { locked } : {}),
          enabled: true,
        });
        toast.success('平台/行业技能已创建');
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存技能失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={editingSkill ? `编辑技能 · ${editingSkill.title}` : '新建平台 / 行业技能'}
      description="维护平台与行业技能资产并可视化联动官方连接器与工具。"
      footer={
        <ModalFormFooter
          onCancel={() => onOpenChange(false)}
          onSubmit={() => void handleSave()}
          submitLabel="保存技能"
          loading={saving || iconBusy}
        />
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="admin-skill-title" label="技能中文名">
            {(control) => (
              <TextInput
                {...control}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：美业客户档案同步"
              />
            )}
          </FormField>
          <FormField id="admin-skill-code" label="技能英文标识"
            description={editingSkill ? '已用于技能引用，只读，可复制。' : '留空自动生成，创建后不可修改。'}>
            {(control) => (
              <TextInput
                {...control}
                readOnly={Boolean(editingSkill)}
                value={editingSkill?.skillCode ?? skillCode}
                onChange={(e) => setSkillCode(e.target.value)}
                placeholder="例如 beauty_crm_sync"
              />
            )}
          </FormField>
        </div>
        <FormField id="admin-skill-content" label="操作指令正文">
          {(control) => (
            <Textarea
              {...control}
              rows={9}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="输入标准化的执行步骤与输出要求…"
            />
          )}
        </FormField>
        <FormField id="admin-skill-summary" label="触发场景说明">
          {(control) => (
            <TextInput
              {...control}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="一句话说明在什么对话场景下自动唤起"
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField id="admin-skill-sample-title" label="交付样例标题">
            {(control) => (
              <TextInput
                {...control}
                value={sampleOutputTitle}
                onChange={(e) => setSampleOutputTitle(e.target.value)}
                placeholder="例如：周末焕肤活动小红书种草笔记示例"
              />
            )}
          </FormField>
          <FormField id="admin-skill-starter-prompt" label="一键试用指令（预填给总管家）">
            {(control) => (
              <TextInput
                {...control}
                value={starterPrompt}
                onChange={(e) => setStarterPrompt(e.target.value)}
                placeholder="例如：请用该招式为本店写一篇周末促销笔记"
              />
            )}
          </FormField>
        </div>

        <FormField id="admin-skill-sample-content" label="交付样例正文（Markdown）">
          {(control) => (
            <Textarea
              {...control}
              rows={4}
              value={sampleOutputContent}
              onChange={(e) => setSampleOutputContent(e.target.value)}
              placeholder="粘贴一段真实高质量的业务交付样张，帮助商家老板直观理解效果…"
            />
          )}
        </FormField>

        <SkillPreparationEditor
          value={preparation} onChange={setPreparation} sample={sampleOutputContent}
          title={sampleOutputTitle} />

        <Divider />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="技能层级">
            {(control) => (
              <SelectInput
                id={control.id}
                disabled={Boolean(editingSkill)}
                value={scope}
                onValueChange={(v) => setScope(v as 'PLATFORM' | 'INDUSTRY')}
                options={[
                  { value: 'PLATFORM', label: '平台官方' },
                  { value: 'INDUSTRY', label: '行业精选' },
                ]}
              />
            )}
          </FormField>

          <FormField id="admin-skill-category" label="技能分类" description="「系统操作」仅平台维护，不对商家展示并默认由总管家独占。">
            {(control) => (
              <SelectInput
                id={control.id}
                value={category}
                options={SKILL_CATEGORIES.map((code) => ({
                  value: code,
                  label: SKILL_CATEGORY_LABELS[code],
                }))}
                onValueChange={(v) => setCategory(v as SkillCategory)}
              />
            )}
          </FormField>
        </div>

        {scope === 'INDUSTRY' ? (
          <FormField id="admin-skill-industry" label="适用行业">
            {(control) => (
              <SelectInput
                id={control.id}
                disabled={Boolean(editingSkill)}
                value={industryCode}
                options={TENANT_INDUSTRIES.map((ind) => ({
                  value: ind,
                  label: TENANT_INDUSTRY_LABELS[ind],
                }))}
                onValueChange={(v) => setIndustryCode(v as TenantIndustry)}
              />
            )}
          </FormField>
        ) : null}

        <AssetIconPicker value={icon} fallback="document" onChange={setIcon} onBusy={setIconBusy} />

        <Divider />

        <FormField label="关联官方连接器" description="可视化勾选该技能依赖的官方连接器，无需手写 JSON。">
          {() =>
            connectors.length === 0 ? (
              <Text as="p" size="label" tone="muted">
                暂无已配置的官方连接器。
              </Text>
            ) : (
              <div className="space-y-2">
                {connectors.map((c) => (
                  <Checkbox
                    key={c.id}
                    checked={selectedConnectors.includes(c.slug) || selectedConnectors.includes(c.id)}
                    onCheckedChange={() => toggleConnector(c)}
                    label={`${c.name}（${c.toolCount} 个工具）`}
                  />
                ))}
              </div>
            )
          }
        </FormField>

        {linkedConnectors.length > 0 ? (
          <FormField label="限定关联工具（可选，不选则开放已选连接器全部工具）">
            {() => (
              <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-2">
                {linkedConnectors.flatMap((c) =>
                  c.toolsSnapshot.map((t) => (
                    <Checkbox
                      key={`${c.id}:${t.rawToolName}`}
                      checked={selectedTools.includes(t.rawToolName) || selectedTools.includes(t.namespacedToolName)}
                      onCheckedChange={() => toggleTool(t.rawToolName, t.namespacedToolName)}
                      label={`${c.name} · ${t.displayName || t.rawToolName}`}
                    />
                  )),
                )}
              </Surface>
            )}
          </FormField>
        ) : null}

        <Divider />

        <FormField label="按需解锁系统能力包（requiredSystemPacks）" description="勾选该技能执行时需要动态解锁的原生系统能力包。">
          {() => (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {SYSTEM_CAPABILITY_PACK_CODES.map((packCode) => {
                const checked = selectedSystemPacks.includes(packCode);
                return (
                  <Checkbox
                    key={packCode}
                    checked={checked}
                    onCheckedChange={(v) =>
                      setSelectedSystemPacks((prev) =>
                        v ? (prev.includes(packCode) ? prev : [...prev, packCode]) : prev.filter((p) => p !== packCode),
                      )
                    }
                    label={packCode}
                  />
                );
              })}
            </div>
          )}
        </FormField>

        {scope === 'INDUSTRY' ? (
          <FormField label="行业技能自动换装适用员工（targetAgentCodes）" description="指定该行业精选技能默认分配给哪些专项数字员工。">
            {() => (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {AI_AGENT_CODES.filter((code) => code !== 'orchestrator').map((code) => (
                  <Checkbox
                    key={code}
                    checked={targetAgentCodes.includes(code)}
                    onCheckedChange={(v) =>
                      setTargetAgentCodes((prev) =>
                        v ? (prev.includes(code) ? prev : [...prev, code]) : prev.filter((c) => c !== code),
                      )
                    }
                    label={getAiAgentDisplay(code).name}
                  />
                ))}
              </div>
            )}
          </FormField>
        ) : (
          <FormField label="平台锁定（locked）" description="开启后禁止商家创建同编码私有技能覆写此平台技能。">
            {() => (
              <Checkbox
                checked={locked}
                onCheckedChange={(v) => setLocked(Boolean(v))}
                label="锁定该平台技能，防止租户同名覆写"
              />
            )}
          </FormField>
        )}
      </div>
    </Modal>
  );
}
