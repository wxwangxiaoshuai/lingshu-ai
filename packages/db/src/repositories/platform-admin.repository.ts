import { and, asc, count, desc, eq, ilike, or } from 'drizzle-orm';
import { AppError, IdFactory, PLATFORM_TENANT_ID, type UserId, type UserStatus } from '@lingshu/shared';
import type { PlatformTx } from '../client.js';
import { users } from '../schema/tenant.js';
import type { UserRow } from './user.repository.js';

export interface PlatformAdminListQuery {
  readonly q?: string;
  readonly status?: UserStatus;
  readonly page: number;
  readonly pageSize: number;
}

export interface CreatePlatformAdminInput {
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
}

function platformAdminWhere(extra: ReturnType<typeof and> | undefined) {
  return extra
    ? and(eq(users.tenantId, PLATFORM_TENANT_ID), eq(users.role, 'platform_admin'), extra)
    : and(eq(users.tenantId, PLATFORM_TENANT_ID), eq(users.role, 'platform_admin'));
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

/** 平台管理员账号仓储：仅管理端跨租户事务可调用 */
export const platformAdminRepository = {
  async listPlatform(
    tx: PlatformTx,
    query: PlatformAdminListQuery,
  ): Promise<{ rows: UserRow[]; total: number }> {
    const keyword = query.q?.trim();
    const keywordWhere = keyword
      ? or(ilike(users.displayName, `%${keyword}%`), ilike(users.mobile, `%${keyword}%`))
      : undefined;
    const statusWhere = query.status ? eq(users.status, query.status) : undefined;
    const where = platformAdminWhere(and(keywordWhere, statusWhere));
    const totalRows = await tx.select({ value: count() }).from(users).where(where);
    const rows = await tx
      .select()
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    return { rows, total: Number(totalRows[0]?.value ?? 0) };
  },

  async findByIdPlatform(tx: PlatformTx, id: UserId): Promise<UserRow | null> {
    const rows = await tx
      .select()
      .from(users)
      .where(platformAdminWhere(eq(users.id, id)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdatePlatform(tx: PlatformTx, id: UserId): Promise<UserRow | null> {
    const rows = await tx
      .select()
      .from(users)
      .where(platformAdminWhere(eq(users.id, id)))
      .limit(1)
      .for('update');
    return rows[0] ?? null;
  },

  /** 按主键顺序锁住全部正常管理员，避免并发停用把平台锁死 */
  async lockActiveForUpdatePlatform(tx: PlatformTx): Promise<number> {
    const rows = await tx
      .select({ id: users.id })
      .from(users)
      .where(platformAdminWhere(eq(users.status, 'ACTIVE')))
      .orderBy(asc(users.id))
      .for('update');
    return rows.length;
  },

  async insertPlatform(tx: PlatformTx, input: CreatePlatformAdminInput): Promise<UserRow> {
    try {
      const [created] = await tx
        .insert(users)
        .values({
          id: IdFactory.user(),
          tenantId: PLATFORM_TENANT_ID,
          storeId: null,
          mobile: input.mobile,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          role: 'platform_admin',
          status: 'ACTIVE',
        })
        .returning();
      return created!;
    } catch (err) {
      if (isUniqueViolation(err)) throw AppError.conflict('该手机号已被占用，请更换后再试');
      throw err;
    }
  },

  async updateStatusPlatform(tx: PlatformTx, id: UserId, status: UserStatus): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({ status, updatedAt: new Date() })
      .where(platformAdminWhere(eq(users.id, id)))
      .returning();
    return rows[0] ?? null;
  },

  async updatePasswordHashPlatform(tx: PlatformTx, id: UserId, passwordHash: string): Promise<UserRow | null> {
    const rows = await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(platformAdminWhere(eq(users.id, id)))
      .returning();
    return rows[0] ?? null;
  },
};
