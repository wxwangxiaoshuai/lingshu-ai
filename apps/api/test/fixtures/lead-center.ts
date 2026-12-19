import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDbPool, agentPresets, withPlatformAdminTransaction, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv, type ApiEnv } from '../../src/config/env.js';
import { requireTestEnv } from '@lingshu/shared/test-env';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from '../helpers/batch-walk-serial-lock.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith('ls_sid='));
  return hit ? hit.split(';')[0]! : '';
}

export function useLeadCenterFixture() {
  const logger = createLogger('test-lead-center-http', 'silent');
  const presetId = IdFactory.agentPreset();
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  let serial: BatchWalkSerialLock | undefined;

  let tenantId: TenantId;
  let store1Id: StoreId;
  let store2Id: StoreId;
  let ownerUserId: UserId;
  let ownerCookie = '';
  let manager1Cookie = '';
  let manager2Cookie = '';
  let operator1Cookie = '';

  const fixtureIp = `127.${[...randomBytes(3)].join('.')}`;
  const seedSuffix = Date.now().toString().slice(-6);

  async function loginBySms(mobile: string): Promise<string> {
    await app.inject({
      method: 'POST',
      remoteAddress: fixtureIp,
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile, scene: 'login' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/sms',
      payload: { mobile, code: '123456' },
    });
    expect(res.statusCode).toBe(200);
    return extractSessionCookie(res.headers['set-cookie']);
  }

  beforeAll(async () => {
    requireTestEnv({ database: true, redis: true });
    // 本夹具会在共享库开户，必须与全量对账真机共用同一把串行锁。
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    const testEnv: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      API_PORT: '3000',
      API_HOST: '127.0.0.1',
      DATABASE_URL: testDbUrl!,
      REDIS_URL: testRedisUrl!,
      MODEL_CREDENTIAL_SECRET: 'test-model-credential-secret-at-least-32-chars',
      SMS_PROVIDER: 'dev',
      SMS_DEV_FIXED_CODE: '123456',
    });

    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    // 空库只补本场景的承接员工，清理时按随机主键删除，保留环境已有的官方配置。
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.insert(agentPresets).values({
        id: presetId, agentCode: 'wecom_basic', name: '企微基础客服', status: 'ACTIVE',
      }).onConflictDoNothing(),
    );
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    app = await buildApp({
      env: testEnv,
      db: dbHandle,
      redis: redisHandle,
      complianceSemanticReviewPort: {
        review: async () => ({ decision: 'PASS', confidenceBps: 10000 }),
      },
    });

    // 1. 注册老板账号
    const ownerMobile = `13894${seedSuffix}`;
    await app.inject({
      method: 'POST',
      remoteAddress: fixtureIp,
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: ownerMobile, scene: 'register' },
    });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: ownerMobile,
        code: '123456',
        password: 'Password123',
        companyName: `线索中心真机测试_${seedSuffix}`,
        displayName: '测试老板',
        industry: 'retail',
      },
    });
    expect(reg.statusCode).toBe(201);
    ownerCookie = extractSessionCookie(reg.headers['set-cookie']);
    const regData = reg.json().data as {
      tenant: { id: TenantId };
      user: { id: UserId };
      stores: Array<{ id: StoreId }>;
    };
    tenantId = regData.tenant.id;
    ownerUserId = regData.user.id;
    store1Id = regData.stores[0]!.id;

    // 2. 放开 PRO 权益（多店 + wecom_basic + 活跃 AI 任务）并发放算力积分（经 PlatformTx 绕过 RLS 确保生效）
    await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
      await ptx.execute(
        `UPDATE tenants
         SET entitlements_snapshot = COALESCE(entitlements_snapshot, '{}'::jsonb) ||
           '{"planCode":"PRO","canExecuteActiveAiTasks":true,"allowTempHire":true,"enabledAgents":["orchestrator","wecom_basic"]}'::jsonb
         WHERE id = '${tenantId}'`,
      );
    });
    const cacheKeys = await redisHandle.client.keys(`ls:${tenantId}:*`);
    if (cacheKeys.length > 0) await redisHandle.client.del(...cacheKeys);
    await app.creditCenter.creditService.grantCredits(
      {
        traceId: IdFactory.trace(),
        tenantId,
        userId: ownerUserId,
        role: 'tenant_owner',
      },
      {
        bucketCategory: 'TOPUP',
        priority: 20,
        points: 1000,
        unitValueMicros: 1000,
        sourceDomain: 'test_seed',
        sourceType: 'test_grant',
        sourceRefId: `seed_944_${seedSuffix}`,
        idempotencyKey: `grant_944_${seedSuffix}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    );

    // 3. 创建分店 S2、S1 店长、S2 店长、S1 运营
    const s2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: ownerCookie },
      payload: { name: '二号分店', city: '上海' },
    });
    expect(s2Res.statusCode).toBe(201);
    store2Id = s2Res.json().data.store.id as StoreId;

    const createMemberAndLogin = async (mobile: string, displayName: string, role: 'store_manager' | 'store_operator', storeId: StoreId) => {
      const mRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/team/members',
        headers: { cookie: ownerCookie },
        payload: { mobile, displayName, role, storeId },
      });
      expect(mRes.statusCode).toBe(201);
      return loginBySms(mobile);
    };

    manager1Cookie = await createMemberAndLogin(`13895${seedSuffix}`, '一店店长', 'store_manager', store1Id);
    manager2Cookie = await createMemberAndLogin(`13896${seedSuffix}`, '二店店长', 'store_manager', store2Id);
    operator1Cookie = await createMemberAndLogin(`13897${seedSuffix}`, '一店运营', 'store_operator', store1Id);
  }, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (app) await app.close();
      const sessionKeys: string[] = [];
      if (dbHandle) {
        await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
          await ptx.execute(`DELETE FROM agent_presets WHERE id = '${presetId}'`);
          if (!tenantId) return;
          const users = await ptx.execute(`SELECT id FROM users WHERE tenant_id = '${tenantId}'`);
          for (const row of users.rows) sessionKeys.push(RedisKeys.userSessions('merchant', row.id as UserId));
          const tables = [
            'audit_logs',
            'proactive_broadcast_items',
            'agent_events',
            'agent_thread_states',
            'agent_turns',
            'agent_threads',
            'agent_handoffs',
            'agent_sessions',
            'lead_activities',
            'lead_touchpoints',
            'leads',
            'lead_attribution_rules',
            'lead_routing_configs',
            'credit_ledger_allocations',
            'credit_ledger',
            'credit_holds',
            'credit_buckets',
            'credit_accounts',
            'subscriptions',
            'users',
            'stores',
          ];
          for (const tbl of tables) {
            await ptx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
          }
          await ptx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
        });
      }
      if (dbHandle) await dbHandle.close();
      if (redisHandle) {
        for (const cookie of [ownerCookie, manager1Cookie, manager2Cookie, operator1Cookie]) {
          if (cookie) sessionKeys.push(RedisKeys.scopedSession('merchant', decodeURIComponent(cookie.slice(7))));
        }
        const patterns = [
          `ls:${tenantId}:*`, `ls:sys:sms:ip:${fixtureIp}:*`,
          ...['13894', '13895', '13896', '13897'].map((prefix) => `ls:sys:sms:*:${prefix}${seedSuffix}*`),
        ];
        const keys = (await Promise.all(patterns.map((pattern) => redisHandle.client.keys(pattern)))).flat();
        keys.push(...sessionKeys);
        if (keys.length > 0) await redisHandle.client.del(...keys);
        await redisHandle.close();
      }
    } finally {
      await serial?.release();
    }
  });

  return () => ({
    app, tenantId, store1Id, store2Id, ownerUserId, seedSuffix, dbHandle, redisHandle,
    ownerCookie, manager1Cookie, manager2Cookie, operator1Cookie,
  });
}

export type LeadCenterFixture = ReturnType<ReturnType<typeof useLeadCenterFixture>>;
