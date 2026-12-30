import { MerchantApiError } from '../../api-client.js';
import {
  AGENT_ROLE_CATEGORY_LABELS,
  findOfficialConnectorTemplate,
  MERCHANT_FILTERABLE_AGENT_ROLE_CATEGORIES,
  type AgentDossierDto,
  type AgentRoleCategory,
  type ConnectorDto,
  type DossierProgressiveTrustItemDto,
  type DossierRecommendedTemplateDto,
  type FeaturedSkillCardDto,
  type MerchantAgentTeamItemDto,
  type OfficialConnectorTemplateSpec,
  type StoreId,
} from '@lingshu/shared';
import {
  AgentCollabStage,
  AgentDossierModal,
  AgentTeamBoard,
  AgentTeamCard,
  AlertDialog,
  Button,
  EmptyState,
  SegmentedControl,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Bot } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { ConnectorTemplateConfigModal } from './ConnectorTemplateConfigModal';
import { ConnectorUpgradeGuideModal } from './ConnectorUpgradeGuideModal';
import { resolveTeamCardAction } from './team-card-rules';

interface AgentsPresetsTabProps {
  readonly presets: readonly MerchantAgentTeamItemDto[];
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly canManageTeam?: boolean;
  readonly canViewBilling: boolean;
  readonly onJumpConnector?: (connectorId: string) => void;
  readonly onRefresh?: () => void;
}

type RoleFilterValue = 'ALL' | AgentRoleCategory;

/** 商家端「数字员工」Tab：总管家 Hero + 职责筛选/搜索 + Top 3 招式卡片 + 4 Tab 真数据职业档案弹窗 */
export function AgentsPresetsTab({
  presets,
  canManageTeam = false,
  canViewBilling,
  onRefresh,
}: AgentsPresetsTabProps) {
  const navigate = useNavigate();
  const [roleFilter, setRoleFilter] = useState<RoleFilterValue>('ALL');
  const [keyword, setKeyword] = useState('');

  const [dossierOpen, setDossierOpen] = useState(false);
  const [dossierAgentCode, setDossierAgentCode] = useState<string | null>(null);
  const [dossier, setDossier] = useState<AgentDossierDto | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [dossierError, setDossierError] = useState<string | null>(null);

  const [revokingTarget, setRevokingTarget] = useState<{
    readonly item: DossierProgressiveTrustItemDto;
    readonly agentCode: string;
  } | null>(null);
  const [revokingBusy, setRevokingBusy] = useState(false);
  const [templateConnectTarget, setTemplateConnectTarget] = useState<{
    readonly template: OfficialConnectorTemplateSpec;
    readonly agentCode: string;
    readonly agentName: string;
  } | null>(null);
  const [upgradeTemplate, setUpgradeTemplate] = useState<DossierRecommendedTemplateDto | null>(null);

  const currentAgent = useRef('');
  const generation = useRef(0);
  const loadDossier = useCallback(async (agentCode: string) => {
    if (currentAgent.current !== agentCode) return;
    const request = ++generation.current;
    setDossierLoading(true);
    setDossierError(null);
    try {
      const data = await merchantAgentApi.getPresetDossier(agentCode);
      if (request === generation.current) setDossier(data);
    } catch (err) {
      if (request !== generation.current) return;
      const message = err instanceof Error ? err.message : '加载数字员工职业档案失败';
      setDossierError(err instanceof MerchantApiError && err.httpStatus === 429
        ? '查看档案过于频繁，请稍后重新加载。' : message);
    } finally {
      if (request === generation.current) setDossierLoading(false);
    }
  }, []);

  const openDossier = useCallback(
    (agentCode: string) => {
      currentAgent.current = agentCode;
      setDossierAgentCode(agentCode);
      setDossier(null);
      setDossierOpen(true);
      void loadDossier(agentCode);
    },
    [loadDossier],
  );

  const orchestrator = presets.find((a) => a.interactionMode === 'orchestrator_hub') ?? null;
  const specialistAgents = useMemo(
    () => (orchestrator ? presets.filter((a) => a.agentCode !== orchestrator.agentCode) : presets),
    [orchestrator, presets],
  );

  const filteredSpecialists = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return specialistAgents.filter((agent) => {
      if (roleFilter !== 'ALL' && agent.roleCategory !== roleFilter) return false;
      if (!kw) return true;
      const inName = agent.name.toLowerCase().includes(kw) || agent.description.toLowerCase().includes(kw);
      const inSkill = (agent.featuredSkills ?? []).some((s) => s.title.toLowerCase().includes(kw));
      return inName || inSkill;
    });
  }, [specialistAgents, roleFilter, keyword]);

  if (presets.length === 0) {
    return (
      <EmptyState
        icon={<Bot className="h-6 w-6" aria-hidden="true" />}
        title="暂无可用数字员工"
        description="刷新页面或前往 AI 经营总管家直接下达任务。"
      />
    );
  }

  const allIncluded =
    specialistAgents.length > 0 && specialistAgents.every((a) => a.accessDecision === 'INCLUDED');

  const filterOptions: Array<{ readonly value: RoleFilterValue; readonly label: string }> = [
    { value: 'ALL', label: `全部 (${specialistAgents.length})` },
    ...MERCHANT_FILTERABLE_AGENT_ROLE_CATEGORIES.map((cat) => {
      const count = specialistAgents.filter((a) => a.roleCategory === cat).length;
      return { value: cat as RoleFilterValue, label: `${AGENT_ROLE_CATEGORY_LABELS[cat]} (${count})` };
    }),
  ];

  const handleTrySkill = (skill: FeaturedSkillCardDto) => {
    setDossierOpen(false);
    void navigate('/workbench', {
      state: {
        prefillPrompt: skill.starterPrompt || `请使用「${skill.title}」帮我完成这项任务：`,
        prefillSkillCodes: [skill.skillCode],
      },
    });
  };

  const handleDossierPrimaryAction = (data: AgentDossierDto) => {
    setDossierOpen(false);
    if (data.header.isOrchestrator) {
      void navigate('/workbench');
      return;
    }
    if (data.header.interactionMode === 'dedicated_workspace' && data.header.workspaceEntry) {
      void navigate(data.header.workspaceEntry.routePath);
      return;
    }
    void navigate('/workbench', {
      state: data.header.delegationPrompt ? { prefillPrompt: data.header.delegationPrompt } : undefined,
    });
  };

  const handleSaveKbBinding = async (agentCode: string, boundKbIds: readonly string[]) => {
    try {
      await merchantAgentApi.updatePresetBinding(agentCode, { boundKbIds });
      toast.success(boundKbIds.length > 0 ? '已更新数字员工知识库绑定' : '已恢复平台默认知识库策略');
      await loadDossier(agentCode);
      onRefresh?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存知识库绑定失败');
    }
  };

  const handleSaveConnectorBinding = async (
    agentCode: string,
    boundConnectorIds: readonly string[] | null,
  ) => {
    try {
      await merchantAgentApi.updatePresetBinding(agentCode, { boundConnectorIds });
      toast.success('已更新数字员工外部工具装备');
      await loadDossier(agentCode);
      onRefresh?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存外部工具装备失败');
    }
  };

  const handleConnectTemplate = (
    tpl: DossierRecommendedTemplateDto,
    currentDossier: AgentDossierDto,
  ) => {
    if (tpl.requiresUpgrade) {
      setUpgradeTemplate(tpl);
      return;
    }
    const spec = findOfficialConnectorTemplate(tpl.templateCode);
    if (!spec) return;
    setTemplateConnectTarget({
      template: spec,
      agentCode: currentDossier.header.agentCode,
      agentName: currentDossier.header.name,
    });
  };

  const handleConfirmRevokeTrust = async () => {
    if (!revokingTarget) return;
    setRevokingBusy(true);
    try {
      await merchantAgentApi.setProgressiveTrust({
        storeId: (revokingTarget.item.storeId as StoreId | null) ?? undefined,
        agentCode: revokingTarget.agentCode,
        actionType: revokingTarget.item.actionType,
        upgradedToAuto: false,
      });
      toast.success(`已收回「${revokingTarget.item.actionLabel}」自动信任`);
      const code = revokingTarget.agentCode;
      setRevokingTarget(null);
      await loadDossier(code);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '收回自动信任失败');
    } finally {
      setRevokingBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {orchestrator ? (
        <AgentCollabStage
          title={orchestrator.name || 'AI 经营总管家'}
          description={
            orchestrator.description || '告诉我经营目标，我来拆解任务，\n协调团队一起完成。'
          }
          availability={orchestrator.accessDecision === 'TEMP_HIRE_ALLOWED' ? 'metered' : 'ready'}
          primaryActionLabel="进入工作台"
          onPrimaryAction={() => void navigate('/workbench')}
          secondaryActionLabel="查看档案"
          onSecondaryAction={() => openDossier(orchestrator.agentCode)}
          paused={dossierOpen}
        />
      ) : null}

      {specialistAgents.length > 0 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<RoleFilterValue>
              aria-label="按职责筛选数字员工"
              variant="catalog"
              wrap
              value={roleFilter}
              onValueChange={setRoleFilter}
              options={filterOptions}
            />
            <div className="w-full sm:w-64">
              <TextInput
                name="agentSearch"
                autoComplete="off"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索员工或招式…"
                aria-label="搜索员工或招式"
              />
            </div>
          </div>

          {filteredSpecialists.length === 0 ? (
            <EmptyState
              icon={<Bot className="h-6 w-6" aria-hidden="true" />}
              title="没有找到匹配的数字员工"
              description="请更换关键词或清除职责筛选查看全部专项员工。"
              action={
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setRoleFilter('ALL');
                    setKeyword('');
                  }}
                >
                  清除筛选
                </Button>
              }
            />
          ) : (
            <AgentTeamBoard
              subtitle={
                allIncluded
                  ? `共 ${filteredSpecialists.length} 位专项员工 · 已包含在当前套餐`
                  : `共 ${filteredSpecialists.length} 位专项员工`
              }
            >
              {filteredSpecialists.map((agent, idx) => {
                const spec = resolveTeamCardAction(agent, canViewBilling);
                const handleAction = spec.navigation
                  ? () => {
                      const nav = spec.navigation!;
                      if (nav.type === 'workbench_prefill') {
                        void navigate('/workbench', {
                          state: nav.prompt ? { prefillPrompt: nav.prompt } : undefined,
                        });
                      } else {
                        void navigate(nav.path);
                      }
                    }
                  : undefined;

                return (
                  <AgentTeamCard
                    key={agent.agentCode}
                    roleCode={agent.agentCode}
                    icon={agent.icon}
                    name={agent.name || '数字员工'}
                    roleCategoryLabel={agent.roleCategoryLabel}
                    description={agent.description || '协助处理日常经营与获客任务。'}
                    availability={spec.availability}
                    featuredSkills={agent.featuredSkills}
                    actionLabel={spec.actionLabel}
                    actionAriaLabel={spec.actionAriaLabel}
                    onAction={handleAction}
                    onInspect={() => openDossier(agent.agentCode)}
                    staggerIndex={idx}
                    paused={dossierOpen}
                    staticHint={'staticHint' in spec ? spec.staticHint : undefined}
                  />
                );
              })}
            </AgentTeamBoard>
          )}
        </div>
      ) : null}

      <AgentDossierModal
        open={dossierOpen}
        onOpenChange={setDossierOpen}
        dossier={dossier}
        loading={dossierLoading}
        errorMessage={dossierError}
        onRetry={dossierAgentCode ? () => void loadDossier(dossierAgentCode) : undefined}
        onTrySkill={handleTrySkill}
        onPrimaryAction={handleDossierPrimaryAction}
        onUpgrade={
          canViewBilling
            ? () => {
                setDossierOpen(false);
                void navigate('/settings/billing');
              }
            : undefined
        }
        onSaveKbBinding={handleSaveKbBinding}
        onSaveConnectorBinding={handleSaveConnectorBinding}
        onConnectTemplate={handleConnectTemplate}
        onRevokeTrust={(item, data) => setRevokingTarget({ item, agentCode: data.header.agentCode })}
        revokingTrustId={revokingBusy ? revokingTarget?.item.id ?? null : null}
      />

      <ConnectorTemplateConfigModal
        open={Boolean(templateConnectTarget)}
        onOpenChange={(open) => {
          if (!open) setTemplateConnectTarget(null);
        }}
        template={templateConnectTarget?.template ?? null}
        canManageTeam={canManageTeam}
        bindAgentCode={templateConnectTarget?.agentCode}
        bindAgentName={templateConnectTarget?.agentName}
        onCreated={() => {
          const code = templateConnectTarget?.agentCode;
          if (code) void loadDossier(code);
          onRefresh?.();
        }}
      />

      <ConnectorUpgradeGuideModal
        open={Boolean(upgradeTemplate)}
        onOpenChange={(open) => {
          if (!open) setUpgradeTemplate(null);
        }}
        template={upgradeTemplate}
        canViewBilling={canViewBilling}
        onGoBilling={() => {
          setDossierOpen(false);
          void navigate('/settings/billing');
        }}
      />

      <AlertDialog
        open={Boolean(revokingTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokingTarget(null);
        }}
        title="收回自动信任"
        description={`收回「${revokingTarget?.item.actionLabel ?? ''}」的自动执行信任后，后续触发该操作将恢复为您审批确认。`}
        confirmLabel="确认收回"
        loading={revokingBusy}
        onConfirm={() => void handleConfirmRevokeTrust()}
      />
    </div>
  );
}
