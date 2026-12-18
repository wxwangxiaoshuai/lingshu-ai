import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  RedisKeys,
  SignalKeys,
  createLogger,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type ModelAsyncJobId,
  type SessionId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentHandsCompletionHandler } from './agent-hands-completion.handler.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const logger = createLogger('test-agent-hands-completion-pg-redis', 'silent');

describe('agent-hands-completion real PG + Redis integration',
  () => {
    let dbHandle: DbPoolHandle;
    let redisPub: RedisHandle;
    let redisSub: RedisHandle;
    const tenantId: TenantId = IdFactory.tenant();
    const userId: UserId = IdFactory.user();

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisPub = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisPub.ping(), 'Redis');
      redisSub = createRedisClient({ url: testRedisUrl!, purpose: 'pubsub', logger });
      await assertTestPing(await redisSub.ping(), 'Redis');
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await redisSub.close();
      await redisPub.close();
      await dbHandle.close();
    });

    async function seedWaitingExecution(title: string): Promise<{
      sessionId: SessionId;
      threadId: AgentThreadId;
      turnId: AgentTurnId;
      executionId: AgentLedgerEntryId;
    }> {
      const sessionId = IdFactory.session();
      const runId = IdFactory.agentRun();
      const executionId = IdFactory.agentLedgerEntry();

      return withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await agentSessionRepository.create(tx, tenantId, {
          id: sessionId,
          createdBy: userId,
          title,
        });
        const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
          sessionId,
          agentCode: 'orchestrator',
        });
        const threadId = thread.id as AgentThreadId;
        const intake = await agentTurnRepository.intakeMessage(tx, tenantId, {
          sessionId,
          thread,
          triggeredBy: userId,
          actorRole: 'tenant_owner',
          traceId: IdFactory.trace(),
          clientRequestId: `intake:${executionId}`,
          content: title,
          fileIds: [],
        });
        const turnId = intake.turnId;
        const fencingToken = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
          turnId,
          workerId: 'test-worker',
          leaseTtlMs: 60_000,
        });
        await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
          turnId,
          fencingToken,
          targetStatus: 'WAITING',
        });
        await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
          id: executionId,
          sessionId,
          threadId,
          turnId,
          originRunId: runId,
          stepSeq: 1,
          entryKind: 'TOOL_CALL',
          idempotencyKey: `exec:${executionId}`,
          status: 'WAITING',
          toolCallId: `tc_${executionId}`,
          toolName: 'media_generate_image',
          waitKind: 'ASYNC_TOOL_HANDS',
          signalKey: SignalKeys.exec(executionId),
        });
        return { sessionId, threadId, turnId, executionId };
      });
    }

    it('SUCCEEDED 回调原子落盘 card/state_updated(mediaPatch) 并发布 Redis :committed 与 turn_wake，重复投递幂等', async () => {
      const { sessionId, turnId, executionId } = await seedWaitingExecution('生图终态回调集成测试');
      const jobId = IdFactory.modelAsyncJob() as ModelAsyncJobId;
      const fileId = IdFactory.file() as FileId;

      const committedChannel = RedisKeys.agentSessionCommittedChannel(tenantId, sessionId);
      const wakeChannel = RedisKeys.agentTurnWakeChannel();
      const received: Array<{ channel: string; message: string }> = [];
      await redisSub.client.subscribe(committedChannel, wakeChannel);
      const onMessage = (channel: string, message: string) => {
        received.push({ channel, message });
      };
      redisSub.client.on('message', onMessage);

      try {
        const handler = createAgentHandsCompletionHandler({
          db: dbHandle.db,
          redis: redisPub.client,
        });
        const doneEvent = {
          jobId,
          tenantId,
          traceId: IdFactory.trace(),
          capabilityFamily: 'media.image_gen' as const,
          status: 'SUCCEEDED' as const,
          bizType: 'AGENT_HANDS_EXECUTION',
          bizRefId: executionId,
          outputFiles: [{ fileId, mimeType: 'image/png', sizeBytes: 102_400, width: 1024, height: 1024 }],
          result: { ok: true },
          chargedPoints: 15,
          errorCode: null,
          errorMessage: null,
          finishedAt: '2026-12-17T12:00:00.000Z',
        };

        await handler(doneEvent);
        // 幂等重入：第二次投递不得重复写事件
        await handler(doneEvent);
        await new Promise((r) => setTimeout(r, 80));

        const events = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0, 50),
        );
        const cardEvents = events.filter((e) => e.eventType === 'card/state_updated');
        expect(cardEvents).toHaveLength(1);
        const payload = cardEvents[0]!.payloadJson as Record<string, unknown>;
        expect(payload['cardKind']).toBe('media_generation');
        expect(payload['refId']).toBe(executionId);
        expect(payload['mediaPatch']).toMatchObject({
          status: 'COMPLETED',
          executionId,
          chargedPoints: 15,
          outputAssets: [{ fileId, mimeType: 'image/png', width: 1024, height: 1024 }],
        });

        expect(received.some((r) => r.channel === committedChannel)).toBe(true);
        expect(received.some((r) => r.channel === wakeChannel && r.message === turnId)).toBe(true);
      } finally {
        redisSub.client.off('message', onMessage);
        await redisSub.client.unsubscribe(committedChannel, wakeChannel).catch(() => {});
      }
    });

    it('FAILED 回调将英文底错清洗为中文提示且 chargedPoints=0', async () => {
      const { sessionId, executionId } = await seedWaitingExecution('生视频失败回调脱敏测试');
      const handler = createAgentHandsCompletionHandler({
        db: dbHandle.db,
        redis: redisPub.client,
      });

      await handler({
        jobId: IdFactory.modelAsyncJob() as ModelAsyncJobId,
        tenantId,
        traceId: IdFactory.trace(),
        capabilityFamily: 'media.video_gen',
        status: 'FAILED',
        bizType: 'AGENT_HANDS_EXECUTION',
        bizRefId: executionId,
        outputFiles: [],
        result: null,
        chargedPoints: 0,
        errorCode: 'CONTENT_FILTERED',
        errorMessage: 'upstream raw stacktrace error',
        finishedAt: '2026-12-17T12:05:00.000Z',
      });

      const events = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0, 50),
      );
      const cardEvent = events.find((e) => e.eventType === 'card/state_updated');
      expect(cardEvent).toBeDefined();
      const patch = (cardEvent!.payloadJson as Record<string, unknown>)['mediaPatch'] as Record<string, unknown>;
      expect(patch['status']).toBe('FAILED');
      expect(patch['chargedPoints']).toBe(0);
      expect(String(patch['errorReason'])).toContain('内容安全拦截');
      expect(String(patch['errorReason'])).not.toContain('stacktrace');
    });
  },
);
