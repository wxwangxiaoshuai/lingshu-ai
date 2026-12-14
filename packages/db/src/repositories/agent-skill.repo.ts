import { and, asc, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import {
  PLATFORM_TENANT_ID,
  type AgentSkillId,
  type AgentSkillScope,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentSkills } from '../schema/agent.js';

export type AgentSkillRow = typeof agentSkills.$inferSelect;

export interface CreateAgentSkillInput {
  readonly id: AgentSkillId;
  readonly skillCode: string;
  readonly scope: AgentSkillScope;
  readonly industryCode?: string | null;
  readonly title: string;
  readonly icon?: string | null;
  readonly summary: string;
  readonly content: string;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly locked?: boolean;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

export interface UpdateAgentSkillInput {
  readonly title?: string;
  readonly icon?: string | null;
  readonly summary?: string;
  readonly content?: string;
  readonly requiredConnectors?: readonly string[];
  readonly requiredTools?: readonly string[];
  readonly locked?: boolean;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

/** 三层 Skill Plane 仓储（沿用 976 KB 范式：PLATFORM/INDUSTRY 统一归属 PLATFORM_TENANT_ID + FORCE RLS） */
export const agentSkillRepository = {
  /** 租户事务查询指定租户（含 PLATFORM_TENANT_ID 双事务调用）下全部未删除技能 */
  async listByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: { readonly scope?: AgentSkillScope; readonly enabledOnly?: boolean },
  ): Promise<AgentSkillRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(agentSkills.deletedAt)];
    if (filter?.scope) conds.push(eq(agentSkills.scope, filter.scope));
    if (filter?.enabledOnly) conds.push(eq(agentSkills.enabled, true));
    return scope
      .selectFrom(agentSkills, ...conds)
      .orderBy(asc(agentSkills.skillCode), asc(agentSkills.id));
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
    tx: TenantTx,
    tenantId: TenantId,
    skillId: AgentSkillId,
  ): Promise<AgentSkillRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentSkills, eq(agentSkills.id, skillId), isNull(agentSkills.deletedAt))
      .limit(1);
    return rows[0] ?? null;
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
        industryCode: input.industryCode ?? null,
        title: input.title,
        icon: input.icon,
        summary: input.summary,
        content: input.content,
        requiredConnectors: [...(input.requiredConnectors ?? [])],
        requiredTools: [...(input.requiredTools ?? [])],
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
    tx: TenantTx,
    tenantId: TenantId,
    skillId: AgentSkillId,
    input: UpdateAgentSkillInput,
  ): Promise<AgentSkillRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const setValues: Partial<typeof agentSkills.$inferInsert> = {
      updatedBy: input.actorUserId,
      updatedAt: new Date(),
    };
    if (input.title !== undefined) setValues.title = input.title;
    if (input.icon !== undefined) setValues.icon = input.icon;
    if (input.summary !== undefined) setValues.summary = input.summary;
    if (input.content !== undefined) setValues.content = input.content;
    if (input.requiredConnectors !== undefined) setValues.requiredConnectors = [...input.requiredConnectors];
    if (input.requiredTools !== undefined) setValues.requiredTools = [...input.requiredTools];
    if (input.locked !== undefined) setValues.locked = input.locked;
    if (input.enabled !== undefined) setValues.enabled = input.enabled;

    const rows = await scope
      .update(agentSkills, setValues, eq(agentSkills.id, skillId), isNull(agentSkills.deletedAt))
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: TenantTx,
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
      .orderBy(asc(agentSkills.scope), asc(agentSkills.skillCode));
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
    return { items, total: countRows[0]?.cnt ?? 0 };
  },
};
