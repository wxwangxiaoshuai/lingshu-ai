import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  desktopRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  acquireSlot,
  createRedisClient,
  createRedisRateLimiter,
  type RedisHandle,
} from '@lingshu/redis';
import { createPgDesktopHandsGatewayStore } from '@lingshu/core-domains/agent-ops';
import { buildApp } from '../app.js';
import { loadEnv, type ApiEnv } from '../config/env.js';

const dbUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) return '';
  return first.split(';')[0] ?? '';
}

function randomMobile(): string {
  const tail = String(Math.floor(10_000_000 + Math.random() * 89_999_999));
  return `137${tail}`;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

describe.skipIf(!dbUrl || !redisUrl)(
  '902 AC-04：高并发防穿仓、幂等、并发槽与桌面多槽位抢占压测套件（真机 PG 16 + Redis 7）',
  () => {
    const logger = createLogger('load-test-902', 'error');
    const suffix = randomUUID().slice(0, 8);
    let app: FastifyInstance;
    let dbPool: DbPoolHandle;
    let redisHandle: RedisHandle;

    let tenantId: TenantId;
    let storeId: StoreId;
    let userId: UserId;
    let ownerCookie = '';
    let ctx: TenantContext;

    const createdTenants: TenantId[] = [];
    const createdUserIds: UserId[] = [];
    const extraRedisKeys: string[] = [];

    beforeAll(async () => {
      dbPool = createDbPool({ connectionString: dbUrl!, logger });
      redisHandle = createRedisClient({ url: redisUrl!, purpose: 'general', logger });

      const env: ApiEnv = loadEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        API_HOST: '127.0.0.1',
        API_PORT: '3000',
        GEO_PUBLIC_PORT: '0',
        DATABASE_URL: dbUrl!,
        REDIS_URL: redisUrl!,
        COOKIE_SECRET: 'loadtest-cookie-secret-must-be-32-chars!',
        KYB_ID_HASH_SALT: 'loadtest-kyb-salt-16-chars',
        MODEL_CREDENTIAL_SECRET: 'loadtest-model-credential-secret-32-chars!',
        AGENT_INTERNAL_TOKEN: 'loadtest-agent-internal-token-32-chars!',
        SMS_PROVIDER: 'dev',
        SMS_DEV_FIXED_CODE: '123456',
        WECHAT_PAY_MODE: 'mock',
        RATE_LIMIT_ENABLED: 'false',
      });

      app = await buildApp({ env });
      await app.ready();

      const mobile = randomMobile();
      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile, scene: 'register' },
      });
      const reg = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile,
          code: '123456',
          password: 'Password123',
          companyName: `并发压测租户_${suffix}`,
          displayName: '压测老板',
          industry: 'local_food',
        },
      });
      expect(reg.statusCode).toBe(201);
      ownerCookie = extractCookieHeader(reg.headers['set-cookie']);
      tenantId = reg.json().data.tenant.id as TenantId;
      storeId = reg.json().data.stores[0].id as StoreId;
      userId = reg.json().data.user.id as UserId;
      createdTenants.push(tenantId);
      createdUserIds.push(userId);

      ctx = {
        traceId: `tr_load_${suffix}` as TraceId,
        tenantId,
        storeId,
        userId,
        role: 'tenant_owner',
      };
    }, 30_000);

    afterAll(async () => {
      try {
        await app?.close();
      } catch {
        // ignore
      }

      if (dbPool && createdTenants.length > 0) {
        const client = await dbPool.pool.connect();
        try {
          const tenantTables = [
            'desktop_executions',
            'desktop_slots',
            'desktop_devices',
            'credit_holds',
            'credit_ledger_allocations',
            'credit_ledger',
            'credit_buckets',
            'credit_accounts',
            'orders',
            'refund_orders',
            'subscriptions',
            'tenant_stores',
            'user_store_bindings',
            'users',
            'audit_logs',
            'tenants',
          ];
          for (const tbl of tenantTables) {
            const col = tbl === 'tenants' ? 'id' : 'tenant_id';
            await client
              .query(`DELETE FROM ${tbl} WHERE ${col} = ANY($1::text[])`, [createdTenants])
              .catch(() => {});
          }
        } finally {
          client.release();
        }
      }

      if (redisHandle) {
        if (extraRedisKeys.length > 0) {
          await redisHandle.client.del(...extraRedisKeys);
        }
        const patterns = [
          ...createdTenants.map((tid) => `ls:${tid}:*`),
          ...createdUserIds.map((uid) => `ls:sys:user_sessions:*:${uid}`),
        ];
        for (const p of patterns) {
          const keys = await redisHandle.client.keys(p);
          if (keys.length > 0) {
            await redisHandle.client.del(...keys);
          }
        }
        await redisHandle.close();
      }

      await dbPool?.close();
    }, 30_000);

    it('1. 积分双账本防穿仓：单租户 50 并发 Hold/Commit/Release + -50 应急透支底线绝对不穿仓', async () => {
      const creditService = app.creditCenter.creditService;

      // 先清零默认体验赠送（若有）并获取初始净余额，再精确入账 100 积分
      const grantRes = await creditService.grantCredits(ctx, {
        points: 100,
        bucketCategory: 'TOPUP',
        priority: 30,
        unitValueMicros: 10_000,
        sourceDomain: 'order',
        sourceType: 'LOAD_TEST_INIT',
        sourceRefId: `init_${suffix}`,
        idempotencyKey: `load_init_${suffix}`,
      });
      await grantRes.afterCommit();

      // 读当前净可用余额（含可能存在的注册赠送）
      const initSummary = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/credits/summary',
        headers: { cookie: ownerCookie },
      });
      expect(initSummary.statusCode).toBe(200);
      const initialBalance = Number(initSummary.json().data.availablePoints ?? 100);
      expect(initialBalance).toBeGreaterThanOrEqual(100);

      // 阶段 A：50 并发抢扣，每次 10 积分（allowOverdraft=false），其中每 5 个有 1 个 release
      const stepPoints = Math.max(10, Math.ceil(initialBalance / 10));
      const tasksA = Array.from({ length: 50 }, (_, idx) => async () => {
        try {
          const hold = await creditService.holdCredits(ctx, {
            estimatedPoints: stepPoints,
            meterKey: 'llm.chat.fast',
            idempotencyKey: `load_a_${suffix}_${idx}`,
            allowOverdraft: false,
          });
          if (idx % 5 === 0) {
            await creditService.releaseHold(ctx, { holdId: hold.holdId, reason: 'load_test_release' });
            return { outcome: 'released' as const, points: 0 };
          }
          const committed = await creditService.commitHold(ctx, {
            holdId: hold.holdId,
            actualPoints: stepPoints,
            costCnyMicros: 1000,
            meterKey: 'llm.chat.fast',
          });
          return { outcome: 'committed' as const, points: committed.actualPoints };
        } catch {
          return { outcome: 'rejected' as const, points: 0 };
        }
      });

      const resultsA = await Promise.all(tasksA.map((fn) => fn()));
      const totalCommittedA = resultsA.reduce((acc, r) => acc + r.points, 0);
      expect(totalCommittedA).toBeLessThanOrEqual(initialBalance);
      expect(totalCommittedA).toBeGreaterThan(0);

      // 阶段 B：付费档应急透支底线 -50 并发压测（30 并发每次 10 积分）
      const tasksB = Array.from({ length: 30 }, (_, idx) => async () => {
        try {
          const hold = await creditService.holdCredits(ctx, {
            estimatedPoints: 10,
            meterKey: 'llm.chat.fast',
            idempotencyKey: `load_b_${suffix}_${idx}`,
            allowOverdraft: true,
            overdraftLimitPoints: 50,
          });
          await creditService.commitHold(ctx, {
            holdId: hold.holdId,
            actualPoints: 10,
            costCnyMicros: 1000,
            meterKey: 'llm.chat.fast',
            capOverdraftAtLimit: true,
          });
          return 'committed' as const;
        } catch {
          return 'rejected' as const;
        }
      });
      await Promise.all(tasksB.map((fn) => fn()));

      // 强恒等式核账（显式设置租户 RLS 上下文，避免 FORCE RLS 返回 0 行导致假绿）：
      // PG 桶余额 - 透支 === 复式流水净额，且透支绝对 <= 50
      const client = await dbPool.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
        const acc = await client.query<{ overdraft_points: string }>(
          'SELECT overdraft_points FROM credit_accounts WHERE tenant_id = $1',
          [tenantId],
        );
        const buckets = await client.query<{ sum: string }>(
          `SELECT COALESCE(SUM(remaining_points), 0) AS sum FROM credit_buckets WHERE tenant_id = $1 AND status = 'ACTIVE'`,
          [tenantId],
        );
        const ledger = await client.query<{ sum: string; cnt: string }>(
          'SELECT COALESCE(SUM(delta_points), 0) AS sum, COUNT(*)::text AS cnt FROM credit_ledger WHERE tenant_id = $1',
          [tenantId],
        );
        await client.query('COMMIT');
        const overdraft = Number(acc.rows[0]?.overdraft_points ?? 0);
        const bucketRemaining = Number(buckets.rows[0]?.sum ?? 0);
        const ledgerNet = Number(ledger.rows[0]?.sum ?? 0);
        const ledgerCount = Number(ledger.rows[0]?.cnt ?? 0);

        expect(ledgerCount).toBeGreaterThan(1);
        expect(overdraft).toBeLessThanOrEqual(50);
        expect(bucketRemaining - overdraft).toBeGreaterThanOrEqual(-50);
        expect(bucketRemaining - overdraft).toBe(ledgerNet);
      } finally {
        client.release();
      }
    }, 30_000);

    it('2. 支付回调/积分履约并发幂等：同 idempotencyKey 30 并发严格仅入账 1 次', async () => {
      const creditService = app.creditCenter.creditService;

      const idemKey = `pay_notify_idem_${suffix}`;
      const results = await Promise.all(
        Array.from({ length: 30 }, () =>
          creditService
            .grantCredits(ctx, {
              points: 200,
              bucketCategory: 'TOPUP',
              priority: 30,
              unitValueMicros: 10_000,
              sourceDomain: 'order',
              sourceType: 'WECHAT_PAY_NOTIFY',
              sourceRefId: `ord_${suffix}`,
              idempotencyKey: idemKey,
            })
            .then(async (res) => {
              await res.afterCommit();
              return { ok: true as const, replayed: res.replayed };
            })
            .catch(() => ({ ok: false as const, replayed: false })),
        ),
      );

      const freshGrants = results.filter((r) => r.ok && !r.replayed).length;
      expect(freshGrants).toBe(1);

      const client = await dbPool.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
        const ledgerRows = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM credit_ledger WHERE tenant_id = $1 AND idempotency_key LIKE $2`,
          [tenantId, `%${idemKey}%`],
        );
        const bucketRows = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM credit_buckets WHERE tenant_id = $1 AND source_ref_id = $2`,
          [tenantId, `ord_${suffix}`],
        );
        await client.query('COMMIT');
        expect(Number(ledgerRows.rows[0]?.cnt ?? 0)).toBeGreaterThanOrEqual(1);
        expect(Number(ledgerRows.rows[0]?.cnt ?? 0)).toBeLessThanOrEqual(2);
        expect(Number(bucketRows.rows[0]?.cnt ?? 0)).toBe(1);
      } finally {
        client.release();
      }
    }, 20_000);

    it('3. Agent 租户并发槽（30 并发 / 上限 3）与日配额（25 并发 / 上限 5）零超发', async () => {
      // 3a. Agent 并发槽竞争
      let activeCount = 0;
      let peakActive = 0;
      let acquiredTotal = 0;

      await Promise.all(
        Array.from({ length: 30 }, async () => {
          const lease = await acquireSlot(
            redisHandle.client,
            { pool: 'agent', tenantId, limit: 3, ttlMs: 10_000 },
            logger,
          );
          if (!lease) return;
          acquiredTotal += 1;
          activeCount += 1;
          peakActive = Math.max(peakActive, activeCount);
          await new Promise((r) => setTimeout(r, 20));
          activeCount -= 1;
          await lease.release();
        }),
      );

      expect(acquiredTotal).toBeGreaterThanOrEqual(3);
      expect(peakActive).toBeLessThanOrEqual(3);
      expect(activeCount).toBe(0);

      // 3b. 地图/GEO 日配额原子防超发（上限 5，25 并发）
      const quotaKey = RedisKeys.desktopGeoProbeDailyQuota(tenantId, `2099-01-01-${suffix}`);
      extraRedisKeys.push(quotaKey);
      const limiter = createRedisRateLimiter(redisHandle.client);
      const quotaResults = await Promise.all(
        Array.from({ length: 25 }, () => limiter.consume(quotaKey, 5, 60)),
      );
      const allowedCount = quotaResults.filter((r) => r.allowed).length;
      const rejectedCount = quotaResults.filter((r) => !r.allowed).length;
      expect(allowedCount).toBe(5);
      expect(rejectedCount).toBe(20);
    }, 20_000);

    it('4. 桌面端多槽位并发抢占（20 并发单槽 + 多槽混跑）与断连释放重连零双分', async () => {
      const deviceId = IdFactory.desktopDevice() as DesktopDeviceId;
      const slot1Id = IdFactory.desktopSlot() as DesktopSlotId;
      const slot2Id = IdFactory.desktopSlot() as DesktopSlotId;

      // 在真实 PG 中插入在线设备与 2 个 READY 浏览器槽位
      await withTenantTransaction(dbPool.db, tenantId, async (tx) => {
        await desktopRepository.insertDevice(tx, tenantId, {
          id: deviceId,
          storeId,
          deviceName: `压测电脑_${suffix}`,
          platform: 'macos',
          osVersion: '15.0',
          appVersion: '1.0.0',
          tokenHash: `hash_${suffix}`,
          status: 'ACTIVE',
          paused: false,
          boundByUserId: userId,
        });
        await desktopRepository.insertSlot(tx, tenantId, {
          id: slot1Id,
          deviceId,
          storeId,
          platform: 'xiaohongshu',
          accountLabel: `小红书主号_${suffix}`,
          health: 'READY',
        });
        await desktopRepository.insertSlot(tx, tenantId, {
          id: slot2Id,
          deviceId,
          storeId,
          platform: 'douyin',
          accountLabel: `抖音副号_${suffix}`,
          health: 'READY',
        });
      });

      const handsStore = createPgDesktopHandsGatewayStore(dbPool.db);

      // 20 并发抢占 Slot 1，同时并发派发 Slot 2
      const [slot1Results, slot2Result] = await Promise.all([
        Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            handsStore.prepareDispatchInTx(ctx, {
              executionId: `exec_s1_${suffix}_${i}`,
              turnId: `turn_s1_${suffix}_${i}`,
              deviceId,
              slotId: slot1Id,
              actionCode: 'xhs.publish_note',
              args: { taskTitle: `压测任务_${i}` },
            }),
          ),
        ),
        handsStore.prepareDispatchInTx(ctx, {
          executionId: `exec_s2_${suffix}`,
          turnId: `turn_s2_${suffix}`,
          deviceId,
          slotId: slot2Id,
          actionCode: 'douyin.publish_video',
          args: { taskTitle: '槽位2独立任务' },
        }),
      ]);

      const s1Success = slot1Results.filter((r) => r.ok);
      const s1Busy = slot1Results.filter((r) => !r.ok && r.errorCode === 'DESKTOP_SLOT_BUSY');
      expect(s1Success).toHaveLength(1);
      expect(s1Busy).toHaveLength(19);
      expect(slot2Result.ok).toBe(true);

      // 验证 PG 中 Slot 1 活跃占槽数 === 1
      const activeSlots = await withTenantTransaction(dbPool.db, tenantId, (tx) =>
        desktopRepository.listActiveExecutionSlotIds(tx, tenantId),
      );
      expect(activeSlots.has(slot1Id)).toBe(true);
      expect(activeSlots.has(slot2Id)).toBe(true);

      // 模拟断连/执行失败释放 Slot 1，重连后再次占槽应成功
      const winnerExecId = s1Success[0]!.ok ? s1Success[0]!.desktopExecutionId : '';
      await withTenantTransaction(dbPool.db, tenantId, (tx) =>
        desktopRepository.markExecutionTerminalResult(tx, tenantId, deviceId, winnerExecId, {
          status: 'FAILED',
          errorCode: 'DESKTOP_OFFLINE',
          errorMessage: '模拟断连释放槽位',
        }),
      );

      const retryAfterReconnect = await handsStore.prepareDispatchInTx(ctx, {
        executionId: `exec_s1_reconnect_${suffix}`,
        turnId: `turn_s1_reconnect_${suffix}`,
        deviceId,
        slotId: slot1Id,
        actionCode: 'xhs.publish_note',
        args: { taskTitle: '断连重连恢复任务' },
      });
      expect(retryAfterReconnect.ok).toBe(true);
    }, 20_000);

    it('5. 全站混合接口 60 并发水位压测：0 个 5xx 并输出 P50/P95/P99 与 RPS 基线', async () => {
      const totalRequests = 120;
      const concurrency = 60;
      const latencies: number[] = [];
      let status5xx = 0;
      let status2xx = 0;

      const endpoints = [
        { method: 'GET' as const, url: '/healthz', headers: {} },
        { method: 'GET' as const, url: '/api/v1/merchant/credits/summary', headers: { cookie: ownerCookie } },
        { method: 'GET' as const, url: '/api/v1/merchant/stores', headers: { cookie: ownerCookie } },
        { method: 'GET' as const, url: '/api/v1/merchant/leads', headers: { cookie: ownerCookie } },
      ];

      const startAll = performance.now();
      let cursor = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < totalRequests) {
            const idx = cursor++;
            const ep = endpoints[idx % endpoints.length]!;
            const t0 = performance.now();
            const res = await app.inject({
              method: ep.method,
              url: ep.url,
              headers: ep.headers,
            });
            latencies.push(performance.now() - t0);
            if (res.statusCode >= 500) status5xx += 1;
            if (res.statusCode >= 200 && res.statusCode < 300) status2xx += 1;
          }
        }),
      );
      const elapsedSec = Math.max(0.001, (performance.now() - startAll) / 1000);
      latencies.sort((a, b) => a - b);

      const summary = {
        total: totalRequests,
        concurrency,
        status2xx,
        status5xx,
        p50Ms: Number(percentile(latencies, 50).toFixed(2)),
        p95Ms: Number(percentile(latencies, 95).toFixed(2)),
        p99Ms: Number(percentile(latencies, 99).toFixed(2)),
        rps: Number((totalRequests / elapsedSec).toFixed(1)),
      };
      // 输出基线指标便于 CI / 发版报告留档
      process.stdout.write(`[902-load-baseline] ${JSON.stringify(summary)}\n`);

      expect(status5xx).toBe(0);
      expect(status2xx).toBe(totalRequests);
    }, 30_000);
  },
);
