import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCreditQueryPort, createPgCreditStore } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentTurnRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type A2UIUserAction,
  type FileId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createMerchantAgentService } from './agent.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('941 工作台同一请求重发', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:agent-941', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_ag941_${suffix}` as TenantId;
  const userId = `usr_ag941_${suffix}` as UserId;
  const fileId = `fil_ag941_${suffix}` as FileId;
  let availablePoints = 100;
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'agent-941-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM agent_ledger_entries WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_thread_states WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_runs WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tenantId}'`);
      });
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  function service() {
    const creditStore = createPgCreditStore(dbHandle.db);
    const realCredit = createCreditQueryPort(creditStore);
    const fileQueryPort = {
      getConfirmedFile: async () => ({
        fileId,
        tenantId,
        originalFileName: 'card.txt',
        mimeType: 'text/plain',
        sizeBytes: 12,
        bizDomain: 'agent',
        bizScene: 'chat',
      }),
      getConfirmedFilesBatch: async () => [
        {
          fileId,
          tenantId,
          originalFileName: 'card.txt',
          mimeType: 'text/plain',
          sizeBytes: 12,
          bizDomain: 'agent',
          bizScene: 'chat',
        },
      ],
      getSignedReadUrl: async () => ({ url: 'https://example.invalid', expiresAt: new Date().toISOString() }),
      getObjectBuffer: async () => ({ buffer: Buffer.from(''), mimeType: 'text/plain', originalFileName: 'x' }),
      getSignedReadUrlPlatform: async () => ({ url: 'https://example.invalid', expiresAt: new Date().toISOString() }),
      markFileDeleted: async () => undefined,
    } as unknown as FileQueryPort;
    return createMerchantAgentService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      creditQueryPort: {
        ...realCredit,
        getAccountSummary: async () => ({
          tenantId,
          status: 'ACTIVE',
          availablePoints,
          signedNetAvailablePoints: availablePoints,
          heldPoints: 0,
          overdraftPoints: 0,
          expiringWithin7DaysPoints: 0,
          frozenReason: null,
          frozenAt: null,
          updatedAt: null,
        }),
      },
      logger,
    });
  }

  async function countTurns(): Promise<number> {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      const rows = await client.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM agent_turns WHERE tenant_id = $1',
        [tenantId],
      );
      await client.query('COMMIT');
      return rows.rows[0]?.n ?? 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  it('AC-11/AC-12：回包丢失后同键重发回到原轮次，积分不足时已受理重试仍返回原回执', async () => {
    availablePoints = 100;
    const agent = service();
    const session = await agent.createSession(ctx, {});
    const clientRequestId = `msg_941_${suffix}`;
    const a2uiAction: A2UIUserAction = {
      surfaceId: IdFactory.surface(),
      componentId: 'cmp_retry',
      actionName: 'compare_stores',
      idempotencyKey: clientRequestId,
    };
    const first = await agent.sendMessage(ctx, session.id as SessionId, {
      content: '请按卡片动作继续',
      clientRequestId,
      fileIds: [fileId],
      selectedSkillCodes: ['skill.demo'],
      a2uiAction,
      thinkingMode: 'AUTO',
      webSearchMode: 'AUTO',
    });
    availablePoints = 0;
    const replay = await agent.sendMessage({ ...ctx, traceId: IdFactory.trace() }, session.id as SessionId, {
      content: '请按卡片动作继续',
      clientRequestId,
      fileIds: [fileId],
      selectedSkillCodes: ['skill.demo'],
      a2uiAction,
      thinkingMode: 'AUTO',
      webSearchMode: 'AUTO',
    });
    expect(replay.turnId).toBe(first.turnId);
    expect(await countTurns()).toBe(1);
    const turn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, first.turnId),
    );
    const options = turn?.executionOptionsJson as {
      a2uiAction?: A2UIUserAction;
      selectedSkillCodes?: string[];
    };
    expect(options?.a2uiAction?.actionName).toBe('compare_stores');
    expect(options?.selectedSkillCodes).toEqual(['skill.demo']);
    expect(turn?.inputSegmentsJson[0]?.fileIds).toEqual([fileId]);

    await expect(
      agent.sendMessage(ctx, session.id as SessionId, {
        content: '改了正文',
        clientRequestId,
      }),
    ).rejects.toMatchObject({ code: 'AGENT_TURN_REQUEST_CONFLICT' });
  });

  it('AC-11：积分不足占位在恢复后用同一请求身份真正排队', async () => {
    availablePoints = 0;
    const agent = service();
    const session = await agent.createSession(ctx, {});
    const clientRequestId = `msg_941_credit_${suffix}`;
    await expect(
      agent.sendMessage(ctx, session.id as SessionId, {
        content: '积分恢复后再发',
        clientRequestId,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS' });
    availablePoints = 80;
    const receipt = await agent.sendMessage(ctx, session.id as SessionId, {
      content: '积分恢复后再发',
      clientRequestId,
    });
    expect(receipt.status).toBe('QUEUED');
    const turn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, receipt.turnId),
    );
    expect(turn?.status).toBe('QUEUED');
    expect((turn?.executionOptionsJson as { creditBlocked?: boolean } | undefined)?.creditBlocked).not.toBe(true);
  });
});
