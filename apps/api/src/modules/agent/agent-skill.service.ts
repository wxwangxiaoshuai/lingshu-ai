import {
  agentSkillRepository,
  auditRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentSkillRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_PRIVATE_SKILL_MAX_CHARS,
  AGENT_PRIVATE_SKILL_MAX_COUNT,
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  type AgentSkillId,
  type TenantContext,
} from '@lingshu/shared';

/** 三层 Skill Plane 业务服务（商家端私有 TENANT Skill + 管理端 PLATFORM/INDUSTRY Skill） */
export function createAgentSkillService(deps: { readonly db: LingShuDb }) {
  return {
    /** 商家端：列出本租户私有技能；支持 includeOfficial=true 合并平台/行业官方技能（D-04 向后兼容） */
    async listTenantSkills(
      ctx: TenantContext,
      opts?: { readonly includeOfficial?: boolean; readonly enabledOnly?: boolean },
    ): Promise<{ readonly items: AgentSkillRow[] }> {
      if (!opts?.includeOfficial) {
        const items = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
        );
        return { items: opts?.enabledOnly ? items.filter((s) => s.enabled) : items };
      }

      const [{ tenantSkills, industryCode }, platformSkills] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [skills, tenant] = await Promise.all([
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
            tenantRepository.findById(tx, ctx.tenantId),
          ]);
          return { tenantSkills: skills, industryCode: tenant?.industry ?? null };
        }),
        withPlatformAdminTransaction(deps.db, (ptx) =>
          agentSkillRepository.listPlatformSkillsPlatform(ptx, {}),
        ),
      ]);

      // 按 skillCode 合并：PLATFORM < INDUSTRY（匹配本租户行业）< TENANT（非锁定允许同名覆盖）
      const merged = new Map<string, AgentSkillRow>();
      for (const s of platformSkills) {
        if (s.scope === 'PLATFORM') {
          merged.set(s.skillCode, s);
        }
      }
      for (const s of platformSkills) {
        if (s.scope === 'INDUSTRY' && (!s.industryCode || s.industryCode === industryCode)) {
          const prev = merged.get(s.skillCode);
          if (!prev?.locked) {
            merged.set(s.skillCode, s);
          }
        }
      }
      for (const s of tenantSkills) {
        const prev = merged.get(s.skillCode);
        if (!prev?.locked) {
          merged.set(s.skillCode, s);
        }
      }

      const items = [...merged.values()];
      return { items: opts.enabledOnly ? items.filter((s) => s.enabled) : items };
    },

    /** 商家端：创建租户私有技能（受平台 locked=true 防覆写、字数 <= 8000 与数量 <= 50 保护） */
    async createTenantSkill(
      ctx: TenantContext,
      input: {
        readonly skillCode: string;
        readonly title: string;
        readonly icon?: string | null;
        readonly summary: string;
        readonly content: string;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      if (input.content.length > AGENT_PRIVATE_SKILL_MAX_CHARS) {
        throw AppError.of({
          code: 'AGENT_SKILL_LIMIT_EXCEEDED',
          httpStatus: 422,
          message: `租户私有技能正文长度不能超过 ${AGENT_PRIVATE_SKILL_MAX_CHARS} 字`,
        });
      }

      const isLocked = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentSkillRepository.isLockedPlatformSkillPlatform(tx, input.skillCode),
      );
      if (isLocked) {
        throw AppError.of({
          code: 'AGENT_SKILL_LOCKED',
          httpStatus: 403,
          message: `技能编码 ${input.skillCode} 已被平台锁定，禁止租户覆写`,
        });
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const count = await agentSkillRepository.countActiveByTenant(tx, ctx.tenantId);
        if (count >= AGENT_PRIVATE_SKILL_MAX_COUNT) {
          throw AppError.of({
            code: 'AGENT_SKILL_LIMIT_EXCEEDED',
            httpStatus: 422,
            message: `单个企业最多维护 ${AGENT_PRIVATE_SKILL_MAX_COUNT} 条私有技能`,
          });
        }
        return agentSkillRepository.create(tx, ctx.tenantId, {
          id: IdFactory.agentSkill(),
          skillCode: input.skillCode,
          scope: 'TENANT',
          title: input.title,
          icon: input.icon,
          summary: input.summary,
          content: input.content,
          requiredConnectors: input.requiredConnectors,
          requiredTools: input.requiredTools,
          enabled: input.enabled ?? true,
          actorUserId: ctx.userId,
        });
      });
    },

    async updateTenantSkill(
      ctx: TenantContext,
      skillId: AgentSkillId,
      input: {
        readonly title?: string;
        readonly icon?: string | null;
        readonly summary?: string;
        readonly content?: string;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      if (input.content !== undefined && input.content.length > AGENT_PRIVATE_SKILL_MAX_CHARS) {
        throw AppError.of({
          code: 'AGENT_SKILL_LIMIT_EXCEEDED',
          httpStatus: 422,
          message: `租户私有技能正文长度不能超过 ${AGENT_PRIVATE_SKILL_MAX_CHARS} 字`,
        });
      }
      if (input.enabled === true) {
        const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentSkillRepository.findById(tx, ctx.tenantId, skillId),
        );
        if (!existing) {
          throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
        }
        const isLocked = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentSkillRepository.isLockedPlatformSkillPlatform(tx, existing.skillCode),
        );
        if (isLocked) {
          throw AppError.of({
            code: 'AGENT_SKILL_LOCKED',
            httpStatus: 403,
            message: `技能编码 ${existing.skillCode} 已被平台锁定，禁止租户启用`,
          });
        }
      }
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSkillRepository.update(tx, ctx.tenantId, skillId, {
          ...input,
          actorUserId: ctx.userId,
        }),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
      }
      return updated;
    },

    async deleteTenantSkill(ctx: TenantContext, skillId: AgentSkillId): Promise<{ readonly deleted: true }> {
      const deleted = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSkillRepository.softDelete(tx, ctx.tenantId, skillId, ctx.userId),
      );
      if (!deleted) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
      }
      return { deleted: true };
    },

    /** 管理端：列出平台/行业 Skill */
    async listPlatformSkills(filter?: {
      readonly scope?: 'PLATFORM' | 'INDUSTRY';
      readonly industryCode?: string;
      readonly keyword?: string;
      readonly page?: number;
      readonly pageSize?: number;
    }): Promise<{
      readonly items: AgentSkillRow[];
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
        agentSkillRepository.listPlatformSkillsPagedPlatform(tx, {
          scope: filter?.scope,
          industryCode: filter?.industryCode,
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

    /** 管理端：创建平台/行业 Skill（统一落库 PLATFORM_TENANT_ID） */
    async createPlatformSkill(
      adminCtx: TenantContext,
      input: {
        readonly skillCode: string;
        readonly scope: 'PLATFORM' | 'INDUSTRY';
        readonly industryCode?: string | null;
        readonly title: string;
        readonly icon?: string | null;
        readonly summary: string;
        readonly content: string;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly locked?: boolean;
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      if (input.scope === 'INDUSTRY' && !input.industryCode?.trim()) {
        throw AppError.validation({ industryCode: ['行业技能必须指定 industryCode'] });
      }
      if (input.scope === 'INDUSTRY') {
        const isLocked = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentSkillRepository.isLockedPlatformSkillPlatform(tx, input.skillCode),
        );
        if (isLocked) {
          throw AppError.of({
            code: 'AGENT_SKILL_LOCKED',
            httpStatus: 403,
            message: `技能编码 ${input.skillCode} 已被平台锁定，禁止行业层覆写`,
          });
        }
      }
      return withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const created = await agentSkillRepository.create(tx, PLATFORM_TENANT_ID, {
          id: IdFactory.agentSkill(),
          skillCode: input.skillCode,
          scope: input.scope,
          industryCode: input.scope === 'INDUSTRY' ? input.industryCode!.trim() : null,
          title: input.title,
          icon: input.icon,
          summary: input.summary,
          content: input.content,
          requiredConnectors: input.requiredConnectors,
          requiredTools: input.requiredTools,
          locked: input.scope === 'PLATFORM' ? (input.locked ?? false) : false,
          enabled: input.enabled ?? true,
          actorUserId: adminCtx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.skill.create',
          targetType: 'agent_skill',
          targetId: created.id,
          traceId: adminCtx.traceId,
          afterSnapshot: { skillCode: created.skillCode, scope: created.scope, locked: created.locked },
        });
        return created;
      });
    },

    async updatePlatformSkill(
      adminCtx: TenantContext,
      skillId: AgentSkillId,
      input: {
        readonly title?: string;
        readonly icon?: string | null;
        readonly summary?: string;
        readonly content?: string;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly locked?: boolean;
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      const updated = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const row = await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, skillId, {
          ...input,
          actorUserId: adminCtx.userId,
        });
        if (!row) return null;
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.skill.update',
          targetType: 'agent_skill',
          targetId: row.id,
          traceId: adminCtx.traceId,
          afterSnapshot: input,
        });
        return row;
      });
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '平台技能不存在' });
      }
      return updated;
    },

    async deletePlatformSkill(adminCtx: TenantContext, skillId: AgentSkillId): Promise<{ readonly deleted: true }> {
      const ok = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        agentSkillRepository.softDelete(tx, PLATFORM_TENANT_ID, skillId, adminCtx.userId),
      );
      if (!ok) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '平台技能不存在' });
      }
      return { deleted: true };
    },
  };
}

export type AgentSkillService = ReturnType<typeof createAgentSkillService>;
