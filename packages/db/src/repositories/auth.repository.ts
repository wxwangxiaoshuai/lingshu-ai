import { eq, sql } from 'drizzle-orm';
import { AppError, IdFactory, type TenantIndustry } from '@lingshu/shared';
import type { LingShuDb, TenantTx } from '../client.js';
import { stores, tenants, users } from '../schema/tenant.js';
import type { StoreRow } from './store.repository.js';
import type { TenantRow } from './tenant.repository.js';
import type { UserRow } from './user.repository.js';

/**
 * 认证前无 tenantId 上下文专用窄事务（D3）：
 * 严禁从 @lingshu/db 顶层导出，仅限 authRepository 内部按 mobile 查找、商家自助注册建租户与管理员种子脚本使用
 */
async function withAuthLookupTransaction<T>(db: LingShuDb, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
    return fn(tx);
  });
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

export interface RegisterMerchantAtomicInput {
  readonly mobile: string;
  readonly passwordHash: string;
  readonly companyName: string;
  readonly displayName: string;
  readonly industry: TenantIndustry;
}

export interface UpsertPlatformAdminInput {
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
}

export const authRepository = {
  async findUserByMobile(
    db: LingShuDb,
    mobile: string,
  ): Promise<{ user: UserRow; tenant: TenantRow | null } | null> {
    return withAuthLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({ user: users, tenant: tenants })
        .from(users)
        .leftJoin(tenants, eq(users.tenantId, tenants.id))
        .where(eq(users.mobile, mobile))
        .limit(1);
      const first = rows[0];
      if (!first) return null;
      return { user: first.user, tenant: first.tenant };
    });
  },

  async registerMerchantAtomic(
    db: LingShuDb,
    input: RegisterMerchantAtomicInput,
  ): Promise<{ tenant: TenantRow; store: StoreRow; user: UserRow }> {
    try {
      return await withAuthLookupTransaction(db, async (tx) => {
        const existing = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.mobile, input.mobile))
          .limit(1);
        if (existing.length > 0) {
          throw AppError.conflict('该手机号已注册，请直接登录');
        }

        const tenantId = IdFactory.tenant();
        const storeId = IdFactory.store();
        const userId = IdFactory.user();

        const [tenant] = await tx
          .insert(tenants)
          .values({
            id: tenantId,
            name: input.companyName,
            industry: input.industry,
            status: 'UNVERIFIED',
          })
          .returning();

        const [store] = await tx
          .insert(stores)
          .values({
            id: storeId,
            tenantId,
            name: `${input.companyName}（总店）`,
            status: 'ACTIVE',
          })
          .returning();

        const [user] = await tx
          .insert(users)
          .values({
            id: userId,
            tenantId,
            storeId,
            mobile: input.mobile,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            role: 'tenant_owner',
            status: 'ACTIVE',
          })
          .returning();

        return { tenant: tenant!, store: store!, user: user! };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isPgUniqueViolation(err)) {
        throw AppError.conflict('该手机号已注册，请直接登录');
      }
      throw err;
    }
  },

  async upsertPlatformAdmin(db: LingShuDb, input: UpsertPlatformAdminInput): Promise<UserRow> {
    return withAuthLookupTransaction(db, async (tx) => {
      await tx
        .insert(tenants)
        .values({
          id: 'tn_platform',
          name: '灵枢 AI 平台管理中心',
          industry: 'b2b_service',
          status: 'ACTIVE',
        })
        .onConflictDoNothing({ target: tenants.id });

      const existing = await tx
        .select()
        .from(users)
        .where(eq(users.mobile, input.mobile))
        .limit(1);

      if (existing[0]) {
        const [updated] = await tx
          .update(users)
          .set({
            tenantId: 'tn_platform',
            storeId: null,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            role: 'platform_admin',
            status: 'ACTIVE',
            updatedAt: new Date(),
          })
          .where(eq(users.id, existing[0].id))
          .returning();
        return updated!;
      }

      const [created] = await tx
        .insert(users)
        .values({
          id: IdFactory.user(),
          tenantId: 'tn_platform',
          storeId: null,
          mobile: input.mobile,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          role: 'platform_admin',
          status: 'ACTIVE',
        })
        .returning();
      return created!;
    });
  },
};
