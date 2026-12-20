import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authRepository,
  complianceRepository,
  createDbPool,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  RedisKeys,
  createLogger,
  type CatalogSkuEntity,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';
import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type RedisVersionClient,
} from '@lingshu/compliance';
import { createModelConfigCache } from '@lingshu/model-runtime';
import { createRedisCatalogPricingCache } from '@lingshu/core-domains/catalog-pricing';
import { createPgComplianceSnapshotLoader } from '../src/modules/compliance/pg-snapshot-loader.js';
import { hashPassword } from '../src/infra/security/password.js';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

interface RedisSnapshot {
  readonly value: string | null;
  readonly pttlMs: number;
}

async function snapshotKey(redis: RedisHandle['client'], key: string): Promise<RedisSnapshot> {
  const [value, pttlMs] = await Promise.all([redis.get(key), redis.pttl(key)]);
  return { value, pttlMs };
}

async function restoreKey(
  redis: RedisHandle['client'],
  key: string,
  snap: RedisSnapshot,
): Promise<void> {
  if (snap.value === null || snap.pttlMs === -2 || snap.pttlMs === 0) {
    await redis.del(key);
    return;
  }
  if (snap.pttlMs > 0) {
    await redis.set(key, snap.value, 'PX', snap.pttlMs);
    return;
  }
  await redis.set(key, snap.value);
}

describe('936 P08 缓存生命周期管理 · 真机 PG + Redis 集成验收（零残留）', () => {
  const logger = createLogger('cache-lifecycle-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let tenantId: TenantId;
  let ctx: TenantContext;

  const platformKeysToRestore = [
    RedisKeys.compliancePlatformDictVersion(),
    RedisKeys.modelRuntimeConfigVersion(),
    RedisKeys.catalogSku('IT_SKU_936'),
    RedisKeys.catalogActiveList(),
  ];
  const platformSnapshots = new Map<string, RedisSnapshot>();

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing({ db: dbHandle, redis: redisHandle });

    for (const key of platformKeysToRestore) {
      platformSnapshots.set(key, await snapshotKey(redisHandle.client, key));
    }

    const suffix = String(Date.now()).slice(-8);
    const created = await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: `139${suffix}`,
      passwordHash: await hashPassword('TestPass#936'),
      companyName: `936缓存真机测试企业_${suffix}`,
      displayName: `936主理人_${suffix}`,
      industry: 'GENERAL',
    });
    tenantId = created.tenant.id as TenantId;
    ctx = {
      traceId: IdFactory.trace(),
      tenantId,
      userId: created.user.id,
      role: 'tenant_owner',
    };
  });

  afterAll(async () => {
    try {
      if (tenantId) {
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          await client.query('DELETE FROM compliance_word_entries WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM compliance_dictionaries WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM compliance_tenant_policies WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM store_memberships WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM stores WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
          await client.query('COMMIT');
        } catch (pgErr) {
          await client.query('ROLLBACK').catch(() => undefined);
          logger.error({ err: pgErr, tenantId }, '936 真机测试清理 PG 失败');
        } finally {
          client.release();
        }
        try {
          await redisHandle.client.del(RedisKeys.complianceTenantDictVersion(tenantId));
        } catch (redisErr) {
          logger.error({ err: redisErr, tenantId }, '936 真机测试清理租户 Redis Key 失败');
        }
      }
      for (const [key, snap] of platformSnapshots.entries()) {
        try {
          await restoreKey(redisHandle.client, key, snap);
        } catch (restoreErr) {
          logger.error({ err: restoreErr, key }, '936 真机测试还原平台 Redis Key 失败');
        }
      }
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('D20 合规快照：冷启动、健康热刷新、30s 内宽限、超 30s 强制回源命中 PG 新词、恢复收敛与双故障 503', async () => {
    let clock = Date.now();
    let injectRedisFault = false;
    let injectPgFault = false;

    const faultProxyRedis: RedisVersionClient = {
      mget: async (...keys) => {
        if (injectRedisFault) throw new Error('INJECTED_REDIS_DOWN');
        return redisHandle.client.mget(...keys);
      },
      incr: async (key) => {
        if (injectRedisFault) throw new Error('INJECTED_REDIS_WRITE_FAIL');
        return redisHandle.client.incr(key);
      },
    };

    const pgLoader = createPgComplianceSnapshotLoader(dbHandle.db);
    const cache = createVersionedSnapshotCache({
      redis: faultProxyRedis,
      loader: {
        load: async (input) => {
          if (injectPgFault) throw new Error('INJECTED_PG_DOWN');
          return pgLoader.load(input);
        },
      },
      logger,
      maxEntries: 500,
      maxStaleMs: 30_000,
      now: () => clock,
    });
    const guard = createComplianceGuardService({ snapshotCache: cache, logger });

    // 1. 冷启动查真实 PG
    const w1 = '九三六真机测试违禁词甲';
    const w2 = '九三六真机测试违禁词乙';
    const initCheck = await guard.checkFields(ctx, { text: w1, channel: 'GENERAL' });
    expect(initCheck.decision).toBe('PASS');

    // 2. 真实 PG 写入 w1 并 bumpTenantVersion -> 健康热刷新立即拦截
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const dict = await complianceRepository.ensureTenantDictionary(tx, tenantId, 'TENANT_BLACKLIST');
      await complianceRepository.createTenantEntry(tx, tenantId, {
        dictionaryId: dict.id,
        layer: 'TENANT_BLACKLIST',
        word: w1,
        normalizedWord: w1,
        matchMode: 'EXACT',
        severity: 'BLOCK',
        allowTenantWhitelist: false,
        createdBy: ctx.userId,
      });
    });
    await cache.bumpTenantVersion(tenantId);
    const refreshed = await guard.checkFields(ctx, { text: w1, channel: 'GENERAL' });
    expect(refreshed.decision).toBe('BLOCK');

    // 3. Redis 注入故障，10s 宽限期内复用旧快照；PG 写入 w2 但仍在宽限期不命中
    injectRedisFault = true;
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const dict = await complianceRepository.ensureTenantDictionary(tx, tenantId, 'TENANT_BLACKLIST');
      await complianceRepository.createTenantEntry(tx, tenantId, {
        dictionaryId: dict.id,
        layer: 'TENANT_BLACKLIST',
        word: w2,
        normalizedWord: w2,
        matchMode: 'EXACT',
        severity: 'BLOCK',
        allowTenantWhitelist: false,
        createdBy: ctx.userId,
      });
    });
    clock += 10_000;
    const withinGrace = await guard.checkFields(ctx, { text: w2, channel: 'GENERAL' });
    expect(withinGrace.decision).toBe('PASS');

    // 4. 推进至 35s (> 30s 最大陈旧期) -> 强制回源真实 PG，拦截新词 w2
    clock += 25_000;
    const forced = await guard.checkFields(ctx, { text: w2, channel: 'GENERAL' });
    expect(forced.decision).toBe('BLOCK');
    expect(forced.snapshotVersion).toBe('degraded:local');

    // 5. Redis + PG 双故障且超陈旧期 -> fail-closed 503
    clock += 35_000;
    injectPgFault = true;
    await expect(
      guard.checkFields(ctx, { text: '普通文案', channel: 'GENERAL' }),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_UNAVAILABLE', httpStatus: 503 });

    // 6. 恢复 Redis 与 PG 并升版 -> 自动收敛到真实版本 pX:tY
    injectRedisFault = false;
    injectPgFault = false;
    await cache.bumpTenantVersion(tenantId);
    const recovered = await guard.checkFields(ctx, { text: w2, channel: 'GENERAL' });
    expect(recovered.decision).toBe('BLOCK');
    expect(recovered.snapshotVersion).toMatch(/^p\d+:t\d+$/);
  });

  it('model-runtime config-cache 与 core-domains catalog-pricing.cache 真机 Redis 读写与失效回归', async () => {
    const configCache = createModelConfigCache({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialSecret: 'test-secret-32-chars-minimum-00000',
    });
    const snap1 = await configCache.getSnapshot();
    await configCache.invalidateAllInstances();
    const snap2 = await configCache.getSnapshot();
    expect(snap2.version).not.toBe(snap1.version);

    const billingCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    const now = new Date();
    const mockSku: CatalogSkuEntity = {
      id: 'csku_it_936' as CatalogSkuEntity['id'],
      skuCode: 'IT_SKU_936',
      skuType: 'TOPUP_PACK',
      displayName: '936 真机测试 SKU',
      description: null,
      version: 1,
      status: 'ACTIVE',
      listPriceFen: 1000,
      payload: {},
      createdAt: now,
      updatedAt: now,
    };
    await billingCache.setSku('IT_SKU_936', mockSku);
    const hit = await billingCache.getSku('IT_SKU_936');
    expect(hit?.skuCode).toBe('IT_SKU_936');
    await billingCache.invalidateSku('IT_SKU_936');
    expect(await billingCache.getSku('IT_SKU_936')).toBeNull();
    expect(billingCache.getStats!().sensitivity).toBe('BILLING');
  });
});
