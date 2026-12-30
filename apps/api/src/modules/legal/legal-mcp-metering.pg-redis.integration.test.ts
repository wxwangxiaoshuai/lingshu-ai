import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  buildCanonicalConnectorCacheKey,
  createCredentialVaultService,
  createPlatformConnectorInvoker,
  createResilienceExecutor,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
} from '@lingshu/capability-hub';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import {
  capabilityConnectorRepository,
  createDbPool,
  seedSystemInternalConnectors,
  tenants,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  LEGAL_MCP_METER_KEYS,
  PLATFORM_TENANT_ID,
  SYSTEM_CREDIT_ACTOR_ID,
  type ConnectorId,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { seedCatalogAndPricing } from '../catalog-pricing/catalog-pricing.seed.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const runIt = Boolean(TEST_DB_URL && TEST_REDIS_URL);

const LEGACY_LEGAL_KEYS = [
  'legal.contract_review',
  'legal.contract_diff',
  'legal.company_risk_check',
  'legal.marketing_audit',
] as const;

describe.skipIf(!runIt)('Feature 903 AC-07 & T3：MCP 按工具 meterKey 计费、24h 缓存扣分、降级零扣分与存量 Seed 回归', () => {
  const logger = createLogger('legal-mcp-metering-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();
  const createdCacheKeys: string[] = [];
  let prevPkulawStatus: 'ACTIVE' | 'DISABLED' | null = null;
  let prevQccStatus: 'ACTIVE' | 'DISABLED' | null = null;
  let pkulawId: ConnectorId | null = null;
  let qccId: ConnectorId | null = null;

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });

    const pricingCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    await seedCatalogAndPricing(dbHandle.db, logger, pricingCache);
    await seedSystemInternalConnectors(dbHandle.db);

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: '903 MCP按工具计费测试租户',
        industry: '本地餐饮',
        status: 'ACTIVE',
      });
      const pkulaw = await capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, 'pkulaw_mcp');
      const qcc = await capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, 'qcc_mcp');
      if (pkulaw) {
        pkulawId = pkulaw.id as ConnectorId;
        prevPkulawStatus = pkulaw.status as 'ACTIVE' | 'DISABLED';
        if (pkulaw.status !== 'ACTIVE') {
          await capabilityConnectorRepository.update(tx, PLATFORM_TENANT_ID, pkulawId, {
            status: 'ACTIVE',
            actorUserId: SYSTEM_CREDIT_ACTOR_ID,
          });
        }
      }
      if (qcc) {
        qccId = qcc.id as ConnectorId;
        prevQccStatus = qcc.status as 'ACTIVE' | 'DISABLED';
        if (qcc.status !== 'ACTIVE') {
          await capabilityConnectorRepository.update(tx, PLATFORM_TENANT_ID, qccId, {
            status: 'ACTIVE',
            actorUserId: SYSTEM_CREDIT_ACTOR_ID,
          });
        }
      }
    });
  });

  afterAll(async () => {
    // 恢复系统内置连接器原始状态，不污染开发环境
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      if (pkulawId && prevPkulawStatus && prevPkulawStatus !== 'ACTIVE') {
        await capabilityConnectorRepository.update(tx, PLATFORM_TENANT_ID, pkulawId, {
          status: prevPkulawStatus,
          actorUserId: SYSTEM_CREDIT_ACTOR_ID,
        });
      }
      if (qccId && prevQccStatus && prevQccStatus !== 'ACTIVE') {
        await capabilityConnectorRepository.update(tx, PLATFORM_TENANT_ID, qccId, {
          status: prevQccStatus,
          actorUserId: SYSTEM_CREDIT_ACTOR_ID,
        });
      }
    });

    const client = await dbHandle.pool.connect();
    try {
      await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      for (const tbl of [
        'connector_invocation_audits',
        'credit_ledger_allocations',
        'credit_ledger',
        'credit_holds',
        'credit_buckets',
        'credit_accounts',
      ]) {
        await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
      }
      await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    } finally {
      client.release();
    }
    const tenantKeys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
    const allKeys = [...tenantKeys, ...createdCacheKeys];
    if (allKeys.length > 0) await redisHandle.client.del(...allKeys).catch(() => undefined);
    await redisHandle.close();
    await dbHandle.close();
  });

  it('T3 Seed 回归：旧 4 条 legal.* 已 ARCHIVED，6 个 MCP 工具全部绑定 meterKey 且已激活', async () => {
    const legacyRes = await dbHandle.pool.query<{ meter_key: string; status: string }>(
      'SELECT meter_key, status FROM pricing_meters WHERE meter_key = ANY($1::text[])',
      [[...LEGACY_LEGAL_KEYS]],
    );
    for (const row of legacyRes.rows) {
      expect(row.status).toBe('ARCHIVED');
    }

    const expectedKeys = Object.values(LEGAL_MCP_METER_KEYS);
    const activeRes = await dbHandle.pool.query<{ meter_key: string; status: string }>(
      'SELECT meter_key, status FROM pricing_meters WHERE meter_key = ANY($1::text[])',
      [expectedKeys],
    );
    expect(activeRes.rows).toHaveLength(6);
    expect(activeRes.rows.every((r) => r.status === 'ACTIVE')).toBe(true);

    const [pkulaw, qcc] = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      Promise.all([
        capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, 'pkulaw_mcp'),
        capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, 'qcc_mcp'),
      ]),
    );
    const allBoundKeys = [
      ...(pkulaw?.toolsSnapshot ?? []).map((t) => t.meterKey),
      ...(qcc?.toolsSnapshot ?? []).map((t) => t.meterKey),
    ];
    for (const k of expectedKeys) {
      expect(allBoundKeys).toContain(k);
    }
  });

  it('AC-07：Hold->Commit 正常扣分、24h 缓存命中仍扣分(cacheHit=true, cost=0)、NOT_CONFIGURED 0 Hold、上游失败 100% 释冻零泄漏', async () => {
    const redisLock = createRedisLock(redisHandle.client, logger);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    const creditService = createCreditService({
      store: creditStore,
      gate: creditGate,
      lock: redisLock,
      config: {
        redisAvailTtlSeconds: 3600,
        maxActiveHoldsPerTenant: 50,
        maxSingleHoldPoints: 100_000,
        lowBalanceThresholdPoints: 10,
      },
      logger,
    });
    const creditQueryPort = createCreditQueryPort(creditStore);
    const pricingService = createPricingService({
      store: createPgCatalogPricingStore(dbHandle.db),
      cache: createRedisCatalogPricingCache(redisHandle.client, logger),
      logger,
    });
    const meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard: {
        async getTenantAccessState(tId) {
          return { tenantId: tId, isFrozen: false, status: 'ACTIVE' as const };
        },
      },
      logger,
    });

    // 发放 200 初始积分
    const ownerCtx = { tenantId, userId, role: 'tenant_owner' as const, traceId: IdFactory.trace() as TraceId };
    await creditService.grantCredits(ownerCtx, {
      bucketCategory: 'TOPUP',
      priority: 20,
      points: 200,
      unitValueMicros: 1000,
      sourceDomain: 'test_903',
      sourceType: 'test_grant',
      sourceRefId: `grant_903_mcp_${tenantId}`,
      idempotencyKey: `grant_903_mcp_${tenantId}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const keyRing = resolveCredentialKeyRing({
      CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({
        k1: 'test-903-mcp-secret-key-at-least-32-chars',
      }),
      CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION: 'k1',
    });
    const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev: true });
    const credentialVault = createCredentialVaultService({
      db: dbHandle.db,
      redis: redisHandle.client,
      keyRing,
      fetchImpl,
      logger,
    });

    let shouldFailUpstream = false;
    let upstreamCallCount = 0;
    const invoker = createPlatformConnectorInvoker({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialVault,
      resilienceExecutor: createResilienceExecutor(redisHandle.client),
      meteringService,
      fetchImpl,
      logger,
      transportOverride: async (_conn, toolName) => {
        upstreamCallCount += 1;
        if (shouldFailUpstream) {
          const err = new Error('UPSTREAM_TIMEOUT');
          err.name = 'TimeoutError';
          throw err;
        }
        return { text: JSON.stringify({ toolName, hits: [{ title: '民法典第577条' }] }), bytes: 64 };
      },
    });

    const uniqueQuery = `违约金上限_${Date.now()}`;
    createdCacheKeys.push(buildCanonicalConnectorCacheKey('pkulaw_mcp', 'search_laws', { query: uniqueQuery }));

    // 1. 首次调用（未命中缓存）：走上游 + Hold->Commit 扣分
    const first = await invoker.invoke({
      tenantId,
      userId,
      traceId: IdFactory.trace() as TraceId,
      connectorSlug: 'pkulaw_mcp',
      toolName: 'search_laws',
      args: { query: uniqueQuery },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('unexpected degraded');
    expect(first.cacheHit).toBe(false);
    expect(first.chargedPoints).toBeGreaterThan(0);
    expect(first.estimatedCostMicros).toBeGreaterThan(0);
    expect(upstreamCallCount).toBe(1);

    const summaryAfterFirst = await creditQueryPort.getSpendableSummary(ownerCtx);
    expect(summaryAfterFirst.availablePoints).toBe(200 - first.chargedPoints);
    expect(summaryAfterFirst.heldPoints).toBe(0);

    // 2. 24h 缓存命中：不再请求上游，但仍正常扣分且审计记 cacheHit=true, estimatedCostMicros=0
    const second = await invoker.invoke({
      tenantId,
      userId,
      traceId: IdFactory.trace() as TraceId,
      connectorSlug: 'pkulaw_mcp',
      toolName: 'search_laws',
      args: { query: uniqueQuery },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('unexpected degraded');
    expect(second.cacheHit).toBe(true);
    expect(second.chargedPoints).toBe(first.chargedPoints);
    expect(second.estimatedCostMicros).toBe(0);
    expect(upstreamCallCount).toBe(1);

    const auditClient = await dbHandle.pool.connect();
    try {
      await auditClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      const auditsRes = await auditClient.query<{
        cache_hit: boolean;
        estimated_cost_micros: number;
        charged_points: number;
      }>(
        'SELECT cache_hit, estimated_cost_micros, charged_points FROM connector_invocation_audits WHERE tenant_id = $1 AND raw_tool_name = $2 ORDER BY created_at DESC LIMIT 2',
        [tenantId, 'search_laws'],
      );
      expect(auditsRes.rows[0]?.cache_hit).toBe(true);
      expect(Number(auditsRes.rows[0]?.estimated_cost_micros)).toBe(0);
      expect(Number(auditsRes.rows[0]?.charged_points)).toBe(first.chargedPoints);
    } finally {
      auditClient.release();
    }

    // 3. 上游超时失败：100% 释放 Hold，余额与冻结均为零变动
    const balanceBeforeFail = (await creditQueryPort.getSpendableSummary(ownerCtx)).availablePoints;
    shouldFailUpstream = true;
    const failed = await invoker.invoke({
      tenantId,
      userId,
      traceId: IdFactory.trace() as TraceId,
      connectorSlug: 'qcc_mcp',
      toolName: 'get_company_risk',
      args: { companyName: `超时测试公司_${Date.now()}` },
      cacheTtlSeconds: 0,
    });
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error('expected degraded');
    expect(failed.reason).toBe('TIMEOUT');

    const summaryAfterFail = await creditQueryPort.getSpendableSummary(ownerCtx);
    expect(summaryAfterFail.availablePoints).toBe(balanceBeforeFail);
    expect(summaryAfterFail.heldPoints).toBe(0);

    // 4. NOT_CONFIGURED（无凭证）：零 Hold、零扣分
    const unconfiguredInvoker = createPlatformConnectorInvoker({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialVault: {
        ...credentialVault,
        resolveRuntimeAuth: async () => null,
      },
      resilienceExecutor: createResilienceExecutor(redisHandle.client),
      meteringService,
      fetchImpl,
      logger,
    });
    const unconf = await unconfiguredInvoker.invoke({
      tenantId,
      userId,
      traceId: IdFactory.trace() as TraceId,
      connectorSlug: 'qcc_mcp',
      toolName: 'search_company',
      args: { keyword: `无凭证测试_${Date.now()}` },
      cacheTtlSeconds: 0,
    });
    expect(unconf.ok).toBe(false);
    if (unconf.ok) throw new Error('expected NOT_CONFIGURED');
    expect(unconf.reason).toBe('NOT_CONFIGURED');
    const summaryAfterUnconf = await creditQueryPort.getSpendableSummary(ownerCtx);
    expect(summaryAfterUnconf.availablePoints).toBe(balanceBeforeFail);
    expect(summaryAfterUnconf.heldPoints).toBe(0);
  });
});
