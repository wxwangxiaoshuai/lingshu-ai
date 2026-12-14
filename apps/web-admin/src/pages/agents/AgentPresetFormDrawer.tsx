import {
  AiAgentCodeSchema,
  MECHA_ICON_PREFIX,
  type AgentPresetListItem,
  type AgentPresetStatus,
} from '@lingshu/shared';
import {
  AgentMechaIconPicker,
  Checkbox,
  Divider,
  Drawer,
  DrawerFormFooter,
  FormField,
  InlineCallout,
  SelectInput,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { AgentSkillBindingField, type SkillBindingMode } from './AgentSkillBindingField';

export const AGENT_CATEGORY_OPTIONS = [
  { value: 'GENERAL', label: '通用协同' },
  { value: 'ORCHESTRATION', label: '总控编排' },
  { value: 'GROWTH', label: '增长获客' },
  { value: 'SERVICE', label: '私域客服' },
  { value: 'COMPLIANCE', label: '合规法务' },
  { value: 'ANALYTICS', label: '经营分析' },
  { value: 'CUSTOM', label: '定制专员' },
] as const;

export const AGENT_CATEGORY_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  AGENT_CATEGORY_OPTIONS.map((item) => [item.value, item.label]),
);

export const BUILTIN_AGENT_TOOLS = [
  { code: 'read_attachment', label: '读取附件（read_attachment）' },
  { code: 'skill_load', label: '按需加载技能（skill_load）' },
] as const;

interface AgentPresetFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingPreset: AgentPresetListItem | null;
  readonly skills: readonly AdminSkillDto[];
  readonly profileKeys: readonly string[];
  readonly onSaved: () => void;
}

/** 管理端数字员工新建（含首版能力编排）与基础信息编辑抽屉 */
export function AgentPresetFormDrawer({
  open,
  onOpenChange,
  editingPreset,
  skills,
  profileKeys,
  onSaved,
}: AgentPresetFormDrawerProps) {
  const isEdit = Boolean(editingPreset);
  const [name, setName] = useState('');
  const [agentCode, setAgentCode] = useState('');
  const [icon, setIcon] = useState(`${MECHA_ICON_PREFIX}orchestrator`);
  const [category, setCategory] = useState('GROWTH');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<AgentPresetStatus>('ACTIVE');

  // 仅新建首版 v1 时填写
  const [systemPrompt, setSystemPrompt] = useState('');
  const [modelProfileKey, setModelProfileKey] = useState('chat.default');
  const [allowedTools, setAllowedTools] = useState<string[]>(['read_attachment', 'skill_load']);
  const [skillMode, setSkillMode] = useState<SkillBindingMode>('AUTO');
  const [boundSkillCodes, setBoundSkillCodes] = useState<string[]>([]);

  const [iconBusy, setIconBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setIconBusy(false);
    if (editingPreset) {
      setName(editingPreset.name);
      setAgentCode(editingPreset.agentCode);
      setIcon(editingPreset.icon ?? `${MECHA_ICON_PREFIX}${editingPreset.agentCode}`);
      setCategory(editingPreset.category ?? 'GENERAL');
      setDescription(editingPreset.description ?? '');
      setStatus(editingPreset.status ?? 'ACTIVE');
    } else {
      setName('');
      setAgentCode('');
      setIcon(`${MECHA_ICON_PREFIX}orchestrator`);
      setCategory('GROWTH');
      setDescription('');
      setStatus('ACTIVE');
      setSystemPrompt('');
      setModelProfileKey(profileKeys[0] ?? 'chat.default');
      setAllowedTools(['read_attachment', 'skill_load']);
      setSkillMode('AUTO');
      setBoundSkillCodes([]);
    }
  }, [open, editingPreset, profileKeys]);

  const toggleItem = (list: string[], value: string, checked: boolean) =>
    checked ? (list.includes(value) ? list : [...list, value]) : list.filter((item) => item !== value);

  const handleSubmit = async () => {
    if (iconBusy || saving) return;
    if (!name.trim()) {
      setErrorMsg('请填写数字员工名称。');
      return;
    }
    if (!isEdit) {
      const parsed = AiAgentCodeSchema.safeParse(agentCode.trim());
      if (!parsed.success) {
        setErrorMsg(parsed.error.issues[0]?.message ?? '请检查员工编码格式');
        return;
      }
      if (!systemPrompt.trim()) {
        setErrorMsg('请填写首版工作指令（System Prompt）。');
        return;
      }
    }

    setSaving(true);
    setErrorMsg('');
    try {
      if (editingPreset) {
        await adminCapabilityApi.updatePreset(editingPreset.agentCode, {
          name: name.trim(),
          icon,
          category,
          description: description.trim(),
          status,
        });
        toast.success(`已更新数字员工「${name.trim()}」`);
      } else {
        await adminCapabilityApi.createPreset({
          agentCode: agentCode.trim(),
          name: name.trim(),
          icon,
          category,
          description: description.trim(),
          systemPrompt: systemPrompt.trim(),
          modelProfileKey: modelProfileKey.trim() || 'chat.default',
          allowedTools,
          boundSkillCodes: skillMode === 'AUTO' ? null : boundSkillCodes,
        });
        toast.success('已创建数字员工及 v1 草稿，可在「版本与发布」中上线');
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存数字员工失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const mergedProfiles = Array.from(new Set(['chat.default', ...profileKeys]));

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
      size="md"
      title={isEdit ? `编辑数字员工 · ${editingPreset?.name}` : '新建数字员工'}
      description={
        isEdit
          ? '调整形象、名称、领域分类与启停状态；Prompt 与技能变更请在「版本与发布」中操作。'
          : '配置形象、基础档案与首版能力草稿，发布正式版并挂载套餐后商家端可见。'
      }
      footer={
        <DrawerFormFooter
          onCancel={() => {
            if (!saving) onOpenChange(false);
          }}
          onSubmit={() => void handleSubmit()}
          submitLabel={isEdit ? '保存更改' : '创建并保存 v1 草稿'}
          loading={saving || iconBusy}
        />
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <AgentMechaIconPicker
          value={icon}
          onChange={setIcon}
          onBusy={setIconBusy}
          previewName={name}
          roleCode={editingPreset?.agentCode ?? (agentCode || 'orchestrator')}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField id="agent-preset-name" label="员工名称">
            {(field) => (
              <TextInput
                {...field}
                autoComplete="off"
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：私域复购运营官"
              />
            )}
          </FormField>

          <FormField
            id="agent-preset-code"
            label="员工编码"
            description={isEdit ? '创建后不可修改' : '2–64 位小写字母、数字或下划线'}
          >
            {(field) => (
              <TextInput
                {...field}
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                disabled={isEdit}
                value={agentCode}
                onChange={(e) => setAgentCode(e.target.value)}
                placeholder="例如：repurchase_ops"
              />
            )}
          </FormField>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="所属领域">
            {() => (
              <SelectInput
                value={category}
                onValueChange={setCategory}
                options={[...AGENT_CATEGORY_OPTIONS]}
              />
            )}
          </FormField>

          {isEdit ? (
            <FormField label="运行状态">
              {() => (
                <SelectInput
                  disabled={Boolean(editingPreset?.isProtected)}
                  value={status}
                  onValueChange={(v) => setStatus(v as AgentPresetStatus)}
                  options={[
                    { value: 'ACTIVE', label: '已启用' },
                    { value: 'DISABLED', label: '已停用' },
                  ]}
                />
              )}
            </FormField>
          ) : (
            <FormField label="模型路由策略">
              {() => (
                <SelectInput
                  value={modelProfileKey}
                  onValueChange={setModelProfileKey}
                  options={mergedProfiles.map((k) => ({ value: k, label: k }))}
                />
              )}
            </FormField>
          )}
        </div>

        <FormField id="agent-preset-desc" label="职责简介">
          {(field) => (
            <Textarea
              {...field}
              rows={2}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="面向商家展示的职责说明（建议 1–2 句话）"
            />
          )}
        </FormField>

        {!isEdit ? (
          <>
            <Divider />
            <FormField id="agent-preset-prompt" label="首版工作指令（System Prompt）">
              {(field) => (
                <Textarea
                  {...field}
                  rows={5}
                  maxLength={20000}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="定义该数字员工的角色定位、工作边界、回复风格与合规约束…"
                />
              )}
            </FormField>

            <div className="space-y-2">
              <Text as="p" size="label" weight="medium">
                内置工具权限
              </Text>
              <div className="flex flex-wrap gap-4">
                {BUILTIN_AGENT_TOOLS.map((tool) => (
                  <Checkbox
                    key={tool.code}
                    label={tool.label}
                    checked={allowedTools.includes(tool.code)}
                    onCheckedChange={(checked) =>
                      setAllowedTools((prev) => toggleItem(prev, tool.code, Boolean(checked)))
                    }
                  />
                ))}
              </div>
            </div>

            <AgentSkillBindingField
              mode={skillMode}
              selectedCodes={boundSkillCodes}
              skills={skills}
              onModeChange={setSkillMode}
              onSelectedCodesChange={setBoundSkillCodes}
              onNavigateAway={() => onOpenChange(false)}
            />
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
