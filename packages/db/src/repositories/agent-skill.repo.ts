import { defaultSkillPreparation } from '../seeds/skill-preparation-defaults.js';
import type { SkillPreparation } from '@lingshu/shared';
import { and, asc, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import {
  PLATFORM_TENANT_ID,
  type AgentSkillId,
  type AgentSkillScope,
  type SkillCategory,
  type SystemCapabilityPackCode,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentSkills } from '../schema/agent.js';

export type AgentSkillRow = typeof agentSkills.$inferSelect;

// 仅为尚未人工编辑的旧官方种子提供默认值，不回写或覆盖商家数据。
function withSeedGuide(row: AgentSkillRow): AgentSkillRow {
  if (row.preparation || row.scope !== 'PLATFORM' || row.tenantId !== PLATFORM_TENANT_ID ||
    row.updatedBy !== 'usr_system_skill_seed') return row;
  return { ...row, preparation: defaultSkillPreparation(row.skillCode) };
}

export interface CreateAgentSkillInput {
  readonly id: AgentSkillId;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly category?: SkillCategory;
  readonly industryCode?: string | null;
  readonly title: string;
  readonly icon?: string | null;
  readonly summary: string;
  readonly content: string;
  readonly preparation?: SkillPreparation | null | undefined;
  readonly sampleOutputTitle?: string | null;
  readonly sampleOutputContent?: string | null;
  readonly starterPrompt?: string | null;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly requiredSystemPacks?: readonly SystemCapabilityPackCode[];
  readonly targetAgentCodes?: readonly string[];
  readonly locked?: boolean;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

export interface UpdateAgentSkillInput {
  readonly expectedUpdatedAt?: string | undefined;
  readonly category?: SkillCategory;
  readonly title?: string;
  readonly icon?: string | null;
  readonly summary?: string;
  readonly content?: string;
  readonly preparation?: SkillPreparation | null | undefined;
  readonly sampleOutputTitle?: string | null;
  readonly sampleOutputContent?: string | null;
  readonly starterPrompt?: string | null;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly requiredSystemPacks?: readonly SystemCapabilityPackCode[];
  readonly targetAgentCodes?: readonly string[];
  readonly locked?: boolean;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

/** 三层 Skill Plane 仓储（沿用 976 KB 范式：PLATFORM/INDUSTRY 统一归属 PLATFORM_TENANT_ID + FORCE RLS） */
export const agentSkillRepository = {
  /** 平台管理事务：检查平台/行业层是否仍存在同名其他启用态技能 */
  async hasOtherActiveOfficialSkillPlatform(
    tx: PlatformTx,
    skillCode: string,
    excludeId: AgentSkillId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, PLATFORM_TENANT_ID);
    const rows = await scope.selectFrom(
      agentSkills,
      eq(agentSkills.skillCode, skillCode),
      eq(agentSkills.enabled, true),
      isNull(agentSkills.deletedAt),
    );
    return rows.some((r) => r.id !== excludeId);
  },

  /** 租户事务查询指定租户（含 PLATFORM_TENANT_ID 双事务调用）下技能列表（默认排除软删记录） */
  async listByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: {
      readonly scope?: AgentSkillScope;
      readonly enabledOnly?: boolean;
      readonly includeDeleted?: boolean;
    },
  ): Promise<AgentSkillRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [];
    if (!filter?.includeDeleted) conds.push(isNull(agentSkills.deletedAt));
    if (filter?.scope) conds.push(eq(agentSkills.scope, filter.scope));
    if (filter?.enabledOnly) conds.push(eq(agentSkills.enabled, true));
    return scope
      .selectFrom(agentSkills, ...conds)
      .orderBy(asc(agentSkills.skillCode), asc(agentSkills.id))
      .then(rows => rows.map(withSeedGuide));
  },

  async countActiveByTenant(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(agentSkills)
      .where(
        and(
          eq(agentSkills.tenantId, tenantId),
          eq(agentSkills.scope, 'TENANT'),
          isNull(agentSkills.deletedAt),
        ),
      );
    return rows[0]?.cnt ?? 0;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    skillId: AgentSkillId,
  ): Promise<AgentSkillRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentSkills, eq(agentSkills.id, skillId), isNull(agentSkills.deletedAt))
      .limit(1);
    return rows[0] ? withSeedGuide(rows[0]) : null;
  },

  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateAgentSkillInput,
  ): Promise<AgentSkillRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(agentSkills)
      .values({
        id: input.id,
        tenantId,
        skillCode: input.skillCode,
        scope: input.scope,
        category: input.category ?? 'general',
        industryCode: input.industryCode ?? null,
        title: input.title,
        icon: input.icon,
        summary: input.summary,
        content: input.content,
        preparation: input.preparation ?? null,
        sampleOutputTitle: input.sampleOutputTitle ?? null,
        sampleOutputContent: input.sampleOutputContent ?? null,
        starterPrompt: input.starterPrompt ?? null,
        requiredConnectors: [...(input.requiredConnectors ?? [])],
        requiredTools: [...(input.requiredTools ?? [])],
        requiredSystemPacks: [...(input.requiredSystemPacks ?? [])],
        targetAgentCodes: [...(input.targetAgentCodes ?? [])],
        locked: input.scope === 'PLATFORM' ? (input.locked ?? false) : false,
        enabled: input.enabled ?? true,
        createdBy: input.actorUserId,
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async update(
    tx: AnyDbTx,
    tenantId: TenantId,
    skillId: AgentSkillId,
    input: UpdateAgentSkillInput,
  ): Promise<AgentSkillRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const setValues: Partial<typeof agentSkills.$inferInsert> = {
      updatedBy: input.actorUserId,
      updatedAt: input.expectedUpdatedAt
        ? new Date(Math.max(Date.now(), Date.parse(input.expectedUpdatedAt) + 1))
        : new Date(),
    };
    if (input.category !== undefined) setValues.category = input.category;
    if (input.title !== undefined) setValues.title = input.title;
    if (input.icon !== undefined) setValues.icon = input.icon;
    if (input.summary !== undefined) setValues.summary = input.summary;
    if (input.content !== undefined) setValues.content = input.content;
    if (input.preparation !== undefined) {
      setValues.preparation = input.preparation;
    } else if (tenantId === PLATFORM_TENANT_ID) {
      // 首次局部编辑会改变更新人，先锁定旧种子并保留当前展示值，避免覆盖并发清空。
      const [seed] = await scope.selectFrom(agentSkills, eq(agentSkills.id, skillId),
        eq(agentSkills.updatedBy, 'usr_system_skill_seed'), isNull(agentSkills.deletedAt),
        isNull(agentSkills.preparation)).for('update');
      if (seed) setValues.preparation = withSeedGuide(seed).preparation;
    }
    if (input.sampleOutputTitle !== undefined) setValues.sampleOutputTitle = input.sampleOutputTitle;
    if (input.sampleOutputContent !== undefined) setValues.sampleOutputContent = input.sampleOutputContent;
    if (input.starterPrompt !== undefined) setValues.starterPrompt = input.starterPrompt;
    if (input.requiredConnectors !== undefined) setValues.requiredConnectors = [...input.requiredConnectors];
    if (input.requiredTools !== undefined) setValues.requiredTools = [...input.requiredTools];
    if (input.requiredSystemPacks !== undefined) {
      setValues.requiredSystemPacks = [...input.requiredSystemPacks];
    }
    if (input.targetAgentCodes !== undefined) {
      setValues.targetAgentCodes = [...input.targetAgentCodes];
    }
    if (input.locked !== undefined) setValues.locked = input.locked;
    if (input.enabled !== undefined) setValues.enabled = input.enabled;

    const rows = await scope
      .update(agentSkills, setValues, eq(agentSkills.id, skillId), isNull(agentSkills.deletedAt),
        ...(input.expectedUpdatedAt
          ? [sql`date_trunc('milliseconds', ${agentSkills.updatedAt}) = ${input.expectedUpdatedAt}::timestamptz`]
          : []))
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: AnyDbTx,
    tenantId: TenantId,
    skillId: AgentSkillId,
    actorUserId: UserId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        agentSkills,
        { deletedAt: now, updatedBy: actorUserId, updatedAt: now },
        eq(agentSkills.id, skillId),
        isNull(agentSkills.deletedAt),
      )
      .returning({ id: agentSkills.id });
    return rows.length > 0;
  },

  /** 平台管理端：检查指定 skillCode 是否被平台 locked=true 锁定 */
  async isLockedPlatformSkillPlatform(tx: PlatformTx, skillCode: string): Promise<boolean> {
    const rows = await tx
      .select({ id: agentSkills.id })
      .from(agentSkills)
      .where(
        and(
          eq(agentSkills.tenantId, PLATFORM_TENANT_ID),
          eq(agentSkills.scope, 'PLATFORM'),
          eq(agentSkills.skillCode, skillCode),
          eq(agentSkills.locked, true),
          eq(agentSkills.enabled, true),
          isNull(agentSkills.deletedAt),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /** 平台管理端：列出平台/行业级 Skill */
  async listPlatformSkillsPlatform(
    tx: PlatformTx,
    filter?: { readonly scope?: 'PLATFORM' | 'INDUSTRY'; readonly industryCode?: string },
  ): Promise<AgentSkillRow[]> {
    const conds = [eq(agentSkills.tenantId, PLATFORM_TENANT_ID), isNull(agentSkills.deletedAt)];
    if (filter?.scope) conds.push(eq(agentSkills.scope, filter.scope));
    if (filter?.industryCode) conds.push(eq(agentSkills.industryCode, filter.industryCode));
    return tx
      .select()
      .from(agentSkills)
      .where(and(...conds))
      .orderBy(asc(agentSkills.scope), asc(agentSkills.skillCode))
      .then(rows => rows.map(withSeedGuide));
  },

  /** 平台管理端分页查询平台/行业级 Skill（支持层级筛选与模糊搜索） */
  async listPlatformSkillsPagedPlatform(
    tx: PlatformTx,
    filter: {
      readonly scope?: 'PLATFORM' | 'INDUSTRY';
      readonly industryCode?: string;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: AgentSkillRow[]; readonly total: number }> {
    const conds = [eq(agentSkills.tenantId, PLATFORM_TENANT_ID), isNull(agentSkills.deletedAt)];
    if (filter.scope) conds.push(eq(agentSkills.scope, filter.scope));
    if (filter.industryCode) conds.push(eq(agentSkills.industryCode, filter.industryCode));
    const kw = filter.keyword?.trim();
    if (kw) {
      const pattern = `%${kw}%`;
      conds.push(
        or(
          ilike(agentSkills.title, pattern),
          ilike(agentSkills.summary, pattern),
          ilike(agentSkills.skillCode, pattern),
        )!,
      );
    }
    const whereClause = and(...conds);
    const [countRows, items] = await Promise.all([
      tx.select({ cnt: sql<number>`COUNT(*)::int` }).from(agentSkills).where(whereClause),
      tx
        .select()
        .from(agentSkills)
        .where(whereClause)
        .orderBy(asc(agentSkills.scope), desc(agentSkills.updatedAt), asc(agentSkills.skillCode))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
    ]);
    return { items: items.map(withSeedGuide), total: countRows[0]?.cnt ?? 0 };
  },

  /** 预检：查询 required_connectors 引用指定连接器 ID/slug 的未删除技能 */
  async listSkillsReferencingConnectorPlatform(
    tx: PlatformTx,
    connectorId: string,
    slug: string,
  ): Promise<Array<{ readonly skillCode: string; readonly title: string }>> {
    const idArr = JSON.stringify([connectorId]);
    const slugArr = JSON.stringify([slug]);
    return tx
      .select({
        skillCode: agentSkills.skillCode,
        title: agentSkills.title,
      })
      .from(agentSkills)
      .where(
        and(
          isNull(agentSkills.deletedAt),
          sql`(${agentSkills.requiredConnectors} @> ${idArr}::jsonb
              OR ${agentSkills.requiredConnectors} @> ${slugArr}::jsonb)`,
        ),
      );
  },

  /** 单条原子 SQL 批量从 agent_skills.required_connectors 剔除指定连接器 ID/slug */
  async removeConnectorFromSkillsPlatform(
    tx: PlatformTx,
    connectorId: string,
    slug: string,
  ): Promise<number> {
    const idArr = JSON.stringify([connectorId]);
    const slugArr = JSON.stringify([slug]);
    const updated = await tx
      .update(agentSkills)
      .set({
        requiredConnectors: sql<string[]>`COALESCE(
          (SELECT jsonb_agg(elem)
           FROM jsonb_array_elements_text(${agentSkills.requiredConnectors}) AS elem
           WHERE elem <> ${connectorId} AND elem <> ${slug}),
          '[]'::jsonb
        )`,
        updatedAt: new Date(),
      })
      .where(
        sql`${agentSkills.requiredConnectors} @> ${idArr}::jsonb
            OR ${agentSkills.requiredConnectors} @> ${slugArr}::jsonb`,
      )
      .returning({ id: agentSkills.id });
    return updated.length;
  },
};
