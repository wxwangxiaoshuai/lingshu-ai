import { asc, eq } from 'drizzle-orm';
import type { TenantId, UserId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenants, users } from '../schema/tenant.js';
import type { TenantRow } from './tenant.repository.js';

export type UserRow = typeof users.$inferSelect;

export interface UserWithTenant {
  readonly user: UserRow;
  readonly tenant: TenantRow | null;
}

export const userRepository = {
  async findById(tx: TenantTx, id: UserId): Promise<UserRow | null> {
    const rows = await tx.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ?? null;
  },

  /** 合并查询用户与所属租户，降低鉴权中间件热点路径 DB 往返（P2-1） */
  async findUserWithTenant(tx: TenantTx, userId: UserId): Promise<UserWithTenant | null> {
    const rows = await tx
      .select({
        user: users,
        tenant: tenants,
      })
      .from(users)
      .leftJoin(tenants, eq(users.tenantId, tenants.id))
      .where(eq(users.id, userId))
      .limit(1);
    const first = rows[0];
    if (!first) return null;
    return {
      user: first.user,
      tenant: first.tenant,
    };
  },

  async listByTenant(tx: TenantTx, tenantId?: TenantId): Promise<UserRow[]> {
    if (tenantId) {
      return tx.select().from(users).where(eq(users.tenantId, tenantId)).orderBy(asc(users.createdAt));
    }
    return tx.select().from(users).orderBy(asc(users.createdAt));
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
};
