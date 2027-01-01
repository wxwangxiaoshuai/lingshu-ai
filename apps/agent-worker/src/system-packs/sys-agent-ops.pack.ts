import { z } from 'zod';
import type { LingShuDb } from '@lingshu/db';
import type {
  AgentDossierOpsService,
  AgentOpsConnectorQueryPort,
  AgentSkillService,
} from '@lingshu/core-domains/agent-ops';
import {
  AGENT_KERNEL_INVARIANTS,
  AGENT_PRIVATE_SKILL_MAX_COUNT,
  AppError,
  getAiAgentDisplay,
  hasPermission,
  TENANT_AGENT_PINNED_SKILL_MAX,
  type AgentSkillId,
  type SystemCapabilityPackCode,
  type SystemOpConfirmDiffRow,
} from '@lingshu/shared';
import {
  SYS_AGENT_DELETE_SKILL_ARGS_SCHEMA,
  SYS_AGENT_UPDATE_KB_BINDING_ARGS_SCHEMA,
  SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { appendOrchestratorAudit } from './sys-kb.helpers.js';
import { buildSystemOpConfirmSurface } from './sys-op-cards.helpers.js';

export interface SysAgentOpsPackDeps {
  readonly db: LingShuDb;
  readonly agentDossierOpsService?: AgentDossierOpsService;
  readonly agentSkillService?: AgentSkillService;
  readonly connectorQueryPort?: AgentOpsConnectorQueryPort;
}

const LIST_DOSSIER_PARAMS = z.object({
  agentCode: z.string().trim().min(1).optional(),
});

const LIST_SKILLS_PARAMS = z.object({
  includeOfficial: z.boolean().optional().default(true),
  enabledOnly: z.boolean().optional().default(false),
});

const EMPTY_PARAMS = z.object({});

const REQUEST_OAUTH_PARAMS = z.object({
  connectorId: z.string().trim().min(1, '连接器 ID 不能为空'),
});

/** 为 sys_agent_ops 3 个 L2/L3 写工具构造可读确认卡与审批摘要 */
export function createSysAgentOpsCardBuilders(deps: SysAgentOpsPackDeps): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_agent_update_kb_binding', async (ctx, input) => {
    const agentCode = String(input.args.agentCode ?? '');
    const nextKbIds = Array.isArray(input.args.boundKbIds) ? (input.args.boundKbIds as string[]) : [];
    const summary = deps.agentDossierOpsService
      ? await deps.agentDossierOpsService.listDossierSummaries(ctx, { agentCode }).catch(() => null)
      : null;
    const target = summary?.items[0];
    const agentName = target?.name ?? getAiAgentDisplay(agentCode).name;
    const beforeLabel = target?.boundKbs.length ? target.boundKbs.map((k) => k.name).join('、') : '按默认策略';
    const afterLabel = nextKbIds.length > 0 ? `已选 ${nextKbIds.length} 个知识库` : '恢复默认知识库策略';
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '数字员工', after: agentName, highlight: true },
      { label: '知识库绑定', before: beforeLabel, after: afterLabel, highlight: true },
    ];
    return {
      title: `更新知识库绑定 · ${agentName}`,
      summary: `调整数字员工「${agentName}」绑定的知识库范围`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '更新数字员工知识库绑定',
        targetDisplayName: agentName,
        diffRows,
        confirmLabel: '确认更新绑定',
      }),
    };
  });

  builders.set('sys_agent_upsert_private_skill', async (_ctx, input) => {
    const isUpdate = typeof input.args.skillId === 'string' && input.args.skillId.length > 0;
    const titleText = String(input.args.title ?? '私有技能');
    const assigned = Array.isArray(input.args.assignedAgentCodes)
      ? (input.args.assignedAgentCodes as string[])
      : [];
    const assignedNames = assigned.map((code) => getAiAgentDisplay(code).name);
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '技能名称', after: titleText, highlight: true },
      { label: '简介', after: String(input.args.summary ?? '') },
      ...(assignedNames.length > 0 ? [{ label: '分配员工', after: assignedNames.join('、') }] : []),
    ];
    return {
      title: `${isUpdate ? '更新' : '新建'}私有技能 · ${titleText}`,
      summary: `${isUpdate ? '更新' : '新建'}租户私有技能「${titleText}」`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: isUpdate ? '更新租户私有技能' : '新建租户私有技能',
        targetDisplayName: titleText,
        diffRows,
        confirmLabel: isUpdate ? '确认保存技能' : '确认创建技能',
      }),
    };
  });

  builders.set('sys_agent_delete_skill', async (ctx, input) => {
    const skillId = String(input.args.skillId ?? '') as AgentSkillId;
    const [skillsRes, refs] = await Promise.all([
      deps.agentSkillService ? deps.agentSkillService.listTenantSkills(ctx).catch(() => null) : Promise.resolve(null),
      deps.agentSkillService
        ? deps.agentSkillService.getTenantSkillReferences(ctx, skillId).catch(() => null)
        : Promise.resolve(null),
    ]);
    const skill = skillsRes?.items.find((s) => s.id === skillId);
    const skillTitle = skill?.title ?? '目标私有技能';
    const affectedNames = (refs?.affectedAgents ?? []).map((a) => a.agentName);
    const riskNotice =
      affectedNames.length > 0
        ? `该技能正被 ${affectedNames.length} 位数字员工使用（${affectedNames.join('、')}），删除后将同步解绑且无法恢复`
        : '确认后将永久删除该租户私有技能，无法恢复';
    return {
      title: `删除私有技能 · ${skillTitle}`,
      summary: `删除租户私有技能「${skillTitle}」（影响 ${affectedNames.length} 位数字员工）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: 'L3_STRONG_APPROVAL',
        operationTitle: '删除租户私有技能',
        targetDisplayName: skillTitle,
        diffRows: [{ label: '目标技能', after: skillTitle, highlight: true }],
        riskNotice,
        affectedNames,
        confirmLabel: '确认删除技能',
        confirmTone: 'danger',
        allowProgressiveTrust: false,
      }),
    };
  });

  return builders;
}

/** 数字员工、技能与连接器能力包（FR-02：7 工具，含动态 OAuth SUSPEND_AUTH 自动恢复与密钥安全防线） */
export function createSysAgentOpsPack(deps: SysAgentOpsPackDeps): SystemCapabilityPack {
  const requireDossierOps = (): AgentDossierOpsService => {
    if (!deps.agentDossierOpsService) throw AppError.internal('数字员工档案服务未就绪');
    return deps.agentDossierOpsService;
  };
  const requireSkill = (): AgentSkillService => {
    if (!deps.agentSkillService) throw AppError.internal('技能管理服务未就绪');
    return deps.agentSkillService;
  };
  const requireConnectors = (): AgentOpsConnectorQueryPort => {
    if (!deps.connectorQueryPort) throw AppError.internal('连接器查询服务未就绪');
    return deps.connectorQueryPort;
  };

  const tools: ToolSpec[] = [
    // ── L1 只读（3 个） ───────────────────────────────────────────────────────
    {
      name: 'sys_agent_list_dossier',
      displayName: '查询数字员工档案',
      description: '查询数字员工名录与档案摘要（可读名称、已绑知识库、已分配/置顶技能及连接器授权就绪度）。',
      parameters: LIST_DOSSIER_PARAMS,
      requiredPermission: 'workspace.chat',
      allowedRoles: ['tenant_owner', 'store_manager'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, args) {
        return requireDossierOps().listDossierSummaries(ctx, { agentCode: args.agentCode });
      },
    },
    {
      name: 'sys_agent_list_skills',
      displayName: '查询技能库列表',
      description: '查询官方与本企业私有技能列表（含已分配与已置顶的数字员工）。',
      parameters: LIST_SKILLS_PARAMS,
      requiredPermission: 'workspace.chat',
      allowedRoles: ['tenant_owner', 'store_manager'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx, args) {
        return requireSkill().listTenantSkills(ctx, {
          includeOfficial: args.includeOfficial,
          enabledOnly: args.enabledOnly,
        });
      },
    },
    {
      name: 'sys_connector_list',
      displayName: '查询外部连接器状态',
      description: '查询可用连接器清单、授权范围（企业级 TENANT_SHARED / 个人级 USER_PERSONAL）与当前授权状态。',
      parameters: EMPTY_PARAMS,
      requiredPermission: 'workspace.chat',
      allowedRoles: ['tenant_owner', 'store_manager'],
      isReadOnly: true,
      timeoutMs: 8_000,
      retryable: true,
      async execute(ctx) {
        const items = await requireConnectors().listConnectorsSummary(ctx);
        return { items };
      },
    },

    // ── L2 确认写（2 个） ─────────────────────────────────────────────────────
    {
      name: 'sys_agent_update_kb_binding',
      displayName: '更新数字员工知识库绑定',
      description: '更新指定数字员工绑定的知识库列表（L2 需确认；多店店长自动保留他店私域绑定；总管家锁定不可改）。',
      parameters: SYS_AGENT_UPDATE_KB_BINDING_ARGS_SCHEMA,
      requiredPermission: 'agent.config.manage',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_agent_ops.update_kb_binding',
      async beforeHitlGuard(_ctx, args) {
        if (args.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE) {
          throw AppError.of({
            code: 'AGENT_ORCHESTRATOR_LOCKED',
            httpStatus: 422,
            message: 'AI 经营总管家全局视野已锁定，不支持单独调整知识库绑定',
          });
        }
      },
      async execute(ctx, args) {
        const res = await requireDossierOps().updateAgentKbBindingForMerchant(ctx, args.agentCode, args.boundKbIds);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_agent_ops.update_kb_binding',
          targetType: 'tenant_agent_binding',
          targetId: args.agentCode,
          afterSnapshot: { boundKbCount: res.boundKbIds.length },
        });
        return { ok: true, ...res };
      },
    },
    {
      name: 'sys_agent_upsert_private_skill',
      displayName: '配置租户私有技能',
      description: '新建或更新租户私有技能并配置员工分配/置顶（L2 需确认；总管家禁分配，单员工置顶 ≤ 2 席，私有技能 ≤ 50）。',
      parameters: SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA,
      requiredPermission: 'agent.config.manage',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'sys_agent_ops.upsert_private_skill',
      async beforeHitlGuard(ctx, args) {
        const pinnedTargets: readonly string[] = args.pinnedAgentCodes ?? [];
        const assignedTargets: readonly string[] = args.assignedAgentCodes ?? [];
        const allTargets: readonly string[] = [...assignedTargets, ...pinnedTargets];
        if (allTargets.includes(AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE)) {
          throw AppError.of({
            code: 'AGENT_ORCHESTRATOR_LOCKED',
            httpStatus: 422,
            message: 'AI 经营总管家自动掌握全门店可用技能，不支持单独归属或置顶',
          });
        }
        if (args.enabled === false && allTargets.length > 0) {
          throw AppError.validation({
            enabled: ['停用态技能不允许同时绑定或置顶至数字员工，请先启用或移除员工分配'],
          });
        }
        const { items } = await requireSkill().listTenantSkills(ctx, { includeOfficial: true });
        if (args.skillId) {
          const existing = items.find((s) => s.id === args.skillId && s.scope === 'TENANT');
          if (!existing) {
            throw AppError.notFound('未找到目标租户私有技能，请先确认技能编号后再操作');
          }
          const effectiveEnabled = args.enabled ?? existing.enabled;
          if (!effectiveEnabled && (args.assignedAgentCodes !== undefined || args.pinnedAgentCodes !== undefined)) {
            throw AppError.validation({
              enabled: ['停用态技能不允许绑定或置顶至数字员工，请先启用'],
            });
          }
        } else {
          const tenantPrivateCount = items.filter((s) => s.scope === 'TENANT').length;
          if (tenantPrivateCount >= AGENT_PRIVATE_SKILL_MAX_COUNT) {
            throw AppError.of({
              code: 'AGENT_SKILL_LIMIT_EXCEEDED',
              httpStatus: 422,
              message: `租户私有技能数量已达上限（${AGENT_PRIVATE_SKILL_MAX_COUNT} 条）`,
            });
          }
          if (args.skillCode) {
            const lockedOfficial = items.find(
              (s) => s.scope === 'PLATFORM' && s.enabled && s.locked && s.skillCode === args.skillCode,
            );
            if (lockedOfficial) {
              throw AppError.forbidden(`官方技能「${lockedOfficial.title}」已锁定，禁止使用相同编码覆写`);
            }
          }
        }
        if (pinnedTargets.length > 0) {
          // 排除更新自身技能，逐一核验目标员工当前置顶数是否超过 TENANT_AGENT_PINNED_SKILL_MAX（2 席）
          const selfSkillCode = args.skillId
            ? items.find((s) => s.id === args.skillId)?.skillCode
            : args.skillCode;
          for (const agentCode of new Set<string>(pinnedTargets)) {
            const existingPinnedCount = items.filter(
              (s) => s.pinnedAgentCodes.includes(agentCode) && s.skillCode !== selfSkillCode,
            ).length;
            if (existingPinnedCount + 1 > TENANT_AGENT_PINNED_SKILL_MAX) {
              const displayName = getAiAgentDisplay(agentCode).name;
              throw AppError.of({
                code: 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED',
                httpStatus: 422,
                message: `「${displayName}」常用招式置顶已满 ${TENANT_AGENT_PINNED_SKILL_MAX} 个，请先取消 1 个已有置顶`,
                detail: { agentCode, maxPinned: TENANT_AGENT_PINNED_SKILL_MAX },
              });
            }
          }
        }
      },
      async execute(ctx, args) {
        const skillSvc = requireSkill();
        const saved = args.skillId
          ? await skillSvc.updateTenantSkill(ctx, args.skillId as AgentSkillId, {
              title: args.title,
              summary: args.summary,
              content: args.content,
              category: args.category,
              enabled: args.enabled,
              assignedAgentCodes: args.assignedAgentCodes,
              pinnedAgentCodes: args.pinnedAgentCodes,
            })
          : await skillSvc.createTenantSkill(ctx, {
              skillCode: args.skillCode ?? `custom_${Date.now().toString(36)}`,
              title: args.title,
              summary: args.summary,
              content: args.content,
              category: args.category ?? 'general',
              enabled: args.enabled ?? true,
              assignedAgentCodes: args.assignedAgentCodes,
              pinnedAgentCodes: args.pinnedAgentCodes,
            });
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_agent_ops.upsert_private_skill',
          targetType: 'agent_skill',
          targetId: saved.id,
          afterSnapshot: { title: saved.title, skillCode: saved.skillCode },
        });
        return { ok: true, skillId: saved.id, skillCode: saved.skillCode, title: saved.title };
      },
    },

    // ── L1 官方 OAuth 原位授权触发（1 个，走 ToolPlane 步骤 ⑤ SUSPEND_AUTH 自动恢复） ──
    {
      name: 'sys_connector_request_oauth',
      displayName: '发起官方连接器原位授权',
      description: '为官方 OAuth 2.1 连接器发起对话流原位授权，授权完成后自动恢复后续任务。严禁用于 API Key 或自定义连接器。',
      parameters: REQUEST_OAUTH_PARAMS,
      requiredPermission: 'workspace.chat',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L1_AUTO',
      resolveDynamicConnectorId: (args) => (typeof args.connectorId === 'string' ? args.connectorId : undefined),
      async beforeHitlGuard(ctx, args) {
        const items = await requireConnectors().listConnectorsSummary(ctx);
        const conn = items.find((c) => c.id === args.connectorId);
        if (!conn) {
          throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404, message: '目标连接器不存在' });
        }
        if (!conn.isOfficial || conn.authMode !== 'OAUTH_2_1') {
          throw AppError.validation({
            connectorId: ['为保障凭证安全，API Key 或自定义连接器请前往连接器配置页完成，对话流仅支持官方 OAuth 连接器原位授权'],
          });
        }
        if (conn.authScope === 'TENANT_SHARED' && !hasPermission(ctx.role, 'connector.manage')) {
          throw AppError.forbidden('企业级共享连接器需要连接器管理权限才能发起授权');
        }
      },
      async execute(ctx, args) {
        // 到达此处说明 ToolPlane 步骤 ⑤ 已确认凭证有效（原已授权或刚经 SUSPEND_AUTH 授权唤醒）
        const items = await requireConnectors().listConnectorsSummary(ctx);
        const conn = items.find((c) => c.id === args.connectorId);
        return {
          ok: true,
          status: 'AUTHORIZED',
          connectorId: args.connectorId,
          connectorName: conn?.name ?? args.connectorId,
          authScope: conn?.authScope ?? 'TENANT_SHARED',
        };
      },
    },

    // ── L3 强审批写（1 个，isHardRedline: true） ──────────────────────────────
    {
      name: 'sys_agent_delete_skill',
      displayName: '删除租户私有技能',
      description: '永久删除租户私有技能（L3 强审批，前置检查受影响数字员工并披露）。',
      parameters: SYS_AGENT_DELETE_SKILL_ARGS_SCHEMA,
      requiredPermission: 'agent.config.manage',
      allowedRoles: ['tenant_owner', 'store_manager'],
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'sys_agent_ops.delete_skill',
      async beforeHitlGuard(ctx, args) {
        const { items } = await requireSkill().listTenantSkills(ctx, { includeOfficial: false });
        if (!items.some((s) => s.id === args.skillId)) {
          throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '目标租户私有技能不存在' });
        }
      },
      async execute(ctx, args) {
        await requireSkill().deleteTenantSkill(ctx, args.skillId as AgentSkillId);
        await appendOrchestratorAudit(deps.db, ctx, {
          action: 'sys_agent_ops.delete_skill',
          targetType: 'agent_skill',
          targetId: args.skillId,
          afterSnapshot: { deleted: true },
        });
        return { ok: true, deleted: true, skillId: args.skillId };
      },
    },
  ];

  return {
    packCode: 'sys_agent_ops' as SystemCapabilityPackCode,
    displayName: '数字员工与能力配置',
    description: '查看与配置数字员工知识库绑定、租户私有技能（增改删与置顶）及官方 OAuth 连接器原位授权。',
    usageGuide:
      '【重要红线】1) 严禁在对话中向用户索要 API Key / Secret 或配置自定义 HTTP-to-MCP 连接器，遇到此类诉求直接说明安全原因并调用 sys_nav_open(pageKey="agents_connectors") 引导前往连接器配置页；2) 官方 OAuth 连接器未授权时直接调用 sys_connector_request_oauth 原位挂起授权。',
    preload: false,
    executionMode: 'sync',
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    tools,
  };
}
