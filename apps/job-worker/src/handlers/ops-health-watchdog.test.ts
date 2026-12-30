import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  RedisKeys,
  type OpsAlertClient,
  type OpsAlertPayload,
  type QueueOverviewDto,
} from '@lingshu/shared';
import { createDbPool, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { loadJobWorkerEnv } from '../config/env.js';
import { createOpsHealthWatchdogHandler } from './ops-health-watchdog.handler.js';

type RedisClient = RedisHandle['client'];

describe('job-worker 生产配置强校验 (AC-01)', () => {
  it('生产环境拦截短于 32 位 MODEL_CREDENTIAL_SECRET 与非法告警 Webhook URL', () => {
    expect(() =>
      loadJobWorkerEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@postgres:5432/lingshu_ai',
        REDIS_URL: 'redis://redis:6379/0',
        MODEL_CREDENTIAL_SECRET: 'too-short-secret-16',
      }),
    ).toThrow(/MODEL_CREDENTIAL_SECRET/);

    expect(() =>
      loadJobWorkerEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@postgres:5432/lingshu_ai',
        REDIS_URL: 'redis://redis:6379/0',
        MODEL_CREDENTIAL_SECRET: 'prod-model-credential-secret-at-least-32-chars!',
        OPS_ALERT_WECOM_WEBHOOK_URL: 'http://evil.example.com/hook',
      }),
    ).toThrow(/OPS_ALERT_WECOM_WEBHOOK_URL/);

    expect(() =>
      loadJobWorkerEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@postgres:5432/lingshu_ai',
        REDIS_URL: 'redis://redis:6379/0',
        MODEL_CREDENTIAL_SECRET: 'prod-model-credential-secret-at-least-32-chars!',
        OPS_ALERT_WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=validkey1234',
        API_INTERNAL_HEALTH_URL: 'http://api:3000/readyz',
        AGENT_WORKER_INTERNAL_HEALTH_URL: 'http://agent-worker:4102/readyz',
      }),
    ).not.toThrow();
  });
});

const dbUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!dbUrl || !redisUrl)('ops-health-watchdog 真机 PG + Redis 集成测试 (AC-05)', () => {
  let dbPool: DbPoolHandle;
  let redisHandle: RedisHandle;
  let redis: RedisClient;
  let prevSnapshot: Record<string, string> = {};

  beforeAll(async () => {
    const logger = createLogger('watchdog-test', 'error');
    dbPool = createDbPool({ connectionString: dbUrl!, logger });
    redisHandle = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    redis = redisHandle.client;
    prevSnapshot = await redis.hgetall(RedisKeys.opsDlqSnapshot());
  });

  afterAll(async () => {
    // 还原或清理快照键，确保零残留
    await redis.del(RedisKeys.opsDlqSnapshot());
    if (Object.keys(prevSnapshot).length > 0) {
      await redis.hset(RedisKeys.opsDlqSnapshot(), prevSnapshot);
    }
    await redisHandle.close();
    await dbPool.close();
  });

  it('基于 Redis 快照识别 DLQ 增量积压与 /readyz 探活异常并触发告警', async () => {
    const alerts: OpsAlertPayload[] = [];
    const opsAlertClient: OpsAlertClient = {
      async notify(payload) {
        alerts.push(payload);
        return { delivered: true, reason: 'sent' };
      },
    };

    const queueName = `async_workload` as QueueOverviewDto['queueName'];
    let failedCount = 2;

    const handler = createOpsHealthWatchdogHandler({
      db: dbPool.db,
      pingDb: () => dbPool.ping(),
      redis,
      pingRedis: () => redisHandle.ping(),
      jobControl: {
        async listQueueOverviews() {
          return [
            {
              queueName,
              dlqQueueName: 'async_workload_dlq',
              description: 'test',
              paused: false,
              workerCount: 1,
              counts: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: failedCount, dlq: 0 },
            },
          ];
        },
      },
      opsAlertClient,
      logger: createLogger(`watchdog-${randomUUID().slice(0, 6)}`, 'error'),
      apiHealthUrl: 'http://api.local/readyz',
      agentWorkerHealthUrl: 'http://aw.local/readyz',
      fetchFn: vi.fn(async (url: string | URL | Request) => {
        const s = String(url);
        if (s.includes('api.local')) return new Response('ok', { status: 200 });
        return new Response('down', { status: 503 });
      }) as unknown as typeof fetch,
    });

    // 首次建立基线（failed=2），仅 agent-worker /readyz 失败触发 CRITICAL
    await redis.del(RedisKeys.opsDlqSnapshot());
    const r1 = await handler.runOnce();
    expect(r1.pgOk).toBe(true);
    expect(r1.redisOk).toBe(true);
    expect(r1.apiReady).toBe(true);
    expect(r1.agentWorkerReady).toBe(false);
    expect(r1.dlqDeltas[queueName]).toBe(0);
    expect(alerts.some((a) => a.fingerprint === 'watchdog:agent_worker_readyz_failed')).toBe(true);

    // 第二次 failed 暴涨至 9（增量 +7 >= 5），触发 DLQ WARN 告警
    alerts.length = 0;
    failedCount = 9;
    const r2 = await handler.runOnce();
    expect(r2.dlqDeltas[queueName]).toBe(7);
    expect(alerts.some((a) => a.severity === 'WARN' && a.fingerprint.startsWith('watchdog:dlq_spike:'))).toBe(
      true,
    );
  });
});
