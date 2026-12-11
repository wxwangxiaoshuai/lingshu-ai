import { afterAll, describe, expect, it } from 'vitest';
import {
  capabilityAuthRequestRepository,
  createDbPool,
  deleteCapabilityTestFixtures,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type AgentRunId,
  type ConnectorId,
  type SessionId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createCapabilityAuthExpireJob } from './capability-auth-expire.handler.js';

const dbUrl =
  process.env.TEST_DATABASE_URL || 'postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai';
const redisUrl = process.env.TEST_REDIS_URL || 'redis://localhost:6379/0';
const logger = createLogger('test-capability-auth-expire', 'silent');

describe('capability-auth-expire job real PG + Redis integration (AC-07)', () => {
  const dbHandle = createDbPool({ connectionString: dbUrl, logger });
  const redisHandle = createRedisClient({ url: redisUrl, purpose: 'general', logger });
  const subHandle = createRedisClient({ url: redisUrl, purpose: 'pubsub', logger });

  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();
  const sessionId: SessionId = IdFactory.session();
  const runId: AgentRunId = IdFactory.agentRun();
  const connectorId: ConnectorId = IdFactory.connector();

  afterAll(async () => {
    try {
      await deleteCapabilityTestFixtures(dbHandle.db, [
        { table: 'connector_auth_requests', column: 'tenant_id', value: tenantId },
      ]);
      expect(await redisHandle.client.keys(`ls:${tenantId}:*`)).toEqual([]);
    } finally {
      await Promise.all([subHandle.close(), redisHandle.close(), dbHandle.close()]);
    }
  });

  it('expires overdue PENDING auth requests, clears tool_args, and publishes SSE terminal frame', async () => {
    const expiredId = IdFactory.connectorAuthRequest();
    const freshId = IdFactory.connectorAuthRequest();

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await capabilityAuthRequestRepository.create(tx, tenantId, {
        id: expiredId,
        userId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        connectorId,
        connectorName: '超时测试连接器',
        toolCallId: 'tc_exp_1',
        toolName: 'conn_exp__query',
        rawToolName: 'query',
        toolArgs: { token: 'should_be_cleared' },
        authMode: 'OAUTH_2_1',
        requestedScopes: ['read'],
        expiresAt: new Date(Date.now() - 60_000),
      });
      await capabilityAuthRequestRepository.create(tx, tenantId, {
        id: freshId,
        userId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        connectorId,
        connectorName: '未超时连接器',
        toolCallId: 'tc_fresh_1',
        toolName: 'conn_exp__query',
        rawToolName: 'query',
        toolArgs: { keep: 'yes' },
        authMode: 'OAUTH_2_1',
        requestedScopes: ['read'],
        expiresAt: new Date(Date.now() + 3600_000),
      });
    });

    const channel = RedisKeys.agentRunStreamNotify(tenantId, runId);
    const receivedMessages: string[] = [];
    await subHandle.client.subscribe(channel);
    subHandle.client.on('message', (_ch, msg) => {
      receivedMessages.push(msg);
    });

    const job = createCapabilityAuthExpireJob({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    const res = await job.runOnce({ batchSize: 50 });
    expect(res.skipped).toBe(false);
    expect(res.expiredCount).toBeGreaterThanOrEqual(1);

    // 等待 Redis PubSub 投递
    await new Promise((r) => setTimeout(r, 150));

    const expiredRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.findById(tx, tenantId, expiredId),
    );
    const freshRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.findById(tx, tenantId, freshId),
    );

    expect(expiredRow?.status).toBe('EXPIRED');
    expect(expiredRow?.toolArgs).toEqual({});
    expect(freshRow?.status).toBe('PENDING');
    expect(freshRow?.toolArgs).toEqual({ keep: 'yes' });
    expect(receivedMessages.some((m) => m.includes(`sfc_${expiredId}`) && m.includes('EXPIRED'))).toBe(
      true,
    );
  });
});
