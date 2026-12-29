import { boundFeaturedCodes } from '@lingshu/shared';
import { checkAgentAccess, PLAN_CATALOG } from '@lingshu/billing';
import {
  createRedisCatalogPricingCache,
  loadPlanAgentAccessPolicy,
} from '@lingshu/core-domains/catalog-pricing';
import {
  agentPresetRepository,
  auditRepository,
  capabilityConnectorRepository,
  catalogPricingRepository,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  type AgentPresetRow,
  type AgentPresetVersionRow,
  type LingShuDb,
} from '@lingshu/db';
import { selectPresetVersionForNewSession } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_ROLE_CATEGORY_LABELS,
  AgentWorkspaceEntrySchema,
  AppError,
  BuiltinChatProfileKeySchema,
  buildDefaultDelegationPrompt,
  createLogger,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  resolveHarnessRunPolicy,
  type AgentConnectorPolicy,
  type AgentInteractionMode,
  type AgentKbPolicy,
  type AgentPresetPlanSummary,
  type AgentPresetStatus,
  type AgentRoleCategory,
  type AgentWorkspaceEntry,
  type ChatRoutingProfileSummaryDto,
  type HarnessRunPolicyInput,
  type Logger,
  type HitlActionCatalogDto,
  type HitlLevel,
  type MerchantAgentTeamItemDto,
  type PlanCode,
  type TenantContext,
} from '@lingshu/shared';
import {
  assertOrchestratorNotNarrowed,
  buildHitlActionCatalogFromConnectors,
  isPresetVersionConfigEqual,
  normalizeAndValidatePresetInteractionConfig,
  toAgentPresetVersionDto,
  type DraftVersionPatchFields,
  type ModelRoutingQueryPort,
} from './agent-preset-helpers.js';

export { normalizeAndValidatePresetInteractionConfig };

export type { ModelRoutingQueryPort };

export interface AgentPresetServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly modelRoutingQueryPort?: ModelRoutingQueryPort;
  readonly logger?: Logger;
}

/** 100% 数据驱动数字员工 Preset 服务（底层纯资产管理 + 商家端套餐正向联动视图） */
export function createAgentPresetService(deps: AgentPresetServiceDeps) {
  const logger = deps.logger ?? createLogger('agent-preset-service');
  const catalogCache = createRedisCatalogPricingCache(deps.redis, logger);
  const getPlanAgentPolicy = (planCode: PlanCode) =>
    loadPlanAgentAccessPolicy({ db: deps.db, cache: catalogCache, planCode });

  async function bumpPresetCache(agentCode: string): Promise<void> {
    await deps.redis.incr(RedisKeys.agentPresetVersionCache(agentCode)).catch(() => {});
  }

  /** 校验模型路由策略是否属于固定 4 档内置对话策略；发布/灰度前还需确认处于 ACTIVE 状态 */
  async function assertChatRoutingReady(
    modelProfileKey: string,
    requireActive: boolean,
  ): Promise<void> {
    if (!BuiltinChatProfileKeySchema.safeParse(modelProfileKey).success) {
      throw AppError.validation({
        modelProfileKey: ['数字员工仅允许绑定 4 档系统内置对话策略（chat.standard / chat.deep / chat.fast / chat.multimodal）'],
      });
    }
    if (!deps.modelRoutingQueryPort) return;
    const profile = await deps.modelRoutingQueryPort.findProfileByKey(modelProfileKey);
    if (!profile || profile.taskType !== 'CHAT') {
      throw AppError.of({
        code: 'AGENT_PRESET_ROUTING_UNAVAILABLE',
        httpStatus: 422,
        message: `模型路由策略「${modelProfileKey}」不存在或不属于对话（CHAT）类型`,
      });
    }
    if (requireActive && profile.status !== 'ACTIVE') {
      throw AppError.of({
        code: 'AGENT_PRESET_ROUTING_UNAVAILABLE',
        httpStatus: 422,
        message: `模型路由策略「${profile.displayName}」已停用，请先切换为可用对话路由后再发布或灰度`,
      });
    }
  }

  return {
    getPlanAgentPolicy,

    /** 管理端详情页直达加载：返回主记录与关联套餐摘要 */
    async getPresetDetail(agentCode: string): Promise<AgentPresetRow & { readonly planSummaries: readonly AgentPresetPlanSummary[] }> {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_NOT_FOUND', httpStatus: 404, message: `数字员工 ${agentCode} 不存在` });
        }
        const skus = await catalogPricingRepository.listActiveSkus(tx, 'PLAN');
        const planSummaries: AgentPresetPlanSummary[] = [];
        for (const sku of skus) {
          const payload = sku.payload as Record<string, unknown> | undefined;
          const enabled = Array.isArray(payload?.enabledAgents)
            ? payload.enabledAgents.filter((x): x is string => typeof x === 'string')
            : sku.planCode && sku.planCode in PLAN_CATALOG
              ? PLAN_CATALOG[sku.planCode as PlanCode].enabledAgents
              : [];
          if (enabled.includes(agentCode) && sku.planCode) {
            planSummaries.push({ planCode: sku.planCode, planName: sku.displayName });
          }
        }
        return { ...preset, planSummaries };
      });
    },

    /** 管理端只读对话类模型路由摘要（admin.agent.read 守卫，供只读审计员展示中文路由名） */
    async listChatRoutingProfiles(): Promise<{ readonly items: readonly ChatRoutingProfileSummaryDto[] }> {
      if (!deps.modelRoutingQueryPort) return { items: [] };
      const items = await deps.modelRoutingQueryPort.listChatProfiles();
      return { items };
    },

    /** 管理端分级 HITL 可选动作目录（内置治理动作 + 平台已启用连接器快照 + 全局范围通配） */
    async getHitlActionCatalog(): Promise<HitlActionCatalogDto> {
      const connectors = await withPlatformAdminTransaction(deps.db, (tx) =>
        capabilityConnectorRepository.listPlatformConnectorsPlatform(tx),
      );
      return buildHitlActionCatalogFromConnectors(connectors);
    },

    /** 为新会话按确定性灰度规则选版 */
    async resolveVersionForNewSession(tenantId: TenantContext['tenantId'], agentCode: string): Promise<number> {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!preset || preset.status !== 'ACTIVE') {
          throw AppError.of({
            code: 'AGENT_PRESET_INVALID',
            httpStatus: 422,
            message: `数字员工不存在或未启用：${agentCode}`,
          });
        }
        return selectPresetVersionForNewSession(preset, tenantId);
      });
    },

    /** 商家端：返回全部已发布 ACTIVE 数字员工、真实套餐编制三态与声明式交互模式 */
    async listVisiblePresetsForMerchant(
      ctx: TenantContext,
    ): Promise<{ readonly items: MerchantAgentTeamItemDto[] }> {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const [presets, planPolicy] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' }),
        ),
        getPlanAgentPolicy(planCode),
      ]);

      // 固定以 canExecuteActiveAiTasks: true 计算套餐编制三态，避免冻结态误标全员「未包含」
      const ent = {
        canExecuteActiveAiTasks: true,
        allowTempHire: ctx.entitlements?.allowTempHire ?? false,
        enabledAgents: ctx.entitlements?.enabledAgents ?? planPolicy.enabledAgents,
        planCode,
        customEnabledAgentsOverride: ctx.entitlements?.customEnabledAgentsOverride,
      };

      const items: MerchantAgentTeamItemDto[] = [];
      for (const p of presets) {
        if (p.publishedVersion === null) continue;
        const access = checkAgentAccess(ent, p.agentCode, planPolicy);
        const interactionMode: AgentInteractionMode = p.interactionMode ?? 'orchestrator_delegated';
        const delegationPrompt =
          interactionMode === 'orchestrator_delegated'
            ? p.delegationPrompt?.trim() || buildDefaultDelegationPrompt(p.agentCode, p.name)
            : null;
        const parsedEntry =
          interactionMode === 'dedicated_workspace'
            ? AgentWorkspaceEntrySchema.safeParse(p.workspaceEntry)
            : null;
        items.push({
          agentCode: p.agentCode,
          name: p.name,
          icon: p.icon,
          description: p.description,
          category: p.category,
          roleCategory: p.category,
          roleCategoryLabel: AGENT_ROLE_CATEGORY_LABELS[p.category],
          featuredSkills: [],
          accessDecision: access.decision,
          interactionMode,
          delegationPrompt,
          workspaceEntry: parsedEntry?.success ? parsedEntry.data : null,
        });
      }
      return { items };
    },

    /** 管理端：分页查询平台数字员工主记录（支持状态/领域筛选与关键词搜索） */
    async listPresetsAdmin(filter?: {
      readonly status?: AgentPresetStatus;
      readonly category?: AgentRoleCategory;
      readonly keyword?: string;
      readonly page?: number;
      readonly pageSize?: number;
    }): Promise<{
      readonly items: AgentPresetRow[];
      readonly pagination: {
        readonly page: number;
        readonly pageSize: number;
        readonly total: number;
        readonly totalPages: number;
        readonly hasMore: boolean;
      };
    }> {
      const page = Math.max(1, filter?.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, filter?.pageSize ?? 100));
      const { items, total } = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentPresetRepository.listPresetsPagedPlatform(tx, {
          status: filter?.status,
          category: filter?.category,
          keyword: filter?.keyword,
          page,
          pageSize,
        }),
      );
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      return {
        items,
        pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
      };
    },

    /** 管理端：新建数字员工主记录 + 初始 v1 DRAFT 版本 */
    async createPreset(
      adminCtx: TenantContext,
      input: {
        readonly agentCode: string;
        readonly name: string;
        readonly description?: string;
        readonly icon?: string | null;
        readonly category?: AgentRoleCategory;
        readonly systemPrompt: string;
        readonly modelProfileKey?: string;
        readonly allowedTools?: readonly string[];
        readonly featuredSkillCodes?: readonly string[] | null;
        readonly connectorPolicy?: AgentConnectorPolicy;
        readonly kbPolicy?: AgentKbPolicy;
        readonly delegateTargetCodes?: readonly string[] | null;
        readonly handoffTargetCodes?: readonly string[] | null;
        readonly boundSkillCodes?: readonly string[] | null;
        readonly harnessPolicy?: HarnessRunPolicyInput;
        readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
        readonly interactionMode?: AgentInteractionMode;
        readonly delegationPrompt?: string | null;
        readonly workspaceEntry?: AgentWorkspaceEntry | null;
      },
    ): Promise<{ readonly preset: AgentPresetRow; readonly version: AgentPresetVersionRow }> {
      const targetProfileKey = input.modelProfileKey ?? 'chat.standard';
      await assertChatRoutingReady(targetProfileKey, false);
      const interactionConfig = normalizeAndValidatePresetInteractionConfig(
        { agentCode: input.agentCode, isProtected: false },
        { interactionMode: 'orchestrator_delegated', delegationPrompt: null, workspaceEntry: null },
        {
          interactionMode: input.interactionMode,
          delegationPrompt: input.delegationPrompt,
          workspaceEntry: input.workspaceEntry,
        },
      );
      assertOrchestratorNotNarrowed(
        { agentCode: input.agentCode, interactionMode: interactionConfig.interactionMode },
        {
          connectorPolicy: input.connectorPolicy,
          kbPolicy: input.kbPolicy,
          boundSkillCodes: input.boundSkillCodes,
        },
      );
      const clampedPolicy = resolveHarnessRunPolicy(input.harnessPolicy);
      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const dup = await agentPresetRepository.findByCodePlatform(tx, input.agentCode);
        if (dup) {
          throw AppError.conflict(`数字员工编码已存在：${input.agentCode}`, 'AGENT_PRESET_CODE_CONFLICT');
        }
        const presetId = IdFactory.agentPreset();
        const preset = await agentPresetRepository.createPresetPlatform(tx, {
          id: presetId,
          agentCode: input.agentCode,
          name: input.name,
          description: input.description,
          icon: input.icon ?? null,
          category: input.category,
          interactionMode: interactionConfig.interactionMode,
          delegationPrompt: interactionConfig.delegationPrompt,
          workspaceEntry: interactionConfig.workspaceEntry,
        });
        const version = await agentPresetRepository.createVersionPlatform(tx, {
          id: IdFactory.agentPresetVersion(),
          presetId,
          agentCode: input.agentCode,
          version: 1,
          status: 'DRAFT',
          systemPrompt: input.systemPrompt,
          modelProfileKey: targetProfileKey,
          allowedTools: input.allowedTools ?? ['read_attachment', 'skill_load'],
          featuredSkillCodes: boundFeaturedCodes(input.featuredSkillCodes, input.boundSkillCodes),
          connectorPolicy: input.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
          kbPolicy: input.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
          delegateTargetCodes: input.delegateTargetCodes ?? null,
          handoffTargetCodes: input.handoffTargetCodes ?? null,
          boundSkillCodes: input.boundSkillCodes ?? null,
          harnessPolicy: clampedPolicy,
          hitlActionOverrides: input.hitlActionOverrides ?? {},
          changeNote: '初始草稿 v1',
          createdBy: adminCtx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.create',
          targetType: 'agent_preset',
          targetId: preset.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: {
            agentCode: preset.agentCode,
            name: preset.name,
            interactionMode: preset.interactionMode,
            delegationPrompt: preset.delegationPrompt,
            workspaceEntry: preset.workspaceEntry,
          },
        });
        return { preset, version };
      });
      await bumpPresetCache(input.agentCode);
      return res;
    },

    async updatePreset(
      adminCtx: TenantContext,
      agentCode: string,
      patch: {
        readonly name?: string;
        readonly description?: string;
        readonly icon?: string | null;
        readonly category?: AgentRoleCategory;
        readonly status?: AgentPresetStatus;
        readonly interactionMode?: AgentInteractionMode;
        readonly delegationPrompt?: string | null;
        readonly workspaceEntry?: AgentWorkspaceEntry | null;
      },
    ): Promise<AgentPresetRow> {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!existing) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        const hasInteractionPatch =
          patch.interactionMode !== undefined ||
          patch.delegationPrompt !== undefined ||
          patch.workspaceEntry !== undefined;
        const normalizedInteraction = hasInteractionPatch
          ? normalizeAndValidatePresetInteractionConfig(
              { agentCode: existing.agentCode, isProtected: existing.isProtected },
              {
                interactionMode: existing.interactionMode,
                delegationPrompt: existing.delegationPrompt,
                workspaceEntry: existing.workspaceEntry,
              },
              {
                interactionMode: patch.interactionMode,
                delegationPrompt: patch.delegationPrompt,
                workspaceEntry: patch.workspaceEntry,
              },
            )
          : null;
        const finalPatch = {
          ...patch,
          ...(normalizedInteraction ?? {}),
        };
        const row = await agentPresetRepository.updatePresetPlatform(tx, agentCode, finalPatch);
        if (!row) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.update',
          targetType: 'agent_preset',
          targetId: row.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: finalPatch,
        });
        return row;
      });
      await bumpPresetCache(agentCode);
      return updated;
    },

    async deletePreset(adminCtx: TenantContext, agentCode: string): Promise<{ readonly deleted: true }> {
      await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!existing) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        if (existing.isProtected) {
          throw AppError.of({
            code: 'AGENT_PRESET_PROTECTED',
            httpStatus: 422,
            message: `受保护的系统核心数字员工 ${agentCode} 不允许删除`,
          });
        }
        await agentPresetRepository.softDeletePresetPlatform(tx, agentCode);
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.delete',
          targetType: 'agent_preset',
          targetId: existing.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          beforeSnapshot: { agentCode },
        });
      });
      await bumpPresetCache(agentCode);
      return { deleted: true };
    },

    async listVersions(agentCode: string): Promise<{ readonly items: AgentPresetVersionRow[] }> {
      const items = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentPresetRepository.listVersionsPlatform(tx, agentCode),
      );
      return { items };
    },

    async createVersion(
      adminCtx: TenantContext,
      agentCode: string,
      input: {
        readonly systemPrompt: string;
        readonly modelProfileKey?: string;
        readonly allowedTools: readonly string[];
        readonly featuredSkillCodes?: readonly string[] | null;
        readonly connectorPolicy?: AgentConnectorPolicy;
        readonly kbPolicy?: AgentKbPolicy;
        readonly delegateTargetCodes?: readonly string[] | null;
        readonly handoffTargetCodes?: readonly string[] | null;
        readonly boundSkillCodes?: readonly string[] | null;
        readonly harnessPolicy?: HarnessRunPolicyInput;
        readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
        readonly changeNote?: string;
        readonly createIdempotencyKey?: string;
        readonly cloneFromVersion?: number;
      },
    ): Promise<AgentPresetVersionRow> {
      const targetProfileKey = input.modelProfileKey ?? 'chat.standard';
      await assertChatRoutingReady(targetProfileKey, false);
      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        assertOrchestratorNotNarrowed(preset, {
          connectorPolicy: input.connectorPolicy,
          kbPolicy: input.kbPolicy,
          boundSkillCodes: input.boundSkillCodes,
        });
        // 幂等重放命中直接返回已创建草稿
        if (input.createIdempotencyKey) {
          const idemRow = await agentPresetRepository.findVersionByCreateIdempotencyKeyPlatform(
            tx,
            agentCode,
            input.createIdempotencyKey,
          );
          if (idemRow) return idemRow;
        }
        // 单草稿原子检查（BR-12）
        const existingDraft = await agentPresetRepository.findDraftVersionPlatform(tx, agentCode);
        if (existingDraft) {
          throw AppError.of({
            code: 'AGENT_PRESET_DRAFT_EXISTS',
            httpStatus: 409,
            message: `当前已存在草稿版本 v${existingDraft.version}，请先继续编辑或删除现有草稿`,
            meta: { draftVersion: existingDraft.version },
          });
        }
        // 兼容未显式编辑 systemPackBindings 的管理端表单：默认继承来源版本或当前正式版的能力包配置
        const sourceVerNo = input.cloneFromVersion ?? preset.publishedVersion ?? null;
        const sourceVer =
          input.harnessPolicy?.systemPackBindings === undefined && sourceVerNo !== null
            ? await agentPresetRepository.findVersionPlatform(tx, agentCode, sourceVerNo)
            : null;
        const inheritedBindings = sourceVer?.harnessPolicy?.systemPackBindings;
        const clampedPolicy = resolveHarnessRunPolicy(
          inheritedBindings !== undefined && input.harnessPolicy?.systemPackBindings === undefined
            ? { ...(input.harnessPolicy ?? {}), systemPackBindings: inheritedBindings }
            : input.harnessPolicy,
        );
        const nextVer = await agentPresetRepository.allocateNextVersionNumberPlatform(tx, agentCode);
        return agentPresetRepository.createVersionPlatform(tx, {
          id: IdFactory.agentPresetVersion(),
          presetId: preset.id as ReturnType<typeof IdFactory.agentPreset>,
          agentCode,
          version: nextVer,
          status: 'DRAFT',
          systemPrompt: input.systemPrompt,
          modelProfileKey: targetProfileKey,
          allowedTools: input.allowedTools,
          featuredSkillCodes: boundFeaturedCodes(input.featuredSkillCodes, input.boundSkillCodes),
          connectorPolicy: input.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
          kbPolicy: input.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
          delegateTargetCodes: input.delegateTargetCodes ?? null,
          handoffTargetCodes: input.handoffTargetCodes ?? null,
          boundSkillCodes: input.boundSkillCodes ?? null,
          harnessPolicy: clampedPolicy,
          hitlActionOverrides: input.hitlActionOverrides ?? {},
          changeNote: input.changeNote ?? '',
          createIdempotencyKey: input.createIdempotencyKey ?? null,
          createdBy: adminCtx.userId,
        });
      });
      await bumpPresetCache(agentCode);
      return created;
    },

    /** 原地更新未灰度草稿版本（乐观锁 + 无实质变化短路径 + 同事务失效旧试跑审批） */
    async updateDraftVersion(
      adminCtx: TenantContext,
      agentCode: string,
      version: number,
      input: DraftVersionPatchFields & { readonly expectedRevision: number },
    ): Promise<AgentPresetVersionRow> {
      if (input.modelProfileKey !== undefined) {
        await assertChatRoutingReady(input.modelProfileKey, false);
      }
      let normalizedPatch: DraftVersionPatchFields = {
        ...input,
        ...(input.harnessPolicy !== undefined
          ? { harnessPolicy: resolveHarnessRunPolicy(input.harnessPolicy) }
          : {}),
      };
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_NOT_FOUND', httpStatus: 404, message: `数字员工 ${agentCode} 不存在` });
        }
        assertOrchestratorNotNarrowed(preset, {
          connectorPolicy: normalizedPatch.connectorPolicy,
          kbPolicy: normalizedPatch.kbPolicy,
          boundSkillCodes: normalizedPatch.boundSkillCodes,
        });
        const row = await agentPresetRepository.findVersionPlatform(tx, agentCode, version);
        if (!row) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${version} 不存在`,
          });
        }
        if (row.status === 'CANARY') {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_LOCKED',
            httpStatus: 409,
            message: '灰度期间已锁定，不可修改',
          });
        }
        if (row.status !== 'DRAFT') {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_IMMUTABLE',
            httpStatus: 409,
            message: '正式版与历史版本不可修改',
          });
        }
        if (row.configRevision !== input.expectedRevision) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_CONFLICT',
            httpStatus: 409,
            message: '该草稿已被其他管理员更新，请重新加载并核对差异',
            meta: { latestVersion: toAgentPresetVersionDto(row) },
          });
        }
        // 兼容未传 systemPackBindings 的管理端草稿编辑：继承草稿原有能力包配置防静默清空
        if (
          input.harnessPolicy !== undefined &&
          input.harnessPolicy.systemPackBindings === undefined &&
          row.harnessPolicy?.systemPackBindings !== undefined
        ) {
          normalizedPatch = {
            ...normalizedPatch,
            harnessPolicy: resolveHarnessRunPolicy({
              ...input.harnessPolicy,
              systemPackBindings: row.harnessPolicy.systemPackBindings,
            }),
          };
        }
        if (input.boundSkillCodes !== undefined || input.featuredSkillCodes !== undefined) {
          const previous = boundFeaturedCodes(row.featuredSkillCodes, row.boundSkillCodes);
          normalizedPatch = { ...normalizedPatch, featuredSkillCodes: boundFeaturedCodes(
            input.featuredSkillCodes === undefined ? previous : input.featuredSkillCodes,
            input.boundSkillCodes === undefined ? row.boundSkillCodes : input.boundSkillCodes,
          ) };
        }
        // 值未变化短路径：不递增 configRevision，不改 updated_at，不重置试跑时效
        if (isPresetVersionConfigEqual(row, normalizedPatch)) {
          return { row, changed: false };
        }
        const updated = await agentPresetRepository.updateDraftVersionPlatform(tx, {
          agentCode,
          version,
          nextRevision: row.configRevision + 1,
          ...normalizedPatch,
        });
        await hitlApprovalRepository.cancelPendingByPresetVersionPlatform(
          tx,
          PLATFORM_TENANT_ID,
          agentCode,
          version,
          '草稿配置已修改，原审批已失效，请新建试跑会话重测',
        );
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.version.update',
          targetType: 'agent_preset_version',
          targetId: updated.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { agentCode, version, configRevision: updated.configRevision },
        });
        return { row: updated, changed: true };
      });
      if (result.changed) {
        await bumpPresetCache(agentCode);
      }
      return result.row;
    },

    /** 删除未灰度草稿版本（不回退版本号，同事务失效旧试跑审批） */
    async deleteDraftVersion(
      adminCtx: TenantContext,
      agentCode: string,
      version: number,
      expectedRevision?: number,
    ): Promise<{ readonly deletedVersion: number }> {
      await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_NOT_FOUND', httpStatus: 404, message: `数字员工 ${agentCode} 不存在` });
        }
        const row = await agentPresetRepository.findVersionPlatform(tx, agentCode, version);
        if (!row) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${version} 不存在`,
          });
        }
        if (row.status === 'CANARY') {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_LOCKED',
            httpStatus: 409,
            message: '灰度期间已锁定，不可删除',
          });
        }
        if (row.status !== 'DRAFT') {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_IMMUTABLE',
            httpStatus: 409,
            message: '正式版与历史版本不可删除',
          });
        }
        if (expectedRevision !== undefined && row.configRevision !== expectedRevision) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_CONFLICT',
            httpStatus: 409,
            message: '草稿已被更新，请刷新后重试删除',
            meta: { latestVersion: toAgentPresetVersionDto(row) },
          });
        }
        await hitlApprovalRepository.cancelPendingByPresetVersionPlatform(
          tx,
          PLATFORM_TENANT_ID,
          agentCode,
          version,
          '草稿已删除，原审批已失效',
        );
        await agentPresetRepository.deleteDraftVersionPlatform(tx, agentCode, version);
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.version.delete',
          targetType: 'agent_preset_version',
          targetId: row.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          beforeSnapshot: { agentCode, version },
        });
      });
      await bumpPresetCache(agentCode);
      return { deletedVersion: version };
    },

    async publishVersion(
      adminCtx: TenantContext,
      agentCode: string,
      version: number,
      opts?: { readonly expectedRevision?: number; readonly expectedPublishedVersion?: number | null },
    ) {
      const targetRowForCheck = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentPresetRepository.findVersionPlatform(tx, agentCode, version),
      );
      if (!targetRowForCheck) {
        throw AppError.of({
          code: 'AGENT_PRESET_VERSION_NOT_FOUND',
          httpStatus: 404,
          message: `数字员工 ${agentCode} 版本 v${version} 不存在`,
        });
      }
      await assertChatRoutingReady(targetRowForCheck.modelProfileKey, true);

      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_NOT_FOUND', httpStatus: 404, message: `数字员工 ${agentCode} 不存在` });
        }
        const verRow = await agentPresetRepository.findVersionPlatform(tx, agentCode, version);
        if (!verRow) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${version} 不存在`,
          });
        }
        if (opts?.expectedRevision !== undefined && verRow.configRevision !== opts.expectedRevision) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_CONFLICT',
            httpStatus: 409,
            message: '目标版本配置已变更，请重新核对差异后再发布',
            meta: { latestVersion: toAgentPresetVersionDto(verRow) },
          });
        }
        if (
          opts?.expectedPublishedVersion !== undefined &&
          preset.publishedVersion !== opts.expectedPublishedVersion
        ) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_CONFLICT',
            httpStatus: 409,
            message: '线上正式版已发生变化，请刷新后重新确认发布',
          });
        }
        const published = await agentPresetRepository.publishVersionPlatform(tx, agentCode, version);
        if (!published) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${version} 不存在`,
          });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.publish',
          targetType: 'agent_preset_version',
          targetId: published.versionRow.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { agentCode, publishedVersion: version },
        });
        return published;
      });
      await bumpPresetCache(agentCode);
      return res;
    },

    async configureCanary(
      adminCtx: TenantContext,
      agentCode: string,
      input: {
        readonly version: number | null;
        readonly canaryPercent: number;
        readonly canaryTenantIds?: readonly string[];
        readonly disable?: boolean;
        readonly cloneToDraft?: boolean;
        readonly expectedRevision?: number;
      },
    ): Promise<{ readonly preset: AgentPresetRow; readonly clonedDraftVersion?: AgentPresetVersionRow }> {
      const isDisable = input.disable === true || input.version === null;
      if (!isDisable && input.version !== null) {
        const verCheck = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.findVersionPlatform(tx, agentCode, input.version!),
        );
        if (!verCheck) {
          throw AppError.of({
            code: 'AGENT_PRESET_VERSION_NOT_FOUND',
            httpStatus: 404,
            message: `数字员工 ${agentCode} 版本 v${input.version} 不存在`,
          });
        }
        await assertChatRoutingReady(verCheck.modelProfileKey, true);
      }

      const outcome = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.lockPresetByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }

        if (!isDisable) {
          if (preset.publishedVersion === null) {
            throw AppError.of({
              code: 'AGENT_PRESET_PUBLISH_REQUIRED_BEFORE_CANARY',
              httpStatus: 422,
              message: '请先正式发布至少一个版本后，再开启灰度验证',
            });
          }
          if (preset.canaryVersion !== null && preset.canaryVersion !== input.version) {
            throw AppError.of({
              code: 'AGENT_PRESET_CANARY_ALREADY_ACTIVE',
              httpStatus: 409,
              message: `当前已有灰度版本 v${preset.canaryVersion}，请先关闭现有灰度后再切换`,
            });
          }
          const ver = await agentPresetRepository.findVersionPlatform(tx, agentCode, input.version!);
          if (!ver) {
            throw AppError.of({
              code: 'AGENT_PRESET_VERSION_NOT_FOUND',
              httpStatus: 404,
              message: `数字员工 ${agentCode} 版本 v${input.version} 不存在`,
            });
          }
          if (input.expectedRevision !== undefined && ver.configRevision !== input.expectedRevision) {
            throw AppError.of({
              code: 'AGENT_PRESET_VERSION_CONFLICT',
              httpStatus: 409,
              message: '版本配置已变更，请刷新后重新开启灰度',
              meta: { latestVersion: toAgentPresetVersionDto(ver) },
            });
          }
        }

        const prevCanaryVersion = preset.canaryVersion;
        const row = await agentPresetRepository.configureCanaryPlatform(tx, agentCode, {
          version: isDisable ? null : input.version,
          canaryPercent: isDisable ? 0 : input.canaryPercent,
          canaryTenantIds: isDisable ? [] : (input.canaryTenantIds ?? []),
        });
        if (!row) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }

        let clonedDraftVersion: AgentPresetVersionRow | undefined;
        if (isDisable && input.cloneToDraft && prevCanaryVersion !== null) {
          const existingDraft = await agentPresetRepository.findDraftVersionPlatform(tx, agentCode);
          if (!existingDraft) {
            const sourceVer = await agentPresetRepository.findVersionPlatform(tx, agentCode, prevCanaryVersion);
            if (sourceVer) {
              const nextVer = await agentPresetRepository.allocateNextVersionNumberPlatform(tx, agentCode);
              clonedDraftVersion = await agentPresetRepository.createVersionPlatform(tx, {
                id: IdFactory.agentPresetVersion(),
                presetId: preset.id as ReturnType<typeof IdFactory.agentPreset>,
                agentCode,
                version: nextVer,
                status: 'DRAFT',
                systemPrompt: sourceVer.systemPrompt,
                modelProfileKey: sourceVer.modelProfileKey,
                allowedTools: sourceVer.allowedTools,
                featuredSkillCodes: boundFeaturedCodes(sourceVer.featuredSkillCodes, sourceVer.boundSkillCodes),
                connectorPolicy: sourceVer.connectorPolicy,
                kbPolicy: sourceVer.kbPolicy,
                delegateTargetCodes: sourceVer.delegateTargetCodes,
                handoffTargetCodes: sourceVer.handoffTargetCodes,
                boundSkillCodes: sourceVer.boundSkillCodes,
                harnessPolicy: sourceVer.harnessPolicy,
                hitlActionOverrides: sourceVer.hitlActionOverrides,
                changeNote: `从已关闭灰度 v${prevCanaryVersion} 克隆`,
                createdBy: adminCtx.userId,
              });
            }
          }
        }

        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.canary',
          targetType: 'agent_preset',
          targetId: row.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: { ...input, clonedDraftVersion: clonedDraftVersion?.version ?? null },
        });
        return { preset: row, ...(clonedDraftVersion ? { clonedDraftVersion } : {}) };
      });
      await bumpPresetCache(agentCode);
      return outcome;
    },
  };
}

export type AgentPresetService = ReturnType<typeof createAgentPresetService>;
