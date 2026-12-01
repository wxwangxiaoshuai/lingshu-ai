import { and, asc, eq, isNull } from 'drizzle-orm';
import type { StoreId, StoreStatus, TenantId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { stores } from '../schema/tenant.js';

export type StoreRow = typeof stores.$inferSelect;

export interface CreateStoreInput {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city?: string;
  readonly address?: string;
  readonly status?: StoreStatus;
}

export const storeRepository = {
  async listByTenant(tx: TenantTx): Promise<StoreRow[]> {
    return tx
      .select()
      .from(stores)
      .where(isNull(stores.deletedAt))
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
};
