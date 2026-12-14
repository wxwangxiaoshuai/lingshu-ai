import { checkAgentAccess, PLAN_CATALOG, type PlanAgentAccessPolicy } from '@lingshu/billing';
import {
  agentPresetRepository,
  auditRepository,
  catalogPricingRepository,
  withPlatformAdminTransaction,
  type AgentPresetRow,
  type AgentPresetVersionRow,
  type LingShuDb,
} from '@lingshu/db';
import { selectPresetVersionForNewSession } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  resolveHarnessRunPolicy,
  type AgentPresetStatus,
  type HarnessRunPolicyInput,
  type HitlLevel,
  type PlanCode,
  type TenantContext,
} from '@lingshu/shared';

export interface AgentPresetServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
}

/** 从 985 catalog_skus.payload 正向读取套餐的内置员工与可临时雇佣员工策略 */
export async function loadPlanAgentPolicy(
  db: LingShuDb,
  planCode: PlanCode,
): Promise<PlanAgentAccessPolicy> {
  const base = PLAN_CATALOG[planCode];
  const skus = await withPlatformAdminTransaction(db, (tx) =>
    catalogPricingRepository.listActiveSkus(tx, 'PLAN'),
  );
  const matched = skus.find((s) => s.planCode === planCode);
  const payload = matched?.payload as Record<string, unknown> | undefined;
  const enabledAgents = Array.isArray(payload?.enabledAgents)
    ? payload.enabledAgents.filter((x): x is string => typeof x === 'string')
    : base.enabledAgents;
  const tempHireableAgents = Array.isArray(payload?.tempHireableAgents)
    ? payload.tempHireableAgents.filter((x): x is string => typeof x === 'string')
    : undefined;
  return {
    enabledAgents,
    ...(tempHireableAgents ? { tempHireableAgents } : {}),
  };
}

/** 100% 数据驱动数字员工 Preset 服务（底层纯资产管理 + 商家端套餐正向联动视图） */
export function createAgentPresetService(deps: AgentPresetServiceDeps) {
  async function bumpPresetCache(agentCode: string): Promise<void> {
    await deps.redis.incr(RedisKeys.agentPresetVersionCache(agentCode)).catch(() => {});
  }

  return {
    getPlanAgentPolicy: (planCode: PlanCode) => loadPlanAgentPolicy(deps.db, planCode),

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

    /** 商家端：实时返回当前租户可见（INCLUDED 或 TEMP_HIRE_ALLOWED）的 ACTIVE 数字员工列表 */
    async listVisiblePresetsForMerchant(ctx: TenantContext) {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const [presets, planPolicy] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' }),
        ),
        loadPlanAgentPolicy(deps.db, planCode),
      ]);

      const ent = {
        canExecuteActiveAiTasks: ctx.entitlements?.canExecuteActiveAiTasks ?? true,
        allowTempHire: ctx.entitlements?.allowTempHire ?? false,
        enabledAgents: ctx.entitlements?.enabledAgents ?? planPolicy.enabledAgents,
        planCode,
        customEnabledAgentsOverride: ctx.entitlements?.customEnabledAgentsOverride,
      };

      const items = [];
      for (const p of presets) {
        if (p.publishedVersion === null) continue;
        const access = checkAgentAccess(ent, p.agentCode, planPolicy);
        if (access.decision === 'DENIED') continue;
        items.push({
          agentCode: p.agentCode,
          name: p.name,
          icon: p.icon,
          description: p.description,
          category: p.category,
          accessDecision: access.decision,
        });
      }
      return { items };
    },

    /** 管理端：分页查询平台数字员工主记录（支持状态/领域筛选与关键词搜索） */
    async listPresetsAdmin(filter?: {
      readonly status?: AgentPresetStatus;
      readonly category?: string;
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
        readonly category?: string;
        readonly systemPrompt: string;
        readonly modelProfileKey?: string;
        readonly allowedTools?: readonly string[];
        readonly boundSkillCodes?: readonly string[] | null;
        readonly harnessPolicy?: HarnessRunPolicyInput;
        readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      },
    ): Promise<{ readonly preset: AgentPresetRow; readonly version: AgentPresetVersionRow }> {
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
        });
        const version = await agentPresetRepository.createVersionPlatform(tx, {
          id: IdFactory.agentPresetVersion(),
          presetId,
          agentCode: input.agentCode,
          version: 1,
          status: 'DRAFT',
          systemPrompt: input.systemPrompt,
          modelProfileKey: input.modelProfileKey ?? 'chat.default',
          allowedTools: input.allowedTools ?? ['read_attachment', 'skill_load'],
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
          afterSnapshot: { agentCode: preset.agentCode, name: preset.name },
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
        readonly category?: string;
        readonly status?: AgentPresetStatus;
      },
    ): Promise<AgentPresetRow> {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await agentPresetRepository.updatePresetPlatform(tx, agentCode, patch);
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
          afterSnapshot: patch,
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
        readonly boundSkillCodes?: readonly string[] | null;
        readonly harnessPolicy?: HarnessRunPolicyInput;
        readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
        readonly changeNote?: string;
      },
    ): Promise<AgentPresetVersionRow> {
      const clampedPolicy = resolveHarnessRunPolicy(input.harnessPolicy);
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const preset = await agentPresetRepository.findByCodePlatform(tx, agentCode);
        if (!preset) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        const nextVer = await agentPresetRepository.getNextVersionNumberPlatform(tx, agentCode);
        return agentPresetRepository.createVersionPlatform(tx, {
          id: IdFactory.agentPresetVersion(),
          presetId: preset.id as ReturnType<typeof IdFactory.agentPreset>,
          agentCode,
          version: nextVer,
          status: 'DRAFT',
          systemPrompt: input.systemPrompt,
          modelProfileKey: input.modelProfileKey ?? 'chat.default',
          allowedTools: input.allowedTools,
          boundSkillCodes: input.boundSkillCodes ?? null,
          harnessPolicy: clampedPolicy,
          hitlActionOverrides: input.hitlActionOverrides ?? {},
          changeNote: input.changeNote ?? '',
          createdBy: adminCtx.userId,
        });
      });
    },

    async publishVersion(adminCtx: TenantContext, agentCode: string, version: number) {
      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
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
      },
    ): Promise<AgentPresetRow> {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        if (input.version !== null) {
          const ver = await agentPresetRepository.findVersionPlatform(tx, agentCode, input.version);
          if (!ver) {
            throw AppError.of({
              code: 'AGENT_PRESET_VERSION_NOT_FOUND',
              httpStatus: 404,
              message: `数字员工 ${agentCode} 版本 v${input.version} 不存在`,
            });
          }
        }
        const row = await agentPresetRepository.configureCanaryPlatform(tx, agentCode, {
          version: input.version,
          canaryPercent: input.canaryPercent,
          canaryTenantIds: input.canaryTenantIds ?? [],
        });
        if (!row) {
          throw AppError.of({ code: 'AGENT_PRESET_INVALID', httpStatus: 404, message: '数字员工不存在' });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.preset.canary',
          targetType: 'agent_preset',
          targetId: row.id,
          traceId: adminCtx.traceId,
          afterSnapshot: input,
        });
        return row;
      });
      await bumpPresetCache(agentCode);
      return updated;
    },
  };
}

export type AgentPresetService = ReturnType<typeof createAgentPresetService>;
