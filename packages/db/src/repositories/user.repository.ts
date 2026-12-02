import { and, asc, count, eq, inArray } from 'drizzle-orm';
import type { MerchantSubRole, StoreId, TenantId, UserId, UserStatus } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { stores, tenants, users } from '../schema/tenant.js';
import type { StoreRow } from './store.repository.js';
import type { TenantRow } from './tenant.repository.js';

export type UserRow = typeof users.$inferSelect;

export interface UserWithTenant {
  readonly user: UserRow;
  readonly tenant: TenantRow | null;
  readonly boundStore: StoreRow | null;
}

export interface CreateSubAccountInput {
  readonly id: UserId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: MerchantSubRole;
}

export interface UpdateSubAccountInput {
  readonly displayName?: string;
  readonly role?: MerchantSubRole;
  readonly storeId?: StoreId;
}

export const userRepository = {
  async findById(tx: TenantTx, id: UserId): Promise<UserRow | null> {
    const rows = await tx.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ?? null;
  },

  /** 合并查询用户、所属租户与绑定门店，降低鉴权中间件热点路径 DB 往返 */
  async findUserWithTenant(tx: TenantTx, userId: UserId): Promise<UserWithTenant | null> {
    const rows = await tx
      .select({
        user: users,
        tenant: tenants,
        boundStore: stores,
      })
      .from(users)
      .leftJoin(tenants, eq(users.tenantId, tenants.id))
      .leftJoin(stores, eq(users.storeId, stores.id))
      .where(eq(users.id, userId))
      .limit(1);
    const first = rows[0];
    if (!first) return null;
    return {
      user: first.user,
      tenant: first.tenant,
      boundStore: first.boundStore,
    };
  },

  async listByTenant(tx: TenantTx, tenantId?: TenantId): Promise<UserRow[]> {
    if (tenantId) {
      return tx.select().from(users).where(eq(users.tenantId, tenantId)).orderBy(asc(users.createdAt));
    }
    return tx.select().from(users).orderBy(asc(users.createdAt));
  },

  async createSubAccount(tx: TenantTx, input: CreateSubAccountInput): Promise<UserRow> {
    const rows = await tx
      .insert(users)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        storeId: input.storeId,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: input.role,
        status: 'ACTIVE',
      })
      .returning();
    return rows[0]!;
  },

  async updateSubAccount(tx: TenantTx, userId: UserId, input: UpdateSubAccountInput): Promise<UserRow | null> {
    const patch: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.displayName !== undefined) patch.displayName = input.displayName;
    if (input.role !== undefined) patch.role = input.role;
    if (input.storeId !== undefined) patch.storeId = input.storeId;

    const rows = await tx
      .update(users)
      .set(patch)
      .where(eq(users.id, userId))
      .returning();
    return rows[0] ?? null;
  },

  async updateStatus(tx: TenantTx, userId: UserId, status: UserStatus): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({
        status,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();
    return rows[0] ?? null;
  },

  async updatePasswordHash(tx: TenantTx, userId: UserId, passwordHash: string): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({
        passwordHash,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();
    return rows[0] ?? null;
  },

  async countActiveSubAccounts(tx: TenantTx): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(users)
      .where(and(eq(users.status, 'ACTIVE'), inArray(users.role, ['store_manager', 'store_operator'])));
    return Number(rows[0]?.value ?? 0);
  },

  async countNonOwnerByStore(tx: TenantTx, storeId: StoreId): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(users)
      .where(and(eq(users.storeId, storeId), inArray(users.role, ['store_manager', 'store_operator'])));
    return Number(rows[0]?.value ?? 0);
  },

  async listNonOwnerIdsByStore(tx: TenantTx, storeId: StoreId): Promise<UserId[]> {
    const rows = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.storeId, storeId), inArray(users.role, ['store_manager', 'store_operator'])));
    return rows.map((r) => r.id as UserId);
  },

  async reassignOwnerStoreIfMatched(tx: TenantTx, deletedStoreId: StoreId, nextStoreId: StoreId | null): Promise<void> {
    await tx
      .update(users)
      .set({
        storeId: nextStoreId,
        updatedAt: new Date(),
      })
      .where(and(eq(users.role, 'tenant_owner'), eq(users.storeId, deletedStoreId)));
  },
};
