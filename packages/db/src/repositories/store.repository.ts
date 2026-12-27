import { and, asc, count, eq, ilike, inArray, isNull } from 'drizzle-orm';
import type { StoreId, StoreStatus, TenantId } from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { stores, users } from '../schema/tenant.js';

export type StoreRow = typeof stores.$inferSelect;

export interface CreateStoreInput {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city?: string;
  readonly address?: string;
  readonly status?: StoreStatus;
}

export interface UpdateStoreInput {
  readonly name: string;
  readonly city?: string;
  readonly address?: string;
}

export interface StoreWithMemberStats {
  readonly store: StoreRow;
  readonly activeMemberCount: number;
  readonly totalMemberCount: number;
}

/** 门店仓储：所有查询/更新/软删除均由业务逻辑显式绑定 tenantId，不依赖数据库特定 RLS 机制 */
export const storeRepository = {
  async listByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<StoreRow[]> {
    return tx
      .select()
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt)))
      .orderBy(asc(stores.createdAt));
  },

  async listActiveByTenant(tx: TenantTx, tenantId: TenantId): Promise<StoreRow[]> {
    return tx
      .select()
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')))
      .orderBy(asc(stores.createdAt));
  },

  /** O(1) 采样活跃门店（如 LIMIT 2 判断单店/多店，避免大租户拉全表） */
  async listActiveSample(tx: TenantTx, tenantId: TenantId, limit = 2): Promise<StoreRow[]> {
    return tx
      .select()
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')))
      .orderBy(asc(stores.createdAt))
      .limit(limit);
  },

  async findById(tx: TenantTx, tenantId: TenantId, storeId: StoreId, lockMode?: 'share' | 'update'): Promise<StoreRow | null> {
    const query = tx
      .select()
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), eq(stores.id, storeId), isNull(stores.deletedAt)))
      .limit(1);
    const rows = await (lockMode ? query.for(lockMode) : query);
    return rows[0] ?? null;
  },

  /** 按租户批量查询门店（含已软删门店以保历史审批/会话可读性） */
  async findByIds(tx: TenantTx, tenantId: TenantId, storeIds: readonly StoreId[]): Promise<StoreRow[]> {
    if (storeIds.length === 0) return [];
    return tx
      .select()
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), inArray(stores.id, [...storeIds])));
  },

  async countActive(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(stores)
      .where(and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')));
    return Number(rows[0]?.value ?? 0);
  },

  async listWithMemberStats(tx: TenantTx, tenantId: TenantId): Promise<StoreWithMemberStats[]> {
    const [storeRows, subUsers] = await Promise.all([
      tx
        .select()
        .from(stores)
        .where(and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt)))
        .orderBy(asc(stores.createdAt)),
      tx
        .select({
          storeId: users.storeId,
          status: users.status,
        })
        .from(users)
        .where(and(eq(users.tenantId, tenantId), inArray(users.role, ['store_manager', 'store_operator']))),
    ]);

    const statsMap = new Map<string, { active: number; total: number }>();
    for (const u of subUsers) {
      if (!u.storeId) continue;
      const cur = statsMap.get(u.storeId) ?? { active: 0, total: 0 };
      cur.total += 1;
      if (u.status === 'ACTIVE') cur.active += 1;
      statsMap.set(u.storeId, cur);
    }

    return storeRows.map((store) => {
      const stat = statsMap.get(store.id) ?? { active: 0, total: 0 };
      return {
        store,
        activeMemberCount: stat.active,
        totalMemberCount: stat.total,
      };
    });
  },

  async create(tx: TenantTx, input: CreateStoreInput): Promise<StoreRow> {
    const rows = await tx
      .insert(stores)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        name: input.name,
        city: input.city ?? '',
        address: input.address ?? '',
        status: input.status ?? 'ACTIVE',
      })
      .returning();
    return rows[0]!;
  },

  async update(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
    input: UpdateStoreInput,
  ): Promise<StoreRow | null> {
    const rows = await tx
      .update(stores)
      .set({
        name: input.name,
        city: input.city ?? '',
        address: input.address ?? '',
        updatedAt: new Date(),
      })
      .where(and(eq(stores.tenantId, tenantId), eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async updateStatus(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
    status: StoreStatus,
  ): Promise<StoreRow | null> {
    const rows = await tx
      .update(stores)
      .set({
        status,
        updatedAt: new Date(),
      })
      .where(and(eq(stores.tenantId, tenantId), eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  /** 平台级按门店名模糊检索门店 ID，最多返回 50 条 */
  async findIdsByNameLikePlatform(tx: PlatformTx, keyword: string): Promise<StoreId[]> {
    const trimmed = keyword.trim();
    if (!trimmed) return [];
    const rows = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(ilike(stores.name, `%${trimmed}%`), isNull(stores.deletedAt)))
      .limit(50);
    return rows.map((row) => row.id as StoreId);
  },

  /** 平台级批量查询门店可读名称 */
  async findNamesByIdsPlatform(tx: PlatformTx, ids: readonly StoreId[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueIds = [...new Set(ids)].filter(Boolean);
    if (uniqueIds.length === 0) return result;
    const rows = await tx
      .select({ id: stores.id, name: stores.name })
      .from(stores)
      .where(inArray(stores.id, uniqueIds));
    for (const row of rows) result.set(row.id, row.name);
    return result;
  },

  async softDelete(tx: TenantTx, tenantId: TenantId, storeId: StoreId): Promise<StoreRow | null> {
    const now = new Date();
    const rows = await tx
      .update(stores)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      .where(and(eq(stores.tenantId, tenantId), eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },
};
