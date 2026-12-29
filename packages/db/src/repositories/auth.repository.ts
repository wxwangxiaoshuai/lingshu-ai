import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  ACTIVE_OFFICIAL_AI_AGENT_CODES,
  AppError,
  IdFactory,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared';
import type { LingShuDb, RawTx } from '../client.js';
import { tenantGuardStorage } from '../tenant-guard.js';
import { stores, tenants, users } from '../schema/tenant.js';
import type { StoreRow } from './store.repository.js';
import type { TenantRow } from './tenant.repository.js';
import type { UserRow } from './user.repository.js';

/**
 * 认证前无 tenantId 上下文专用窄事务（D3）：
 * 严禁从 @lingshu/db 顶层导出，仅限 authRepository 内部按 mobile 查找、商家自助注册建租户与管理员种子脚本使用
 */
async function withAuthLookupTransaction<T>(db: LingShuDb, fn: (tx: RawTx) => Promise<T>): Promise<T> {
  return tenantGuardStorage.run({ mode: 'platform' }, () =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
      return fn(tx);
    }),
  );
}

function getPgUniqueViolationConstraint(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const record = err as {
    code?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; constraint?: unknown };
  };
  if (record.code === '23505') {
    return typeof record.constraint === 'string' ? record.constraint : '';
  }
  if (record.cause?.code === '23505') {
    return typeof record.cause.constraint === 'string' ? record.cause.constraint : '';
  }
  return null;
}

const TENANT_NAME_CONFLICT_MESSAGE = '该企业名称已被注册，请更换企业名称或联系企业主理人邀请加入';

const DEFAULT_TRIAL_SNAPSHOT: Record<string, unknown> = {
  planCode: 'TRIAL',
  subscriptionStatus: 'INACTIVE',
  maxDesktopNodes: 2,
  maxSocialAccounts: 10,
  freeStorageGb: 2,
  cloudConcurrencyLimit: 1,
  creditPackDiscountBps: 10_000,
  carryoverRateBps: 0,
  allowTempHire: false,
  enabledAgents: [...ACTIVE_OFFICIAL_AI_AGENT_CODES],
  canExecuteActiveAiTasks: false,
};

export interface RegisterMerchantAtomicInput {
  readonly mobile: string;
  readonly passwordHash: string;
  readonly companyName: string;
  readonly displayName: string;
  readonly industry: TenantIndustry;
  readonly subIndustry?: TenantSubIndustry | null;
  readonly entitlementsSnapshot?: Record<string, unknown>;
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
  ): Promise<{ user: UserRow; tenant: TenantRow | null; boundStore: StoreRow | null } | null> {
    return withAuthLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({ user: users, tenant: tenants, boundStore: stores })
        .from(users)
        .leftJoin(tenants, eq(users.tenantId, tenants.id))
        .leftJoin(stores, eq(users.storeId, stores.id))
        .where(eq(users.mobile, mobile))
        .limit(1);
      const first = rows[0];
      if (!first) return null;
      return { user: first.user, tenant: first.tenant, boundStore: first.boundStore };
    });
  },

  async existsTenantByName(db: LingShuDb, companyName: string): Promise<boolean> {
    const normalizedName = companyName.trim();
    if (!normalizedName) return false;
    return withAuthLookupTransaction(db, async (tx) => {
      const existing = await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(
          and(
            isNull(tenants.deletedAt),
            sql`lower(btrim(${tenants.name})) = lower(btrim(${normalizedName}))`,
          ),
        )
        .limit(1);
      return existing.length > 0;
    });
  },

  async registerMerchantAtomic(
    db: LingShuDb,
    input: RegisterMerchantAtomicInput,
  ): Promise<{ tenant: TenantRow; store: StoreRow; user: UserRow }> {
    const normalizedCompanyName = input.companyName.trim();
    try {
      return await withAuthLookupTransaction(db, async (tx) => {
        const existingMobile = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.mobile, input.mobile))
          .limit(1);
        if (existingMobile.length > 0) {
          throw AppError.conflict('该手机号已注册，请直接登录');
        }

        const existingTenant = await tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(
            and(
              isNull(tenants.deletedAt),
              sql`lower(btrim(${tenants.name})) = lower(btrim(${normalizedCompanyName}))`,
            ),
          )
          .limit(1);
        if (existingTenant.length > 0) {
          throw AppError.conflict(TENANT_NAME_CONFLICT_MESSAGE, 'TENANT_NAME_CONFLICT');
        }

        const tenantId = IdFactory.tenant();
        const storeId = IdFactory.store();
        const userId = IdFactory.user();

        const [tenant] = await tx
          .insert(tenants)
          .values({
            id: tenantId,
            name: normalizedCompanyName,
            industry: input.industry,
            subIndustry: input.subIndustry ?? null,
            status: 'INACTIVE',
            entitlementsSnapshot: input.entitlementsSnapshot ?? DEFAULT_TRIAL_SNAPSHOT,
          })
          .returning();

        const [store] = await tx
          .insert(stores)
          .values({
            id: storeId,
            tenantId,
            name: `${normalizedCompanyName}（总店）`,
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
      const violatedConstraint = getPgUniqueViolationConstraint(err);
      if (violatedConstraint !== null) {
        if (violatedConstraint === 'uq_tenants_active_name') {
          throw AppError.conflict(TENANT_NAME_CONFLICT_MESSAGE, 'TENANT_NAME_CONFLICT');
        }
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
          name: '畅营家平台管理中心',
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
