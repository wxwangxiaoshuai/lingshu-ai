import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_HANDS_BIZ_TYPE } from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  hitlApprovalRepository,
  modelAsyncJobRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  A2UI_PROTOCOL_VERSION,
  IdFactory,
  SignalKeys,
  SurfaceIdSchema,
  createLogger,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type HitlApprovalId,
  type ModelAsyncJobId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentHitlService } from './agent-hitl.service.js';
import { createAgentMediaCancelService } from './agent-media-cancel.service.js';
import { createAgentSessionSnapshotService } from './agent-session-snapshot.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const logger = createLogger('test-open-execution-media-pg-redis', 'silent');

function makeCtx(tenantId: TenantId, userId: UserId): TenantContext {
  return {
    tenantId,
    userId,
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
    entitlements: {
      planCode: 'PRO',
      maxMembers: 20,
      maxMonthlyCredits: 5000,
    },
  } as unknown as TenantContext;
}

describe('open-execution media real PG + Redis integration (repos, cancel, snapshot, HITL)',
  () => {
    let dbHandle: DbPoolHandle;
    let redis: RedisHandle;
    const tenantA: TenantId = IdFactory.tenant();
    const tenantB: TenantId = IdFactory.tenant();
    const userA: UserId = IdFactory.user();
    const userB: UserId = IdFactory.user();

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redis = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redis.ping(), 'Redis');
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        for (const tid of [tenantA, tenantB]) {
          await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM model_async_jobs WHERE tenant_id = $1', [tid]);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await redis.close();
      await dbHandle.close();
    });

    async function seedMediaTurn(tenantId: TenantId, userId: UserId, label: string) {
      const sessionId: SessionId = IdFactory.session();
      const runId = IdFactory.agentRun();
      const executionId: AgentLedgerEntryId = IdFactory.agentLedgerEntry();
      const jobId: ModelAsyncJobId = IdFactory.modelAsyncJob();

      const seeded = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const session = await agentSessionRepository.create(tx, tenantId, {
          id: sessionId,
          createdBy: userId,
          title: label,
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
          content: label,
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
        await modelAsyncJobRepository.createPendingPlaceholder(tx, tenantId, {
          id: jobId,
          tenantId,
          userId,
          actorRole: 'tenant_owner',
          planCode: 'PRO',
          traceId: IdFactory.trace(),
          idempotencyKey: executionId,
          capabilityFamily: 'media.image_gen',
          callMode: 'profile',
          billingMode: 'CREDIT_HOLD_COMMIT',
          callbackTokenHash: 'sha256:test',
          bizType: AGENT_HANDS_BIZ_TYPE,
          bizRefId: executionId,
          expiresAt: new Date(Date.now() + 600_000),
        });
        return { session, threadId, turnId };
      });
      return { ...seeded, sessionId, runId, executionId, jobId };
    }

    it('批量查询 findByBizRefs / findByIds 严格按租户隔离，取消接口防跨租户越权且支持 ALREADY_COMPLETED 与幂等重入', async () => {
      const a = await seedMediaTurn(tenantA, userA, '租户A生图取消测试');
      const b = await seedMediaTurn(tenantB, userB, '租户B生图隔离测试');
      const ctxA = makeCtx(tenantA, userA);
      const ctxB = makeCtx(tenantB, userB);

      // 1. 批量仓储跨租户隔离验证
      const [jobsForA, ledgersForA] = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        Promise.all([
          modelAsyncJobRepository.findByBizRefs(tx, tenantA, AGENT_HANDS_BIZ_TYPE, [a.executionId, b.executionId]),
          agentLedgerRepository.findByIds(tx, tenantA, [a.executionId, b.executionId]),
        ]),
      );
      expect(jobsForA.map((j) => j.id)).toEqual([a.jobId]);
      expect(ledgersForA.map((l) => l.id)).toEqual([a.executionId]);

      // 2. 跨租户取消越权拦截（404）
      const cancelSvc = createAgentMediaCancelService({
        db: dbHandle.db,
        redis: redis.client,
        handsDispatcher: {
          cancelExecution: vi.fn().mockResolvedValue({ status: 'CANCELLED' }),
        } as unknown as Parameters<typeof createAgentMediaCancelService>[0]['handsDispatcher'],
      });
      await expect(cancelSvc.cancelMediaGenerationJob(ctxB, a.executionId, 'idem-x-tenant')).rejects.toMatchObject({
        code: 'MODEL_ASYNC_JOB_NOT_FOUND',
        httpStatus: 404,
      });

      // 3. 正常取消落盘 card/state_updated，第二次幂等重入不重复写事件
      const firstCancel = await cancelSvc.cancelMediaGenerationJob(ctxA, a.executionId, 'idem-cancel-1');
      expect(firstCancel.status).toBe('CANCELLED');
      expect(firstCancel.mediaPatch.status).toBe('CANCELLED');

      const secondCancel = await cancelSvc.cancelMediaGenerationJob(ctxA, a.executionId, 'idem-cancel-2');
      expect(secondCancel.status).toBe('CANCELLED');

      const eventsA = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        agentEventRepository.listBySessionAfterSeq(tx, tenantA, a.sessionId, 0, 50),
      );
      expect(eventsA.filter((e) => e.eventType === 'card/state_updated')).toHaveLength(1);

      // 4. ALREADY_COMPLETED 竞态回传真实成品 Patch（从真实 PG model_async_jobs 读取）
      const fileId = IdFactory.file() as FileId;
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        await client.query(
          `UPDATE model_async_jobs
           SET status = 'SUCCEEDED',
               output_files_json = $1::jsonb,
               billing_summary_json = $2::jsonb,
               finished_at = NOW()
           WHERE id = $3`,
          [
            JSON.stringify([{ fileId, mimeType: 'image/png', width: 1024, height: 1024 }]),
            JSON.stringify({ actualPoints: 18 }),
            b.jobId,
          ],
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }

      const alreadyCompletedSvc = createAgentMediaCancelService({
        db: dbHandle.db,
        redis: redis.client,
        handsDispatcher: {
          cancelExecution: vi.fn().mockResolvedValue({ status: 'ALREADY_COMPLETED' }),
        } as unknown as Parameters<typeof createAgentMediaCancelService>[0]['handsDispatcher'],
      });
      const raceRes = await alreadyCompletedSvc.cancelMediaGenerationJob(ctxB, b.executionId, 'idem-race');
      expect(raceRes.status).toBe('ALREADY_COMPLETED');
      expect(raceRes.mediaPatch.status).toBe('COMPLETED');
      expect(raceRes.mediaPatch.chargedPoints).toBe(18);
      expect(raceRes.mediaPatch.outputAssets?.[0]?.fileId).toBe(fileId);
    });

    it('快照刷新批量水合 SUCCEEDED 成品与 APPROVED 窗口期 GENERATING，且 decideApproval(REJECTED) 落盘 media_generation mediaPatch', async () => {
      const ctxA = makeCtx(tenantA, userA);
      const seeded = await seedMediaTurn(tenantA, userA, '快照水合与L2审批取消验证');
      const fileId = IdFactory.file() as FileId;

      // 将 seeded.jobId 置为 SUCCEEDED 供快照批量水合
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        await client.query(
          `UPDATE model_async_jobs
           SET status = 'SUCCEEDED',
               output_files_json = $1::jsonb,
               billing_summary_json = $2::jsonb,
               finished_at = NOW()
           WHERE id = $3`,
          [
            JSON.stringify([{ fileId, mimeType: 'image/png' }]),
            JSON.stringify({ actualPoints: 12 }),
            seeded.jobId,
          ],
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }

      // 创建一条 APPROVED 窗口期审批单 + 一条 PENDING 审批单用于 decideApproval(REJECTED)
      const approvedId = IdFactory.hitlApproval();
      const pendingId = IdFactory.hitlApproval();
      await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
        await hitlApprovalRepository.replacePendingAndCreate(tx, tenantA, {
          id: approvedId,
          sessionId: seeded.sessionId,
          turnId: seeded.turnId,
          runId: seeded.runId,
          agentCode: 'orchestrator',
          actionType: 'media.generate_video',
          toolName: 'media_generate_video',
          toolCallId: 'tc_vid_approved',
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'content.generate',
          title: '生成视频确认',
          summary: '生成视频确认',
          originalArgs: { prompt: '门店视频1' },
          requestedBy: userA,
          expiresAt: new Date(Date.now() + 300_000),
          checkpointRef: { cardKind: 'media_generation' },
        });
        await hitlApprovalRepository.transitionFromPending(tx, tenantA, approvedId, {
          status: 'APPROVED',
          decidedBy: userA,
          decidedByRole: 'tenant_owner',
          decisionReason: null,
          decisionIdempotencyKey: `approve:${approvedId}`,
          editedArgs: null,
          editDiff: null,
          editDistanceBps: null,
        });
        await hitlApprovalRepository.replacePendingAndCreate(tx, tenantA, {
          id: pendingId,
          sessionId: seeded.sessionId,
          turnId: seeded.turnId,
          runId: seeded.runId,
          agentCode: 'orchestrator',
          actionType: 'media.generate_video',
          toolName: 'media_generate_video',
          toolCallId: 'tc_vid_reject',
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'content.generate',
          title: '生成视频待拒绝',
          summary: '生成视频待拒绝',
          originalArgs: { prompt: '门店视频2' },
          requestedBy: userA,
          expiresAt: new Date(Date.now() + 300_000),
          checkpointRef: {},
        });

        const imgCard: A2UIV1Message = {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_snap_img'),
            rootComponentId: 'img_1',
            components: [
              {
                id: 'img_1',
                component: 'media_generation',
                props: {
                  mediaKind: 'image',
                  status: 'GENERATING',
                  executionId: seeded.executionId,
                  promptSummary: '海报图',
                  compliancePassed: true,
                },
              },
            ],
          },
        };
        const vidCard: A2UIV1Message = {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_snap_vid'),
            rootComponentId: 'vid_1',
            components: [
              {
                id: 'vid_1',
                component: 'media_generation',
                props: {
                  mediaKind: 'video',
                  status: 'AWAITING_CONFIRM',
                  approvalId: approvedId,
                  promptSummary: '窗口期视频',
                  canDecide: true,
                  compliancePassed: true,
                },
              },
            ],
          },
        };
        await agentEventRepository.appendEventsAtomic(tx, tenantA, {
          sessionId: seeded.sessionId,
          threadId: seeded.threadId,
          turnId: seeded.turnId,
          events: [
            { eventType: 'user/message', payloadJson: { text: '生成素材' } },
            { eventType: 'assistant/message', payloadJson: { text: '已提交生成任务' } },
            { eventType: 'a2ui/surface', payloadJson: { message: imgCard } },
            { eventType: 'a2ui/surface', payloadJson: { message: vidCard } },
          ],
        });
      });

      // 验证快照批量水合
      const snapSvc = createAgentSessionSnapshotService({
        db: dbHandle.db,
        fileQueryPort: {
          findByIds: vi.fn().mockResolvedValue([]),
          getSignedDownloadUrl: vi.fn(),
        } as unknown as Parameters<typeof createAgentSessionSnapshotService>[0]['fileQueryPort'],
      });
      const { snapshot } = await snapSvc.buildSessionSnapshot(ctxA, seeded.session);
      const assistant = snapshot.messages.find((m) => m.role === 'assistant');
      const surfaces = (assistant?.a2uiSurfaces ?? []) as Array<
        Extract<A2UIV1Message, { updateComponents: unknown }>
      >;
      const imgProps = surfaces.find((s) => s.updateComponents.surfaceId === 'sfc_snap_img')!
        .updateComponents.components[0]!.props as Record<string, unknown>;
      const vidProps = surfaces.find((s) => s.updateComponents.surfaceId === 'sfc_snap_vid')!
        .updateComponents.components[0]!.props as Record<string, unknown>;

      expect(imgProps['status']).toBe('COMPLETED');
      expect(imgProps['chargedPoints']).toBe(12);
      expect(vidProps['status']).toBe('GENERATING');
      expect(vidProps['canDecide']).toBe(false);
      expect(approvedId).toBeTruthy();

      // 验证 P1-1：decideApproval(REJECTED) 落盘 card/state_updated 为 cardKind='media_generation' + mediaPatch(CANCELLED)
      const hitlSvc = createAgentHitlService({
        db: dbHandle.db,
        redis: redis.client,
        complianceGuard: {
          assertClean: vi.fn(),
        } as unknown as Parameters<typeof createAgentHitlService>[0]['complianceGuard'],
        toolGovernanceRegistry: {
          getRule: vi.fn().mockReturnValue(undefined),
        } as unknown as Parameters<typeof createAgentHitlService>[0]['toolGovernanceRegistry'],
        workerClient: {
          resumeApproval: vi.fn(),
        } as unknown as Parameters<typeof createAgentHitlService>[0]['workerClient'],
        logger,
      });

      await hitlSvc.decideApproval(ctxA, pendingId, {
        decision: 'REJECTED',
        reason: '暂不需要生成',
        idempotencyKey: `reject:${pendingId}`,
      });

      const allEvents = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        agentEventRepository.listBySessionAfterSeq(tx, tenantA, seeded.sessionId, 0, 50),
      );
      const rejectCardEvent = allEvents.find(
        (e) =>
          e.eventType === 'card/state_updated' &&
          (e.payloadJson as Record<string, unknown>)['refId'] === pendingId,
      );
      expect(rejectCardEvent).toBeDefined();
      const rejectPayload = rejectCardEvent!.payloadJson as Record<string, unknown>;
      expect(rejectPayload['cardKind']).toBe('media_generation');
      expect(rejectPayload['status']).toBe('REJECTED');
      expect(rejectPayload['mediaPatch']).toMatchObject({
        status: 'CANCELLED',
        chargedPoints: 0,
      });
    });
  },
);
