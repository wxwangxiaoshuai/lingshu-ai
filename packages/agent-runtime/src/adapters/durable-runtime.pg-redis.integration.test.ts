import { commitAfterHeartbeat, requireDurableGuardActive } from './turn-lease.js';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  createDbPool,
  modelInvocationLogRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createLogger,
  IdFactory,
  PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { projectDisplayMessages } from '../core/session-format.js';
import { createCoreToolPlane } from '../core/tool-plane.js';
import { runDeterministicTurnRecovery } from '../core/turn-recovery.js';
import { createModelRecoveryAdapter } from './model-recovery.adapter.js';
import { createPgDurableStore } from './pg-durable-store.adapter.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const logger = createLogger('test-durable-runtime-pg');

describe('Feature 963 Durable Runtime L1+L2 real PG 16 integration (AC-02 ~ AC-08)', () => {
  let dbHandle: DbPoolHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
  };
  let failCosUploads = false;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  async function cleanupTenantTables() {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      await client.query('DELETE FROM model_invocation_logs WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_thread_states WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tenantId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  afterEach(async () => {
    failCosUploads = false;
    await cleanupTenantTables();
  });

  afterAll(async () => {
    // 测试数据零残留：按测试租户彻底清理全部相关表（含真实表名 storage_files）
    await cleanupTenantTables();
    await dbHandle.close();
  });

  function buildDurableStore() {
    const mockCos = createMockTencentCosAdapter();
    const wrappedAdapter: StorageProviderPort = {
      ...mockCos.adapter,
      async putObjectStream(req) {
        if (failCosUploads) throw new Error('INJECTED_COS_OUTAGE');
        return mockCos.adapter.putObjectStream(req);
      },
    };
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(wrappedAdapter);
    const policyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });
    return createPgDurableStore({ db: dbHandle.db, fileService, fileQueryPort, logger });
  }

  it('AC-02 & AC-08: commits events+ledger+threadState atomically, enforces >64KB COS Spill fail-closed & CAS conflict rollback', async () => {
    const durableStore = buildDurableStore();
    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();

    const { threadId, turnId } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: '三表原子与 Spill 测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
      });
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: ctx.traceId,
        clientRequestId: `ac02_${IdFactory.trace()}`,
        content: '测试原子提交',
        fileIds: [],
      });
      return { threadId: receipt.threadId as AgentThreadId, turnId: receipt.turnId as AgentTurnId };
    });

    const fencingToken = await withTenantTransaction(dbHandle.db, tenantId, tx =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, { turnId, workerId: 'spill', leaseTtlMs: 30000 }));
    // 1. 正常三表原子提交（含 >64KB COS Spill + ThreadState CAS revision=0 -> 1）
    const hugeText = 'A'.repeat(70_000);
    const entryId = IdFactory.agentLedgerEntry();
    let checks = 0;
    let renewal: Promise<boolean> | undefined;
    const commitRes = await durableStore.commitMilestone(ctx, {
      guard: {
        signal: new AbortController().signal,
        checkLocal() {
          if (++checks !== 2) return 'active';
          // 事务尾启动真实更新，等里程碑回滚释放共享锁后再确认。
          renewal = withTenantTransaction(dbHandle.db, tenantId, tx =>
            agentTurnRepository.renewTurnLease(tx, tenantId, { turnId, workerId: 'spill', fencingToken, leaseTtlMs: 30000 }));
          return 'paused';
        },
        async checkpoint() {
          if (renewal) expect(await renewal).toBe(true);
        },
      },
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [{ type: 'assistant/message', payload: { text: hugeText } }],
      ledgerMutations: [
        {
          entryId,
          create: {
            stepSeq: 1,
            entryKind: 'LLM_STEP',
            idempotencyKey: `turn:${turnId}:llm:step:1`,
            status: 'COMPLETED',
          },
          resultJson: { text: hugeText },
          bindAppliedToEventIndex: 0,
        },
      ],
      threadStateMutations: [
        { namespace: 'workflow', expectedRevision: 0, stateJson: { step: 'drafted' } },
      ],
    });
    expect(checks).toBeGreaterThanOrEqual(4);
    expect(commitRes.assignedSeqs).toEqual([1]);
    expect(commitRes.updatedRevisions['workflow']).toBe(1);

    // 验证 PG 存的是 __spilled 指针，loadContextFromPg 能完整回读 70KB 明文
    const rawEvents = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
    );
    expect((rawEvents[0]?.payloadJson as Record<string, unknown>)['__spilled']).toBe(true);
    const loaded = await durableStore.loadContextFromPg(ctx, { sessionId, threadId });
    expect(String(loaded.events[0]?.data['text'] ?? '').length).toBe(70_000);

    // 2. COS Spill 故障：必须在事务外直接抛错，零 PG 写入
    failCosUploads = true;
    await expect(
      durableStore.commitMilestone(ctx, {
        sessionId,
        threadId,
        turnId,
        runId,
        fencingToken,
        events: [{ type: 'assistant/message', payload: { text: 'B'.repeat(70_000) } }],
        ledgerMutations: [],
      }),
    ).rejects.toThrow(/INJECTED_COS_OUTAGE/);
    failCosUploads = false;

    const afterSpillFail = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
    );
    expect(afterSpillFail).toHaveLength(1);

    // 3. ThreadState CAS 冲突（期望 revision=0 而实际已是 1）：触发全事务回滚，事件与账本零部分写
    await expect(
      durableStore.commitMilestone(ctx, {
        sessionId,
        threadId,
        turnId,
        runId,
        fencingToken,
        events: [{ type: 'assistant/message', payload: { text: 'should rollback' } }],
        ledgerMutations: [],
        threadStateMutations: [
          { namespace: 'workflow', expectedRevision: 0, stateJson: { step: 'conflict' } },
        ],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_THREAD_STATE_CONFLICT' });

    const afterCasFail = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
    );
    expect(afterCasFail).toHaveLength(1);
    const stateRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadStateRepository.getByNamespace(tx, tenantId, threadId, 'workflow'),
    );
    expect(stateRow?.revision).toBe(1);

    // 终态落库后、提交前发生续期，首次事务必须整体撤销，再由同代次提交。
    let attempts = 0;
    const guard = {
      signal: new AbortController().signal,
      checkLocal: () => attempts === 1 && renewal ? 'paused' as const : 'active' as const,
      async checkpoint() {
        if (renewal) expect(await renewal).toBe(true);
        renewal = undefined;
      },
    };
    await commitAfterHeartbeat(guard, () => withTenantTransaction(dbHandle.db, tenantId, async tx => {
      attempts++;
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId, fencingToken, targetStatus: 'COMPLETED',
      });
      if (attempts === 1) renewal = withTenantTransaction(dbHandle.db, tenantId, dbTx =>
        agentTurnRepository.renewTurnLease(dbTx, tenantId, { turnId, fencingToken, workerId: 'spill', leaseTtlMs: 30000 }));
      requireDurableGuardActive(guard);
    }));
    expect(attempts).toBe(2);
    const completed = await withTenantTransaction(dbHandle.db, tenantId, tx =>
      agentTurnRepository.findById(tx, tenantId, turnId));
    expect(completed?.status).toBe('COMPLETED');
  });

  it('940: 转存后丢失资格只回收未引用对象，暂停待确认不得误删', async () => {
    const durableStore = buildDurableStore();
    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();
    const { threadId, turnId } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId, createdBy: userId, title: '转存回收测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId, agentCode: 'orchestrator',
      });
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId, thread, triggeredBy: userId, actorRole: 'tenant_owner',
        traceId: ctx.traceId, clientRequestId: `spill940_${IdFactory.trace()}`,
        content: '测试失权回收', fileIds: [],
      });
      return { threadId: receipt.threadId as AgentThreadId, turnId: receipt.turnId as AgentTurnId };
    });
    const fencingToken = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, { turnId, workerId: 'spill940', leaseTtlMs: 30000 }));

    const pausedGuard = {
      signal: new AbortController().signal,
      checkLocal: () => 'paused' as const,
      checkpoint: async () => undefined,
    };
    await expect(durableStore.commitMilestone(ctx, {
      sessionId, threadId, turnId, runId, fencingToken, guard: pausedGuard,
      events: [{ type: 'assistant/message', payload: { text: 'P'.repeat(70_000) } }],
      ledgerMutations: [],
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
    const queryAsPlatform = async (sql: string, params: unknown[]) => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        const result = await client.query(sql, params);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    };
    const pausedFiles = await queryAsPlatform(
      `SELECT status FROM storage_files WHERE tenant_id = $1 AND biz_scene = 'payload_spill'`,
      [tenantId],
    );
    expect(pausedFiles.rows.some((row: { status: string }) => row.status === 'CONFIRMED')).toBe(true);
    await queryAsPlatform(
      'UPDATE agent_turns SET lease_fencing_token = lease_fencing_token + 1 WHERE tenant_id = $1 AND id = $2',
      [tenantId, turnId],
    );

    await expect(durableStore.commitMilestone(ctx, {
      sessionId, threadId, turnId, runId, fencingToken,
      events: [{ type: 'assistant/message', payload: { text: 'L'.repeat(70_000) } }],
      ledgerMutations: [],
    })).rejects.toMatchObject({ code: 'AGENT_TURN_FENCING_LOST' });

    const lostFiles = await queryAsPlatform(
      `SELECT status FROM storage_files WHERE tenant_id = $1 AND biz_scene = 'payload_spill' ORDER BY created_at`,
      [tenantId],
    );
    expect(lostFiles.rows.some((row: { status: string }) => row.status === 'DELETED')).toBe(true);
    const events = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
    );
    expect(events).toHaveLength(0);
  });

  it('AC-03: enforces COALESCE_NEXT 10-segment cap sealing, idempotency, and zero lost messages on claim race', async () => {
    const sessionId = IdFactory.session();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: '私域防抖测试',
      });
      await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
        intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
      });
    });

    const sendOne = (reqId: string, content: string) =>
      withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
          sessionId,
          agentCode: 'orchestrator',
          intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
        });
        return agentTurnRepository.intakeMessage(tx, tenantId, {
          sessionId,
          thread,
          triggeredBy: userId,
          actorRole: 'tenant_owner',
          traceId: ctx.traceId,
          clientRequestId: reqId,
          content,
          fileIds: [],
        });
      });

    // 连续发送 10 条短消息 -> 全部合并到同一个 Turn 并自动封口
    const first = await sendOne('pd_req_1', '消息1');
    expect(first.coalesced).toBe(false);
    for (let i = 2; i <= 10; i++) {
      const r = await sendOne(`pd_req_${i}`, `消息${i}`);
      expect(r.turnId).toBe(first.turnId);
      expect(r.coalesced).toBe(true);
      expect(r.segmentCount).toBe(i);
    }

    // 幂等重放第 5 条片段键 -> 返回原 Turn，不新增
    await expect(sendOne('pd_req_5', '消息5重放')).rejects.toMatchObject({ httpStatus: 409 });
    const dup = await sendOne('pd_req_5', '消息5');
    expect(dup.turnId).toBe(first.turnId);
    expect(dup.segmentCount).toBe(10);

    // 第 11 条消息 -> 必须开新 Turn
    const eleventh = await sendOne('pd_req_11', '第11条开启新Turn');
    expect(eleventh.turnId).not.toBe(first.turnId);
    expect(eleventh.coalesced).toBe(false);
    expect(eleventh.segmentCount).toBe(1);
  });

  it('AC-04, AC-07 & P1-2: 5-worker concurrent claim wins once, FencingToken blocks stale writer, poison fails at max_retries=3', async () => {
    const durableStore = buildDurableStore();
    const sessionId = IdFactory.session();

    const receipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: '并发抢占与毒丸测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'claim_race',
      });
      return agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: ctx.traceId,
        clientRequestId: `ac04_${IdFactory.trace()}`,
        content: '并发抢占测试',
        fileIds: [],
        maxRetries: 2,
      });
    });

    const caps = [{ agentCode: 'claim_race', minStateSchemaVersion: 1, maxStateSchemaVersion: 1 }];
    // 5 个并发 Worker 同时争抢，仅 1 个能认领到该 Turn
    const claims = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        withPlatformAdminTransaction(dbHandle.db, (tx) =>
          agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
            workerId: `w_${n}`,
            leaseTtlMs: 30_000,
            capabilities: caps,
          }),
        ),
      ),
    );
    const won = claims.filter((c) => c.outcome === 'CLAIMED' && c.turn.id === receipt.turnId);
    expect(won).toHaveLength(1);
    const firstToken = Number(won[0]!.outcome === 'CLAIMED' ? won[0]!.turn.leaseFencingToken : 0);
    expect(firstToken).toBe(1);

    // 模拟租约过期，Worker B 接管 -> fencingToken 递增至 2，retryCount = 1，新建 Run 不撞唯一键
    const future = new Date(Date.now() + 60_000);
    const takeover1 = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'w_takeover_1',
        leaseTtlMs: 30_000,
        capabilities: caps,
        now: future,
      }),
    );
    expect(takeover1.outcome).toBe('CLAIMED');
    if (takeover1.outcome === 'CLAIMED') {
      expect(takeover1.turn.id).toBe(receipt.turnId);
      expect(takeover1.isTakeover).toBe(true);
      expect(Number(takeover1.turn.leaseFencingToken)).toBe(2);
      expect(takeover1.turn.retryCount).toBe(1);

      // P1-2：同 Turn 连续两次接管创建 agent_runs 使用 turnId:fencing:N 绝不冲突
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await agentRunRepository.create(tx, tenantId, {
          id: IdFactory.agentRun(),
          sessionId,
          threadId: receipt.threadId,
          turnId: receipt.turnId,
          triggeredBy: userId,
          traceId: ctx.traceId,
          idempotencyKey: `${receipt.turnId}:fencing:1`,
          agentCode: 'orchestrator',
          thinkingMode: 'AUTO',
          outputComplianceMode: 'POST_AUDIT_ANNOTATE',
          maxSteps: 6,
          maxRunCredits: 100,
        });
        await agentRunRepository.create(tx, tenantId, {
          id: IdFactory.agentRun(),
          sessionId,
          threadId: receipt.threadId,
          turnId: receipt.turnId,
          triggeredBy: userId,
          traceId: ctx.traceId,
          idempotencyKey: `${receipt.turnId}:fencing:2`,
          agentCode: 'orchestrator',
          thinkingMode: 'AUTO',
          outputComplianceMode: 'POST_AUDIT_ANNOTATE',
          maxSteps: 6,
          maxRunCredits: 100,
        });
      });
    }

    await expect(withTenantTransaction(dbHandle.db, tenantId, tx =>
      agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: receipt.turnId as AgentTurnId, fencingToken: 1, targetStatus: 'COMPLETED',
      }))).rejects.toMatchObject({ code: 'LEASE_LOST' });

    // 旧 Worker A 持过期的 fencingToken=1 尝试写入 -> 必须被 AGENT_TURN_FENCING_LOST 拒绝
    await expect(
      durableStore.commitMilestone(ctx, {
        sessionId,
        threadId: receipt.threadId,
        turnId: receipt.turnId,
        runId: IdFactory.agentRun() as AgentRunId,
        fencingToken: 1,
        events: [{ type: 'assistant/message', payload: { text: 'stale write' } }],
        ledgerMutations: [],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_TURN_FENCING_LOST' });

    // 第 2 次接管（retryCount=2 == maxRetries=2），再次过期后第 3 次拉取必须触发毒丸保护 FAILED
    const future2 = new Date(future.getTime() + 60_000);
    const takeover2 = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'w_takeover_2',
        leaseTtlMs: 30_000,
        capabilities: caps,
        now: future2,
      }),
    );
    expect(takeover2.outcome).toBe('CLAIMED');
    if (takeover2.outcome === 'CLAIMED') {
      expect(takeover2.turn.id).toBe(receipt.turnId);
    }

    const future3 = new Date(future2.getTime() + 60_000);
    const poison = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'w_takeover_3',
        leaseTtlMs: 30_000,
        capabilities: caps,
        now: future3,
      }),
    );
    expect(poison.outcome).toBe('POISON_FAILED');
    if (poison.outcome === 'POISON_FAILED') {
      expect(poison.turn.id).toBe(receipt.turnId);
      expect(poison.turn.status).toBe('FAILED');
      expect(poison.turn.errorCode).toBe('TURN_MAX_RETRIES_EXCEEDED');
    }
  });

  it('AC-05 & P0-2: real PG dual-worker crash takeover restores DISPATCHED LLM_STEP with zero repeat LLM call & intact display text', async () => {
    const durableStore = buildDurableStore();
    const sessionId = IdFactory.session();
    const runA = IdFactory.agentRun();
    const runB = IdFactory.agentRun();

    const receipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: 'AC-05 真机崩溃接管测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'crash_replay',
      });
      return agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: ctx.traceId,
        clientRequestId: `ac05_${IdFactory.trace()}`,
        content: '请帮我生成开业欢迎语',
        fileIds: [],
      });
    });

    const caps = [{ agentCode: 'crash_replay', minStateSchemaVersion: 1, maxStateSchemaVersion: 1 }];
    // Worker A 认领 Turn（fencingToken=1），写入 user/message 与 DISPATCHED LLM_STEP 后模拟崩溃
    const claimA = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'worker_a_crash',
        leaseTtlMs: 30_000,
        capabilities: caps,
      }),
    );
    expect(claimA.outcome).toBe('CLAIMED');
    if (claimA.outcome !== 'CLAIMED') return;
    expect(claimA.turn.id).toBe(receipt.turnId);

    const llmEntryId = IdFactory.agentLedgerEntry();
    const llmIdemKey = `turn:${receipt.turnId}:llm:step:1`;
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId: receipt.threadId,
      turnId: receipt.turnId,
      runId: runA,
      fencingToken: Number(claimA.turn.leaseFencingToken),
      events: [{ type: 'user/message', payload: { text: '请帮我生成开业欢迎语' } }],
      ledgerMutations: [
        {
          entryId: llmEntryId,
          create: {
            stepSeq: 1,
            entryKind: 'LLM_STEP',
            idempotencyKey: llmIdemKey,
            status: 'DISPATCHED',
          },
        },
      ],
    });

    // 模型侧已完成并将明文响应写入 model_invocation_logs，但 Worker A 在落盘 assistant/message 前崩溃
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelInvocationLogRepository.insert(tx, {
        id: IdFactory.modelInvocation(),
        traceId: ctx.traceId,
        idempotencyKey: llmIdemKey,
        tenantId,
        userId,
        callMode: 'profile',
        capabilityFamily: 'chat.stream',
        resourcePool: 'priority',
        modelKey: 'llm.qwen.max',
        protocol: 'openai_chat',
        fallbackTraceJson: [],
        inputUncachedTokens: 60,
        inputCachedTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 30,
        reasoningTokens: 0,
        totalLatencyMs: 120,
        status: 'SUCCEEDED',
        billingMode: 'COST_ONLY',
        chargedPoints: 0,
        costCnyMicros: 500,
        costUnpriced: false,
        requestPayloadJson: { messages: [{ role: 'user', content: '请帮我生成开业欢迎语' }] },
        responsePayloadJson: { text: '欢迎光临新店开业，全场享专属礼遇！' },
      }),
    );

    // 租约过期后 Worker B 接管（fencingToken=2, isTakeover=true）并执行 5 步确定性恢复
    const claimB = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'worker_b_takeover',
        leaseTtlMs: 30_000,
        capabilities: caps,
        now: new Date(Date.now() + 60_000),
      }),
    );
    expect(claimB.outcome).toBe('CLAIMED');
    if (claimB.outcome !== 'CLAIMED') return;
    expect(claimB.isTakeover).toBe(true);
    expect(claimB.turn.id).toBe(receipt.turnId);
    expect(Number(claimB.turn.leaseFencingToken)).toBe(2);

    const llmRecovery = createModelRecoveryAdapter({ db: dbHandle.db, logger });
    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
      logger,
    });
    const outcome = await runDeterministicTurnRecovery({
      ctx,
      turn: claimB.turn,
      runId: runB,
      agentCode: 'orchestrator',
      fencingToken: Number(claimB.turn.leaseFencingToken),
      durableStore,
      llmRecovery,
      toolPlane,
      signal: new AbortController().signal,
      logger,
    });

    // 零重复调模型，直接收敛为 ALREADY_COMPLETED，且 loopMessages 与 PG 投影正文完整
    expect(outcome.action).toBe('ALREADY_COMPLETED');
    if (outcome.action === 'ALREADY_COMPLETED') {
      expect(outcome.finalPlainText).toBe('欢迎光临新店开业，全场享专属礼遇！');
    }
    expect(outcome.loopMessages.some((m) => m.role === 'assistant' && m.content === '欢迎光临新店开业，全场享专属礼遇！')).toBe(true);

    const loaded = await durableStore.loadContextFromPg(ctx, { sessionId, threadId: receipt.threadId });
    const display = projectDisplayMessages(loaded.events);
    expect(display.some((m) => m.role === 'assistant' && m.content === '欢迎光临新店开业，全场享专属礼遇！')).toBe(true);

    const entries = await durableStore.listTurnLedgerEntries(tenantId, receipt.turnId);
    expect(entries[0]?.status).toBe('COMPLETED');
    expect(entries[0]?.appliedAtEventSeq).not.toBeNull();
  });

  it('D7 / P0-1: model_invocation_logs plaintext payload restores LLM_STEP via (tenant_id, idempotency_key)', async () => {
    const idemKey = `turn:${IdFactory.agentTurn()}:llm:step:1`;
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelInvocationLogRepository.insert(tx, {
        id: IdFactory.modelInvocation(),
        traceId: ctx.traceId,
        idempotencyKey: idemKey,
        tenantId,
        userId,
        callMode: 'profile',
        capabilityFamily: 'chat.stream',
        resourcePool: 'priority',
        modelKey: 'llm.qwen.max',
        protocol: 'openai_chat',
        fallbackTraceJson: [],
        inputUncachedTokens: 100,
        inputCachedTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
        totalLatencyMs: 200,
        status: 'SUCCEEDED',
        billingMode: 'COST_ONLY',
        chargedPoints: 0,
        costCnyMicros: 1000,
        costUnpriced: false,
        requestPayloadJson: { messages: [{ role: 'user', content: '明文问题' }] },
        responsePayloadJson: {
          text: '明文回复结果',
          toolCalls: [{ toolCallId: 'tc_recover_1', toolName: 'kb_search', args: { query: '开业话术' } }],
        },
      }),
    );

    const adapter = createModelRecoveryAdapter({ db: dbHandle.db, logger });
    const found = await adapter.lookupByIdempotencyKey(tenantId, idemKey);
    expect(found.state).toBe('SUCCEEDED');
    if (found.state === 'SUCCEEDED') {
      expect(found.responsePayload.text).toBe('明文回复结果');
      expect(found.responsePayload.toolCalls?.[0]?.toolCallId).toBe('tc_recover_1');
    }
  });
});
