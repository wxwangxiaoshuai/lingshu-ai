import { and, asc, desc, eq, isNull, ne, or } from 'drizzle-orm';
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

export interface UpdateTenantAgentMemoryInput {
  readonly content?: string;
  readonly weight?: number;
  readonly trustState?: ProgressiveTrustState | null;
  readonly enabled?: boolean;
  readonly actorUserId: UserId;
}

/** L3 租户偏好记忆与门店级渐进授权状态仓储（强制显式 tenantId + createTenantScope） */
export const tenantAgentMemoryRepository = {
  /** 层 3 Prompt Cache 静态快照注入查询：仅拉取 enabled=true 且非 PROGRESSIVE_TRUST 的偏好记忆 */
  async listForPromptInjection(
    tx: TenantTx,
    tenantId: TenantId,
    storeId?: StoreId | null,
  ): Promise<TenantAgentMemoryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const scopeCond = storeId
      ? or(
          eq(tenantAgentMemories.scope, 'TENANT'),
          and(eq(tenantAgentMemories.scope, 'STORE'), eq(tenantAgentMemories.storeId, storeId)),
        )!
      : eq(tenantAgentMemories.scope, 'TENANT');

    return scope
      .selectFrom(
        tenantAgentMemories,
        isNull(tenantAgentMemories.deletedAt),
        eq(tenantAgentMemories.enabled, true),
        ne(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'),
        scopeCond,
      )
      .orderBy(desc(tenantAgentMemories.weight), asc(tenantAgentMemories.id));
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: {
      readonly scope?: TenantAgentMemoryScope;
      readonly storeId?: StoreId;
      readonly category?: TenantAgentMemoryCategory;
      readonly excludeProgressiveTrust?: boolean;
    },
  ): Promise<TenantAgentMemoryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(tenantAgentMemories.deletedAt)];
    if (filter?.scope) conds.push(eq(tenantAgentMemories.scope, filter.scope));
    if (filter?.storeId) conds.push(eq(tenantAgentMemories.storeId, filter.storeId));
    if (filter?.category) conds.push(eq(tenantAgentMemories.category, filter.category));
    if (filter?.excludeProgressiveTrust) conds.push(ne(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'));
    return scope
      .selectFrom(tenantAgentMemories, ...conds)
      .orderBy(desc(tenantAgentMemories.weight), asc(tenantAgentMemories.id));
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
        storeId: input.scope === 'TENANT' ? null : (input.storeId ?? null),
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
