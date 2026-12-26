import { Link } from 'react-router';
import {
  AGENT_BUILTIN_TOOL_CATALOG,
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_CONNECTOR_POLICY_MODES,
  AGENT_KB_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODES,
  AgentWorkspaceEntrySchema,
  type AgentBuiltinToolCode,
  type AgentConnectorPolicyMode,
  type AgentInteractionMode,
  type AgentKbPolicyMode,
  type AgentPresetListItem,
  type AgentRoleCategory,
  type ChatRoutingProfileSummaryDto,
} from '@lingshu/shared';
import {
  AgentMechaIconPicker,
  AlertDialog,
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Switch,
  Text,
  Textarea,
  TextInput,
  linkClassName,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminCapabilityApi } from '../../../api/capability-api';
import { AGENT_CATEGORY_OPTIONS } from './agent-category';
import { AgentInteractionConfigFields } from './AgentInteractionConfigFields';

export interface AgentProfileModalProps {
  readonly open: boolean;
  readonly mode: 'create' | 'edit';
  readonly preset?: AgentPresetListItem | null;
  readonly chatProfiles: readonly ChatRoutingProfileSummaryDto[];
  readonly onClose: () => void;
  readonly onSaved: (agentCode: string, created: boolean) => void;
}

/** 居中模态弹窗：新建数字员工（成功后自动跳转详情页）或编辑基础档案（未保存关闭二次确认） */
export function AgentProfileModal({
  open,
  mode,
  preset,
  chatProfiles,
  onClose,
  onSaved,
}: AgentProfileModalProps) {
  const [agentCode, setAgentCode] = useState('');
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string | null>(null);
  const [category, setCategory] = useState<AgentRoleCategory>('CONTENT_GROWTH');
  const [description, setDescription] = useState('');
  const [active, setActive] = useState(true);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [modelProfileKey, setModelProfileKey] = useState('chat.standard');
  const [allowedTools, setAllowedTools] = useState<readonly AgentBuiltinToolCode[]>([
    'kb_search',
    'read_attachment',
    'skill_load',
  ]);
  const [connectorPolicyMode, setConnectorPolicyMode] = useState<AgentConnectorPolicyMode>('ALLOWLIST');
  const [kbPolicyMode, setKbPolicyMode] = useState<AgentKbPolicyMode>('SCOPED');
  const [interactionMode, setInteractionMode] = useState<AgentInteractionMode>('orchestrator_delegated');
  const [delegationPrompt, setDelegationPrompt] = useState('');
  const [workspaceRoutePath, setWorkspaceRoutePath] = useState('');
  const [workspaceActionLabel, setWorkspaceActionLabel] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const activeChatProfiles = chatProfiles.filter((p) => p.status === 'ACTIVE');
  const isProtectedOrchestrator =
    mode === 'edit' && Boolean(preset && (preset.isProtected || preset.agentCode === 'orchestrator'));

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && preset) {
      setAgentCode(preset.agentCode);
      setName(preset.name);
      setIcon(preset.icon ?? null);
      setCategory(preset.category ?? 'CONTENT_GROWTH');
      setDescription(preset.description ?? '');
      setActive((preset.status ?? 'ACTIVE') === 'ACTIVE');
      setInteractionMode(preset.interactionMode ?? 'orchestrator_delegated');
      setDelegationPrompt(preset.delegationPrompt ?? '');
      setWorkspaceRoutePath(preset.workspaceEntry?.routePath ?? '');
      setWorkspaceActionLabel(preset.workspaceEntry?.actionLabel ?? '');
    } else {
      setAgentCode('');
      setName('');
      setIcon('mecha:orchestrator');
      setCategory('CONTENT_GROWTH');
      setConnectorPolicyMode('ALLOWLIST');
      setKbPolicyMode('SCOPED');
      setDescription('');
      setActive(true);
      setSystemPrompt('');
      setModelProfileKey(activeChatProfiles[0]?.profileKey ?? 'chat.standard');
      setAllowedTools(['kb_search', 'read_attachment', 'skill_load']);
      setConnectorPolicyMode('ALLOWLIST');
      setKbPolicyMode('SCOPED');
      setInteractionMode('orchestrator_delegated');
      setDelegationPrompt('');
      setWorkspaceRoutePath('');
      setWorkspaceActionLabel('');
    }
    setDirty(false);
    setConfirmDiscard(false);
  }, [open, mode, preset]);

  const requestClose = () => {
    if (dirty && !saving) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const toggleTool = (code: AgentBuiltinToolCode, checked: boolean) => {
    setDirty(true);
    setAllowedTools((prev) => (checked ? [...new Set([...prev, code])] : prev.filter((c) => c !== code)));
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast.error('请填写数字员工名称');
      return;
    }
    if (mode === 'create') {
      if (!/^[a-z][a-z0-9_]{1,63}$/.test(agentCode.trim())) {
        toast.error('员工编码须为 2~64 位小写字母、数字或下划线且以字母开头');
        return;
      }
      if (!systemPrompt.trim()) {
        toast.error('请填写初始工作指令（System Prompt）');
        return;
      }
    }

    let interactionPatch:
      | {
          readonly interactionMode: AgentInteractionMode;
          readonly delegationPrompt: string | null;
          readonly workspaceEntry: { readonly routePath: string; readonly actionLabel: string } | null;
        }
      | undefined;

    if (!isProtectedOrchestrator) {
      if (interactionMode === 'dedicated_workspace') {
        const parsedEntry = AgentWorkspaceEntrySchema.safeParse({
          routePath: workspaceRoutePath,
          actionLabel: workspaceActionLabel,
        });
        if (!parsedEntry.success) {
          toast.error(parsedEntry.error.issues[0]?.message ?? '请填写合法的专属空间路由与入口按钮文案');
          return;
        }
        interactionPatch = {
          interactionMode: 'dedicated_workspace',
          delegationPrompt: null,
          workspaceEntry: parsedEntry.data,
        };
      } else {
        interactionPatch = {
          interactionMode: 'orchestrator_delegated',
          delegationPrompt: delegationPrompt.trim() || null,
          workspaceEntry: null,
        };
      }
    }

    setSaving(true);
    try {
      if (mode === 'create') {
        const res = await adminCapabilityApi.createPreset({
          agentCode: agentCode.trim(),
          name: name.trim(),
          icon,
          category,
          description: description.trim(),
          systemPrompt: systemPrompt.trim(),
          modelProfileKey,
          allowedTools,
          connectorPolicy: { mode: connectorPolicyMode, allowedCategories: [], allowedConnectorIds: [] },
          kbPolicy: { mode: kbPolicyMode, recommendedBizScopes: [], recommendedPlatformKbIds: [] },
          ...(interactionPatch ?? {}),
        });
        toast.success(`已创建数字员工「${res.preset.name}」，正在进入编排工作台`);
        onSaved(res.preset.agentCode, true);
      } else if (preset) {
        await adminCapabilityApi.updatePreset(preset.agentCode, {
          name: name.trim(),
          icon,
          category,
          description: description.trim(),
          ...(preset.isProtected ? {} : { status: active ? 'ACTIVE' : 'DISABLED' }),
          ...(interactionPatch ?? {}),
        });
        toast.success('已保存基础档案');
        onSaved(preset.agentCode, false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
        title={mode === 'create' ? '新建数字员工' : '编辑基础档案'}
        description={
          mode === 'create'
            ? '填写基础档案与初始草稿 v1 能力配置，创建后将直接进入详情工作台。'
            : '修改名称、形象、领域、简介与运行状态，变更立即生效。'
        }
        size="lg"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={requestClose} disabled={saving}>
              取消
            </Button>
            <Button type="button" variant="primary" onClick={() => void handleSubmit()} disabled={saving}>
              {saving ? '保存中…' : mode === 'create' ? '创建并进入编排' : '保存基础档案'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="数字员工形象">
            {() => (
              <AgentMechaIconPicker
                value={icon ?? ''}
                onChange={(next) => {
                  setIcon(next);
                  setDirty(true);
                }}
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FormField label="显示名称 *">
              {(control) => (
                <TextInput
                  {...control}
                  name="name"
                  autoComplete="off"
                  value={name}
                  maxLength={64}
                  placeholder="例如：私域成交顾问…"
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                />
              )}
            </FormField>
            <FormField
              label={mode === 'create' ? '员工编码 *' : '员工编码'}
              description={mode === 'edit' ? '创建后不可修改' : '2~64 位小写字母/数字/下划线'}
            >
              {(control) => (
                <TextInput
                  {...control}
                  name="agentCode"
                  autoComplete="off"
                  spellCheck={false}
                  value={agentCode}
                  disabled={mode === 'edit'}
                  maxLength={64}
                  placeholder="例如：private_sales_advisor…"
                  onChange={(e) => {
                    setAgentCode(e.target.value);
                    setDirty(true);
                  }}
                />
              )}
            </FormField>
          </div>

          <FormField label="所属领域">
            {(control) => (
              <SelectInput
                id={control.id}
                value={category}
                options={AGENT_CATEGORY_OPTIONS}
                onValueChange={(v) => {
                  setCategory(v as AgentRoleCategory);
                  setDirty(true);
                }}
              />
            )}
          </FormField>

          <FormField label={`简介（${description.length}/500）`}>
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                maxLength={500}
                value={description}
                placeholder="简要说明该数字员工的核心职责与适用场景…"
                onChange={(e) => {
                  setDescription(e.target.value);
                  setDirty(true);
                }}
              />
            )}
          </FormField>

          <AgentInteractionConfigFields
            isProtectedOrchestrator={isProtectedOrchestrator}
            agentName={name}
            interactionMode={interactionMode}
            delegationPrompt={delegationPrompt}
            workspaceRoutePath={workspaceRoutePath}
            workspaceActionLabel={workspaceActionLabel}
            onInteractionModeChange={(next) => {
              setInteractionMode(next);
              setDirty(true);
            }}
            onDelegationPromptChange={(next) => {
              setDelegationPrompt(next);
              setDirty(true);
            }}
            onWorkspaceRoutePathChange={(next) => {
              setWorkspaceRoutePath(next);
              setDirty(true);
            }}
            onWorkspaceActionLabelChange={(next) => {
              setWorkspaceActionLabel(next);
              setDirty(true);
            }}
          />

          {mode === 'edit' && preset && !preset.isProtected ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Text as="p" size="body" weight="medium">
                    运行状态
                  </Text>
                  <Text as="p" size="label" tone="muted">
                    停用后商家端将不可发起新会话，平台管理端仍可继续配置与试跑。
                  </Text>
                </div>
                <Switch
                  checked={active}
                  aria-label="切换运行状态"
                  onCheckedChange={(checked) => {
                    setActive(checked);
                    setDirty(true);
                  }}
                />
              </div>
              {!active ? (
                <InlineCallout tone="warn">
                  当前为停用状态：商家端新建对话入口与协同调用均无法命中该员工，历史会话仅保留只读记录。
                </InlineCallout>
              ) : null}
            </div>
          ) : null}

          {mode === 'create' ? (
            <>
              <FormField label="默认对话模型路由 *">
                {(control) => {
                  const selectedChatProfile = activeChatProfiles.find((p) => p.profileKey === modelProfileKey);
                  return (
                    <div className="space-y-2">
                      <SelectInput
                        id={control.id}
                        value={modelProfileKey}
                        options={
                          activeChatProfiles.length > 0
                            ? activeChatProfiles.map((p) => ({
                                value: p.profileKey,
                                label: `${p.displayName} · ${p.capabilitiesSummary}${p.hasBoundModels === false ? '（未绑定模型）' : ''}`,
                              }))
                            : [{ value: 'chat.standard', label: '标准经营对话（chat.standard）' }]
                        }
                        onValueChange={(v) => {
                          setModelProfileKey(v);
                          setDirty(true);
                        }}
                      />
                      {selectedChatProfile && selectedChatProfile.hasBoundModels === false ? (
                        <InlineCallout tone="warn">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span>该策略在模型网关尚未绑定模型，发布或试跑前请先完成绑定</span>
                            <Link
                              to={`/model-gateway?tab=profiles&profileKey=${encodeURIComponent(modelProfileKey)}`}
                              className={linkClassName({ tone: 'brand', underline: 'hover' })}
                            >
                              前往模型网关配置
                            </Link>
                          </div>
                        </InlineCallout>
                      ) : null}
                    </div>
                  );
                }}
              </FormField>

              <FormField label="初始工作指令（System Prompt） *">
                {(control) => (
                  <Textarea
                    {...control}
                    rows={5}
                    value={systemPrompt}
                    placeholder="定义该数字员工的角色、工作流程、语气与合规边界…"
                    onChange={(e) => {
                      setSystemPrompt(e.target.value);
                      setDirty(true);
                    }}
                  />
                )}
              </FormField>

              <FormField label="初始内置与协同工具">
                {() => (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {AGENT_BUILTIN_TOOL_CATALOG.filter((t) => t.code !== 'connector_load').map((tool) => (
                      <Checkbox
                        key={tool.code}
                        checked={allowedTools.includes(tool.code)}
                        label={`${tool.label}（${tool.code}）`}
                        onCheckedChange={(checked) => toggleTool(tool.code, Boolean(checked))}
                      />
                    ))}
                  </div>
                )}
              </FormField>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="初始连接器权限策略">
                  {(control) => (
                    <SelectInput
                      id={control.id}
                      value={connectorPolicyMode}
                      options={AGENT_CONNECTOR_POLICY_MODES.map((m) => ({
                        value: m,
                        label: AGENT_CONNECTOR_POLICY_MODE_LABELS[m],
                      }))}
                      onValueChange={(v) => {
                        setConnectorPolicyMode(v as AgentConnectorPolicyMode);
                        setDirty(true);
                      }}
                    />
                  )}
                </FormField>
                <FormField label="初始知识库默认策略">
                  {(control) => (
                    <SelectInput
                      id={control.id}
                      value={kbPolicyMode}
                      options={AGENT_KB_POLICY_MODES.map((m) => ({
                        value: m,
                        label: AGENT_KB_POLICY_MODE_LABELS[m],
                      }))}
                      onValueChange={(v) => {
                        setKbPolicyMode(v as AgentKbPolicyMode);
                        setDirty(true);
                      }}
                    />
                  )}
                </FormField>
              </div>
            </>
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="放弃未保存的修改？"
        description="关闭弹窗将丢失当前未保存的档案内容。"
        confirmLabel="放弃并关闭"
        cancelLabel="继续编辑"
        tone="danger"
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />
    </>
  );
}
