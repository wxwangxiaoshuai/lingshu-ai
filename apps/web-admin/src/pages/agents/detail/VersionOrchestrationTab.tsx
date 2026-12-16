import {
  AGENT_BUILTIN_TOOL_CATALOG,
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_CONNECTOR_POLICY_MODES,
  AGENT_KB_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODES,
  CONNECTOR_CAPABILITY_CATEGORIES,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  KB_BIZ_SCOPE_CATEGORIES,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  type AgentBuiltinToolCode,
  type AgentConnectorPolicyMode,
  type AgentKbPolicyMode,
  type AgentPresetDto,
  type AgentPresetListItem,
  type AgentPresetVersionDto,
  type ChatRoutingProfileSummaryDto,
  type ConnectorCapabilityCategory,
  type HitlActionCatalogDto,
  type KbBizScopeCategory,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Checkbox,
  EmptyState,
  FormField,
  InlineCallout,
  linkClassName,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  Textarea,
  TextInput,
} from '@lingshu/ui';
import { CopyPlus, FlaskConical, GitCompare, Plus, Rocket, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { AdminSkillDto } from '../../../api/capability-api';
import { AdvancedGovernanceAccordion } from './AdvancedGovernanceAccordion';
import { formatShortDateTime, VERSION_STATUS_META } from './agent-category';
import type { DraftAutoSaveController, EditableVersionFormState } from './useDraftAutoSave';

export interface VersionOrchestrationTabProps {
  readonly preset: AgentPresetDto;
  readonly versions: readonly AgentPresetVersionDto[];
  readonly selectedVersion: AgentPresetVersionDto | null;
  readonly existingDraft: AgentPresetVersionDto | null;
  readonly form: EditableVersionFormState | null;
  readonly autoSave: DraftAutoSaveController;
  readonly chatProfiles: readonly ChatRoutingProfileSummaryDto[];
  readonly hitlCatalog: HitlActionCatalogDto | null;
  readonly skills: readonly AdminSkillDto[];
  readonly allPresets: readonly AgentPresetListItem[];
  readonly canManage: boolean;
  readonly onSelectVersion: (ver: AgentPresetVersionDto) => void;
  readonly onFormChange: (next: EditableVersionFormState, mode: 'DEBOUNCED' | 'IMMEDIATE') => void;
  readonly onOpenTestRun: (version: number) => void;
  readonly onOpenCompare: (version: number) => void;
  readonly onOpenPublish: (ver: AgentPresetVersionDto) => void;
  readonly onOpenCanary: (ver: AgentPresetVersionDto) => void;
  readonly onCreateDraft: (cloneFromVersion?: number) => Promise<void>;
  readonly onDeleteDraft: (ver: AgentPresetVersionDto) => Promise<void>;
  readonly onReloadFromServer: () => Promise<void>;
}

const CORE_TOOLS = AGENT_BUILTIN_TOOL_CATALOG.filter((t) => t.category === 'CORE');
const COLLAB_TOOLS = AGENT_BUILTIN_TOOL_CATALOG.filter((t) => t.category === 'COLLABORATION');

/** Tab 1：版本与能力编排（左侧版本列表 + 右侧吸顶操作条 + 常规编排 + 高级治理折叠区） */
export function VersionOrchestrationTab({
  preset,
  versions,
  selectedVersion,
  existingDraft,
  form,
  autoSave,
  chatProfiles,
  hitlCatalog,
  skills,
  allPresets,
  canManage,
  onSelectVersion,
  onFormChange,
  onOpenTestRun,
  onOpenCompare,
  onOpenPublish,
  onOpenCanary,
  onCreateDraft,
  onDeleteDraft,
  onReloadFromServer,
}: VersionOrchestrationTabProps) {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [creatingDraft, setCreatingDraft] = useState(false);

  const handleCreateDraftClick = async (cloneFromVersion?: number) => {
    setCreatingDraft(true);
    try {
      await onCreateDraft(cloneFromVersion);
    } finally {
      setCreatingDraft(false);
    }
  };

  // 仅未灰度草稿，或无草稿时的正式版（首次修改自动派生草稿）可编辑
  const isEditable =
    canManage &&
    selectedVersion !== null &&
    (selectedVersion.status === 'DRAFT' ||
      (selectedVersion.status === 'PUBLISHED' && existingDraft === null));

  const peerAgents = allPresets.filter((p) => p.agentCode !== preset.agentCode);
  const selectedProfile = form ? chatProfiles.find((p) => p.profileKey === form.modelProfileKey) : undefined;

  const toggleTool = (code: AgentBuiltinToolCode, checked: boolean) => {
    if (!form) return;
    const nextTools = checked
      ? ([...new Set([...form.allowedTools, code])] as AgentBuiltinToolCode[])
      : form.allowedTools.filter((c) => c !== code);
    onFormChange({ ...form, allowedTools: nextTools }, 'IMMEDIATE');
  };

  const toggleTargetCode = (
    field: 'delegateTargetCodes' | 'handoffTargetCodes',
    code: string,
    checked: boolean,
  ) => {
    if (!form) return;
    const current = form[field] ?? [];
    const next = checked ? [...new Set([...current, code])] : current.filter((c) => c !== code);
    onFormChange({ ...form, [field]: next.length > 0 ? next : null }, 'IMMEDIATE');
  };

  const toggleSkill = (skillCode: string, checked: boolean) => {
    if (!form) return;
    const current = form.boundSkillCodes ?? [];
    const next = checked ? [...new Set([...current, skillCode])] : current.filter((c) => c !== skillCode);
    const nextBound = next.length > 0 ? next : null;
    // 取消绑定且仍处于白名单模式时，同步移出精选招式，避免出现未绑定却展示的“幽灵精选”
    const nextFeatured =
      !checked && nextBound !== null && form.featuredSkillCodes
        ? form.featuredSkillCodes.filter((c) => c !== skillCode)
        : form.featuredSkillCodes;
    onFormChange(
      {
        ...form,
        boundSkillCodes: nextBound,
        featuredSkillCodes: nextFeatured && nextFeatured.length > 0 ? nextFeatured : null,
      },
      'IMMEDIATE',
    );
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_1fr]">
      {/* 左侧版本列表 */}
      <Surface tone="plain" border="hairline" radius="lg" padding="sm" className="space-y-2 self-start">
        <div className="flex items-center justify-between px-2 py-1">
          <Text as="h3" size="label" weight="semibold">
            版本列表（{versions.length}）
          </Text>
          {existingDraft ? (
            <Tag tone="yellow">草稿 v{existingDraft.version}</Tag>
          ) : null}
        </div>
        <div className="space-y-1.5">
          {versions.map((ver) => {
            const meta = VERSION_STATUS_META[ver.status];
            const isSelected = selectedVersion?.version === ver.version;
            return (
              <Button
                key={ver.id}
                type="button"
                variant={isSelected ? 'secondary' : 'ghost'}
                className="h-auto w-full justify-between px-3 py-2.5 text-left"
                onClick={() => onSelectVersion(ver)}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Text as="span" size="body" weight="semibold" mono>
                      v{ver.version}
                    </Text>
                    <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                  </div>
                  <Text as="p" size="label" tone="muted" className="truncate">
                    {formatShortDateTime(ver.updatedAt ?? ver.createdAt)}
                  </Text>
                </div>
              </Button>
            );
          })}
        </div>
      </Surface>

      {/* 右侧配置主区 */}
      {selectedVersion && form ? (
        <div className="space-y-5">
          {/* 吸顶版本操作条 */}
          <Surface
            tone="plain"
            border="hairline"
            radius="lg"
            padding="md"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Text as="span" size="heading" weight="semibold" mono>
                v{selectedVersion.version}
              </Text>
              <StatusBadge tone={VERSION_STATUS_META[selectedVersion.status].tone}>
                {VERSION_STATUS_META[selectedVersion.status].label}
              </StatusBadge>
              {autoSave.state === 'SAVING' ? (
                <Text as="span" size="label" tone="muted">
                  正在自动保存…
                </Text>
              ) : selectedVersion.status === 'DRAFT' ? (
                <Text as="span" size="label" tone="muted">
                  修订 r{selectedVersion.configRevision} · 修改静默自动保存
                </Text>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canManage ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpenTestRun(selectedVersion.version)}
                >
                  <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                  试跑此版本
                </Button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onOpenCompare(selectedVersion.version)}
              >
                <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
                版本对比
              </Button>
              {canManage && selectedVersion.status === 'DRAFT' ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteDialogOpen(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    删除草稿
                  </Button>
                  {preset.publishedVersion !== null ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => onOpenCanary(selectedVersion)}
                    >
                      开启灰度
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => onOpenPublish(selectedVersion)}
                  >
                    <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                    发布正式版
                  </Button>
                </>
              ) : null}
              {canManage && selectedVersion.status === 'CANARY' ? (
                <>
                  {!existingDraft ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={creatingDraft}
                      onClick={() => void handleCreateDraftClick(selectedVersion.version)}
                    >
                      <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      基于此版新建草稿
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenCanary(selectedVersion)}
                  >
                    管理灰度
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => onOpenPublish(selectedVersion)}
                  >
                    全量发布
                  </Button>
                </>
              ) : null}
              {canManage && selectedVersion.status === 'ARCHIVED' ? (
                <>
                  {!existingDraft ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={creatingDraft}
                      onClick={() => void handleCreateDraftClick(selectedVersion.version)}
                    >
                      <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      基于此版新建草稿
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => onOpenPublish(selectedVersion)}
                  >
                    回滚为此版本
                  </Button>
                </>
              ) : null}
            </div>
          </Surface>

          {/* 自动保存冲突 / 错误横幅 */}
          {autoSave.state === 'CONFLICT' || autoSave.state === 'ERROR' ? (
            <InlineCallout tone="error">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {autoSave.state === 'CONFLICT' ? '检测到并发编辑冲突：' : '自动保存失败：'}
                  {autoSave.errorMessage ?? '请核对后重试。'}
                </span>
                {autoSave.state === 'CONFLICT' ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void onReloadFromServer()}>
                    重新加载最新版本
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => void autoSave.retrySave()}>
                    重试保存
                  </Button>
                )}
              </div>
            </InlineCallout>
          ) : null}

          {/* 只读/锁定态提示 */}
          {!isEditable ? (
            <InlineCallout tone="info">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {!canManage
                    ? '当前账号为只读权限，可查看全量编排配置与版本差异。'
                    : selectedVersion.status === 'CANARY'
                      ? '灰度期间版本已锁定，如需调整请先关闭灰度并归档后再迭代。'
                      : selectedVersion.status === 'PUBLISHED' && existingDraft
                        ? `当前已有进行中的草稿 v${existingDraft.version}，每位数字员工全平台最多保留 1 份草稿。`
                        : '历史归档版本不可修改，如需恢复可点击右上角「回滚为此版本」。'}
                </span>
                {canManage && selectedVersion.status === 'PUBLISHED' && existingDraft ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onSelectVersion(existingDraft)}
                  >
                    前往草稿 v{existingDraft.version}
                  </Button>
                ) : null}
              </div>
            </InlineCallout>
          ) : selectedVersion.status === 'PUBLISHED' ? (
            <InlineCallout tone="info">
              线上正式版严格不可变，您对任意字段的首次有效修改将自动派生一份新草稿并静默保存。
            </InlineCallout>
          ) : null}

          {/* 常规编排卡片 */}
          <Surface tone="plain" border="hairline" radius="lg" padding="lg" className="space-y-5">
            <FormField
              label="对话模型路由策略 *"
              description={selectedProfile ? `${selectedProfile.description || selectedProfile.capabilitiesSummary}` : undefined}
            >
              {(control) => (
                <div className="space-y-2">
                  <SelectInput
                    id={control.id}
                    value={form.modelProfileKey}
                    disabled={!isEditable}
                    options={(() => {
                      const activeOptions = chatProfiles
                        .filter((p) => p.status === 'ACTIVE')
                        .map((p) => ({
                          value: p.profileKey,
                          label: `${p.displayName} · ${p.capabilitiesSummary}`,
                        }));
                      const hasCurrent = activeOptions.some((o) => o.value === form.modelProfileKey);
                      if (!hasCurrent && form.modelProfileKey) {
                        const fallbackLabel = selectedProfile
                          ? `${selectedProfile.displayName}（已停用） · ${selectedProfile.capabilitiesSummary}`
                          : form.modelProfileKey;
                        return [{ value: form.modelProfileKey, label: fallbackLabel }, ...activeOptions];
                      }
                      return activeOptions.length > 0
                        ? activeOptions
                        : [{ value: form.modelProfileKey, label: form.modelProfileKey }];
                    })()}
                    onValueChange={(v) => onFormChange({ ...form, modelProfileKey: v }, 'IMMEDIATE')}
                  />
                  {selectedProfile && selectedProfile.status !== 'ACTIVE' ? (
                    <InlineCallout tone="warn">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>所选对话模型路由已停用，该版本暂不可发布或开启灰度。</span>
                        <Link to="/model-gateway" className={linkClassName({ tone: 'brand', underline: 'hover' })}>
                          前往模型网关
                        </Link>
                      </div>
                    </InlineCallout>
                  ) : selectedProfile && selectedProfile.status === 'ACTIVE' && selectedProfile.hasBoundModels === false ? (
                    <InlineCallout tone="warn">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>该对话模型路由尚未绑定可用模型，试跑与线上执行将失败，建议先完成模型绑定。</span>
                        <Link to="/model-gateway" className={linkClassName({ tone: 'brand', underline: 'hover' })}>
                          前往模型网关
                        </Link>
                      </div>
                    </InlineCallout>
                  ) : null}
                </div>
              )}
            </FormField>

            <FormField label="工作指令（System Prompt） *">
              {(control) => (
                <Textarea
                  {...control}
                  rows={8}
                  disabled={!isEditable}
                  value={form.systemPrompt}
                  onCompositionStart={() => {
                    autoSave.isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    autoSave.isComposingRef.current = false;
                    onFormChange(form, 'DEBOUNCED');
                  }}
                  onChange={(e) => onFormChange({ ...form, systemPrompt: e.target.value }, 'DEBOUNCED')}
                />
              )}
            </FormField>

            <FormField label="核心内置工具（5 项）">
              {() => (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {CORE_TOOLS.map((tool) => (
                    <Surface key={tool.code} tone="plain" border="hairline" radius="md" padding="sm" className="space-y-0.5">
                      <Checkbox
                        checked={form.allowedTools.includes(tool.code)}
                        disabled={!isEditable}
                        label={tool.label}
                        onCheckedChange={(c) => toggleTool(tool.code, Boolean(c))}
                      />
                      <Text as="p" size="label" tone="muted" className="pl-6">
                        {tool.description}
                      </Text>
                    </Surface>
                  ))}
                </div>
              )}
            </FormField>

            <FormField label="多员工协同工具与目标白名单（留空不限，内核禁止自调）">
              {() => (
                <div className="space-y-3">
                  {COLLAB_TOOLS.map((tool) => {
                    const enabled = form.allowedTools.includes(tool.code);
                    const field = tool.code === 'delegate_to_agent' ? 'delegateTargetCodes' : 'handoffTargetCodes';
                    const whitelist = form[field] ?? [];
                    return (
                      <Surface key={tool.code} tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                        <div>
                          <Checkbox
                            checked={enabled}
                            disabled={!isEditable}
                            label={`${tool.label}（${tool.code}）`}
                            onCheckedChange={(c) => toggleTool(tool.code, Boolean(c))}
                          />
                          <Text as="p" size="label" tone="muted" className="pl-6">
                            {tool.description}
                          </Text>
                        </div>
                        {enabled && peerAgents.length > 0 ? (
                          <div className="space-y-1.5 pl-6">
                            <Text as="p" size="label" tone="muted">
                              允许协同的目标员工（不勾选任何项表示不限，共已选 {whitelist.length} 位）：
                            </Text>
                            <div className="flex flex-wrap gap-3">
                              {peerAgents.map((peer) => {
                                const abnormal = peer.status !== 'ACTIVE' || peer.publishedVersion === null;
                                return (
                                  <div key={peer.agentCode} className="flex items-center gap-1">
                                    <Checkbox
                                      checked={whitelist.includes(peer.agentCode)}
                                      disabled={!isEditable}
                                      label={peer.name}
                                      onCheckedChange={(c) => toggleTargetCode(field, peer.agentCode, Boolean(c))}
                                    />
                                    {abnormal ? (
                                      <Tag tone="yellow">
                                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                                        未就绪
                                      </Tag>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ) : null}
                      </Surface>
                    );
                  })}
                </div>
              )}
            </FormField>

            {(() => {
              const isOrchestratorLocked =
                Boolean(preset.isProtected) ||
                preset.interactionMode === 'orchestrator_hub' ||
                preset.agentCode === 'orchestrator';

              const toggleConnectorCat = (cat: ConnectorCapabilityCategory, checked: boolean) => {
                const next = checked
                  ? Array.from(new Set([...form.connectorPolicy.allowedCategories, cat]))
                  : form.connectorPolicy.allowedCategories.filter((c) => c !== cat);
                onFormChange(
                  { ...form, connectorPolicy: { ...form.connectorPolicy, allowedCategories: next } },
                  'IMMEDIATE',
                );
              };

              const toggleKbScope = (scope: KbBizScopeCategory, checked: boolean) => {
                const next = checked
                  ? Array.from(new Set([...form.kbPolicy.recommendedBizScopes, scope]))
                  : form.kbPolicy.recommendedBizScopes.filter((s) => s !== scope);
                onFormChange(
                  { ...form, kbPolicy: { ...form.kbPolicy, recommendedBizScopes: next } },
                  'IMMEDIATE',
                );
              };

              const toggleFeaturedSkill = (code: string, checked: boolean) => {
                const current = form.featuredSkillCodes ?? [];
                const next = checked
                  ? Array.from(new Set([...current, code])).slice(0, 4)
                  : current.filter((c) => c !== code);
                onFormChange({ ...form, featuredSkillCodes: next.length > 0 ? next : null }, 'IMMEDIATE');
              };

              return (
                <div className="space-y-4">
                  {isOrchestratorLocked ? (
                    <InlineCallout tone="info">
                      AI 经营总管家为系统全局统筹中枢，已锁定「允许全部连接器」「检索全部知识库」「自动发现全部可用技能（含系统操作）」。
                    </InlineCallout>
                  ) : null}

                  <FormField
                    label="外部连接器权限上界"
                    description="运行时与门店已启用连接器及技能依赖强取交集，超界连接器禁止挂载。"
                  >
                    {() => (
                      <div className="space-y-2.5">
                        <SegmentedControl<AgentConnectorPolicyMode>
                          aria-label="连接器权限策略"
                          value={form.connectorPolicy.mode}
                          onValueChange={(mode) => {
                            if (!isEditable || isOrchestratorLocked) return;
                            onFormChange(
                              { ...form, connectorPolicy: { ...form.connectorPolicy, mode } },
                              'IMMEDIATE',
                            );
                          }}
                          options={AGENT_CONNECTOR_POLICY_MODES.map((m) => ({
                            value: m,
                            label: AGENT_CONNECTOR_POLICY_MODE_LABELS[m],
                            disabled: !isEditable || isOrchestratorLocked,
                          }))}
                        />
                        {form.connectorPolicy.mode === 'ALLOWLIST' && !isOrchestratorLocked ? (
                          <div className="flex flex-wrap gap-3">
                            {CONNECTOR_CAPABILITY_CATEGORIES.map((cat) => (
                              <Checkbox
                                key={cat}
                                checked={form.connectorPolicy.allowedCategories.includes(cat)}
                                disabled={!isEditable}
                                label={CONNECTOR_CAPABILITY_CATEGORY_LABELS[cat]}
                                onCheckedChange={(c) => toggleConnectorCat(cat, Boolean(c))}
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </FormField>

                  <FormField
                    label="知识库默认检索策略"
                    description="商家未在档案中做精准绑定时，按此默认策略自动分流知识库检索。"
                  >
                    {() => (
                      <div className="space-y-2.5">
                        <SegmentedControl<AgentKbPolicyMode>
                          aria-label="知识库默认策略"
                          value={form.kbPolicy.mode}
                          onValueChange={(mode) => {
                            if (!isEditable || isOrchestratorLocked) return;
                            onFormChange({ ...form, kbPolicy: { ...form.kbPolicy, mode } }, 'IMMEDIATE');
                          }}
                          options={AGENT_KB_POLICY_MODES.map((m) => ({
                            value: m,
                            label: AGENT_KB_POLICY_MODE_LABELS[m],
                            disabled: !isEditable || isOrchestratorLocked,
                          }))}
                        />
                        {form.kbPolicy.mode === 'SCOPED' && !isOrchestratorLocked ? (
                          <div className="flex flex-wrap gap-3">
                            {KB_BIZ_SCOPE_CATEGORIES.map((sc) => (
                              <Checkbox
                                key={sc}
                                checked={form.kbPolicy.recommendedBizScopes.includes(sc)}
                                disabled={!isEditable}
                                label={KB_BIZ_SCOPE_CATEGORY_LABELS[sc]}
                                onCheckedChange={(c) => toggleKbScope(sc, Boolean(c))}
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </FormField>

                  {skills.length > 0 && !isOrchestratorLocked ? (
                    <FormField
                      label="运行态绑定技能（不选表示不限）"
                      description="决定该员工运行时允许调用的平台 / 行业 SOP 技能，并在商家端「职业档案 · 技能与资料」中展示为已掌握技能。"
                    >
                      {() => (
                        <div className="flex flex-wrap gap-3">
                          {skills.map((sk) => (
                            <Checkbox
                              key={sk.skillCode}
                              checked={(form.boundSkillCodes ?? []).includes(sk.skillCode)}
                              disabled={!isEditable}
                              label={sk.title}
                              onCheckedChange={(c) => toggleSkill(sk.skillCode, Boolean(c))}
                            />
                          ))}
                        </div>
                      )}
                    </FormField>
                  ) : null}

                  {skills.length > 0 ? (() => {
                    const boundCodes = form.boundSkillCodes ?? [];
                    const hasExplicitBound = !isOrchestratorLocked && boundCodes.length > 0;
                    const nonSystemSkills = skills.filter((sk) => sk.category !== 'system_ops');
                    const candidateSkills = hasExplicitBound
                      ? nonSystemSkills.filter((sk) => boundCodes.includes(sk.skillCode))
                      : nonSystemSkills;
                    const featuredCodes = form.featuredSkillCodes ?? [];
                    if (candidateSkills.length === 0) return null;
                    return (
                      <FormField
                        label={`商家端精选招式展示（${featuredCodes.length}/4${hasExplicitBound ? ' · 仅从上方已绑定技能中选择' : ''}）`}
                        description={
                          hasExplicitBound
                            ? '用于商家端「AI 团队卡片」与「职业档案 · 能做什么」首屏展示；不选时自动按已绑定技能中带交付示例的条目兜底展示。'
                            : '当前未限制绑定技能，可在此指定最多 4 项招式展示于商家端「AI 团队卡片」与「职业档案 · 能做什么」首屏。'
                        }
                      >
                        {() => (
                          <div className="flex flex-wrap gap-3">
                            {candidateSkills.map((sk) => {
                              const isChecked = featuredCodes.includes(sk.skillCode);
                              const reachedMax = !isChecked && featuredCodes.length >= 4;
                              return (
                                <Checkbox
                                  key={`featured-${sk.skillCode}`}
                                  checked={isChecked}
                                  disabled={!isEditable || reachedMax}
                                  label={sk.title}
                                  onCheckedChange={(c) => toggleFeaturedSkill(sk.skillCode, Boolean(c))}
                                />
                              );
                            })}
                          </div>
                        )}
                      </FormField>
                    );
                  })() : null}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <FormField label="开始前需要什么 · 商家提供">
                      {(control) => (
                        <TextInput
                          {...control}
                          disabled={!isEditable}
                          maxLength={200}
                          value={form.profileGuide?.userProvides ?? ''}
                          placeholder="例如：门店卖点、活动时间与目标客群"
                          onChange={(e) =>
                            onFormChange(
                              {
                                ...form,
                                profileGuide: { ...form.profileGuide, userProvides: e.target.value },
                              },
                              'DEBOUNCED',
                            )
                          }
                        />
                      )}
                    </FormField>
                    <FormField label="开始前需要什么 · 参考资料">
                      {(control) => (
                        <TextInput
                          {...control}
                          disabled={!isEditable}
                          maxLength={200}
                          value={form.profileGuide?.dataScopeSummary ?? ''}
                          placeholder="例如：品牌产品手册、活动营销素材库"
                          onChange={(e) =>
                            onFormChange(
                              {
                                ...form,
                                profileGuide: { ...form.profileGuide, dataScopeSummary: e.target.value },
                              },
                              'DEBOUNCED',
                            )
                          }
                        />
                      )}
                    </FormField>
                    <FormField label="开始前需要什么 · 安全边界">
                      {(control) => (
                        <TextInput
                          {...control}
                          disabled={!isEditable}
                          maxLength={200}
                          value={form.profileGuide?.boundarySummary ?? ''}
                          placeholder="例如：对外发布与群发动作均需老板确认"
                          onChange={(e) =>
                            onFormChange(
                              {
                                ...form,
                                profileGuide: { ...form.profileGuide, boundarySummary: e.target.value },
                              },
                              'DEBOUNCED',
                            )
                          }
                        />
                      )}
                    </FormField>
                  </div>
                </div>
              );
            })()}

            <FormField label="版本变更说明（可选）">
              {(control) => (
                <TextInput
                  {...control}
                  disabled={!isEditable}
                  maxLength={300}
                  value={form.changeNote}
                  placeholder="简述本次调整的核心意图，便于版本对比与审计…"
                  onChange={(e) => onFormChange({ ...form, changeNote: e.target.value }, 'DEBOUNCED')}
                />
              )}
            </FormField>
          </Surface>

          {/* 高级运行治理（默认折叠） */}
          <AdvancedGovernanceAccordion
            harnessPolicy={form.harnessPolicy}
            hitlActionOverrides={form.hitlActionOverrides}
            hitlCatalog={hitlCatalog}
            readOnly={!isEditable}
            onPolicyChange={(nextPolicy, mode) =>
              onFormChange({ ...form, harnessPolicy: nextPolicy }, mode)
            }
            onHitlChange={(nextOverrides) =>
              onFormChange({ ...form, hitlActionOverrides: nextOverrides }, 'IMMEDIATE')
            }
          />
        </div>
      ) : (
        <Surface tone="plain" border="hairline" radius="lg" padding="lg">
          <EmptyState
            title="暂无版本配置"
            description="该数字员工当前没有任何草稿或正式版本，请先创建首版草稿以配置指令、工具与治理规则。"
            action={
              canManage ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={creatingDraft}
                  onClick={() => void handleCreateDraftClick()}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {creatingDraft ? '创建中…' : '创建首版草稿'}
                </Button>
              ) : undefined
            }
          />
        </Surface>
      )}

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={`确认删除草稿 v${selectedVersion?.version ?? ''}？`}
        description="删除后草稿配置及对应试跑会话的待审批卡片将失效，且该版本号不会再次复用。"
        confirmLabel="确认删除草稿"
        cancelLabel="取消"
        tone="danger"
        onConfirm={() => {
          if (selectedVersion) {
            void onDeleteDraft(selectedVersion).then(() => setDeleteDialogOpen(false));
          }
        }}
      />
    </div>
  );
}
