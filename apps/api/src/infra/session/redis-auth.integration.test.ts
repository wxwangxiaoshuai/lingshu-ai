import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { createRedisSessionStore } from './session.store.js';
import { createDevFixedSmsAdapter } from '../sms/sms.port.js';
import { createRedisSmsService } from '../sms/sms.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testRedisUrl = process.env.TEST_REDIS_URL;

const REDIS_TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

describe('Redis 7 真实 Lua 脚本集成测试 (V-02 / P0-1 / P1-2 / P1-3)', () => {
  let redisHandle: RedisHandle;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ redis: true });
    const logger = createLogger('redis-auth-test', 'silent');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (redisHandle) await redisHandle.close();
  });

  it('P0-1 & P1-2：原子 createSession 严格 FIFO ≤5，且强踢后 getAndTouch 绝不复活会话', async () => {
    const store = createRedisSessionStore(redisHandle.client);
    const userId = IdFactory.user() as UserId;
    const tenantId = IdFactory.tenant() as TenantId;
    const storeId = IdFactory.store() as StoreId;

    const sids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const rec = await store.createSession({
        scope: 'merchant',
        userId,
        tenantId,
        role: 'tenant_owner',
        storeId,
      });
      sids.push(rec.sid);
    }

    // 第 1 个被 FIFO 挤出，第 2~6 个存活
    expect(await store.getAndTouch('merchant', sids[0]!)).toBeNull();
    expect(await store.getAndTouch('merchant', sids[5]!)).not.toBeNull();

    // 强踢全部会话后，getAndTouch 必须返回 null 且不会复活 Key
    const revoked = await store.revokeUserSessions('merchant', userId);
    expect(revoked).toBe(5);
    expect(await store.getAndTouch('merchant', sids[5]!)).toBeNull();
  });

  it('P1-3：原子 SMS 冷却占坑与校验 Lua 输错 5 次立即作废', async () => {
    const logger = createLogger('redis-sms-test', 'silent');
    const sms = createRedisSmsService({
      redis: redisHandle.client,
      provider: createDevFixedSmsAdapter(logger),
      env: REDIS_TEST_ENV,
      logger,
    });
    const mobile = `137${String(Date.now()).slice(-8)}`;
    const traceId = IdFactory.trace();

    await sms.sendVerificationCode({ mobile, scene: 'register', clientIp: '10.0.0.1', traceId });
    await expect(
      sms.sendVerificationCode({ mobile, scene: 'register', clientIp: '10.0.0.1', traceId }),
    ).rejects.toThrow(/获取验证码过于频繁/);

    for (let i = 0; i < 5; i += 1) {
      await expect(sms.verifyAndConsumeCode({ mobile, scene: 'register', code: '999999' })).rejects.toThrow();
    }
    await expect(sms.verifyAndConsumeCode({ mobile, scene: 'register', code: '123456' })).rejects.toThrow();
  });
});
