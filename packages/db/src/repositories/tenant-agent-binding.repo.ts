import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  AppError,
  IdFactory,
  TENANT_AGENT_PINNED_SKILL_MAX,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantAgentBindings } from '../schema/agent.js';
import { createTenantScope } from '../tenant-scope.js';

export type TenantAgentBindingRow = typeof tenantAgentBindings.$inferSelect;

/** 构造单条原子 SQL 表达式：从 JSONB 字符串数组中剔除指定元素（消除读-改-写并发竞态） */
function jsonbRemoveTextElement(
  column:
    | typeof tenantAgentBindings.boundKbIds
    | typeof tenantAgentBindings.assignedSkillCodes
    | typeof tenantAgentBindings.pinnedSkillCodes,
  target: string,
) {
  return sql<string[]>`COALESCE(
    (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${column}) AS elem WHERE elem <> ${target}),
    '[]'::jsonb
  )`;
}

/** 租户级数字员工能力绑定仓储（严格显式 tenantId + createTenantScope，跨租户仅 PlatformTx） */
export const tenantAgentBindingRepository = {
  /** 商家侧批量读取本租户全部员工绑定（1 次 DB 往返，供团队页与档案复用） */
  async listByTenant(tx: TenantTx, tenantId: TenantId): Promise<TenantAgentBindingRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(tenantAgentBindings);
  },

  async findByAgentCode(
    tx: TenantTx,
    tenantId: TenantId,
    agentCode: string,
  ): Promise<TenantAgentBindingRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(tenantAgentBindings, eq(tenantAgentBindings.agentCode, agentCode))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 写入/更新单员工精准知识库绑定（传空数组即清空回退默认 kbPolicy） */
  async upsertBoundKbIds(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly agentCode: string;
      readonly boundKbIds: readonly string[];
      readonly actorUserId: UserId;
    },
  ): Promise<TenantAgentBindingRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const deduped = Array.from(new Set(input.boundKbIds));
    const rows = await scope.tx
      .insert(tenantAgentBindings)
      .values({
        id: IdFactory.tenantAgentBinding(),
        tenantId,
        agentCode: input.agentCode,
        boundKbIds: deduped,
        assignedSkillCodes: [],
        pinnedSkillCodes: [],
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
        set: {
          boundKbIds: deduped,
          updatedBy: input.actorUserId,
          updatedAt: now,
        },
      })
      .returning();
    return rows[0]!;
  },

  /** 写入或重置专项员工的团队共享连接器三态绑定（null=默认推荐，[]=明确禁用，非空=显式列表） */
  async upsertBoundConnectorIds(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly agentCode: string;
      readonly boundConnectorIds: readonly string[] | null;
      readonly actorUserId: UserId;
    },
  ): Promise<TenantAgentBindingRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const normalized: string[] | null =
      input.boundConnectorIds === null ? null : Array.from(new Set(input.boundConnectorIds));

    const rows = await scope.tx
      .insert(tenantAgentBindings)
      .values({
        id: IdFactory.tenantAgentBinding(),
        tenantId,
        agentCode: input.agentCode,
        boundKbIds: [],
        boundConnectorIds: normalized,
        assignedSkillCodes: [],
        pinnedSkillCodes: [],
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
        set: {
          boundConnectorIds: normalized,
          updatedBy: input.actorUserId,
          updatedAt: now,
        },
      })
      .returning();
    return rows[0]!;
  },

  /**
   * 员工档案原位新建 TENANT 连接器后的原子装备（行锁防并发覆盖）：
   * - 原态为 NULL 且新连接器已被岗位默认策略命中：保持 NULL（自动生效，不破坏后续默认推荐）；
   * - 原态为 NULL 但新连接器不在默认策略内：以 [默认命中集合 + 新连接器] 固化显式绑定；
   * - 原态为 [] 或显式列表：追加新连接器并去重。
   */
  async equipConnectorOnAgent(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly agentCode: string;
      readonly connectorId: string;
      readonly policyIncludesNew: boolean;
      readonly currentDefaultMatchedIds: readonly string[];
      readonly actorUserId: UserId;
    },
  ): Promise<TenantAgentBindingRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();

    await scope.tx
      .insert(tenantAgentBindings)
      .values({
        id: IdFactory.tenantAgentBinding(),
        tenantId,
        agentCode: input.agentCode,
        boundKbIds: [],
        boundConnectorIds: null,
        assignedSkillCodes: [],
        pinnedSkillCodes: [],
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
      });

    const rows = await scope.tx
      .select()
      .from(tenantAgentBindings)
      .where(
        and(
          eq(tenantAgentBindings.tenantId, tenantId),
          eq(tenantAgentBindings.agentCode, input.agentCode),
        ),
      )
      .for('update');
    const row = rows[0];
    if (!row) return null;

    if (row.boundConnectorIds === null && input.policyIncludesNew) {
      return row;
    }
    const base = row.boundConnectorIds === null ? input.currentDefaultMatchedIds : row.boundConnectorIds;
    const next = Array.from(new Set([...base, input.connectorId]));
    const updated = await scope
      .update(
        tenantAgentBindings,
        { boundConnectorIds: next, updatedBy: input.actorUserId, updatedAt: now },
        eq(tenantAgentBindings.id, row.id),
      )
      .returning();
    return updated[0] ?? row;
  },

  /** 连接器软删除时原子剔除引用（严格跳过 bound_connector_ids IS NULL 行，保住三态语义） */
  async removeConnectorIdReferences(
    tx: TenantTx,
    tenantId: TenantId,
    connectorId: string,
    actorUserId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope
      .update(
        tenantAgentBindings,
        {
          boundConnectorIds: sql<string[]>`COALESCE(
            (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${tenantAgentBindings.boundConnectorIds}) AS elem WHERE elem <> ${connectorId}),
            '[]'::jsonb
          )`,
          updatedBy: actorUserId,
          updatedAt: new Date(),
        },
        sql`${tenantAgentBindings.boundConnectorIds} IS NOT NULL
            AND ${tenantAgentBindings.boundConnectorIds} @> ${JSON.stringify([connectorId])}::jsonb`,
      )
      .returning({ id: tenantAgentBindings.id });
    return updated.length;
  },

  /**
   * 同步某门店私有技能对多员工的归属与置顶关系（行锁防并发突破 2 席上限）：
   * 1. 先确保所有目标员工行存在（ON CONFLICT DO NOTHING）；
   * 2. 行锁锁定本租户中「涉及本次变更或已引用该 skillCode」的绑定行；
   * 3. 逐行校验置顶上限 <= TENANT_AGENT_PINNED_SKILL_MAX 并写回。
   */
  async syncSkillBindingForAgents(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly skillCode: string;
      readonly assignedAgentCodes: readonly string[];
      readonly pinnedAgentCodes: readonly string[];
      readonly agentNameMap?: ReadonlyMap<string, string>;
      readonly actorUserId: UserId;
    },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const assignedSet = new Set(input.assignedAgentCodes);
    const pinnedSet = new Set(input.pinnedAgentCodes.filter((code) => assignedSet.has(code)));

    // 1. 确保所有目标员工行存在，以便后续 SELECT ... FOR UPDATE 串行化并发写入
    const targetCodes = Array.from(assignedSet);
    if (targetCodes.length > 0) {
      await scope.tx
        .insert(tenantAgentBindings)
        .values(
          targetCodes.map((agentCode) => ({
            id: IdFactory.tenantAgentBinding(),
            tenantId,
            agentCode,
            boundKbIds: [],
            assignedSkillCodes: [],
            pinnedSkillCodes: [],
            updatedBy: input.actorUserId,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing({
          target: [tenantAgentBindings.tenantId, tenantAgentBindings.agentCode],
        });
    }

    // 2. 锁定本租户内所有已有该技能引用或属于目标集合的行
    const existingRefs = await scope.tx
      .select()
      .from(tenantAgentBindings)
      .where(
        and(
          eq(tenantAgentBindings.tenantId, tenantId),
          targetCodes.length > 0
            ? sql`(${inArray(tenantAgentBindings.agentCode, targetCodes)}
                OR ${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([input.skillCode])}::jsonb
                OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([input.skillCode])}::jsonb)`
            : sql`(${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([input.skillCode])}::jsonb
                OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([input.skillCode])}::jsonb)`,
        ),
      )
      .for('update');

    // 3. 计算新数组并强校验置顶上限 <= 2
    for (const row of existingRefs) {
      const shouldAssign = assignedSet.has(row.agentCode);
      const shouldPin = pinnedSet.has(row.agentCode);

      const nextAssigned = shouldAssign
        ? row.assignedSkillCodes.includes(input.skillCode)
          ? row.assignedSkillCodes
          : [...row.assignedSkillCodes, input.skillCode]
        : row.assignedSkillCodes.filter((c) => c !== input.skillCode);

      const nextPinned = shouldPin
        ? row.pinnedSkillCodes.includes(input.skillCode)
          ? row.pinnedSkillCodes
          : [...row.pinnedSkillCodes, input.skillCode]
        : row.pinnedSkillCodes.filter((c) => c !== input.skillCode);

      if (nextPinned.length > TENANT_AGENT_PINNED_SKILL_MAX) {
        const displayName = input.agentNameMap?.get(row.agentCode) ?? row.agentCode;
        throw AppError.of({
          code: 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED',
          httpStatus: 422,
          message: `「${displayName}」常用招式置顶已满 ${TENANT_AGENT_PINNED_SKILL_MAX} 个，请先取消 1 个已有置顶`,
          meta: {
            agentCode: row.agentCode,
            agentName: displayName,
            maxPinned: TENANT_AGENT_PINNED_SKILL_MAX,
          },
        });
      }

      const assignedChanged =
        nextAssigned.length !== row.assignedSkillCodes.length ||
        nextAssigned.some((v, idx) => v !== row.assignedSkillCodes[idx]);
      const pinnedChanged =
        nextPinned.length !== row.pinnedSkillCodes.length ||
        nextPinned.some((v, idx) => v !== row.pinnedSkillCodes[idx]);

      if (assignedChanged || pinnedChanged) {
        await scope.update(
          tenantAgentBindings,
          {
            assignedSkillCodes: nextAssigned,
            pinnedSkillCodes: nextPinned,
            updatedBy: input.actorUserId,
            updatedAt: now,
          },
          eq(tenantAgentBindings.id, row.id),
        );
      }
    }
  },

  /** 预检：查询本租户中绑定了指定 kbId 的员工列表（命中 GIN 索引） */
  async listAgentCodesReferencingKb(
    tx: TenantTx,
    tenantId: TenantId,
    kbId: string,
  ): Promise<string[]> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(
      tenantAgentBindings,
      sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`,
    );
    return rows.map((r) => r.agentCode);
  },

  /** 预检：查询本租户中归属或置顶了指定 skillCode 的员工列表 */
  async listAgentRefsBySkillCode(
    tx: TenantTx,
    tenantId: TenantId,
    skillCode: string,
  ): Promise<Array<{ readonly agentCode: string; readonly isPinned: boolean }>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(
      tenantAgentBindings,
      sql`${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb
          OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb`,
    );
    return rows.map((r) => ({
      agentCode: r.agentCode,
      isPinned: r.pinnedSkillCodes.includes(skillCode),
    }));
  },

  /** 单条原子 SQL 批量剔除租户下所有员工对指定 skillCode 的归属与置顶引用（1 次 DB 往返，零并发丢更新） */
  async removeSkillCodeReferences(
    tx: TenantTx,
    tenantId: TenantId,
    skillCode: string,
    actorUserId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope
      .update(
        tenantAgentBindings,
        {
          assignedSkillCodes: jsonbRemoveTextElement(tenantAgentBindings.assignedSkillCodes, skillCode),
          pinnedSkillCodes: jsonbRemoveTextElement(tenantAgentBindings.pinnedSkillCodes, skillCode),
          updatedBy: actorUserId,
          updatedAt: new Date(),
        },
        sql`${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb
            OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb`,
      )
      .returning({ id: tenantAgentBindings.id });
    return updated.length;
  },

  /** 单条原子 SQL 批量剔除租户下所有员工对指定 kbId 的精准绑定 */
  async removeKbIdReferences(
    tx: TenantTx,
    tenantId: TenantId,
    kbId: string,
    actorUserId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope
      .update(
        tenantAgentBindings,
        {
          boundKbIds: jsonbRemoveTextElement(tenantAgentBindings.boundKbIds, kbId),
          updatedBy: actorUserId,
          updatedAt: new Date(),
        },
        sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`,
      )
      .returning({ id: tenantAgentBindings.id });
    return updated.length;
  },

  /** 平台管理端：统计跨租户对某平台官方库的精准绑定引用行数（仅 PlatformTx） */
  async countTenantsReferencingKbPlatform(tx: PlatformTx, kbId: string): Promise<number> {
    const rows = await tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(tenantAgentBindings)
      .where(sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`);
    return rows[0]?.cnt ?? 0;
  },

  /** 平台管理端：单条原子 SQL 批量清理跨租户对某平台官方库的精准绑定引用（仅 PlatformTx） */
  async removeKbIdReferencesPlatform(tx: PlatformTx, kbId: string): Promise<number> {
    const updated = await tx
      .update(tenantAgentBindings)
      .set({
        boundKbIds: jsonbRemoveTextElement(tenantAgentBindings.boundKbIds, kbId),
        updatedAt: new Date(),
      })
      .where(sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`)
      .returning({ id: tenantAgentBindings.id });
    return updated.length;
  },
};
