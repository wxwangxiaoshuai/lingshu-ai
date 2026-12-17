import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type {
  StoreId,
  TenantAgentMemoryCategory,
  TenantAgentMemoryId,
  TenantAgentMemoryScope,
  TenantAgentMemorySourceType,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { tenantAgentMemories, type ProgressiveTrustState } from '../schema/agent.js';

export type TenantAgentMemoryRow = typeof tenantAgentMemories.$inferSelect;

export interface CreateTenantAgentMemoryInput {
  readonly id: TenantAgentMemoryId;
  readonly storeId?: StoreId | null;
  readonly ownerUserId?: UserId | null;
  readonly scope: TenantAgentMemoryScope;
  readonly category: TenantAgentMemoryCategory;
  readonly agentCode?: string | null;
  readonly memoryKey: string;
  readonly content: string;
  readonly weight?: number;
  readonly trustState?: ProgressiveTrustState | null;
  readonly sourceType?: TenantAgentMemorySourceType;
  readonly sourceRefId?: string | null;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

export interface UpsertBusinessProfileFieldInput {
  readonly id: TenantAgentMemoryId;
  readonly scope: 'TENANT' | 'STORE';
  readonly storeId: StoreId | null;
  readonly memoryKey: string;
  readonly content: string | null;
  readonly sourceType: 'MANUAL' | 'CHAT_EXTRACTED';
  readonly actorUserId: UserId;
}

export interface UpdateTenantAgentMemoryInput {
  readonly content?: string;
  readonly weight?: number;
  readonly trustState?: ProgressiveTrustState | null;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

/** L3 租户偏好记忆与门店级渐进授权状态仓储（强制显式 tenantId + createTenantScope） */
export const tenantAgentMemoryRepository = {
  /** 层 3 Prompt Cache 静态快照注入查询：显式传入 tenantId + 可选 storeId + 可选 ownerUserId，物理隔离跨用户 USER 偏好 */
  async listForPromptInjection(
    tx: TenantTx,
    tenantId: TenantId,
    storeId?: StoreId | null,
    ownerUserId?: UserId | null,
  ): Promise<TenantAgentMemoryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const branches = [eq(tenantAgentMemories.scope, 'TENANT')];
    if (storeId) {
      branches.push(and(eq(tenantAgentMemories.scope, 'STORE'), eq(tenantAgentMemories.storeId, storeId))!);
    }
    if (ownerUserId) {
      branches.push(and(eq(tenantAgentMemories.scope, 'USER'), eq(tenantAgentMemories.ownerUserId, ownerUserId))!);
    }

    return scope
      .selectFrom(
        tenantAgentMemories,
        isNull(tenantAgentMemories.deletedAt),
        eq(tenantAgentMemories.enabled, true),
        ne(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'),
        or(...branches)!,
      )
      .orderBy(desc(tenantAgentMemories.weight), asc(tenantAgentMemories.id));
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: {
      readonly scope?: TenantAgentMemoryScope;
      readonly storeId?: StoreId;
      readonly ownerUserId?: UserId;
      readonly category?: TenantAgentMemoryCategory;
      readonly excludeProgressiveTrust?: boolean;
    },
  ): Promise<TenantAgentMemoryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(tenantAgentMemories.deletedAt)];
    if (filter?.scope) conds.push(eq(tenantAgentMemories.scope, filter.scope));
    if (filter?.storeId) conds.push(eq(tenantAgentMemories.storeId, filter.storeId));
    if (filter?.ownerUserId) conds.push(eq(tenantAgentMemories.ownerUserId, filter.ownerUserId));
    if (filter?.category) conds.push(eq(tenantAgentMemories.category, filter.category));
    if (filter?.excludeProgressiveTrust) conds.push(ne(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'));
    return scope
      .selectFrom(tenantAgentMemories, ...conds)
      .orderBy(desc(tenantAgentMemories.weight), asc(tenantAgentMemories.id));
  },

  /** 批量查询记忆行（含已软删除记录，用于会话回放检查 personal_memory_notice 是否已撤销） */
  async listByIdsIncludeDeleted(
    tx: TenantTx,
    tenantId: TenantId,
    memoryIds: readonly TenantAgentMemoryId[],
  ): Promise<TenantAgentMemoryRow[]> {
    if (memoryIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(tenantAgentMemories, inArray(tenantAgentMemories.id, [...memoryIds]));
  },

  /** 查询当前用户指定 topicKey（memoryKey）的活跃个人偏好 */
  async findActiveUserMemoryByKey(
    tx: TenantTx,
    tenantId: TenantId,
    ownerUserId: UserId,
    memoryKey: string,
  ): Promise<TenantAgentMemoryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        tenantAgentMemories,
        isNull(tenantAgentMemories.deletedAt),
        eq(tenantAgentMemories.scope, 'USER'),
        eq(tenantAgentMemories.ownerUserId, ownerUserId),
        eq(tenantAgentMemories.memoryKey, memoryKey),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 统计当前用户活跃（未软删）的个人偏好条数 */
  async countActiveUserMemories(
    tx: TenantTx,
    tenantId: TenantId,
    ownerUserId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(
      tenantAgentMemories,
      isNull(tenantAgentMemories.deletedAt),
      eq(tenantAgentMemories.scope, 'USER'),
      eq(tenantAgentMemories.ownerUserId, ownerUserId),
    );
    return rows.length;
  },

  /**
   * 6 维经营画像单维原子 Upsert（依赖 0042 重建后含 owner_user_id 的主唯一索引 uq_tenant_agent_memories_key）。
   * 若 content 为 null 或空串，则软删除该维度行（门店恢复继承品牌 / 品牌清空该维）。
   */
  async upsertBusinessProfileField(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertBusinessProfileFieldInput,
  ): Promise<TenantAgentMemoryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const storeCond =
      input.scope === 'STORE'
        ? eq(tenantAgentMemories.storeId, input.storeId!)
        : isNull(tenantAgentMemories.storeId);

    const existingRows = await scope
      .selectFrom(
        tenantAgentMemories,
        isNull(tenantAgentMemories.deletedAt),
        eq(tenantAgentMemories.scope, input.scope),
        storeCond,
        eq(tenantAgentMemories.category, 'PROFILE'),
        isNull(tenantAgentMemories.agentCode),
        isNull(tenantAgentMemories.ownerUserId),
        eq(tenantAgentMemories.memoryKey, input.memoryKey),
      )
      .limit(1);
    const existing = existingRows[0] ?? null;
    const trimmed = input.content?.trim() ?? '';
    const now = new Date();

    if (!trimmed) {
      if (!existing) return null;
      await scope.update(
        tenantAgentMemories,
        { deletedAt: now, updatedBy: input.actorUserId, updatedAt: now },
        eq(tenantAgentMemories.id, existing.id),
        isNull(tenantAgentMemories.deletedAt),
      );
      return null;
    }

    if (existing) {
      const updated = await scope
        .update(
          tenantAgentMemories,
          {
            content: trimmed,
            sourceType: input.sourceType,
            enabled: true,
            updatedBy: input.actorUserId,
            updatedAt: now,
          },
          eq(tenantAgentMemories.id, existing.id),
          isNull(tenantAgentMemories.deletedAt),
        )
        .returning();
      return updated[0] ?? null;
    }

    const inserted = await scope.tx
      .insert(tenantAgentMemories)
      .values({
        id: input.id,
        tenantId,
        storeId: input.scope === 'STORE' ? input.storeId : null,
        ownerUserId: null,
        scope: input.scope,
        category: 'PROFILE',
        agentCode: null,
        memoryKey: input.memoryKey,
        content: trimmed,
        weight: 200,
        trustState: null,
        sourceType: input.sourceType,
        sourceRefId: null,
        enabled: true,
        createdBy: input.actorUserId,
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return inserted[0] ?? null;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    memoryId: TenantAgentMemoryId,
  ): Promise<TenantAgentMemoryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(tenantAgentMemories, eq(tenantAgentMemories.id, memoryId), isNull(tenantAgentMemories.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按门店+员工+动作类型定位渐进授权状态记录 */
  async findProgressiveTrust(
    tx: TenantTx,
    tenantId: TenantId,
    key: { readonly storeId: StoreId | null; readonly agentCode: string; readonly actionType: string },
  ): Promise<TenantAgentMemoryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const storeCond = key.storeId
      ? eq(tenantAgentMemories.storeId, key.storeId)
      : isNull(tenantAgentMemories.storeId);
    const rows = await scope
      .selectFrom(
        tenantAgentMemories,
        isNull(tenantAgentMemories.deletedAt),
        eq(tenantAgentMemories.scope, 'STORE'),
        eq(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'),
        storeCond,
        eq(tenantAgentMemories.agentCode, key.agentCode),
        eq(tenantAgentMemories.memoryKey, key.actionType),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateTenantAgentMemoryInput,
  ): Promise<TenantAgentMemoryRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(tenantAgentMemories)
      .values({
        id: input.id,
        tenantId,
        storeId: input.scope === 'STORE' ? (input.storeId ?? null) : null,
        ownerUserId: input.scope === 'USER' ? (input.ownerUserId ?? input.actorUserId) : null,
        scope: input.scope,
        category: input.category,
        agentCode: input.agentCode ?? null,
        memoryKey: input.memoryKey,
        content: input.content,
        weight: input.weight ?? 100,
        trustState: input.trustState ?? null,
        sourceType: input.sourceType ?? 'MANUAL',
        sourceRefId: input.sourceRefId ?? null,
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
    memoryId: TenantAgentMemoryId,
    input: UpdateTenantAgentMemoryInput,
  ): Promise<TenantAgentMemoryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const setValues: Partial<typeof tenantAgentMemories.$inferInsert> = {
      updatedBy: input.actorUserId,
      updatedAt: new Date(),
    };
    if (input.content !== undefined) setValues.content = input.content;
    if (input.weight !== undefined) setValues.weight = input.weight;
    if (input.trustState !== undefined) setValues.trustState = input.trustState;
    if (input.enabled !== undefined) setValues.enabled = input.enabled;

    const rows = await scope
      .update(tenantAgentMemories, setValues, eq(tenantAgentMemories.id, memoryId), isNull(tenantAgentMemories.deletedAt))
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: TenantTx,
    tenantId: TenantId,
    memoryId: TenantAgentMemoryId,
    actorUserId: UserId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        tenantAgentMemories,
        { deletedAt: now, updatedBy: actorUserId, updatedAt: now },
        eq(tenantAgentMemories.id, memoryId),
        isNull(tenantAgentMemories.deletedAt),
      )
      .returning({ id: tenantAgentMemories.id });
    return rows.length > 0;
  },
};
