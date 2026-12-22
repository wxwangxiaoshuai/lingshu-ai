import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type DfaRuleEntry,
} from '@lingshu/compliance';
import { createMockTencentCosAdapter, type MockTencentCosHandle } from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisAgentCoordinator } from '@lingshu/agent-runtime';
import type { KbSearchPort } from '@lingshu/kb';
import type { ChatStreamChunk, ChatStreamRequest, ModelRuntimeClient } from '@lingshu/model-runtime';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  AGENT_KERNEL_INVARIANTS,
  HandoffPacketSchema,
  IdFactory,
  RedisKeys,
  type AgentRunId,
  type ComplianceWordId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { loadAgentWorkerEnv } from './config/env.js';
import { buildAgentWorkerApp, type AgentWorkerApp } from './worker-app.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const watchdogMs = AGENT_KERNEL_INVARIANTS.SESSION_LOCK_RENEW_INTERVAL_MS;
const waitForCancellationMs = watchdogMs + 3_000;

function waitForAbort(signal: AbortSignal | undefined, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function pollUntil<T>(fn: () => Promise<T | null>, predicate: (v: T | null) => boolean, timeoutMs = 4000): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (predicate(val)) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  return fn();
}

describe('972 apps/agent-worker 真实 buildAgentWorkerApp 真机集成测试（CR-02/CR-03/CR-05/CR-06/AC-05/AC-06/AC-10）',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let workerApp: AgentWorkerApp;
    let mockCos: MockTencentCosHandle;
    let tenantId: TenantId;
    let userId: UserId;
    let capturedPrompts: string[] = [];
    let fixturePhase: string | null = null;

    const internalToken = 'test-worker-internal-token-32-chars-min';
    const logger = createLogger('test-worker-e2e', 'silent');

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-worker-e2e', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      mockCos = createMockTencentCosAdapter();
      tenantId = IdFactory.tenant();
      userId = IdFactory.user();
      // 932 P0-1/P1-1：turn-poller 实时回查 users 表并执行 Fail-Closed 鉴权，夹具需写入真实 ACTIVE 老板账号并在 afterAll 清理。
      {
        const seedClient = await dbHandle.pool.connect();
        try {
          await seedClient.query('BEGIN');
          await seedClient.query("SELECT set_config('app.is_platform_admin', 'true', true)");
          await seedClient.query(
            `INSERT INTO users (id, tenant_id, mobile, display_name, password_hash, role, status) VALUES ($1, $2, $3, '测试老板', 'test_hash', 'tenant_owner', 'ACTIVE')`,
            [userId, tenantId, `139${String(Date.now()).slice(-8)}`],
          );
          await seedClient.query('COMMIT');
        } catch (err) {
          await seedClient.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          seedClient.release();
        }
      }

      const blockRules: DfaRuleEntry[] = [
        {
          wordId: 'cw_block_1' as ComplianceWordId,
          word: '绝对第一',
          normalizedWord: '绝对第一',
          matchMode: 'CONTAINS',
          safePhrases: [],
          severity: 'BLOCK',
          allowTenantWhitelist: false,
          layer: 'PLATFORM_BASE',
          category: '广告法极限词',
          legalBasis: '广告法第九条',
          suggestedReplacement: null,
        },
      ];

      const complianceGuard = createComplianceGuardService({
        snapshotCache: createVersionedSnapshotCache({
          redis: redisHandle.client,
          logger,
          loader: {
            async load() {
              return {
                rules: blockRules,
                activeWhitelist: new Set<string>(),
                evolvedReplacements: new Map<string, string>(),
                reachStartMinute: 480,
                reachEndMinute: 1320,
              };
            },
          },
        }),
        logger,
      });

      const kbSearchPort: KbSearchPort = {
        async search(_ctx, input) {
          if (input.query.includes('[SLOW_TOOL]')) {
            fixturePhase = 'DURING_TOOL';
            await new Promise((r) => setTimeout(r, 4_000));
          }
          return {
            chunks: [
              {
                chunkId: 'chk_1' as never,
                documentId: 'doc_1' as never,
                kbId: 'kb_1' as never,
                documentTitle: '门店运营手册',
                headingPath: '促销规范',
                content: '开业活动合规话术参考',
                score: 0.92,
                source: 'HYBRID',
              },
            ],
            totalMatched: 1,
            contextText: '开业活动合规话术参考',
            truncated: false,
          } as never;
        },
      };

      const modelRuntime = {
        chat: {
          async invoke() {
            return {
              text: '异步语义标题',
              toolCalls: [],
              meta: {
                invocationId: 'inv_t',
                modelKey: 'mock.fast',
                protocol: 'openai_chat',
                routingMode: 'auto_tier',
                resolvedTier: 'fast',
                tierDecisionSource: 'rule_engine',
                usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 5, reasoningTokens: 0 },
                latencyMs: 5,
                chargedPoints: 1,
                costCnyMicros: 100,
                attempts: [],
              },
            };
          },
          async *stream(_ctx: TenantContext, req: ChatStreamRequest): AsyncIterable<ChatStreamChunk> {
            const lastMsg = req.messages[req.messages.length - 1];
            const lastText = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
            capturedPrompts.push(lastText);

            // 1. 首字前等待（用于测试 BEFORE_FIRST_TOKEN 实时取消）
            if (lastText.includes('[WAIT_BEFORE_FIRST_TOKEN]')) {
              fixturePhase = 'BEFORE_FIRST_TOKEN';
              await waitForAbort(req.signal, waitForCancellationMs);
              yield { type: 'text-delta', delta: '不应到达' };
              return;
            }

            // 2. 流式输出中等待（用于测试 DURING_STREAMING 实时取消）
            if (lastText.includes('[WAIT_DURING_STREAMING]')) {
              yield { type: 'text-delta', delta: '已吐出首字...' };
              fixturePhase = 'DURING_STREAMING';
              await waitForAbort(req.signal, waitForCancellationMs);
              yield { type: 'text-delta', delta: '尾段' };
              return;
            }

            // 3. 触发慢工具调用（用于测试 DURING_TOOL 实时取消）
            const hasToolResult = req.messages.some((m) => m.role === 'tool');
            if (lastText.includes('[SLOW_TOOL_CALL]') && !hasToolResult) {
              // 将慢工具放到真实 Watchdog 检查周期附近，确保取消被观察时工具仍在运行。
              await new Promise(resolve => setTimeout(resolve, watchdogMs - 2_000));
              yield { type: 'reasoning-delta', delta: '调用知识库检索' };
              yield {
                type: 'tool-call',
                toolCall: {
                  toolCallId: 'tc_slow_1',
                  toolName: 'kb_search',
                  args: { query: '[SLOW_TOOL] 门店话术' },
                },
              };
              yield {
                type: 'finish',
                text: '',
                reasoningText: '调用知识库检索',
                toolCalls: [{ toolCallId: 'tc_slow_1', toolName: 'kb_search', args: { query: '[SLOW_TOOL] 门店话术' } }],
                meta: {
                  invocationId: 'inv_st1',
                  modelKey: 'mock.default',
                  protocol: 'openai_chat',
                  routingMode: 'auto_tier',
                  resolvedTier: 'fast',
                  tierDecisionSource: 'rule_engine',
                  usage: { inputUncachedTokens: 20, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 0 },
                  latencyMs: 5,
                  chargedPoints: 2,
                  costCnyMicros: 200,
                  attempts: [],
                },
              };
              return;
            }

            // 4. 步骤检查点恢复测试：Step 1 调快工具，Step 2 流式等待被中止
            if (lastText.includes('[CHECKPOINT_ABORT]') && !hasToolResult) {
              yield {
                type: 'tool-call',
                toolCall: {
                  toolCallId: 'tc_cp_1',
                  toolName: 'kb_search',
                  args: { query: '开业话术' },
                },
              };
              yield {
                type: 'finish',
                text: '',
                toolCalls: [{ toolCallId: 'tc_cp_1', toolName: 'kb_search', args: { query: '开业话术' } }],
                meta: {
                  invocationId: 'inv_cp1',
                  modelKey: 'mock.default',
                  protocol: 'openai_chat',
                  routingMode: 'auto_tier',
                  resolvedTier: 'fast',
                  tierDecisionSource: 'rule_engine',
                  usage: { inputUncachedTokens: 20, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 0 },
                  latencyMs: 5,
                  chargedPoints: 2,
                  costCnyMicros: 200,
                  attempts: [],
                },
              };
              return;
            }
            if (hasToolResult && req.messages.some((m) => typeof m.content === 'string' && m.content.includes('[CHECKPOINT_ABORT]')) && !lastText.includes('[RESUME_AFTER_CP]')) {
              yield { type: 'text-delta', delta: '工具已完成，正在生成总结...' };
              fixturePhase = 'CHECKPOINT_STREAMING';
              await waitForAbort(req.signal, waitForCancellationMs);
              return;
            }

            // 5. 输出包含 BLOCK 违禁极限词（用于验证 BUFFER_BEFORE_SEND COS 归档不透出违禁原文）
            const reply = lastText.includes('[BLOCK_OUTPUT]')
              ? '本店产品全网绝对第一，闭眼冲！'
              : hasToolResult
                ? '已继承历史工具结果并完成回复。'
                : '已完成处理。';
            yield { type: 'text-delta', delta: reply };
            yield {
              type: 'finish',
              text: reply,
              toolCalls: [],
              meta: {
                invocationId: 'inv_ok',
                modelKey: 'mock.default',
                protocol: 'openai_chat',
                routingMode: 'auto_tier',
                resolvedTier: 'fast',
                tierDecisionSource: 'rule_engine',
                usage: { inputUncachedTokens: 30, inputCachedTokens: 10, cacheWriteTokens: 0, outputTokens: 15, reasoningTokens: 0 },
                latencyMs: 10,
                chargedPoints: 3,
                costCnyMicros: 300,
                attempts: [],
              },
            };
          },
        },
      } as unknown as ModelRuntimeClient;

      const workerEnv = loadAgentWorkerEnv({
        NODE_ENV: 'test',
        DATABASE_URL: testDbUrl!,
        REDIS_URL: testRedisUrl!,
        LOG_LEVEL: 'silent',
        AGENT_WORKER_HOST: '127.0.0.1',
        AGENT_WORKER_PORT: '0',
        AGENT_INTERNAL_TOKEN: internalToken,
        TENCENT_COS_MODE: 'mock',
      });

      workerApp = await buildAgentWorkerApp({
        env: workerEnv,
        modelRuntime,
        kbSearchPort,
        complianceGuard,
        storageProviderOverride: mockCos.adapter,
        logger,
      });
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      if (workerApp) await workerApp.close();
      if (dbHandle && tenantId) {
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
          for (const tbl of [
            'agent_thread_states',
            'agent_ledger_entries',
            'agent_events',
            'agent_runs',
            'agent_turns',
            'agent_threads',
            'agent_sessions',
            'storage_files',
            'users',
          ]) {
            await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
          }
          await client.query('COMMIT');
        } catch {
          await client.query('ROLLBACK').catch(() => {});
        } finally {
          client.release();
        }
      }
      if (redisHandle && tenantId) {
        const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
      }
      if (redisHandle) await redisHandle.close();
      if (dbHandle) await dbHandle.close();
    });

    it('rejects default AGENT_INTERNAL_TOKEN and default MODEL_CREDENTIAL_SECRET in production (CR-05)', () => {
      expect(() =>
        loadAgentWorkerEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://localhost/db',
          REDIS_URL: 'redis://localhost:6379/0',
        }),
      ).toThrow(/AGENT_INTERNAL_TOKEN/);

      expect(() =>
        loadAgentWorkerEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://localhost/db',
          REDIS_URL: 'redis://localhost:6379/0',
          AGENT_INTERNAL_TOKEN: 'prod-unique-agent-internal-token-64chars-ok',
        }),
      ).toThrow(/MODEL_CREDENTIAL_SECRET/);
    });

    it('accurately records USER_ABORTED + abortTiming across BEFORE_FIRST_TOKEN, DURING_STREAMING, and DURING_TOOL via real Redis Watchdog (CR-02)', async () => {
      const coordinator = createRedisAgentCoordinator(redisHandle.client);

      const cases: Array<{
        readonly tag: string;
        readonly expectedTiming: 'BEFORE_FIRST_TOKEN' | 'DURING_STREAMING' | 'DURING_TOOL';
      }> = [
        { tag: '[WAIT_BEFORE_FIRST_TOKEN]', expectedTiming: 'BEFORE_FIRST_TOKEN' },
        { tag: '[WAIT_DURING_STREAMING]', expectedTiming: 'DURING_STREAMING' },
        { tag: '[SLOW_TOOL_CALL]', expectedTiming: 'DURING_TOOL' },
      ];

      for (const c of cases) {
        fixturePhase = null;
        const sessionId = IdFactory.session();
        const receipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
          const session = await agentSessionRepository.create(tx, tenantId, {
            id: sessionId,
            createdBy: userId,
            title: `取消测试_${c.expectedTiming}`,
          });
          const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
            sessionId: session.id as SessionId,
            agentCode: session.agentCode,
          });
          return agentTurnRepository.intakeMessage(tx, tenantId, {
            sessionId,
            thread,
            triggeredBy: userId,
            actorRole: 'tenant_owner',
            traceId: IdFactory.trace(),
            clientRequestId: `cancel_case_${IdFactory.trace()}`,
            content: c.tag,
            fileIds: [],
          });
        });

        await coordinator.publishTurnWake(receipt.turnId);
        await workerApp.triggerPoll();

        const runningRun = await pollUntil(
          () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.listBySession(tx, tenantId, sessionId, 1)),
          (rows) => (rows?.length ?? 0) > 0,
        );
        const runId = runningRun![0]!.id as AgentRunId;

        expect(await pollUntil(async () => fixturePhase, phase => phase === c.expectedTiming, waitForCancellationMs)).toBe(c.expectedTiming);
        await coordinator.requestCancel({ tenantId, sessionId, runId });

        const finalRow = await pollUntil(
          () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.findById(tx, tenantId, runId)),
          (row) => row !== null && row.status !== 'RUNNING',
          waitForCancellationMs,
        );
        expect(finalRow?.status).toBe('ABORTED');
        expect(finalRow?.turnEndReason).toBe('USER_ABORTED');
        expect(finalRow?.abortTiming).toBe(c.expectedTiming);
        if (c.expectedTiming === 'DURING_TOOL') {
          expect(finalRow?.toolErrorCount).toBe(0);
        }
      }
    }, 45_000);

    it('redacts BLOCK output in PG events under BUFFER_BEFORE_SEND mode (CR-03)', async () => {
      const ctx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId,
        userId,
        role: 'tenant_owner',
      };
      const launched = await workerApp.launcher.launchHeadless({
        ctx,
        userMessage: '[BLOCK_OUTPUT] 帮我写一句广告语',
        spawnSource: 'HEADLESS_API',
        policy: { outputComplianceMode: 'BUFFER_BEFORE_SEND' },
      });

      expect(launched.turnEndReason).toBe('COMPLETED');
      expect(launched.finalText).not.toContain('绝对第一');
      expect(launched.finalText.length).toBeGreaterThan(0);

      const events = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentEventRepository.listBySessionAfterSeq(tx, tenantId, launched.sessionId, 0),
      );
      expect(events.length).toBeGreaterThan(0);
      const assistantTexts = events
        .filter((e) => e.eventType === 'assistant/message')
        .map((e) => String((e.payloadJson as Record<string, unknown>)['text'] ?? ''));
      expect(assistantTexts.join(' ')).not.toContain('绝对第一');
    });

    it('launches headless with HandoffPacket + lineage, enforces lock/slot, and releases cleanly (CR-06 / AC-10)', async () => {
      capturedPrompts = [];
      const parentSessionId = IdFactory.session();
      const rootTraceId = IdFactory.trace();
      const handoffId = IdFactory.handoff();
      const packet = HandoffPacketSchema.parse({
        handoffId,
        tenantId,
        sessionId: parentSessionId,
        type: 'DELEGATION',
        status: 'CREATED',
        rootTraceId,
        parentHandoffId: null,
        hopCount: 1,
        visitedAgents: ['orchestrator', 'acquisition'],
        idempotencyKey: `ho_idem_${handoffId}`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        routing: { fromAgentCode: 'orchestrator', toAgentCode: 'acquisition', priority: 'HIGH' },
        brief: {
          goal: '产出清明档期门店拉新文案',
          factsSummary: '主推春季新品套餐，客单价 88 元',
          constraints: ['严禁出现广告法极限词'],
          expectedDeliverable: '3 条朋友圈短文案',
        },
        refs: { leadIds: ['lead_001'] },
        governance: {
          agentAccessDecision: 'ALLOWED',
          hitlLevel: 'L1_AUTO',
          creditBudgetCap: 80,
        },
      });

      const ctx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId,
        userId,
        role: 'tenant_owner',
      };
      const res = await workerApp.launcher.launchHeadless({
        ctx,
        agentCode: 'acquisition',
        userMessage: '请按交接简报执行',
        spawnSource: 'HANDOFF',
        lineage: {
          parentSessionId,
          rootSessionId: parentSessionId,
          rootTraceId,
          handoffId,
          leadId: 'lead_001',
        },
        handoffPacket: packet,
      });

      expect(res.turnEndReason).toBe('COMPLETED');
      expect(capturedPrompts.some((p) => p.includes('清明档期门店拉新文案') && p.includes('lead_001'))).toBe(true);

      // 校验谱系字段落库与并发槽释放
      const sess = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentSessionRepository.findById(tx, tenantId, res.sessionId),
      );
      expect(sess?.spawnSource).toBe('HANDOFF');
      expect(sess?.parentSessionId).toBe(parentSessionId);
      expect(sess?.handoffId).toBe(handoffId);
      expect(sess?.leadId).toBe('lead_001');
      expect(await redisHandle.client.zscore(RedisKeys.agentTenantConcurrency(tenantId), res.runId)).toBeNull();
    });

    it('preserves tool step checkpoint on mid-run abort and resumes seamlessly in next run (AC-06)', async () => {
      const coordinator = createRedisAgentCoordinator(redisHandle.client);
      const sessionId = IdFactory.session();
      const receipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const session = await agentSessionRepository.create(tx, tenantId, {
          id: sessionId,
          createdBy: userId,
          title: '检查点中断续聊测试',
        });
        const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
          sessionId: session.id as SessionId,
          agentCode: session.agentCode,
        });
        return agentTurnRepository.intakeMessage(tx, tenantId, {
          sessionId,
          thread,
          triggeredBy: userId,
          actorRole: 'tenant_owner',
          traceId: IdFactory.trace(),
          clientRequestId: `cp_req_${IdFactory.trace()}`,
          content: '[CHECKPOINT_ABORT] 查询开业话术',
          fileIds: [],
        });
      });

      await coordinator.publishTurnWake(receipt.turnId);
      await workerApp.triggerPoll();

      const runs = await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.listBySession(tx, tenantId, sessionId, 1)),
        (rows) => (rows?.length ?? 0) > 0,
      );
      const run1 = runs![0]!.id as AgentRunId;

      // 等待真实工具检查点写入并进入第 2 步，再通过 Redis 请求取消。
      expect(await pollUntil(async () => fixturePhase, phase => phase === 'CHECKPOINT_STREAMING', waitForCancellationMs)).toBe('CHECKPOINT_STREAMING');
      await coordinator.requestCancel({ tenantId, sessionId, runId: run1 });

      const r1Row = await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.findById(tx, tenantId, run1)),
        (row) => row !== null && row.status !== 'RUNNING',
        waitForCancellationMs,
      );
      expect(r1Row?.status).toBe('ABORTED');

      // 在同一会话发起 Run 2：无需重跑工具，直接继承检查点历史中的 tool/result
      const res2 = await workerApp.launcher.launchHeadless({
        ctx: { traceId: IdFactory.trace(), tenantId, userId, role: 'tenant_owner' },
        sessionId,
        userMessage: '[RESUME_AFTER_CP] 基于刚才查到的结果总结',
        spawnSource: 'USER_CHAT',
      });
      expect(res2.turnEndReason).toBe('COMPLETED');
      expect(res2.finalText).toContain('已继承历史工具结果');
    }, 20_000);

    it('immediately fails queued turn with AUTH_FORBIDDEN when triggering user no longer exists (P0-1)', async () => {
      const coordinator = createRedisAgentCoordinator(redisHandle.client);
      const sessionId = IdFactory.session();
      const missingUserId = IdFactory.user();
      let threadId = '';
      const receipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const session = await agentSessionRepository.create(tx, tenantId, {
          id: sessionId,
          createdBy: userId,
          title: '鉴权拦截不卡 RUNNING 回归测试',
        });
        const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
          sessionId: session.id as SessionId,
          agentCode: session.agentCode,
        });
        threadId = thread.id;
        return agentTurnRepository.intakeMessage(tx, tenantId, {
          sessionId,
          thread,
          triggeredBy: missingUserId,
          actorRole: 'tenant_owner',
          traceId: IdFactory.trace(),
          clientRequestId: `auth_fail_${IdFactory.trace()}`,
          content: '已被删除账号发起的排队任务',
          fileIds: [],
        });
      });

      await coordinator.publishTurnWake(receipt.turnId);
      await workerApp.triggerPoll();

      const failedTurn = await pollUntil(
        () =>
          withTenantTransaction(dbHandle.db, tenantId, (tx) =>
            agentTurnRepository.findById(tx, tenantId, receipt.turnId),
          ),
        (row) => row !== null && row.status === 'FAILED',
        5_000,
      );
      expect(failedTurn?.status).toBe('FAILED');
      expect(failedTurn?.errorCode).toBe('AUTH_FORBIDDEN');

      const threadRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentThreadRepository.findById(tx, tenantId, threadId as never),
      );
      expect(threadRow?.activeTurnId).toBeNull();
    }, 15_000);
  },
);
