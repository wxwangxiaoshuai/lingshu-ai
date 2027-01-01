import type { SkillPreparation } from '@lingshu/shared';
import {
  agentPresetRepository,
  agentSkillRepository,
  auditRepository,
  tenantAgentBindingRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentSkillRow,
  type LingShuDb,
  type PlatformTx,
} from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AGENT_PRIVATE_SKILL_MAX_CHARS,
  AGENT_PRIVATE_SKILL_MAX_COUNT,
  AppError,
  IdFactory,
  MerchantSkillCategorySchema,
  PLATFORM_TENANT_ID,
  resolveEffectiveSkills,
  type AdminSkillReferenceCheckDto,
  type AgentReferenceCheckDto,
  type AgentSkillId,
  type MerchantSkillCategory,
  type SkillCategory,
  type SystemCapabilityPackCode,
  type TenantContext,
} from '@lingshu/shared';

export type MerchantSkillListItem = AgentSkillRow & {
  readonly assignedAgentCodes: readonly string[];
  readonly pinnedAgentCodes: readonly string[];
};

const SKILL_CODE_REGEX = /^[a-z][a-z0-9_-]{1,63}$/;

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  return code === '23505';
}

function assertNotAssigningToOrchestrator(
  agentCodes: readonly string[] | undefined,
  protectedCodes: ReadonlySet<string>,
): void {
  if (!agentCodes?.length) return;
  for (const code of agentCodes) {
    if (code === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE || protectedCodes.has(code)) {
      throw AppError.of({
        code: 'AGENT_ORCHESTRATOR_LOCKED',
        httpStatus: 422,
        message: 'AI 经营总管家自动掌握全门店可用技能，无需也不支持单独归属或置顶',
      });
    }
  }
}

/** 三层 Skill Plane 业务服务（商家端私有 TENANT Skill + 管理端 PLATFORM/INDUSTRY Skill） */
/** 统一校验管理端技能的 targetAgentCodes（FR-11 / P2-3：仅 INDUSTRY 层允许配置合法非保护专项员工编码） */
async function validateTargetAgentCodes(
  tx: PlatformTx,
  scope: 'PLATFORM' | 'INDUSTRY' | 'TENANT',
  targetAgentCodes: readonly string[] | undefined,
): Promise<readonly string[] | undefined> {
  if (targetAgentCodes === undefined) return undefined;
  const deduped = [...new Set(targetAgentCodes.map((c) => c.trim()).filter(Boolean))];
  if (scope !== 'INDUSTRY') {
    if (deduped.length > 0) {
      throw AppError.validation({ targetAgentCodes: ['仅行业级（INDUSTRY）技能支持配置适用专项员工编码'] });
    }
    return [];
  }
  if (deduped.length === 0) return [];
  const presets = await agentPresetRepository.listPresetsPlatform(tx);
  const validSpecialistCodes = new Set(
    presets
      .filter((p) => !p.isProtected && p.agentCode !== AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE)
      .map((p) => p.agentCode),
  );
  const invalid = deduped.filter((code) => !validSpecialistCodes.has(code));
  if (invalid.length > 0) {
    throw AppError.validation({
      targetAgentCodes: [`包含非法或受保护的员工编码：${invalid.join(', ')}`],
    });
  }
  return deduped;
}

export function createAgentSkillService(deps: { readonly db: LingShuDb }) {
  async function loadPresetNameAndProtectedMaps(): Promise<{
    readonly nameMap: Map<string, string>;
    readonly protectedCodes: Set<string>;
  }> {
    const presets = await withPlatformAdminTransaction(deps.db, (tx) =>
      agentPresetRepository.listPresetsPlatform(tx, {}),
    );
    const nameMap = new Map<string, string>();
    const protectedCodes = new Set<string>();
    for (const p of presets) {
      nameMap.set(p.agentCode, p.name);
      if (p.isProtected || p.interactionMode === 'orchestrator_hub') {
        protectedCodes.add(p.agentCode);
      }
    }
    return { nameMap, protectedCodes };
  }

  return {
    /** 商家端：列出本租户私有技能；支持 includeOfficial=true 合并平台/行业官方技能（过滤 system_ops） */
    async listTenantSkills(
      ctx: TenantContext,
      opts?: { readonly includeOfficial?: boolean; readonly enabledOnly?: boolean },
    ): Promise<{ readonly items: MerchantSkillListItem[] }> {
      if (!opts?.includeOfficial) {
        const { items, bindings } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [skills, rows] = await Promise.all([
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
            tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
          ]);
          return { items: skills, bindings: rows };
        });
        const assignedBySkill = new Map<string, string[]>();
        const pinnedBySkill = new Map<string, string[]>();
        for (const b of bindings) {
          for (const code of b.assignedSkillCodes) {
            const arr = assignedBySkill.get(code) ?? [];
            arr.push(b.agentCode);
            assignedBySkill.set(code, arr);
          }
          for (const code of b.pinnedSkillCodes) {
            const arr = pinnedBySkill.get(code) ?? [];
            arr.push(b.agentCode);
            pinnedBySkill.set(code, arr);
          }
        }
        const filtered = (opts?.enabledOnly ? items.filter((s) => s.enabled) : items).filter(
          (s) => s.category !== 'system_ops',
        );
        return {
          items: filtered.map((s) => ({
            ...s,
            assignedAgentCodes: assignedBySkill.get(s.skillCode) ?? [],
            pinnedAgentCodes: pinnedBySkill.get(s.skillCode) ?? [],
          })),
        };
      }

      const [{ tenantSkills, industryCode, bindings }, platformSkills] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [skills, tenant, rows] = await Promise.all([
            agentSkillRepository.listByTenant(tx, ctx.tenantId, { scope: 'TENANT' }),
            tenantRepository.findById(tx, ctx.tenantId),
            tenantAgentBindingRepository.listByTenant(tx, ctx.tenantId),
          ]);
          return { tenantSkills: skills, industryCode: tenant?.industry ?? null, bindings: rows };
        }),
        withPlatformAdminTransaction(deps.db, (ptx) =>
          agentSkillRepository.listPlatformSkillsPlatform(ptx, {}),
        ),
      ]);

      const assignedBySkill = new Map<string, string[]>();
      const pinnedBySkill = new Map<string, string[]>();
      for (const b of bindings) {
        for (const code of b.assignedSkillCodes) {
          const arr = assignedBySkill.get(code) ?? [];
          arr.push(b.agentCode);
          assignedBySkill.set(code, arr);
        }
        for (const code of b.pinnedSkillCodes) {
          const arr = pinnedBySkill.get(code) ?? [];
          arr.push(b.agentCode);
          pinnedBySkill.set(code, arr);
        }
      }

      // 统一复用 @lingshu/shared resolveEffectiveSkills：停用态租户技能绝不遮蔽启用态官方技能，仅启用态 PLATFORM.locked 阻止覆写
      let items: AgentSkillRow[];
      if (opts.enabledOnly) {
        items = resolveEffectiveSkills({
          platformSkills: platformSkills.filter((s) => s.scope === 'PLATFORM' && s.category !== 'system_ops'),
          industrySkills: platformSkills.filter((s) => s.scope === 'INDUSTRY' && s.category !== 'system_ops'),
          tenantSkills: tenantSkills.filter((s) => s.category !== 'system_ops'),
          industryCode,
        });
      } else {
        const effective = resolveEffectiveSkills({
          platformSkills: platformSkills.filter((s) => s.scope === 'PLATFORM' && s.category !== 'system_ops'),
          industrySkills: platformSkills.filter((s) => s.scope === 'INDUSTRY' && s.category !== 'system_ops'),
          tenantSkills: tenantSkills.filter((s) => s.category !== 'system_ops'),
          industryCode,
        });
        const effectiveIds = new Set(effective.map((s) => s.id));
        const extraDisabledTenantSkills: AgentSkillRow[] = [];
        // 含停用态列表视图：保留全部未进入生效集的停用态租户私有技能（含覆写官方 skillCode 的停用记录），避免形成不可见幽灵死锁
        for (const s of tenantSkills) {
          if (s.category === 'system_ops') continue;
          if (!effectiveIds.has(s.id)) extraDisabledTenantSkills.push(s);
        }
        items = [...effective, ...extraDisabledTenantSkills];
      }
      return {
        items: items.map((s) => ({
          ...s,
          assignedAgentCodes: s.scope === 'TENANT' ? (assignedBySkill.get(s.skillCode) ?? []) : [],
          pinnedAgentCodes: s.scope === 'TENANT' ? (pinnedBySkill.get(s.skillCode) ?? []) : [],
        })),
      };
    },

    /** 商家端：创建租户私有技能（受平台 locked=true 防覆写、字数 <= 8000 与数量 <= 50 保护，同事务写入归属与置顶） */
    async createTenantSkill(
      ctx: TenantContext,
      input: {
        readonly skillCode: string;
        readonly category?: MerchantSkillCategory;
        readonly title: string;
        readonly icon?: string | null;
        readonly summary: string;
        readonly content: string;
        readonly preparation?: SkillPreparation | null | undefined;
        readonly sampleOutputTitle?: string | null;
        readonly sampleOutputContent?: string | null;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly assignedAgentCodes?: readonly string[];
        readonly pinnedAgentCodes?: readonly string[];
        readonly enabled?: boolean;
      },
    ): Promise<MerchantSkillListItem> {
      if (!SKILL_CODE_REGEX.test(input.skillCode)) {
        throw AppError.validation({ skillCode: ['技能编码格式无效，仅允许小写字母开头及小写字母/数字/下划线/连字符'] });
      }
      if ((input.category as string | undefined) === 'system_ops') {
        throw AppError.of({
          code: 'SKILL_CATEGORY_FORBIDDEN',
          httpStatus: 422,
          message: '商家端不允许创建「系统操作」分类技能',
        });
      }
      if (input.category !== undefined && !MerchantSkillCategorySchema.safeParse(input.category).success) {
        throw AppError.validation({ category: [`不支持的技能分类：${String(input.category)}`] });
      }
      if (input.content.length > AGENT_PRIVATE_SKILL_MAX_CHARS) {
        throw AppError.of({
          code: 'AGENT_SKILL_LIMIT_EXCEEDED',
          httpStatus: 422,
          message: `租户私有技能正文长度不能超过 ${AGENT_PRIVATE_SKILL_MAX_CHARS} 字`,
        });
      }

      const [{ isLocked }, { nameMap, protectedCodes }] = await Promise.all([
        withPlatformAdminTransaction(deps.db, async (tx) => ({
          isLocked: await agentSkillRepository.isLockedPlatformSkillPlatform(tx, input.skillCode),
        })),
        loadPresetNameAndProtectedMaps(),
      ]);
      if (isLocked) {
        throw AppError.of({
          code: 'AGENT_SKILL_LOCKED',
          httpStatus: 403,
          message: `技能编码 ${input.skillCode} 已被平台锁定，禁止租户覆写`,
        });
      }
      assertNotAssigningToOrchestrator(input.assignedAgentCodes, protectedCodes);
      assertNotAssigningToOrchestrator(input.pinnedAgentCodes, protectedCodes);

      const enabled = input.enabled ?? true;
      const effectiveAssigned = enabled ? (input.assignedAgentCodes ?? []) : [];
      const effectivePinned = enabled ? (input.pinnedAgentCodes ?? []) : [];

      const created = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const count = await agentSkillRepository.countActiveByTenant(tx, ctx.tenantId);
        if (count >= AGENT_PRIVATE_SKILL_MAX_COUNT) {
          throw AppError.of({
            code: 'AGENT_SKILL_LIMIT_EXCEEDED',
            httpStatus: 422,
            message: `单个企业最多维护 ${AGENT_PRIVATE_SKILL_MAX_COUNT} 条私有技能`,
          });
        }
        let row: AgentSkillRow;
        try {
          row = await agentSkillRepository.create(tx, ctx.tenantId, {
            id: IdFactory.agentSkill(),
            skillCode: input.skillCode,
            scope: 'TENANT',
            category: input.category ?? 'general',
            title: input.title,
            icon: input.icon,
            summary: input.summary,
            content: input.content,
            sampleOutputTitle: input.sampleOutputTitle,
            sampleOutputContent: input.sampleOutputContent,
            preparation: input.preparation,
            requiredConnectors: input.requiredConnectors,
            requiredTools: input.requiredTools,
            enabled,
            actorUserId: ctx.userId,
          });
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw AppError.conflict(`技能编码 ${input.skillCode} 已存在`);
          }
          throw err;
        }
        if (effectiveAssigned.length > 0 || effectivePinned.length > 0) {
          await tenantAgentBindingRepository.syncSkillBindingForAgents(tx, ctx.tenantId, {
            skillCode: row.skillCode,
            assignedAgentCodes: effectiveAssigned,
            pinnedAgentCodes: effectivePinned,
            agentNameMap: nameMap,
            actorUserId: ctx.userId,
          });
        }
        return row;
      });
      return {
        ...created,
        assignedAgentCodes: effectiveAssigned,
        pinnedAgentCodes: effectivePinned.filter((c) => effectiveAssigned.includes(c)),
      };
    },

    async updateTenantSkill(
      ctx: TenantContext,
      skillId: AgentSkillId,
      input: {
        readonly category?: MerchantSkillCategory;
        readonly title?: string;
        readonly icon?: string | null;
        readonly summary?: string;
        readonly content?: string;
        readonly expectedUpdatedAt?: string;
        readonly preparation?: SkillPreparation | null | undefined;
        readonly sampleOutputTitle?: string | null;
        readonly sampleOutputContent?: string | null;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly assignedAgentCodes?: readonly string[];
        readonly pinnedAgentCodes?: readonly string[];
        readonly enabled?: boolean;
      },
    ): Promise<MerchantSkillListItem> {
      if ((input.category as string | undefined) === 'system_ops') {
        throw AppError.of({
          code: 'SKILL_CATEGORY_FORBIDDEN',
          httpStatus: 422,
          message: '商家端不允许将技能设为「系统操作」分类',
        });
      }
      if (input.category !== undefined && !MerchantSkillCategorySchema.safeParse(input.category).success) {
        throw AppError.validation({ category: [`不支持的技能分类：${String(input.category)}`] });
      }
      if (input.content !== undefined && input.content.length > AGENT_PRIVATE_SKILL_MAX_CHARS) {
        throw AppError.of({
          code: 'AGENT_SKILL_LIMIT_EXCEEDED',
          httpStatus: 422,
          message: `租户私有技能正文长度不能超过 ${AGENT_PRIVATE_SKILL_MAX_CHARS} 字`,
        });
      }
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSkillRepository.findById(tx, ctx.tenantId, skillId),
      );
      if (!existing) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
      }
      if (input.enabled === true) {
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

      const hasBindingPatch =
        input.assignedAgentCodes !== undefined || input.pinnedAgentCodes !== undefined;
      const { nameMap, protectedCodes } = hasBindingPatch
        ? await loadPresetNameAndProtectedMaps()
        : { nameMap: new Map<string, string>(), protectedCodes: new Set<string>() };
      if (hasBindingPatch) {
        assertNotAssigningToOrchestrator(input.assignedAgentCodes, protectedCodes);
        assertNotAssigningToOrchestrator(input.pinnedAgentCodes, protectedCodes);
      }

      const { updated, refs } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await agentSkillRepository.update(tx, ctx.tenantId, skillId, {
          expectedUpdatedAt: input.expectedUpdatedAt,
          category: input.category,
          title: input.title,
          icon: input.icon,
          summary: input.summary,
          content: input.content,
          sampleOutputTitle: input.sampleOutputTitle,
          sampleOutputContent: input.sampleOutputContent,
          preparation: input.preparation,
          requiredConnectors: input.requiredConnectors,
          requiredTools: input.requiredTools,
          enabled: input.enabled,
          actorUserId: ctx.userId,
        });
        if (!row && input.expectedUpdatedAt) throw AppError.conflict('技能已变更，请刷新后核对再保存');
        if (!row) {
          throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
        }
        const effectiveEnabled = input.enabled ?? existing.enabled;
        if (input.enabled === false) {
          // 禁用技能时同事务原子剔除员工归属与置顶引用，消除脏数据
          await tenantAgentBindingRepository.removeSkillCodeReferences(
            tx,
            ctx.tenantId,
            row.skillCode,
            ctx.userId,
          );
        } else if (hasBindingPatch) {
          if (!effectiveEnabled) {
            throw AppError.validation({ enabled: ['停用态技能不允许绑定或置顶至数字员工，请先启用'] });
          }
          const currentRefs = await tenantAgentBindingRepository.listAgentRefsBySkillCode(
            tx,
            ctx.tenantId,
            row.skillCode,
          );
          const nextAssigned = input.assignedAgentCodes ?? currentRefs.map((r) => r.agentCode);
          const nextPinned =
            input.pinnedAgentCodes ?? currentRefs.filter((r) => r.isPinned).map((r) => r.agentCode);
          await tenantAgentBindingRepository.syncSkillBindingForAgents(tx, ctx.tenantId, {
            skillCode: row.skillCode,
            assignedAgentCodes: nextAssigned,
            pinnedAgentCodes: nextPinned,
            agentNameMap: nameMap,
            actorUserId: ctx.userId,
          });
        }
        const finalRefs = await tenantAgentBindingRepository.listAgentRefsBySkillCode(
          tx,
          ctx.tenantId,
          row.skillCode,
        );
        return { updated: row, refs: finalRefs };
      });
      return {
        ...updated,
        assignedAgentCodes: refs.map((r) => r.agentCode),
        pinnedAgentCodes: refs.filter((r) => r.isPinned).map((r) => r.agentCode),
      };
    },

    /** 商家端只读预检：查询本租户下有哪些数字员工归属或置顶了该私有技能 */
    async getTenantSkillReferences(
      ctx: TenantContext,
      skillId: AgentSkillId,
    ): Promise<AgentReferenceCheckDto> {
      const [{ skill, refs }, { nameMap }] = await Promise.all([
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const row = await agentSkillRepository.findById(tx, ctx.tenantId, skillId);
          if (!row) return { skill: null, refs: [] };
          const list = await tenantAgentBindingRepository.listAgentRefsBySkillCode(
            tx,
            ctx.tenantId,
            row.skillCode,
          );
          return { skill: row, refs: list };
        }),
        loadPresetNameAndProtectedMaps(),
      ]);
      if (!skill) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '技能不存在' });
      }
      return {
        affectedAgents: refs.map((r) => ({
          agentCode: r.agentCode,
          agentName: nameMap.get(r.agentCode) ?? r.agentCode,
          isPinned: r.isPinned,
        })),
      };
    },

    async deleteTenantSkill(ctx: TenantContext, skillId: AgentSkillId): Promise<{ readonly deleted: true }> {
      const deleted = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await agentSkillRepository.findById(tx, ctx.tenantId, skillId);
        if (!existing) return false;
        await tenantAgentBindingRepository.removeSkillCodeReferences(
          tx,
          ctx.tenantId,
          existing.skillCode,
          ctx.userId,
        );
        return agentSkillRepository.softDelete(tx, ctx.tenantId, skillId, ctx.userId);
      });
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
        readonly category?: SkillCategory;
        readonly industryCode?: string | null;
        readonly title: string;
        readonly icon?: string | null;
        readonly summary: string;
        readonly content: string;
        readonly sampleOutputTitle?: string | null;
        readonly sampleOutputContent?: string | null;
        readonly starterPrompt?: string | null;
        readonly preparation?: SkillPreparation | null | undefined;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly requiredSystemPacks?: readonly SystemCapabilityPackCode[];
        readonly targetAgentCodes?: readonly string[];
        readonly locked?: boolean;
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      if (!SKILL_CODE_REGEX.test(input.skillCode.trim())) {
        throw AppError.validation({ skillCode: ['skillCode 格式无效（须为小写字母开头、2-64 位字母数字下划线或连字符）'] });
      }
      if (input.scope === 'INDUSTRY' && !input.industryCode?.trim()) {
        throw AppError.validation({ industryCode: ['行业技能必须指定 industryCode'] });
      }
      // 遵循 P2-3：在 PlatformTx 内统一完成 locked 校验与 targetAgentCodes 合法性校验，避免与 TenantTx 品牌类型冲突
      const validatedTargetAgentCodes = await withPlatformAdminTransaction(deps.db, async (tx) => {
        if (input.scope === 'INDUSTRY') {
          const isLocked = await agentSkillRepository.isLockedPlatformSkillPlatform(tx, input.skillCode);
          if (isLocked) {
            throw AppError.of({
              code: 'AGENT_SKILL_LOCKED',
              httpStatus: 403,
              message: `技能编码 ${input.skillCode} 已被平台锁定，禁止行业层覆写`,
            });
          }
        }
        return validateTargetAgentCodes(tx, input.scope, input.targetAgentCodes);
      });
      return withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        let created: AgentSkillRow;
        try {
          created = await agentSkillRepository.create(tx, PLATFORM_TENANT_ID, {
            id: IdFactory.agentSkill(),
            skillCode: input.skillCode,
            scope: input.scope,
            category: input.category ?? 'general',
            industryCode: input.scope === 'INDUSTRY' ? input.industryCode!.trim() : null,
            title: input.title,
            icon: input.icon,
            summary: input.summary,
            content: input.content,
            sampleOutputTitle: input.sampleOutputTitle ?? null,
            sampleOutputContent: input.sampleOutputContent ?? null,
            starterPrompt: input.starterPrompt ?? null,
            preparation: input.preparation,
            requiredConnectors: input.requiredConnectors,
            requiredTools: input.requiredTools,
            requiredSystemPacks: input.requiredSystemPacks,
            targetAgentCodes: validatedTargetAgentCodes ?? [],
            locked: input.scope === 'PLATFORM' ? (input.locked ?? false) : false,
            enabled: input.enabled ?? true,
            actorUserId: adminCtx.userId,
          });
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw AppError.conflict(`平台/行业技能编码 ${input.skillCode} 已存在`);
          }
          throw err;
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.skill.create',
          targetType: 'agent_skill',
          targetId: created.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: {
            skillCode: created.skillCode,
            scope: created.scope,
            category: created.category,
            locked: created.locked,
          },
        });
        return created;
      });
    },

    /** 管理端只读预检：查询引用该平台技能的数字员工预设列表 */
    async getPlatformSkillReferences(skillId: AgentSkillId): Promise<AdminSkillReferenceCheckDto> {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const skill = await agentSkillRepository.findById(tx, PLATFORM_TENANT_ID, skillId);
        if (!skill) {
          throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '平台技能不存在' });
        }
        const affectedPresets = await agentPresetRepository.listPresetsReferencingSkillCodePlatform(
          tx,
          skill.skillCode,
        );
        return { affectedPresets };
      });
    },

    async updatePlatformSkill(
      adminCtx: TenantContext,
      skillId: AgentSkillId,
      input: {
        readonly category?: SkillCategory;
        readonly title?: string;
        readonly icon?: string | null;
        readonly summary?: string;
        readonly content?: string;
        readonly sampleOutputTitle?: string | null;
        readonly sampleOutputContent?: string | null;
        readonly starterPrompt?: string | null;
        readonly expectedUpdatedAt?: string;
        readonly preparation?: SkillPreparation | null | undefined;
        readonly requiredConnectors?: readonly string[];
        readonly requiredTools?: readonly string[];
        readonly requiredSystemPacks?: readonly SystemCapabilityPackCode[];
        readonly targetAgentCodes?: readonly string[];
        readonly locked?: boolean;
        readonly enabled?: boolean;
      },
    ): Promise<AgentSkillRow> {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await agentSkillRepository.findById(tx, PLATFORM_TENANT_ID, skillId);
        if (!existing) return null;
        const validatedTargetAgentCodes = await validateTargetAgentCodes(
          tx,
          existing.scope,
          input.targetAgentCodes,
        );
        const row = await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, skillId, {
          ...input,
          // 仅 PLATFORM 技能允许设置 locked=true，防止 INDUSTRY 技能误设导致 UI 与 Runtime 行为分裂
          ...(input.locked !== undefined ? { locked: existing.scope === 'PLATFORM' ? input.locked : false } : {}),
          ...(validatedTargetAgentCodes !== undefined ? { targetAgentCodes: validatedTargetAgentCodes } : {}),
          actorUserId: adminCtx.userId,
        });
        if (!row && input.expectedUpdatedAt) throw AppError.conflict('技能已变更，请刷新后核对再保存');
        if (!row) return null;
        if (input.enabled === false) {
          const hasOtherActiveSameCode = await agentSkillRepository.hasOtherActiveOfficialSkillPlatform(
            tx,
            row.skillCode,
            row.id as AgentSkillId,
          );
          if (!hasOtherActiveSameCode) {
            await agentPresetRepository.removeSkillCodeFromVersionsPlatform(tx, row.skillCode);
          }
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.skill.update',
          targetType: 'agent_skill',
          targetId: row.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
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
      const ok = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await agentSkillRepository.findById(tx, PLATFORM_TENANT_ID, skillId);
        if (!existing) return false;
        const deleted = await agentSkillRepository.softDelete(tx, PLATFORM_TENANT_ID, skillId, adminCtx.userId);
        if (!deleted) return false;
        // 仅当平台/行业层已无同名有效技能时才清理数字员工预设引用
        const hasOtherActive = await agentSkillRepository.hasOtherActiveOfficialSkillPlatform(
          tx,
          existing.skillCode,
          skillId,
        );
        if (!hasOtherActive) {
          await agentPresetRepository.removeSkillCodeFromVersionsPlatform(tx, existing.skillCode);
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: adminCtx.userId,
          action: 'admin.agent.skill.delete',
          targetType: 'agent_skill',
          targetId: existing.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          beforeSnapshot: {
            skillCode: existing.skillCode,
            scope: existing.scope,
            industryCode: existing.industryCode,
          },
        });
        return true;
      });
      if (!ok) {
        throw AppError.of({ code: 'AGENT_SKILL_NOT_FOUND', httpStatus: 404, message: '平台技能不存在' });
      }
      return { deleted: true };
    },
  };
}

export type AgentSkillService = ReturnType<typeof createAgentSkillService>;
