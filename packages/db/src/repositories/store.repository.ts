import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import type { StoreId, StoreStatus, TenantId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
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

export const storeRepository = {
  async listByTenant(tx: TenantTx, tenantId?: TenantId): Promise<StoreRow[]> {
    const cond = tenantId
      ? and(eq(stores.tenantId, tenantId), isNull(stores.deletedAt))
      : isNull(stores.deletedAt);
    return tx
      .select()
      .from(stores)
      .where(cond)
      .orderBy(asc(stores.createdAt));
  },

  async listActiveByTenant(tx: TenantTx): Promise<StoreRow[]> {
    return tx
      .select()
      .from(stores)
      .where(and(isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')))
      .orderBy(asc(stores.createdAt));
  },

  async findById(tx: TenantTx, storeId: StoreId): Promise<StoreRow | null> {
    const rows = await tx
      .select()
      .from(stores)
      .where(and(eq(stores.id, storeId), isNull(stores.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async countActive(tx: TenantTx): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(stores)
      .where(and(isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')));
    return Number(rows[0]?.value ?? 0);
  },

  async listWithMemberStats(tx: TenantTx): Promise<StoreWithMemberStats[]> {
    const [storeRows, subUsers] = await Promise.all([
      tx
        .select()
        .from(stores)
        .where(isNull(stores.deletedAt))
        .orderBy(asc(stores.createdAt)),
      tx
        .select({
          storeId: users.storeId,
          status: users.status,
        })
        .from(users)
        .where(inArray(users.role, ['store_manager', 'store_operator'])),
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

  async update(tx: TenantTx, storeId: StoreId, input: UpdateStoreInput): Promise<StoreRow | null> {
    const rows = await tx
      .update(stores)
      .set({
        name: input.name,
        city: input.city ?? '',
        address: input.address ?? '',
        updatedAt: new Date(),
      })
      .where(and(eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async updateStatus(tx: TenantTx, storeId: StoreId, status: StoreStatus): Promise<StoreRow | null> {
    const rows = await tx
      .update(stores)
      .set({
        status,
        updatedAt: new Date(),
      })
      .where(and(eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(tx: TenantTx, storeId: StoreId): Promise<StoreRow | null> {
    const now = new Date();
    const rows = await tx
      .update(stores)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      .where(and(eq(stores.id, storeId), isNull(stores.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },
};
