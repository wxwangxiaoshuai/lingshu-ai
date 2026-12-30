import { boundFeaturedCodes } from '@lingshu/shared';
import type { AgentPresetRow, AgentPresetVersionRow, AgentSkillRow } from '@lingshu/db';
import {
  AGENT_KB_POLICY_MODE_LABELS,
  HITL_LEVEL_HUMAN_LABELS,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  TENANT_AGENT_PINNED_SKILL_MAX,
  formatHitlActionTypeLabel,
  isIndustryMatchedForTemplate,
  isTemplateAllowedByPlan,
  pickRecommendedTemplatesForAgent,
  type AgentConnectorPolicy,
  type AgentKbPolicy,
  type ConnectorDto,
  type DossierCollabStepDto,
  type DossierHitlBoundaryDto,
  type DossierPersonalConnectorItemDto,
  type DossierRecommendedTemplateDto,
  type DossierTenantConnectorItemDto,
  type FeaturedSkillCardDto,
  type MerchantAgentAccessDecision,
  type PlanCode,
  type TenantIndustry,
} from '@lingshu/shared';

/** 商家端团队卡片与档案 Tab 1 精选招式排序投影（BR-02：置顶 ≤2 席 → 官方 featured → 非空 bound 兜底） */
export function resolveFeaturedSkillsForDossier(input: {
  readonly isOrchestrator: boolean;
  readonly featuredSkillCodes: readonly string[] | null;
  readonly boundSkillCodes: readonly string[] | null;
  readonly pinnedSkillCodes: readonly string[];
  readonly visibleSkillsByCode: ReadonlyMap<string, AgentSkillRow>;
  readonly maxCount: 3 | 4;
}): FeaturedSkillCardDto[] {
  const result: FeaturedSkillCardDto[] = [];
  const seen = new Set<string>();

  const pushIfValid = (code: string, isPinned: boolean) => {
    if (result.length >= input.maxCount || seen.has(code)) return;
    const skill = input.visibleSkillsByCode.get(code);
    if (!skill || !skill.enabled || skill.category === 'system_ops') return;
    // 置顶仅属于门店私有技能，平台精选不能意外命中同名私有技能。
    if (isPinned !== (skill.scope === 'TENANT')) return;
    seen.add(code);
    result.push({
      skillCode: skill.skillCode,
      title: skill.title,
      summary: skill.summary,
      sampleOutputTitle: skill.sampleOutputTitle ?? null,
      sampleOutputContent: skill.sampleOutputContent ?? null,
      starterPrompt: skill.starterPrompt ?? null,
      isTenantPrivate: skill.scope === 'TENANT',
      isPinned,
    });
  };

  // 1. 优先商家置顶的启用态门店私有技能（上限 2 席，总管家不参与置顶）
  if (!input.isOrchestrator) {
    for (const code of input.pinnedSkillCodes.slice(0, TENANT_AGENT_PINNED_SKILL_MAX)) {
      pushIfValid(code, true);
    }
  }
  // 2. 有明确精选时只展示绑定范围内的精选，不用其他技能填满空位
  const selected = boundFeaturedCodes(input.featuredSkillCodes, input.boundSkillCodes);
  for (const code of selected ?? []) {
    pushIfValid(code, false);
  }
  // 3. 兜底：仅非 null 的 boundSkillCodes 按「有 sampleOutput 优先」补齐（总管家 boundSkillCodes=null 绝不平铺全平台技能）
  if (!selected && result.length < input.maxCount && input.boundSkillCodes) {
    const withSample = input.boundSkillCodes.filter((c) =>
      Boolean(input.visibleSkillsByCode.get(c)?.sampleOutputContent),
    );
    const withoutSample = input.boundSkillCodes.filter(
      (c) => !input.visibleSkillsByCode.get(c)?.sampleOutputContent,
    );
    for (const code of [...withSample, ...withoutSample]) {
      pushIfValid(code, false);
    }
  }
  return result;
}

/** 将平台/行业/租户技能按优先级合并并过滤 system_ops（单次内存投影） */
export function mergeVisibleSkillsForTenant(
  tenantSkills: readonly AgentSkillRow[],
  platformSkills: readonly AgentSkillRow[],
  industryCode: string | null,
): Map<string, AgentSkillRow> {
  const merged = new Map<string, AgentSkillRow>();
  for (const s of platformSkills) {
    if (s.category === 'system_ops' || !s.enabled) continue;
    if (s.scope === 'PLATFORM') merged.set(s.skillCode, s);
  }
  for (const s of platformSkills) {
    if (s.category === 'system_ops' || !s.enabled) continue;
    if (s.scope === 'INDUSTRY' && (!s.industryCode || s.industryCode === industryCode)) {
      const prev = merged.get(s.skillCode);
      if (!prev?.locked) merged.set(s.skillCode, s);
    }
  }
  for (const s of tenantSkills) {
    if (s.category === 'system_ops' || !s.enabled) continue;
    const prev = merged.get(s.skillCode);
    if (!prev?.locked) merged.set(s.skillCode, s);
  }
  return merged;
}

function resolveConnectorReadinessStatus(c: ConnectorDto): 'READY' | 'NEEDS_AUTH' | 'DISABLED' {
  const isDisabled = c.status !== 'ACTIVE' || !c.installedEnabled;
  const needsAuth =
    !isDisabled &&
    c.authType !== 'NONE' &&
    c.credentialStatus !== 'CONFIGURED' &&
    c.credentialStatus !== 'NONE';
  return isDisabled ? 'DISABLED' : needsAuth ? 'NEEDS_AUTH' : 'READY';
}

function isConnectorMatchedByDefaultPolicy(
  c: Pick<ConnectorDto, 'id' | 'slug' | 'category'>,
  policy: AgentConnectorPolicy,
): boolean {
  if (policy.mode === 'ALL') return true;
  if (policy.mode === 'NONE') return false;
  return (
    policy.allowedConnectorIds.includes(c.id) ||
    policy.allowedConnectorIds.includes(c.slug) ||
    policy.allowedCategories.includes(c.category)
  );
}

/** 计算档案 Tab 2 外部工具装备视图：拆分团队共享、当前用户私有与最多 3 条推荐未连接官方模板 */
export function projectDossierExternalTools(input: {
  readonly agentCode: string;
  readonly isOrchestrator: boolean;
  readonly industry: TenantIndustry | null;
  readonly planCode: PlanCode;
  readonly policy: AgentConnectorPolicy;
  readonly boundConnectorIds: readonly string[] | null;
  readonly visibleConnectors: readonly ConnectorDto[];
}): {
  readonly boundConnectorIds: readonly string[] | null;
  readonly tenantConnectors: readonly DossierTenantConnectorItemDto[];
  readonly personalConnectors: readonly DossierPersonalConnectorItemDto[];
  readonly recommendedTemplates: readonly DossierRecommendedTemplateDto[];
} {
  const tenantRows = input.visibleConnectors.filter((c) => c.ownerScope === 'TENANT');
  const personalRows = input.visibleConnectors.filter((c) => c.ownerScope === 'USER');

  const explicitBoundSet =
    !input.isOrchestrator && input.boundConnectorIds !== null
      ? new Set(input.boundConnectorIds)
      : null;

  const tenantConnectors: DossierTenantConnectorItemDto[] = tenantRows.map((c) => {
    const status = resolveConnectorReadinessStatus(c);
    const isRecommendedByDefault = input.isOrchestrator
      ? true
      : isConnectorMatchedByDefaultPolicy(c, input.policy);
    const isEquipped = input.isOrchestrator
      ? status !== 'DISABLED'
      : explicitBoundSet !== null
        ? explicitBoundSet.has(c.id)
        : isRecommendedByDefault;
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      templateCode: c.templateCode ?? null,
      templateName: c.templateName ?? null,
      category: c.category,
      status,
      degradedHint:
        status === 'READY'
          ? null
          : status === 'DISABLED'
            ? '当前已停用，启用后即可由该员工调用'
            : '尚未完成授权或密钥配置，配置后即可直接调用',
      isRecommendedByDefault,
      isEquipped,
    };
  });

  const personalConnectors: DossierPersonalConnectorItemDto[] = personalRows.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    templateCode: c.templateCode ?? null,
    templateName: c.templateName ?? null,
    status: resolveConnectorReadinessStatus(c),
  }));

  const installedTemplateCodes = new Set<string>();
  for (const c of tenantRows) {
    if (c.templateCode) installedTemplateCodes.add(c.templateCode);
  }
  const recommendedSpecs = pickRecommendedTemplatesForAgent({
    agentCode: input.agentCode,
    industry: input.industry,
    planCode: input.planCode,
    installedTemplateCodes,
    limit: 3,
  });
  const recommendedTemplates: DossierRecommendedTemplateDto[] = recommendedSpecs.map((tpl) => ({
    templateCode: tpl.templateCode,
    name: tpl.name,
    description: tpl.description,
    icon: tpl.icon,
    tierLabel: tpl.tierLabel,
    minPlanCode: tpl.minPlanCode,
    isIndustryRecommended: isIndustryMatchedForTemplate(tpl, input.industry),
    requiresUpgrade: !isTemplateAllowedByPlan(tpl, input.planCode),
  }));

  const visibleTenantIdSet = new Set<string>(tenantRows.map((c) => c.id));
  const sanitizedBoundConnectorIds =
    input.isOrchestrator || input.boundConnectorIds === null
      ? null
      : input.boundConnectorIds.filter((id) => visibleTenantIdSet.has(id));

  return {
    boundConnectorIds: sanitizedBoundConnectorIds,
    tenantConnectors,
    personalConnectors,
    recommendedTemplates,
  };
}

/** 构造档案 Tab 2 知识库默认策略中文摘要 */
export function buildKbPolicySummary(kbPolicy: AgentKbPolicy, isOrchestrator: boolean): string {
  if (isOrchestrator) {
    return 'AI 经营总管家全局视野已锁定，默认可检索全企业与已挂载官方知识库。';
  }
  if (kbPolicy.mode === 'NONE') return AGENT_KB_POLICY_MODE_LABELS.NONE;
  if (kbPolicy.mode === 'ALL') return AGENT_KB_POLICY_MODE_LABELS.ALL;
  const scopeLabels = kbPolicy.recommendedBizScopes.map((s) => KB_BIZ_SCOPE_CATEGORY_LABELS[s]);
  if (scopeLabels.length > 0) {
    return `默认优先检索「${scopeLabels.join('、')}」相关资料`;
  }
  return AGENT_KB_POLICY_MODE_LABELS.SCOPED;
}

/** 构造档案 Tab 3 协作链路（2 步或 3 步真实配置） */
export function buildCollabSteps(input: {
  readonly preset: AgentPresetRow;
  readonly version: AgentPresetVersionRow;
  readonly isOrchestrator: boolean;
  readonly presetNameMap: ReadonlyMap<string, string>;
}): { readonly summary: string; readonly steps: readonly DossierCollabStepDto[] } {
  const orchestratorName = input.presetNameMap.get('orchestrator') ?? 'AI 经营总管家';
  if (input.isOrchestrator) {
    const delegateNames = (input.version.delegateTargetCodes ?? [])
      .slice(0, 4)
      .map((code) => input.presetNameMap.get(code) ?? code);
    return {
      summary: '所有经营任务统一由 AI 经营总管家接单拆解，按需并行委派专项员工协同交付。',
      steps: [
        {
          stepOrder: 1,
          roleLabel: '统一接单',
          agentCode: input.preset.agentCode,
          agentName: input.preset.name,
          description: '在工作台理解您的经营目标、读取门店资料并规划执行步骤。',
        },
        {
          stepOrder: 2,
          roleLabel: '并行委派',
          agentCode: input.version.delegateTargetCodes?.[0] ?? 'acquisition',
          agentName: delegateNames.length > 0 ? delegateNames.join('、') : '各专项数字员工',
          description: '将文案、跟进、分析或合规子任务分发给对应专项员工并行处理。',
        },
        {
          stepOrder: 3,
          roleLabel: '汇总交付',
          agentCode: input.preset.agentCode,
          agentName: input.preset.name,
          description: '汇总全部产出并把关键外发动作交由您确认审批。',
        },
      ],
    };
  }

  const steps: DossierCollabStepDto[] = [
    {
      stepOrder: 1,
      roleLabel: '统筹派单',
      agentCode: 'orchestrator',
      agentName: orchestratorName,
      description: `在工作台识别需求后，将专项任务委派给「${input.preset.name}」。`,
    },
    {
      stepOrder: 2,
      roleLabel: '专项执行',
      agentCode: input.preset.agentCode,
      agentName: input.preset.name,
      description: input.preset.description || '按照岗位 SOP、知识库与权限边界完成专项产出。',
    },
  ];
  const downstreamCode =
    input.version.handoffTargetCodes?.[0] ?? input.version.delegateTargetCodes?.[0] ?? null;
  if (downstreamCode && downstreamCode !== input.preset.agentCode) {
    const downstreamName = input.presetNameMap.get(downstreamCode) ?? downstreamCode;
    steps.push({
      stepOrder: 3,
      roleLabel: '下游协同',
      agentCode: downstreamCode,
      agentName: downstreamName,
      description: `需要衔接审核或后续跟进时，结构化移交至「${downstreamName}」。`,
    });
  }
  return {
    summary:
      steps.length === 3
        ? `由 ${orchestratorName} 统筹派单，完成后可自动衔接下游员工协同。`
        : `由 ${orchestratorName} 统筹派单并回收成果，全程在统一工作台呈现。`,
    steps,
  };
}

/** 构造档案 Tab 4 人话审批红线列表与套餐说明 */
export function buildTab4BoundariesAndBilling(
  version: AgentPresetVersionRow,
  accessDecision: MerchantAgentAccessDecision,
): { readonly billingNote: string; readonly hitlBoundaries: readonly DossierHitlBoundaryDto[] } {
  const billingNote =
    accessDecision === 'INCLUDED'
      ? '当前套餐已包含该数字员工编制，正常使用仅按实际调用消耗积分。'
      : accessDecision === 'TEMP_HIRE_ALLOWED'
        ? '当前套餐支持按次临时雇佣该员工，委派执行时按单次任务扣除积分。'
        : '当前套餐暂未包含该数字员工，升级套餐后即可解锁并在工作台调用。';

  const overrides = version.hitlActionOverrides ?? {};
  const hitlBoundaries: DossierHitlBoundaryDto[] = Object.entries(overrides).map(
    ([actionType, level]) => ({
      actionType,
      actionLabel: formatHitlActionTypeLabel(actionType),
      level,
      levelLabel: HITL_LEVEL_HUMAN_LABELS[level],
    }),
  );
  return { billingNote, hitlBoundaries };
}
