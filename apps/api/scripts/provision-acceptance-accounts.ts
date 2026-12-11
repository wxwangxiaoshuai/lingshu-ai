/**
 * 一次性准备 973/974 手动验收账号（幂等）。
 * 使用正式注册、订阅快照与积分入账，不手写绕过账本的余额。
 */
import { createRedisCreditGateAdapter, buildTenantEntitlementsSnapshot } from '@lingshu/billing';
import { createCreditService, createPgCreditStore } from '@lingshu/core-domains/credit';
import {
  authRepository,
  createDbPool,
  storeRepository,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import { createLogger, IdFactory, type StoreId, type TenantContext, type TenantId, type UserId } from '@lingshu/shared';
import { hashPassword } from '../src/infra/security/password.js';

const logger = createLogger('acceptance-accounts', 'info');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379/0';
const GRANT_POINTS = 20_000;

const ACCOUNTS = {
  admin: { mobile: '13800009740', password: 'LsAdmin974!', name: '验收平台管理员' },
  singleOwner: { mobile: '13900009730', password: 'LsOwner973!', name: '验收单店老板', company: '灵枢验收单店' },
  multiOwner: { mobile: '13900009731', password: 'LsOwner974!', name: '验收多店老板', company: '灵枢验收多店' },
  manager: { mobile: '13900009732', password: 'LsManager973!', name: '验收城西店长' },
  operator: { mobile: '13900009733', password: 'LsStaff973!', name: '验收城西专员' },
} as const;

async function activateTrial(db: ReturnType<typeof createDbPool>['db'], tenantId: TenantId): Promise<void> {
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const snapshot = buildTenantEntitlementsSnapshot({
    planCode: 'TRIAL',
    subscriptionStatus: 'TRIAL',
    now,
  }) as unknown as Record<string, unknown>;
  await withTenantTransaction(db, tenantId, async (tx) => {
    await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
      status: 'TRIAL',
      entitlementsSnapshot: snapshot,
    });
    await subscriptionRepository.ensureAndLockByTenant(tx, tenantId, now);
    await subscriptionRepository.updateByTenant(tx, tenantId, {
      planCode: 'TRIAL',
      billingCycle: 'MONTHLY',
      status: 'TRIAL',
      skuCode: 'TRIAL_PACK_990',
      planSnapshot: snapshot,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      hasEverSubscribedFormal: false,
    });
  });
}

async function main(): Promise<void> {
  const dbHandle = createDbPool({ connectionString: DATABASE_URL, applicationName: 'lingshu-acceptance-accounts', logger });
  const redisHandle = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
  const creditService = createCreditService({
    store: createPgCreditStore(dbHandle.db),
    gate: createRedisCreditGateAdapter(redisHandle.client),
    lock: createRedisLock(redisHandle.client, logger),
    logger,
    config: {
      redisAvailTtlSeconds: 21_600,
      maxActiveHoldsPerTenant: 100,
      maxSingleHoldPoints: 1_000_000,
      lowBalanceThresholdPoints: 100,
    },
  });

  try {
    const adminHash = await hashPassword(ACCOUNTS.admin.password);
    const admin = await authRepository.upsertPlatformAdmin(dbHandle.db, {
      mobile: ACCOUNTS.admin.mobile,
      displayName: ACCOUNTS.admin.name,
      passwordHash: adminHash,
    });

    const singleHash = await hashPassword(ACCOUNTS.singleOwner.password);
    const existingSingle = await authRepository.findUserByMobile(dbHandle.db, ACCOUNTS.singleOwner.mobile);
    const single = existingSingle
      ? { tenantId: existingSingle.user.tenantId as TenantId, userId: existingSingle.user.id as UserId }
      : await authRepository.registerMerchantAtomic(dbHandle.db, {
          mobile: ACCOUNTS.singleOwner.mobile,
          passwordHash: singleHash,
          companyName: ACCOUNTS.singleOwner.company,
          displayName: ACCOUNTS.singleOwner.name,
          industry: 'b2b_service',
        }).then((row) => ({ tenantId: row.tenant.id as TenantId, userId: row.user.id as UserId }));
    await activateTrial(dbHandle.db, single.tenantId);

    const multiHash = await hashPassword(ACCOUNTS.multiOwner.password);
    const existingMulti = await authRepository.findUserByMobile(dbHandle.db, ACCOUNTS.multiOwner.mobile);
    const multi = existingMulti
      ? {
          tenantId: existingMulti.user.tenantId as TenantId,
          userId: existingMulti.user.id as UserId,
          storeId: existingMulti.user.storeId as StoreId,
        }
      : await authRepository.registerMerchantAtomic(dbHandle.db, {
          mobile: ACCOUNTS.multiOwner.mobile,
          passwordHash: multiHash,
          companyName: ACCOUNTS.multiOwner.company,
          displayName: ACCOUNTS.multiOwner.name,
          industry: 'b2b_service',
        }).then((row) => ({
          tenantId: row.tenant.id as TenantId,
          userId: row.user.id as UserId,
          storeId: row.store.id as StoreId,
        }));
    await activateTrial(dbHandle.db, multi.tenantId);

    const branch = await withTenantTransaction(dbHandle.db, multi.tenantId, async (tx) => {
      const stores = await storeRepository.listByTenant(tx, multi.tenantId);
      const found = stores.find((row) => row.name === '城西店');
      if (found) return found;
      return storeRepository.create(tx, {
        id: IdFactory.store(),
        tenantId: multi.tenantId,
        name: '城西店',
        city: '杭州',
        address: '验收用第二门店',
      });
    });

    await withTenantTransaction(dbHandle.db, multi.tenantId, async (tx) => {
      const members = await userRepository.listByTenant(tx, multi.tenantId);
      if (!members.some((row) => row.mobile === ACCOUNTS.manager.mobile)) {
        await userRepository.createSubAccount(tx, {
          id: IdFactory.user(),
          tenantId: multi.tenantId,
          storeId: branch.id as StoreId,
          mobile: ACCOUNTS.manager.mobile,
          displayName: ACCOUNTS.manager.name,
          passwordHash: await hashPassword(ACCOUNTS.manager.password),
          role: 'store_manager',
        });
      }
      if (!members.some((row) => row.mobile === ACCOUNTS.operator.mobile)) {
        await userRepository.createSubAccount(tx, {
          id: IdFactory.user(),
          tenantId: multi.tenantId,
          storeId: branch.id as StoreId,
          mobile: ACCOUNTS.operator.mobile,
          displayName: ACCOUNTS.operator.name,
          passwordHash: await hashPassword(ACCOUNTS.operator.password),
          role: 'store_operator',
        });
      }
    });

    const grantCtx = (tenantId: TenantId, userId: UserId): TenantContext => ({
      traceId: 'trc_acceptance_973' as TenantContext['traceId'],
      tenantId,
      userId,
      role: 'tenant_owner',
    });
    for (const target of [
      { key: 'single', tenantId: single.tenantId, userId: single.userId },
      { key: 'multi', tenantId: multi.tenantId, userId: multi.userId },
    ]) {
      const granted = await creditService.grantCredits(grantCtx(target.tenantId, target.userId), {
        points: GRANT_POINTS,
        bucketCategory: 'GIFT',
        priority: 1,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        unitValueMicros: 0,
        refundable: false,
        sourceDomain: 'acceptance',
        sourceType: 'GIFT',
        sourceRefId: `acceptance-973-${target.key}`,
        idempotencyKey: `acceptance-973-${target.key}-grant`,
        actorId: target.userId,
        meta: { purpose: '973-974-manual-acceptance' },
      });
      if (granted.afterCommit) await granted.afterCommit();
      logger.info(
        { tenantId: target.tenantId, balanceAfterPoints: granted.balanceAfterPoints, replayed: granted.replayed },
        '验收能量点入账完成',
      );
    }

    logger.info(
      {
        adminUserId: admin.id,
        singleTenantId: single.tenantId,
        multiTenantId: multi.tenantId,
        branchStoreId: branch.id,
        hqStoreId: multi.storeId,
      },
      '973/974 验收账号已就绪',
    );
  } finally {
    await redisHandle.close();
    await dbHandle.close();
  }
}

main().catch((err) => {
  logger.error({ err }, '验收账号准备失败');
  process.exit(1);
});
