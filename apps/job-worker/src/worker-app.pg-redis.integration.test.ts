import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCreditQueryPort, createPgCreditStore } from '@lingshu/core-domains/credit';
import { createMockWechatGatewayState } from '@lingshu/core-domains/infra/payment';
import { createPgOrderStore } from '@lingshu/core-domains/order';
import { authRepository, createDbPool, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, type JobHandler } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  JOB_QUEUES,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_NAMES,
  SUBSCRIPTION_BIZ_DOMAIN,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { loadJobWorkerEnv } from './config/env.js';
import { startHealthServer, type HealthServerHandle } from './health-server.js';
import { buildJobWorkerApp, type JobWorkerApp } from './worker-app.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from './batch-walk-serial-lock.js';
import { createCreditService } from '@lingshu/core-domains/credit';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import { createRedisLock } from '@lingshu/redis';
import { deleteCapabilityTestFixtures } from '@lingshu/db';

const live = requireTestEnv({ database: true, redis: true });
const DB_URL = requiredDatabaseUrl(live);
const RAW_REDIS_URL = live.redisUrl!;
// 使用独立 Redis DB /5，避免并行测试中其他套件 FLUSHDB 干扰
const REDIS_URL = (() => {
  const u = new URL(RAW_REDIS_URL!);
  u.pathname = '/5';
  return u.toString();
})();

const logger = createLogger('job-worker-test', 'error');

async function waitForJobCompleted(
  app: JobWorkerApp,
  jobId: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await app.queueRegistry.getJobDetail(JOB_QUEUES.SYSTEM_MAINTENANCE, jobId);
    if (detail?.state === 'completed') return;
    if (detail?.state === 'failed') {
      throw new Error(`任务执行失败: ${detail.jobName} -> ${detail.failedReason}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`等待任务完成超时: ${jobId}`);
}

describe('apps/job-worker 真 PG+Redis 端到端集成测试', () => {
  const testPrefix = `ls:bullmq:test_worker_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mockWechatState = createMockWechatGatewayState();
  let app: JobWorkerApp;
  let health: HealthServerHandle;
  let testDb: DbPoolHandle;
  let serial: BatchWalkSerialLock;
  let smokeTenantId: TenantId | undefined;
  let p0TenantId: TenantId | undefined;
  let releaseSlowJob: (() => void) | null = null;
  let slowJobStartedResolve: (() => void) | null = null;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env = loadJobWorkerEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      DATABASE_URL: DB_URL,
      REDIS_URL,
      JOB_WORKER_HEALTH_HOST: '127.0.0.1',
      JOB_WORKER_HEALTH_PORT: '0',
      JOB_SCHEDULERS_ENABLED: 'false',
      JOB_MAINTENANCE_CONCURRENCY: '2',
    });

    const extraMaintenanceHandlers = new Map<string, JobHandler>([
      [
        'test.slow-probe',
        async () => {
          slowJobStartedResolve?.();
          await new Promise<void>((resolve) => {
            releaseSlowJob = resolve;
          });
          return { slowDone: true };
        },
      ],
    ]);

    serial = await acquireBatchWalkSerialLock(RAW_REDIS_URL);
    testDb = createDbPool({ connectionString: DB_URL, applicationName: 'job-worker-test', logger });
    await assertTestPing(await testDb.ping(), 'PostgreSQL');

    app = await buildJobWorkerApp({
      env,
      logger,
      bullmqPrefix: testPrefix,
      extraMaintenanceHandlers,
      mockWechatGatewayState: mockWechatState,
    });
    await app.start();
    health = await startHealthServer({
      host: '127.0.0.1',
      port: 0,
      isReady: () => app.isReady(),
      logger,
    });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    releaseSlowJob?.();
    const leftoverTenants = [smokeTenantId, p0TenantId].filter((id): id is TenantId => Boolean(id));
    if (leftoverTenants.length) {
      const tables = [
        'credit_ledger_allocations', 'credit_ledger', 'credit_holds', 'credit_buckets', 'credit_accounts',
        'payment_transactions', 'orders', 'audit_logs', 'stores', 'users',
      ];
      await deleteCapabilityTestFixtures(
        testDb.db,
        leftoverTenants.flatMap((tenantId) => [
          ...tables.map((table) => ({ table, column: 'tenant_id', value: tenantId })),
          { table: 'tenants', column: 'id', value: tenantId },
        ]),
      );
      const cleaner = createRedisClient({ url: RAW_REDIS_URL, purpose: 'general', logger });
      try {
        await cleaner.client.del(...leftoverTenants.map((tenantId) => `ls:${tenantId}:credit:avail`));
      } finally {
        await cleaner.close();
      }
    }
    await serial?.release();
    await health.close();
    await app.close();
    await testDb.close();

    const cleaner = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    try {
      const keys = await cleaner.client.keys(`${testPrefix}:*`);
      if (keys.length > 0) {
        await cleaner.client.del(...keys);
      }
    } finally {
      await cleaner.close();
    }
  });

  it('环境变量缺失 DATABASE_URL 或 prod 凭证时应 Fail-Fast 报错', () => {
    expect(() => loadJobWorkerEnv({ REDIS_URL })).toThrow();
    expect(() => loadJobWorkerEnv({ DATABASE_URL: DB_URL })).toThrow();
    expect(() =>
      loadJobWorkerEnv({
        DATABASE_URL: DB_URL,
        REDIS_URL,
        TENCENT_COS_MODE: 'prod',
      }),
    ).toThrow();
    // P2-1：WECHAT_PAY_MODE=prod 时校验 32 字节 API_V3_KEY 与 HTTPS 回调 URL
    expect(() =>
      loadJobWorkerEnv({
        DATABASE_URL: DB_URL,
        REDIS_URL,
        WECHAT_PAY_MODE: 'prod',
        WECHAT_PAY_MCH_ID: 'mch_1',
        WECHAT_PAY_APP_ID: 'wx_1',
        WECHAT_PAY_SERIAL_NO: 'ser_1',
        WECHAT_PAY_PRIVATE_KEY: 'pk_1',
        WECHAT_PAY_API_V3_KEY: 'too_short_key',
        WECHAT_PAY_PLATFORM_PUBLIC_KEY: 'pub_1',
        WECHAT_PAY_NOTIFY_URL: 'http://insecure.example.com/notify',
        WECHAT_PAY_REFUND_NOTIFY_URL: 'https://secure.example.com/refund',
      }),
    ).toThrow();
  });

  it('启动后应自动注册全部 9 个东八区 Cron 定时计划', async () => {
    const schedulerApp = await buildJobWorkerApp({
      env: loadJobWorkerEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DATABASE_URL: DB_URL,
        REDIS_URL,
        JOB_WORKER_HEALTH_HOST: '127.0.0.1',
        JOB_WORKER_HEALTH_PORT: '0',
        JOB_SCHEDULERS_ENABLED: 'true',
        JOB_MAINTENANCE_CONCURRENCY: '1',
      }),
      logger,
      bullmqPrefix: `${testPrefix}:sched`,
      mockWechatGatewayState: mockWechatState,
    });
    try {
      await schedulerApp.start();
      const schedulers = await schedulerApp.queueRegistry.listSchedulers();
      expect(schedulers.length).toBeGreaterThanOrEqual(MAINTENANCE_JOB_DEFINITIONS.length);
      for (const def of MAINTENANCE_JOB_DEFINITIONS) {
        const match = schedulers.find((s) => s.schedulerId === def.schedulerId);
        expect(match).toBeDefined();
        expect(match?.jobName).toBe(def.jobName);
        expect(match?.pattern).toBe(def.defaultCron);
        expect(match?.tz).toBe('Asia/Shanghai');
      }
    } finally {
      await schedulerApp.close();
    }
  });

  it('Worker 消费中并发请求 /healthz 与 /readyz 均应快速返回 200 且不阻塞超时', async () => {
    const slowStarted = new Promise<void>((resolve) => {
      slowJobStartedResolve = resolve;
    });

    const slowJob = await app.queueRegistry.enqueue(
      JOB_QUEUES.SYSTEM_MAINTENANCE,
      'test.slow-probe',
      {
        traceId: IdFactory.trace(),
        tenantId: 'SYSTEM',
        idempotencyKey: `slow_${IdFactory.trace()}`,
        deliveryId: `dlv_slow_${IdFactory.trace()}`,
        triggerSource: 'manual',
        payload: {},
      },
    );
    await slowStarted;

    try {
      const baseUrl = `http://127.0.0.1:${health.port}`;
      const startMs = Date.now();
      const [healthRes, readyRes] = await Promise.all([
        fetch(`${baseUrl}/healthz`),
        fetch(`${baseUrl}/readyz`),
      ]);
      const elapsedMs = Date.now() - startMs;

      expect(healthRes.status).toBe(200);
      expect(readyRes.status).toBe(200);
      expect(elapsedMs).toBeLessThan(1_500);
      const readyBody = (await readyRes.json()) as {
        status: string;
        checks: Record<string, boolean>;
      };
      expect(readyBody.status).toBe('ready');
      expect(readyBody.checks).toEqual({
        pg: true,
        redisGeneral: true,
        queueRedis: true,
        workers: true,
      });
    } finally {
      // 放行在途任务并确认完成
      releaseSlowJob?.();
    }
    await waitForJobCompleted(app, slowJob.jobId);
  });

  it('全部守护任务（含 Wave 1 与 963 冷归档）均可通过 BullMQ 在真实 PG+Redis 下成功执行', async () => {
    const jobNames = Object.values(MAINTENANCE_JOB_NAMES);
    expect(jobNames.length).toBeGreaterThanOrEqual(9);
    expect(jobNames).toContain(MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE);

    smokeTenantId = IdFactory.tenant();
    const smokeRedis = createRedisClient({ url: RAW_REDIS_URL, purpose: 'general', logger });
    const smokeCredit = createCreditService({
      store: createPgCreditStore(testDb.db),
      gate: createRedisCreditGateAdapter(smokeRedis.client),
      lock: createRedisLock(smokeRedis.client, logger),
      logger,
      config: { redisAvailTtlSeconds: 3600, maxActiveHoldsPerTenant: 20, maxSingleHoldPoints: 100_000, lowBalanceThresholdPoints: 10 },
    });
    await smokeCredit.grantCredits(
      { traceId: IdFactory.trace(), tenantId: smokeTenantId, userId: IdFactory.user(), role: 'tenant_owner' },
      {
        points: 10,
        bucketCategory: 'TOPUP',
        priority: 3,
        unitValueMicros: 1000,
        sourceDomain: 'order',
        sourceType: 'TOPUP',
        sourceRefId: 'worker_smoke',
        idempotencyKey: `worker_smoke_${smokeTenantId}`,
      },
    );
    await smokeRedis.close();

    for (const jobName of jobNames) {
      if (jobName === MAINTENANCE_JOB_NAMES.SUBSCRIPTION_CREDIT_CARRYOVER) continue;
      const payload =
        jobName === MAINTENANCE_JOB_NAMES.CREDIT_RECONCILIATION
          ? { batchSize: 10, tenantId: smokeTenantId }
          : { batchSize: 10 };
      const triggered = await app.queueRegistry.triggerMaintenanceJob(jobName, {
        traceId: IdFactory.trace(),
        triggeredBy: 'usr_admin_e2e',
        payload,
      });
      await waitForJobCompleted(app, triggered.jobId);
      const detail = await app.queueRegistry.getJobDetail(
        JOB_QUEUES.SYSTEM_MAINTENANCE,
        triggered.jobId,
      );
      expect(detail?.state).toBe('completed');
      expect(detail?.returnvalue).toBeTruthy();
    }
  }, 20_000);

  it('P0-1 回归：过期未付但微信侧已付的加油包订单经 order.timeout-sweep 自动补单履约成功', async () => {
    const mobile = `137${String(Date.now()).slice(-8)}`;
    const reg = await authRepository.registerMerchantAtomic(testDb.db, {
      mobile,
      passwordHash: 'test_hash_only',
      companyName: `981补单履约测试_${IdFactory.trace().slice(-6)}`,
      displayName: '测试老板',
      industry: 'retail',
    });
    const tenantId = reg.tenant.id as TenantId;
    p0TenantId = tenantId;
    const orderStore = createPgOrderStore(testDb.db);
    const creditQueryPort = createCreditQueryPort(createPgCreditStore(testDb.db));

    const orderId = IdFactory.order();
    const outTradeNo = `wx_comp_${Date.now()}`;
    const expiredAt = new Date(Date.now() - 120_000);

    await orderStore.runInTenantTx(tenantId, async (tx) => {
      await orderStore.insertOrder(tx, {
        id: orderId,
        tenantId,
        idempotencyKey: `comp_idem_${orderId}`,
        bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
        bizType: 'CREDIT_PACK_PURCHASE',
        bizRefId: null,
        exclusiveGroup: null,
        subject: '981 补单回归测试加油包',
        currency: 'CNY',
        originalAmountMicros: 99_000_000,
        discountAmountMicros: 0,
        payableAmountMicros: 99_000_000,
        itemsSnapshot: [],
        bizPayload: {},
        bizSnapshot: {
          schemaVersion: 1,
          lineItems: [
            {
              skuCode: 'CREDIT_PACK_500',
              skuVersion: 1,
              skuType: 'CREDIT_PACK',
              quantity: 1,
              monthlyGrantPoints: 500,
              validDays: 365,
              effectiveUnitValueMicros: 198_000,
            },
          ],
          creditPackDiscountBps: 10_000,
        },
        expiresAt: expiredAt,
        createdBy: reg.user.id as UserId,
      });

      await orderStore.insertTransaction(tx, {
        id: IdFactory.paymentTx(),
        tenantId,
        orderId,
        idempotencyKey: `comp_tx_${orderId}`,
        channelCode: 'WECHAT_NATIVE',
        outTradeNo,
        amountMicros: 99_000_000,
      });
    });

    // 模拟用户已在微信侧付款但回调丢失
    mockWechatState.transactions.set(outTradeNo, {
      outTradeNo,
      channelCode: 'WECHAT_NATIVE',
      amountMicros: 99_000_000,
      tradeState: 'PAID',
      providerTransactionId: `wx_tx_${outTradeNo}`,
      paidAt: new Date(Date.now() - 180_000),
    });

    const triggered = await app.queueRegistry.triggerMaintenanceJob(
      MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
      {
        traceId: IdFactory.trace(),
        triggeredBy: 'usr_admin_p0_verify',
        payload: { batchSize: 50 },
      },
    );
    await waitForJobCompleted(app, triggered.jobId);

    const detail = await app.queueRegistry.getJobDetail(
      JOB_QUEUES.SYSTEM_MAINTENANCE,
      triggered.jobId,
    );
    expect(detail?.returnvalue).toMatchObject({ compensatedPaid: 1, failed: 0 });

    const settledOrder = await orderStore.runInTenantTx(tenantId, (tx) =>
      orderStore.findOrderById(tx, tenantId, orderId),
    );
    expect(settledOrder?.paymentStatus).toBe('PAID');
    expect(settledOrder?.fulfillmentStatus).toBe('SUCCEEDED');

    const creditSummary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
    expect(creditSummary.availablePoints).toBe(500);
  });
});
