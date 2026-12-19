import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { authRepository, createDbPool, type DbPoolHandle } from '@lingshu/db';
import {
  createBullMqQueueRegistry,
  createBullMqWorkerHost,
  createRedisClient,
  type BullMqQueueRegistry,
  type BullMqWorkerHost,
  type JobHandler,
  type RedisHandle,
} from '@lingshu/redis';
import {
  AppError,
  createLogger,
  IdFactory,
  JOB_DLQ_QUEUES,
  JOB_QUEUES,
  MAINTENANCE_JOB_NAMES,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const live = requireTestEnv({ database: true, redis: true });
const DB_URL = requiredDatabaseUrl(live);
const RAW_REDIS_URL = live.redisUrl!;
// 使用独立 Redis DB /6，避免并行测试中 credit 套件 FLUSHDB 干扰
const REDIS_URL = (() => {
  const u = new URL(RAW_REDIS_URL!);
  u.pathname = '/6';
  return u.toString();
})();

const logger = createLogger('test-admin-jobs', 'silent');

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`waitFor 超时（${timeoutMs}ms）`);
}

describe('981 管理端 /api/v1/admin/jobs/* 控制面 API 真 PG+Redis 集成测试', () => {
  const testPrefix = `ls:bullmq:test_admin_jobs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let queueRegistry: BullMqQueueRegistry;
  let workerHost: BullMqWorkerHost;
  let app: FastifyInstance;
  let adminCookie: string;
  let merchantCookie: string;
  let replayedDlqCount = 0;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      API_HOST: '127.0.0.1',
      API_PORT: '3000',
      COOKIE_SECRET: 'test-cookie-secret-981-admin-jobs',
      SMS_PROVIDER: 'dev',
      SMS_DEV_FIXED_CODE: '123456',
      WECHAT_PAY_MODE: 'mock',
      TENCENT_COS_MODE: 'mock',
      DATABASE_URL: DB_URL,
      REDIS_URL,
    });

    dbHandle = createDbPool({ connectionString: DB_URL, applicationName: 'test-admin-jobs', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    queueRegistry = createBullMqQueueRegistry({
      redisUrl: REDIS_URL,
      logger,
      prefix: testPrefix,
      defaultAttempts: 1,
      defaultBackoffDelayMs: 30,
    });

    const maintenanceHandlers = new Map<string, JobHandler>([
      [
        MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
        async (ctx) => ({ swept: true, traceId: ctx.envelope.traceId }),
      ],
      [
        'test.always-dlq',
        async (ctx) => {
          if (ctx.envelope.triggerSource === 'dlq_replay') {
            replayedDlqCount += 1;
            return { recovered: true };
          }
          throw AppError.of({
            code: 'VALIDATION_FAILED',
            httpStatus: 422,
            message: '模拟不可恢复错误进 DLQ',
            retryable: false,
          });
        },
      ],
    ]);

    await queueRegistry.upsertScheduler(JOB_QUEUES.SYSTEM_MAINTENANCE, {
      schedulerId: 'sched_order_timeout_sweep',
      jobName: MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
      pattern: '*/1 * * * *',
      tz: 'Asia/Shanghai',
      payload: {},
    });

    workerHost = createBullMqWorkerHost({
      redisUrl: REDIS_URL,
      queueRegistry,
      logger,
      workers: [
        { queueName: JOB_QUEUES.SYSTEM_MAINTENANCE, concurrency: 2, handlers: maintenanceHandlers },
        { queueName: JOB_QUEUES.ASYNC_WORKLOAD, concurrency: 2, handlers: new Map() },
      ],
    });
    await workerHost.start();

    app = await buildApp({
      env,
      db: dbHandle,
      redis: redisHandle,
      jobControl: queueRegistry,
    });
    await app.ready();

    // 准备平台管理员与普通商家账号登录态
    const adminMobile = `188${String(Date.now()).slice(-8)}`;
    await authRepository.upsertPlatformAdmin(dbHandle.db, {
      mobile: adminMobile,
      displayName: '981运维管理员',
      passwordHash: await hashPassword('Admin@981123'),
    });
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: adminMobile, password: 'Admin@981123' },
    });
    expect(adminLogin.statusCode).toBe(200);
    adminCookie = extractCookie(adminLogin.headers['set-cookie']);

    const merchantMobile = `138${String(Date.now() + 7).slice(-8)}`;
    await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: merchantMobile,
      passwordHash: await hashPassword('Merchant@981'),
      companyName: `981隔离测试企业_${IdFactory.trace().slice(-6)}`,
      displayName: '普通商家',
      industry: 'retail',
    });
    const merchantLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: merchantMobile, password: 'Merchant@981' },
    });
    expect(merchantLogin.statusCode).toBe(200);
    merchantCookie = extractCookie(merchantLogin.headers['set-cookie']);
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await app.close();
    await workerHost.close();
    await queueRegistry.close();

    const keys = await redisHandle.client.keys(`${testPrefix}:*`);
    if (keys.length > 0) {
      await redisHandle.client.del(...keys);
    }
    await redisHandle.close();
    await dbHandle.close();
  });

  it('商家 Token 访问控制面 API 强制拦截（401/403），非法路径名白名单返回 404', async () => {
    const merchantGet = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/jobs/queues',
      headers: { cookie: merchantCookie },
    });
    expect([401, 403]).toContain(merchantGet.statusCode);

    const badQueue = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/queues/evil_unregistered_queue/pause',
      headers: { cookie: adminCookie },
    });
    expect(badQueue.statusCode).toBe(404);
    expect(badQueue.json().error.code).toBe('JOB_QUEUE_NOT_FOUND');

    const badSched = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/schedulers/not.a.job/trigger',
      headers: { cookie: adminCookie },
      payload: {},
    });
    expect(badSched.statusCode).toBe(404);
    expect(badSched.json().error.code).toBe('JOB_SCHEDULER_NOT_FOUND');

    // P1-1：非法的 tenantId（缺少 tn_ 前缀）必须直接返回 422，严禁静默降级为全租户扫描
    const badTenant = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/schedulers/credit.reconciliation/trigger',
      headers: { cookie: adminCookie },
      payload: { tenantId: 'invalid_tenant_no_prefix' },
    });
    expect(badTenant.statusCode).toBe(422);
    expect(badTenant.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('队列总览、暂停/恢复、定时计划列表、手动触发与任务详情闭环', async () => {
    const queuesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/jobs/queues',
      headers: { cookie: adminCookie },
    });
    expect(queuesRes.statusCode).toBe(200);
    expect(queuesRes.json().data).toHaveLength(2);

    const pauseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/queues/async_workload/pause',
      headers: { cookie: adminCookie },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().data.paused).toBe(true);

    const resumeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/queues/async_workload/resume',
      headers: { cookie: adminCookie },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().data.paused).toBe(false);

    const schedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/jobs/schedulers',
      headers: { cookie: adminCookie },
    });
    expect(schedRes.statusCode).toBe(200);
    expect(
      schedRes.json().data.some((s: { schedulerId: string }) => s.schedulerId === 'sched_order_timeout_sweep'),
    ).toBe(true);

    // 手动异步触发 order.timeout-sweep 并验证 Worker 消费完成
    const triggerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/jobs/schedulers/order.timeout-sweep/trigger',
      headers: { cookie: adminCookie },
      payload: { batchSize: 10 },
    });
    expect(triggerRes.statusCode).toBe(200);
    const { jobId } = triggerRes.json().data as { jobId: string };

    await waitFor(async () => {
      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/jobs/queues/system_maintenance/jobs/${jobId}`,
        headers: { cookie: adminCookie },
      });
      return detailRes.statusCode === 200 && detailRes.json().data.state === 'completed';
    });

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/jobs/queues/system_maintenance/jobs?state=completed&page=1&pageSize=20',
      headers: { cookie: adminCookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data.items.some((j: { jobId: string }) => j.jobId === jobId)).toBe(true);
  });

  it('DLQ 分页查询、单条重放、批量重放、失败任务重试与人工删除全闭环', async () => {
    // 投递 3 条不可恢复失败任务进入 DLQ
    const failedJobIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const enq = await queueRegistry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.always-dlq', {
        traceId: IdFactory.trace(),
        tenantId: 'SYSTEM',
        idempotencyKey: `dlq_case_${i}_${IdFactory.trace()}`,
        deliveryId: `dlv_dlq_${i}_${IdFactory.trace()}`,
        triggerSource: 'manual',
        payload: { idx: i },
      });
      failedJobIds.push(enq.jobId);
    }

    await waitFor(async () => {
      const dlqRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/jobs/dlq?sourceQueue=system_maintenance&page=1&pageSize=20',
        headers: { cookie: adminCookie },
      });
      return dlqRes.statusCode === 200 && dlqRes.json().data.items.length >= 3;
    });

    const dlqList = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/jobs/dlq?sourceQueue=system_maintenance&page=1&pageSize=20',
      headers: { cookie: adminCookie },
    });
    const dlqItems = dlqList.json().data.items as Array<{ dlqJobId: string }>;
    expect(dlqItems.length).toBeGreaterThanOrEqual(3);

    // 1. 单条重放
    const singleReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/dlq/${JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ}/${dlqItems[0]!.dlqJobId}/replay`,
      headers: { cookie: adminCookie },
    });
    expect(singleReplay.statusCode).toBe(200);

    // 2. 批量重放（含 1 条有效 + 1 条不存在验证部分成功统计）
    const batchReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/dlq/${JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ}/replay-batch`,
      headers: { cookie: adminCookie },
      payload: { jobIds: [dlqItems[1]!.dlqJobId, 'non_existent_dlq_id'] },
    });
    expect(batchReplay.statusCode).toBe(200);
    expect(batchReplay.json().data).toMatchObject({ total: 2, succeeded: 1, failed: 1 });

    // 3. 人工删除第 3 条死信
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/jobs/dlq/${JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ}/${dlqItems[2]!.dlqJobId}`,
      headers: { cookie: adminCookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().data.deleted).toBe(true);

    await waitFor(() => replayedDlqCount >= 2);
    expect(replayedDlqCount).toBeGreaterThanOrEqual(2);

    // 4. 失败态任务重试端点（对第一条 failed 业务任务执行 retry）
    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/queues/system_maintenance/jobs/${failedJobIds[0]!}/retry`,
      headers: { cookie: adminCookie },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json().data.retried).toBe(true);
  });
});
