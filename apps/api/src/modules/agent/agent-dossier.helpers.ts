import { boundFeaturedCodes } from '@lingshu/shared';
import type { AgentPresetRow, AgentPresetVersionRow, AgentSkillRow } from '@lingshu/db';
import {
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODE_LABELS,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  HITL_LEVEL_HUMAN_LABELS,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  TENANT_AGENT_PINNED_SKILL_MAX,
  formatHitlActionTypeLabel,
  hasPermission,
  type AgentConnectorPolicy,
  type AgentKbPolicy,
  type ConnectorDto,
  type DossierCollabStepDto,
  type DossierConnectorItemDto,
  type DossierHitlBoundaryDto,
  type FeaturedSkillCardDto,
  type MerchantAgentAccessDecision,
  type TenantContext,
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

/** 计算档案 Tab 2 所需连接器列表（ALLOWLIST ∪ 技能 requiredConnectors，绝不伪造未实现连接器） */
export function projectDossierConnectors(input: {
  readonly ctx: TenantContext;
  readonly policy: AgentConnectorPolicy;
  readonly masteredSkills: readonly AgentSkillRow[];
  readonly visibleConnectors: readonly ConnectorDto[];
}): {
  readonly summary: string;
  readonly allowedCategoryLabels: readonly string[];
  readonly connectors: readonly DossierConnectorItemDto[];
} {
  const canConnect = hasPermission(input.ctx.role, 'connector.manage');
  const allowedCategoryLabels = input.policy.allowedCategories.map(
    (c) => CONNECTOR_CAPABILITY_CATEGORY_LABELS[c],
  );
  if (input.policy.mode === 'NONE') {
    return {
      summary: '该岗位不连接外部系统，仅基于企业资料与对话上下文产出方案或草稿。',
      allowedCategoryLabels: [],
      connectors: [],
    };
  }

  const skillRequired = new Set<string>();
  for (const s of input.masteredSkills) {
    for (const ref of s.requiredConnectors ?? []) skillRequired.add(ref);
  }

  const matched = input.visibleConnectors.filter((c) => {
    if (input.policy.mode === 'ALL') {
      return skillRequired.size === 0 ? true : skillRequired.has(c.id) || skillRequired.has(c.slug);
    }
    const inPolicy =
      input.policy.allowedConnectorIds.includes(c.id) ||
      input.policy.allowedConnectorIds.includes(c.slug) ||
      input.policy.allowedCategories.includes(c.category);
    return inPolicy || skillRequired.has(c.id) || skillRequired.has(c.slug);
  });

  const connectors: DossierConnectorItemDto[] = matched.map((c) => {
    const isDisabled = c.status !== 'ACTIVE' || !c.installedEnabled;
    const needsAuth =
      !isDisabled &&
      c.authType !== 'NONE' &&
      c.credentialStatus !== 'CONFIGURED' &&
      c.credentialStatus !== 'NONE';
    const status = isDisabled ? 'DISABLED' : needsAuth ? 'NEEDS_AUTH' : 'READY';
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      category: c.category,
      categoryLabel: CONNECTOR_CAPABILITY_CATEGORY_LABELS[c.category],
      authType: c.authType,
      status,
      degradedHint:
        status === 'READY'
          ? null
          : '未连接时将自动降级为生成草稿或操作建议，授权后可直接执行。',
      canConnect: canConnect && status !== 'READY',
    };
  });

  const summary =
    input.policy.mode === 'ALL'
      ? AGENT_CONNECTOR_POLICY_MODE_LABELS.ALL
      : allowedCategoryLabels.length > 0
        ? `允许按需接入「${allowedCategoryLabels.join('、')}」类外部工具`
        : AGENT_CONNECTOR_POLICY_MODE_LABELS.ALLOWLIST;

  return { summary, allowedCategoryLabels, connectors };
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
