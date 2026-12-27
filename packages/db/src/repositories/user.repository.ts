import { and, asc, count, eq, ilike, inArray } from 'drizzle-orm';
import type { MerchantSubRole, StoreId, TenantId, UserId, UserStatus } from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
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

/** 用户仓储：所有租户侧查询与变更均强制显式绑定 tenantId，不依赖数据库 RLS 机制 */
export const userRepository = {
  async findById(tx: TenantTx, tenantId: TenantId, id: UserId,lockMode?:'share'): Promise<UserRow | null> {
    const query = tx.select().from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, id))).limit(1);
    const rows=await (lockMode?query.for(lockMode):query);
    return rows[0] ?? null;
  },

  /** 按租户批量查询用户，避免可读名称投影 N+1 */
  async findByIds(tx: TenantTx, tenantId: TenantId, ids: readonly UserId[]): Promise<UserRow[]> {
    if (ids.length === 0) return [];
    return tx
      .select()
      .from(users)
      .where(and(eq(users.tenantId, tenantId), inArray(users.id, [...ids])));
  },

  /** 平台管理端跨租户按 userId 查询（仅限管理端强踢等平台治理接口调用） */
  async findByIdPlatform(tx: PlatformTx, id: UserId): Promise<UserRow | null> {
    const rows = await tx.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ?? null;
  },

  /** 平台级批量查询用户显示名，供审计列表回填 */
  async findNamesByIdsPlatform(tx: PlatformTx, ids: readonly UserId[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueIds = [...new Set(ids)].filter(Boolean);
    if (uniqueIds.length === 0) return result;
    const rows = await tx
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, uniqueIds));
    for (const row of rows) result.set(row.id, row.displayName);
    return result;
  },

  /** 平台级按显示名模糊检索用户 ID，最多返回 50 条 */
  async findIdsByNameLikePlatform(tx: PlatformTx, keyword: string): Promise<UserId[]> {
    const trimmed = keyword.trim();
    if (!trimmed) return [];
    const rows = await tx
      .select({ id: users.id })
      .from(users)
      .where(ilike(users.displayName, `%${trimmed}%`))
      .limit(50);
    return rows.map((row) => row.id as UserId);
  },

  /** 合并查询用户、所属租户与绑定门店，显式绑定 tenantId 防止越权读取 */
  async findUserWithTenant(tx: TenantTx, tenantId: TenantId, userId: UserId): Promise<UserWithTenant | null> {
    const rows = await tx
      .select({
        user: users,
        tenant: tenants,
        boundStore: stores,
      })
      .from(users)
      .leftJoin(tenants, eq(users.tenantId, tenants.id))
      .leftJoin(stores, and(eq(users.storeId, stores.id), eq(stores.tenantId, tenantId)))
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    const first = rows[0];
    if (!first) return null;
    return {
      user: first.user,
      tenant: first.tenant,
      boundStore: first.boundStore,
    };
  },

  async listByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<UserRow[]> {
    return tx
      .select()
      .from(users)
      .where(eq(users.tenantId, tenantId))
      .orderBy(asc(users.createdAt));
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

  async updateSubAccount(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    input: UpdateSubAccountInput,
  ): Promise<UserRow | null> {
    const patch: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.displayName !== undefined) patch.displayName = input.displayName;
    if (input.role !== undefined) patch.role = input.role;
    if (input.storeId !== undefined) patch.storeId = input.storeId;

    const rows = await tx
      .update(users)
      .set(patch)
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .returning();
    return rows[0] ?? null;
  },

  async updateStatus(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    status: UserStatus,
  ): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({
        status,
        updatedAt: new Date(),
      })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .returning();
    return rows[0] ?? null;
  },

  async updatePasswordHash(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    passwordHash: string,
  ): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({
        passwordHash,
        updatedAt: new Date(),
      })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .returning();
    return rows[0] ?? null;
  },

  async countActiveSubAccounts(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.status, 'ACTIVE'),
          inArray(users.role, ['store_manager', 'store_operator']),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  },

  async countNonOwnerByStore(tx: TenantTx, tenantId: TenantId, storeId: StoreId): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.storeId, storeId),
          inArray(users.role, ['store_manager', 'store_operator']),
        ),
      );
    return Number(rows[0]?.value ?? 0);
  },

  async listNonOwnerIdsByStore(tx: TenantTx, tenantId: TenantId, storeId: StoreId): Promise<UserId[]> {
    const rows = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.tenantId, tenantId),
          eq(users.storeId, storeId),
          inArray(users.role, ['store_manager', 'store_operator']),
        ),
      );
    return rows.map((r) => r.id as UserId);
  },

  async reassignOwnerStoreIfMatched(
    tx: TenantTx,
    tenantId: TenantId,
    deletedStoreId: StoreId,
    nextStoreId: StoreId | null,
  ): Promise<void> {
    await tx
      .update(users)
      .set({
        storeId: nextStoreId,
        updatedAt: new Date(),
      })
      .where(and(eq(users.tenantId, tenantId), eq(users.role, 'tenant_owner'), eq(users.storeId, deletedStoreId)));
  },
};
