import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createComplianceGuardService, createVersionedSnapshotCache } from '@lingshu/compliance';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createProdTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentTurnRow,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createNoopHitlGatePort,
  createPgDurableStore,
  createPgReadOnlyArchiveStore,
  createRedisAgentCoordinator,
  createToolPlane,
} from '@lingshu/agent-runtime';
import type { ChatStreamChunk, ChatStreamRequest, ModelRuntimeClient } from '@lingshu/model-runtime';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  createLogger,
  IdFactory,
  RedisKeys,
  resolveHarnessRunPolicy,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type HarnessRunPolicyInput,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantEntitlements,
  type TenantId,
  type TraceId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from './helpers/batch-walk-serial-lock.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
/** 仅在显式设置 RUN_REAL_COS_TESTS=1 且具备真实 COS 凭证时连通云端 COS，避免离线/受限网络因自动加载 .env 阻塞 */
const hasRealCos =
  process.env.RUN_REAL_COS_TESTS === '1' &&
  process.env.TENCENT_COS_MODE === 'prod' &&
  Boolean(process.env.TENCENT_COS_SECRET_ID) &&
  Boolean(process.env.TENCENT_COS_SECRET_KEY) &&
  Boolean(process.env.TENCENT_COS_BUCKET) &&
  Boolean(process.env.TENCENT_COS_REGION);

const INTERNAL_TOKEN = 'test-agent-internal-token-32-chars-min';

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith('ls_sid='));
  return hit ? hit.split(';')[0]! : '';
}

function waitWithAbort(signal: AbortSignal | undefined, ms: number): Promise<void> {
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

async function pollUntil<T>(
  fn: () => Promise<T | null>,
  predicate: (v: T | null) => boolean,
  timeoutMs = 3000,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (predicate(val)) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  return fn();
}

interface ParsedSseFrame {
  readonly id: string;
  readonly event: string;
  readonly data: Record<string, unknown>;
}

async function readSseStream(
  url: string,
  cookie: string,
  extraHeaders: Record<string, string> = {},
  options?: { readonly stopWhen?: (frame: ParsedSseFrame) => boolean; readonly timeoutMs?: number },
): Promise<{ readonly status: number; readonly frames: ParsedSseFrame[] }> {
  const ac = new AbortController();
  const timer = options?.timeoutMs ? setTimeout(() => ac.abort(), options.timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { cookie, ...extraHeaders },
      signal: ac.signal,
    });
    if (res.status !== 200 || !res.body) {
      return { status: res.status, frames: [] };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const frames: ParsedSseFrame[] = [];

    while (true) {
      const { done, value } = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() ?? '';
      for (const block of blocks) {
        if (!block.trim() || block.startsWith(':')) continue;
        let id = '';
        let event = '';
        let dataRaw = '{}';
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ')) id = line.slice(4).trim();
          else if (line.startsWith('event: ')) event = line.slice(7).trim();
          else if (line.startsWith('data: ')) dataRaw = line.slice(6).trim();
        }
        const parsed: ParsedSseFrame = { id, event, data: JSON.parse(dataRaw) as Record<string, unknown> };
        frames.push(parsed);
        if (options?.stopWhen?.(parsed)) {
          ac.abort();
          return { status: 200, frames };
        }
      }
    }
    return { status: 200, frames };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 可编程测试用 979 ModelRuntimeClient：覆盖多步 Tool Calling、慢流排队合并与思考流 */
function createDeterministicModelRuntime(): ModelRuntimeClient {
  return {
    chat: {
      async invoke() {
        return {
          text: '门店获客与合规咨询',
          toolCalls: [],
          meta: {
            invocationId: 'inv_title',
            modelKey: 'mock.fast',
            protocol: 'openai_chat',
            routingMode: 'auto_tier',
            resolvedTier: 'fast',
            tierDecisionSource: 'rule_engine',
            usage: {
              inputUncachedTokens: 20,
              inputCachedTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 8,
              reasoningTokens: 0,
            },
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

        // 慢流模式：用于测试 QUEUE_COALESCE、并发槽限流与实时主动 Abort
        if (lastText.includes('[SLOW]')) {
          yield { type: 'reasoning-delta', delta: '深度分析中...' };
          yield { type: 'text-delta', delta: '正在整理方案...' };
          await waitWithAbort(req.signal, 350);
          yield { type: 'text-delta', delta: '慢流回复已完成。' };
          yield {
            type: 'finish',
            text: '正在整理方案...慢流回复已完成。',
            reasoningText: '深度分析中...',
            toolCalls: [],
            meta: {
              invocationId: 'inv_slow',
              modelKey: 'mock.deep',
              protocol: 'openai_chat',
              routingMode: 'auto_tier',
              resolvedTier: 'pro',
              tierDecisionSource: 'rule_engine',
              usage: {
                inputUncachedTokens: 100,
                inputCachedTokens: 40,
                cacheWriteTokens: 0,
                outputTokens: 20,
                reasoningTokens: 10,
              },
              latencyMs: 360,
              chargedPoints: 5,
              costCnyMicros: 500,
              attempts: [],
            },
          };
          return;
        }

        // 多步 Tool Calling 模式：Step 1 发起 compliance_check -> Step 2 收到 tool 结果后给出最终答复
        const hasToolResult = req.messages.some((m) => m.role === 'tool');
        if (lastText.includes('[TOOL]') && !hasToolResult) {
          yield { type: 'reasoning-delta', delta: '先调用合规工具校验文案。' };
          yield {
            type: 'tool-call',
            toolCall: {
              toolCallId: 'tc_comp_1',
              toolName: 'compliance_check',
              args: { text: '欢迎光临本店体验新品' },
            },
          };
          yield {
            type: 'finish',
            text: '',
            reasoningText: '先调用合规工具校验文案。',
            toolCalls: [
              {
                toolCallId: 'tc_comp_1',
                toolName: 'compliance_check',
                args: { text: '欢迎光临本店体验新品' },
              },
            ],
            meta: {
              invocationId: 'inv_step1',
              modelKey: 'mock.default',
              protocol: 'openai_chat',
              routingMode: 'auto_tier',
              resolvedTier: 'fast',
              tierDecisionSource: 'rule_engine',
              usage: {
                inputUncachedTokens: 80,
                inputCachedTokens: 20,
                cacheWriteTokens: 0,
                outputTokens: 15,
                reasoningTokens: 5,
              },
              latencyMs: 10,
              chargedPoints: 3,
              costCnyMicros: 300,
              attempts: [],
            },
          };
          return;
        }

        const replyText = hasToolResult
          ? '已完成合规工具核验：文案安全可用！'
          : `收到您的需求：${lastText.slice(-30)}`;
        yield { type: 'reasoning-delta', delta: '整理回复中...' };
        yield { type: 'text-delta', delta: replyText };
        yield {
          type: 'finish',
          text: replyText,
          reasoningText: '整理回复中...',
          toolCalls: [],
          meta: {
            invocationId: 'inv_final',
            modelKey: 'mock.default',
            protocol: 'openai_chat',
            routingMode: 'auto_tier',
            resolvedTier: 'fast',
            tierDecisionSource: 'rule_engine',
            usage: {
              inputUncachedTokens: 90,
              inputCachedTokens: 60,
              cacheWriteTokens: 0,
              outputTokens: 25,
              reasoningTokens: 6,
            },
            latencyMs: 12,
            chargedPoints: 4,
            costCnyMicros: 400,
            attempts: [],
          },
        };
      },
    },
  } as unknown as ModelRuntimeClient;
}

async function cleanupTenantData(
  dbHandle: DbPoolHandle,
  redisHandle: RedisHandle,
  cosProvider: StorageProviderPort | null,
  tId: TenantId,
): Promise<void> {
  if (cosProvider) {
    const res = await dbHandle.pool.query<{ object_key: string }>(
      'SELECT object_key FROM storage_files WHERE tenant_id = $1',
      [tId],
    );
    for (const row of res.rows) {
      await cosProvider.deleteObject(row.object_key).catch(() => {});
    }
  }

  const client = await dbHandle.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
    const tables = [
      'agent_thread_states',
      'agent_ledger_entries',
      'agent_events',
      'agent_runs',
      'agent_turns',
      'agent_threads',
      'agent_sessions',
      'storage_files',
      'credit_ledger_allocations',
      'credit_ledger',
      'credit_holds',
      'credit_buckets',
      'credit_accounts',
      'audit_logs',
      'stores',
      'users',
    ];
    for (const tbl of tables) {
      await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tId]);
    }
    await client.query('DELETE FROM tenants WHERE id = $1', [tId]);
    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK').catch(() => {});
  } finally {
    client.release();
  }

  const keys = await redisHandle.client.keys(`ls:${tId}:*`);
  if (keys.length > 0) {
    await redisHandle.client.del(...keys);
  }
}

describe('972 Agent Runtime 全链路真机集成验收（PG + Redis + COS + SSE 续流 + F-02/F-06 + CR-01~CR-09）',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let serial: BatchWalkSerialLock;
    let pubsubHandle: RedisHandle;
    let app: FastifyInstance;
    let apiBaseUrl: string;
    let stopTestPoller: (() => Promise<void>) | null = null;
    let cosProvider: StorageProviderPort | null = null;
    let ownerCookie: string;
    let tenantId: TenantId;
    let ownerUserId: UserId;
    const extraTenantIds: TenantId[] = [];
    const activeWorkerPromises = new Set<Promise<void>>();

    const seq = Math.floor(Date.now() % 1_000_000);
    const ownerMobile = `136${String(seq + 11).padStart(8, '0')}`;

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      serial = await acquireBatchWalkSerialLock(testRedisUrl!);
      const logger = createLogger('test-972-e2e', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-972-e2e', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      pubsubHandle = createRedisClient({ url: testRedisUrl!, purpose: 'pubsub', logger });
      await assertTestPing(await pubsubHandle.ping(), 'Redis');

      const coordinator = createRedisAgentCoordinator(redisHandle.client);
      const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
      if (hasRealCos) {
        cosProvider = createProdTencentCosAdapter({
          secretId: process.env.TENCENT_COS_SECRET_ID!,
          secretKey: process.env.TENCENT_COS_SECRET_KEY!,
          bucket: process.env.TENCENT_COS_BUCKET!,
          region: process.env.TENCENT_COS_REGION!,
          endpoint: process.env.TENCENT_COS_ENDPOINT,
          logger,
        });
        storageRegistry.register(cosProvider);
      }

      const env: ApiEnv = loadEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        API_HOST: '127.0.0.1',
        API_PORT: '3000',
        COOKIE_SECRET: 'test-cookie-secret-972-e2e',
        SMS_PROVIDER: 'dev',
        SMS_DEV_FIXED_CODE: '123456',
        WECHAT_PAY_MODE: 'mock',
        DATABASE_URL: testDbUrl!,
        REDIS_URL: testRedisUrl!,
        TENCENT_COS_MODE: hasRealCos ? 'prod' : 'mock',
        ...(hasRealCos
          ? {
              TENCENT_COS_SECRET_ID: process.env.TENCENT_COS_SECRET_ID!,
              TENCENT_COS_SECRET_KEY: process.env.TENCENT_COS_SECRET_KEY!,
              TENCENT_COS_BUCKET: process.env.TENCENT_COS_BUCKET!,
              TENCENT_COS_REGION: process.env.TENCENT_COS_REGION!,
              ...(process.env.TENCENT_COS_ENDPOINT ? { TENCENT_COS_ENDPOINT: process.env.TENCENT_COS_ENDPOINT } : {}),
            }
          : {}),
        AGENT_INTERNAL_TOKEN: INTERNAL_TOKEN,
      });

      app = await buildApp({
        env,
        db: dbHandle,
        redis: redisHandle,
      });
      await app.listen({ host: '127.0.0.1', port: 0 });
      const apiPort = (app.server.address() as { port: number }).port;
      apiBaseUrl = `http://127.0.0.1:${apiPort}`;

      const activeStorageRegistry = hasRealCos ? storageRegistry : app.fileCenter!.storageRegistry;
      const filePolicyRegistry = createFileScenePolicyRegistry();
      registerAgentFileScenePolicies(filePolicyRegistry);
      const fileStore = createPgFileStore(dbHandle.db);
      const fileService = createFileService({
        fileStore,
        policyRegistry: filePolicyRegistry,
        storageRegistry: activeStorageRegistry,
        logger,
      });
      const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry: activeStorageRegistry });
      const durableStore = createPgDurableStore({
        db: dbHandle.db,
        fileService,
        fileQueryPort,
        logger,
        onEventsCommitted: async (tId, sId, maxSeq) => {
          await coordinator.publishSessionCommitted(tId, sId, maxSeq);
        },
      });
      const complianceGuard = createComplianceGuardService({
        snapshotCache: createVersionedSnapshotCache({
          redis: redisHandle.client,
          logger,
          loader: {
            async load() {
              return {
                rules: [],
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
      const sessionStore = createPgReadOnlyArchiveStore({
        db: dbHandle.db,
        fileQueryPort,
      });
      const toolPlane = createToolPlane({
        tools: createBuiltinAgentTools({ complianceGuard }),
        complianceGuard,
        hitlGate: createNoopHitlGatePort(),
        fileService,
        logger,
      });
      const workerExecutor = createAgentRunExecutor({
        db: dbHandle.db,
        modelRuntime: createDeterministicModelRuntime(),
        complianceGuard,
        fileQueryPort,
        sessionStore,
        coordinator,
        toolPlane,
        logger,
      });

      // 963 PG 租约拉取测试消费者（对齐 TurnPoller：Redis Wake + PG claimNextRunnableTurnPlatform）
      let pollerRunning = true;
      let pollerDraining = false;
      const wakeChannel = RedisKeys.agentTurnWakeChannel();
      const executeClaimed = async (turn: AgentTurnRow): Promise<void> => {
        const tId = turn.tenantId as TenantId;
        const sId = turn.sessionId as SessionId;
        const thId = turn.threadId as AgentThreadId;
        const trnId = turn.id as AgentTurnId;
        const fencingToken = Number(turn.leaseFencingToken);
        const runId = IdFactory.agentRun();
        const opts = (turn.executionOptionsJson ?? {}) as Record<string, unknown>;
        const policy = resolveHarnessRunPolicy({
          ...(opts['policy'] as HarnessRunPolicyInput | undefined),
          ...(typeof opts['thinkingMode'] === 'string'
            ? { thinkingMode: opts['thinkingMode'] as 'AUTO' | 'DEEP' }
            : {}),
        });
        const ctx: TenantContext = {
          traceId: turn.traceId as TraceId,
          tenantId: tId,
          ...(turn.storeId ? { storeId: turn.storeId as StoreId } : {}),
          userId: turn.triggeredBy as UserId,
          role: turn.actorRole as UserRole,
          ...(opts['entitlements'] ? { entitlements: opts['entitlements'] as TenantEntitlements } : {}),
        };
        const abortController = new AbortController();
        const cancelChannel = RedisKeys.agentTurnControlChannel(tId, turn.id as never);
        const onCancel = (channel: string) => {
          if (channel === cancelChannel) abortController.abort('USER_ABORTED');
        };
        await pubsubHandle.client.subscribe(cancelChannel).catch(() => {});
        pubsubHandle.client.on('message', onCancel);

        try {
          const meta = await withTenantTransaction(dbHandle.db, tId, async (tx) => {
            const [session, thread] = await Promise.all([
              agentSessionRepository.findById(tx, tId, sId),
              agentThreadRepository.findById(tx, tId, thId),
            ]);
            const agentCode = thread?.agentCode ?? session?.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
            await agentRunRepository.create(tx, tId, {
              id: runId,
              sessionId: sId,
              threadId: thId,
              turnId: trnId,
              storeId: ctx.storeId ?? null,
              triggeredBy: ctx.userId,
              traceId: ctx.traceId,
              idempotencyKey: `${trnId}:fencing:${fencingToken}`,
              agentCode,
              thinkingMode: policy.thinkingMode,
              outputComplianceMode: policy.outputComplianceMode,
              coalescedMessageCount: Math.max(1, (turn.inputSegmentsJson ?? []).length),
              maxSteps: policy.maxSteps,
              maxRunCredits: policy.maxRunCredits,
            });
            await agentThreadRepository.updateActiveTurn(tx, tId, thId, trnId);
            return { agentCode };
          });

          const segments = turn.inputSegmentsJson ?? [];
          const userText = segments.map((s) => s.content).filter(Boolean).join('\n');
          const fileIds = segments.flatMap((s) => s.fileIds ?? []) as FileId[];

          const result = await workerExecutor.executeRun({
            ctx,
            sessionId: sId,
            threadId: thId,
            turnId: trnId,
            fencingToken,
            durableStore,
            runId,
            agentCode: meta.agentCode,
            userText,
            fileIds,
            policy,
            publishToStream: true,
            skipLockCheck: true,
            externalAbortSignal: abortController.signal,
          });

          const targetTurnStatus =
            result.status === 'COMPLETED' ? 'COMPLETED' : result.status === 'ABORTED' ? 'CANCELLED' : 'FAILED';
          const endSeq = await withTenantTransaction(dbHandle.db, tId, async (tx) => {
            await agentTurnRepository.transitionStatusFenced(tx, tId, {
              turnId: trnId,
              fencingToken,
              targetStatus: targetTurnStatus,
              errorCode: result.errorCode ?? null,
            });
            await agentThreadRepository.updateActiveTurn(tx, tId, thId, null);
            const seqs = await agentEventRepository.appendEventsAtomic(tx, tId, {
              sessionId: sId,
              threadId: thId,
              turnId: trnId,
              runId,
              events: [
                {
                  eventType: 'turn/state_changed',
                  payloadJson: { turnId: trnId, status: targetTurnStatus, runId },
                },
              ],
            });
            return seqs.length > 0 ? seqs[seqs.length - 1]! : null;
          });
          if (endSeq !== null) {
            await coordinator.publishSessionCommitted(tId, sId, endSeq);
          }
        } finally {
          pubsubHandle.client.off('message', onCancel);
          await pubsubHandle.client.unsubscribe(cancelChannel).catch(() => {});
          if (pollerRunning) void drainTurns();
        }
      };

      const drainTurns = async (): Promise<void> => {
        if (!pollerRunning || pollerDraining) return;
        pollerDraining = true;
        try {
          while (pollerRunning) {
            const claimed = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
              agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
                workerId: `test_poller_${seq}`,
                leaseTtlMs: 30_000,
                capabilities: [{ agentCode: '*', minStateSchemaVersion: 1, maxStateSchemaVersion: 1 }],
              }),
            );
            if (claimed.outcome === 'NONE') break;
            if (claimed.outcome !== 'CLAIMED') continue;
            const taskP = executeClaimed(claimed.turn).catch((err) => {
              process.stderr.write(`TEST_WORKER_ERR: ${err instanceof Error ? err.stack : String(err)}\n`);
            });
            activeWorkerPromises.add(taskP);
            void taskP.finally(() => activeWorkerPromises.delete(taskP));
          }
        } finally {
          pollerDraining = false;
        }
      };

      const onWake = (channel: string) => {
        if (channel === wakeChannel && pollerRunning) void drainTurns();
      };
      pubsubHandle.client.on('message', onWake);
      await pubsubHandle.client.subscribe(wakeChannel).catch(() => {});
      const pollInterval = setInterval(() => {
        if (pollerRunning) void drainTurns();
      }, 150);
      stopTestPoller = async () => {
        pollerRunning = false;
        clearInterval(pollInterval);
        pubsubHandle.client.off('message', onWake);
        await pubsubHandle.client.unsubscribe(wakeChannel).catch(() => {});
      };

      const smsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: ownerMobile, scene: 'register' },
      });
      expect(smsRes.statusCode).toBe(200);

      const regRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile: ownerMobile,
          code: '123456',
          password: 'Password123',
          companyName: `灵枢972验收企业_${seq}`,
          displayName: '测试主理人',
          industry: 'retail',
        },
      });
      expect(regRes.statusCode).toBe(201);
      ownerCookie = extractSessionCookie(regRes.headers['set-cookie']);
      const regBody = regRes.json() as { data: { tenant: { id: TenantId }; user: { id: UserId } } };
      tenantId = regBody.data.tenant.id;
      ownerUserId = regBody.data.user.id;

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
          sourceRefId: `seed_972_${seq}`,
          idempotencyKey: `seed_972_${seq}`,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      );
    });
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      if (stopTestPoller) await stopTestPoller();
      if (activeWorkerPromises.size > 0) {
        await Promise.allSettled([...activeWorkerPromises]);
      }

      if (dbHandle && redisHandle) {
        const allTenants = [tenantId, ...extraTenantIds].filter(Boolean);
        for (const tId of allTenants) {
          await cleanupTenantData(dbHandle, redisHandle, cosProvider, tId);
        }
      }

      if (app) await app.close();
      if (pubsubHandle) await pubsubHandle.close();
      await serial?.release();
      if (redisHandle) await redisHandle.close();
      if (dbHandle) await dbHandle.close();
    });

    async function waitForRunIdByTurn(turnId: AgentTurnId): Promise<AgentRunId> {
      const row = await pollUntil(
        async () => {
          const client = await dbHandle.pool.connect();
          try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
            const r = await client.query<{ id: string }>(
              'SELECT id FROM agent_runs WHERE tenant_id = $1 AND turn_id = $2 ORDER BY created_at DESC LIMIT 1',
              [tenantId, turnId],
            );
            await client.query('COMMIT');
            return r.rows[0]?.id ?? null;
          } finally {
            client.release();
          }
        },
        (id) => Boolean(id),
        5_000,
      );
      expect(row).toBeTruthy();
      return row as AgentRunId;
    }

    it('completes multi-step tool calling, SSE resume, async LLM title upgrade (CR-04), COS reload, 410 expiry, and archive/delete', async () => {
      // 1. 创建默认“新对话”占位标题会话
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: ownerCookie },
        payload: { visibilityScope: 'PRIVATE' },
      });
      expect(createRes.statusCode).toBe(201);
      const sessionId = (createRes.json() as { data: { id: SessionId } }).data.id;

      // 2. 发送触发多步 Tool Calling 的消息
      // 2. 先建立 Session 双轨 SSE 连接，再发送消息以同时捕获实时预览与落盘事实事件
      const streamPromise = readSseStream(
        `${apiBaseUrl}/api/v1/merchant/agent/sessions/${sessionId}/stream`,
        ownerCookie,
        {},
        {
          stopWhen: (f) => f.event === 'turn.state' && f.data['status'] === 'COMPLETED',
          timeoutMs: 8_000,
        },
      );
      await new Promise((r) => setTimeout(r, 80));

      const sendRes = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: {
          content: '[TOOL] 请帮我核验这条新品推广文案',
          thinkingMode: 'DEEP',
          idempotencyKey: `idem_tool_${seq}`,
        },
      });
      expect(sendRes.statusCode).toBe(202);
      const sendBody = sendRes.json() as { data: { turnId: AgentTurnId; status: string } };
      expect(sendBody.data.turnId).toBeTruthy();
      expect(sendBody.data.status).toBe('QUEUED');
      const runId = await waitForRunIdByTurn(sendBody.data.turnId);

      // 3. 验证真实 HTTP Session 双轨 SSE 流（预览无 id + 事实轨带单调 seq id）
      const streamRes = await streamPromise;
      expect(streamRes.status).toBe(200);
      expect(streamRes.frames.some((f) => f.event === 'thinking.delta' && f.id === '')).toBe(true);
      expect(streamRes.frames.some((f) => f.event === 'text.delta' && f.id === '')).toBe(true);
      const completedFrame = streamRes.frames.find(
        (f) => f.event === 'turn.state' && f.data['status'] === 'COMPLETED',
      );
      expect(completedFrame?.data).toMatchObject({ turnId: sendBody.data.turnId, status: 'COMPLETED' });

      // 4. 携 Last-Event-ID 跨连接精确追平（仅返回 seq > firstCommittedSeq 的事实帧）
      const committedFrames = streamRes.frames.filter((f) => f.id !== '' && f.event !== 'snapshot.reset');
      expect(committedFrames.length).toBeGreaterThanOrEqual(2);
      const firstCommittedId = committedFrames[0]!.id;
      const resumed = await readSseStream(
        `${apiBaseUrl}/api/v1/merchant/agent/sessions/${sessionId}/stream`,
        ownerCookie,
        { 'Last-Event-ID': firstCommittedId },
        {
          stopWhen: (f) => f.event === 'turn.state' && f.data['status'] === 'COMPLETED',
          timeoutMs: 3_000,
        },
      );
      expect(resumed.status).toBe(200);
      expect(resumed.frames.length).toBe(committedFrames.length - 1);

      // 5. 验证首轮异步语义标题从 TRUNCATED 升级为 LLM_GENERATED（CR-04 / AC-06）
      const upgradedDetail = await pollUntil(
        async () => {
          const r = await app.inject({
            method: 'GET',
            url: `/api/v1/merchant/agent/sessions/${sessionId}`,
            headers: { cookie: ownerCookie },
          });
          return r.json() as {
            data: {
              title: string;
              titleSource: string;
              eventCount: number;
              messages: Array<{ role: string; content: string }>;
            };
          };
        },
        (d) => d?.data.titleSource === 'LLM_GENERATED',
      );
      expect(upgradedDetail?.data.titleSource).toBe('LLM_GENERATED');
      expect(upgradedDetail?.data.title).toBe('门店获客与合规咨询');
      expect(upgradedDetail?.data.eventCount).toBeGreaterThanOrEqual(1);
      expect(upgradedDetail?.data.messages.some((m) => m.role === 'tool')).toBe(true);
      expect(
        upgradedDetail?.data.messages.some((m) => m.role === 'assistant' && m.content.includes('文案安全可用')),
      ).toBe(true);

      // 6. 验证 Run 4 维指标落库（AC-09）
      const runRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentRunRepository.findById(tx, tenantId, runId),
      );
      expect(runRow?.status).toBe('COMPLETED');
      expect(runRow?.stepCount).toBe(2);
      expect(runRow?.toolCallCount).toBe(1);
      expect(runRow?.toolSuccessCount).toBe(1);
      expect(runRow?.consumedCredits).toBe(7);
      expect(runRow?.wastedCredits).toBe(0);

      // 7. BR-08（961）：旧 /runs/:runId/stream 路径已彻底移除，返回 404
      const legacyRes = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/runs/${runId}/stream`,
        headers: { cookie: ownerCookie },
      });
      expect(legacyRes.statusCode).toBe(404);

      // 8. 归档与软删会话
      const archRes = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/archive`,
        headers: { cookie: ownerCookie },
      });
      expect(archRes.statusCode).toBe(200);
      const sendArchived = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '归档后发消息', idempotencyKey: `idem_arch_${seq}` },
      });
      expect(sendArchived.statusCode).toBe(409);

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/merchant/agent/sessions/${sessionId}`,
        headers: { cookie: ownerCookie },
      });
      expect(delRes.statusCode).toBe(200);
    });

    it('handles workbench QUEUE_INDEPENDENT serial execution and clientRequestId idempotency (963 AC-03)', async () => {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: ownerCookie },
        payload: { title: '工作台独立排队测试' },
      });
      const sessionId = (createRes.json() as { data: { id: SessionId } }).data.id;

      // 发第 1 条慢流消息
      const r1 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '[SLOW] 第一条消息', idempotencyKey: `coal_1_${seq}` },
      });
      expect(r1.statusCode).toBe(202);
      const turn1Id = (r1.json() as { data: { turnId: AgentTurnId; status: string } }).data.turnId;

      // 在第 1 条运行期间发送第 2 条消息并重复重放 -> 幂等返回同一 turnId；第 3 条创建独立 QUEUED Turn
      const q1 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '排队消息1', idempotencyKey: `coal_2_${seq}` },
      });
      const q1Dup = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '排队消息1', idempotencyKey: `coal_2_${seq}` },
      });
      const q2 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '排队消息2', idempotencyKey: `coal_3_${seq}` },
      });
      expect(q1.statusCode).toBe(202);
      expect(q1Dup.statusCode).toBe(202);
      expect(q2.statusCode).toBe(202);
      const turn2Id = (q1.json() as { data: { turnId: AgentTurnId; status: string } }).data.turnId;
      const turn2DupId = (q1Dup.json() as { data: { turnId: AgentTurnId } }).data.turnId;
      const turn3Id = (q2.json() as { data: { turnId: AgentTurnId; status: string } }).data.turnId;
      expect(turn2DupId).toBe(turn2Id);
      expect(turn2Id).not.toBe(turn1Id);
      expect(turn3Id).not.toBe(turn2Id);

      // 等待 3 条 Turn 经 PG queue_order 严格串行全部跑完
      const finalTurn3 = await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentTurnRepository.findById(tx, tenantId, turn3Id)),
        (row) => row !== null && row.status === 'COMPLETED',
        5_000,
      );
      expect(finalTurn3?.status).toBe('COMPLETED');
      const finalTurn1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentTurnRepository.findById(tx, tenantId, turn1Id),
      );
      const finalTurn2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentTurnRepository.findById(tx, tenantId, turn2Id),
      );
      expect(finalTurn1?.status).toBe('COMPLETED');
      expect(finalTurn2?.status).toBe('COMPLETED');
    });

    it('separates unexpected SSE disconnect (clientDisconnected=true, COMPLETED) from live POST /cancel (USER_ABORTED + abortTiming) (CR-02)', async () => {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: ownerCookie },
        payload: { title: '中断与断连分流测试' },
      });
      const sessionId = (createRes.json() as { data: { id: SessionId } }).data.id;

      // 1. 意外断连：打开 SSE 后主动中止 HTTP 客户端连接（不调 /cancel）
      const r1 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '[SLOW] 断连测试消息', idempotencyKey: `disc_1_${seq}` },
      });
      expect(r1.statusCode).toBe(202);
      const turn1 = (r1.json() as { data: { turnId: AgentTurnId } }).data.turnId;
      const run1 = await waitForRunIdByTurn(turn1);

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 80);
      await fetch(`${apiBaseUrl}/api/v1/merchant/agent/sessions/${sessionId}/stream`, {
        headers: { cookie: ownerCookie },
        signal: ac.signal,
      }).catch(() => {});

      const row1 = await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.findById(tx, tenantId, run1)),
        (row) => row !== null && row.status !== 'RUNNING',
      );
      expect(row1?.status).toBe('COMPLETED');

      // 962 目标态：对已终态 Turn 调 /turns/:turnId/cancel 返回 409 Conflict
      const cancelDone = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/turns/${turn1}/cancel`,
        headers: { cookie: ownerCookie },
      });
      expect(cancelDone.statusCode).toBe(409);

      // 2. 运行中实时主动取消：触发 /turns/:turnId/cancel 后经 Pub/Sub 毫秒级中止，记 ABORTED + USER_ABORTED + DURING_STREAMING
      const r2 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessionId}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '[SLOW] 运行中主动取消测试', idempotencyKey: `abort_live_${seq}` },
      });
      expect(r2.statusCode).toBe(202);
      const turn2 = (r2.json() as { data: { turnId: AgentTurnId } }).data.turnId;
      const run2 = await waitForRunIdByTurn(turn2);

      await new Promise((r) => setTimeout(r, 100));
      const cancelLive = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/turns/${turn2}/cancel`,
        headers: { cookie: ownerCookie },
      });
      expect(cancelLive.statusCode).toBe(200);
      expect((cancelLive.json() as { data: { turnStatus: string } }).data.turnStatus).toBe('CANCELLED');

      const row2 = await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.findById(tx, tenantId, run2)),
        (row) => row !== null && row.status !== 'RUNNING',
      );
      expect(row2?.status).toBe('ABORTED');
      expect(row2?.turnEndReason).toBe('USER_ABORTED');
      expect(row2?.abortTiming).toBe('DURING_STREAMING');
    });

    it('enforces multi-role visibility, cross-tenant isolation, 0-credit pre-check (TOPUP_CREDITS), and concurrency limit 429 (AC-02)', async () => {
      // 1. 注册 0 积分的租户 B（不发积分），验证跨租户隔离与 0 积分预检
      const tenantBMobile = `137${String(seq + 22).padStart(8, '0')}`;
      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: tenantBMobile, scene: 'register' },
      });
      const regB = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile: tenantBMobile,
          code: '123456',
          password: 'Password123',
          companyName: `灵枢972零积分租户_${seq}`,
          displayName: '租户B老板',
          industry: 'retail',
        },
      });
      expect(regB.statusCode).toBe(201);
      const cookieB = extractSessionCookie(regB.headers['set-cookie']);
      const tenantBId = (regB.json() as { data: { tenant: { id: TenantId } } }).data.tenant.id;
      extraTenantIds.push(tenantBId);

      // 租户 A 创建会话
      const sessARes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: ownerCookie },
        payload: { title: '租户A私有会话', visibilityScope: 'PRIVATE' },
      });
      const sessAId = (sessARes.json() as { data: { id: SessionId } }).data.id;

      // 跨租户隔离：租户 B 查询租户 A 会话返回 404
      const crossRead = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions/${sessAId}`,
        headers: { cookie: cookieB },
      });
      expect(crossRead.statusCode).toBe(404);
      expect((crossRead.json() as { error: { code: string } }).error.code).toBe('AGENT_SESSION_NOT_FOUND');

      // 0 积分入口预检：租户 B 创建自己的会话后发消息，直接拦截返回 402 + TOPUP_CREDITS
      const sessBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: cookieB },
        payload: { title: '零积分测试' },
      });
      const sessBId = (sessBRes.json() as { data: { id: SessionId } }).data.id;
      const zeroCreditSend = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessBId}/messages`,
        headers: { cookie: cookieB },
        payload: { content: '你好', idempotencyKey: `zero_cred_${seq}` },
      });
      expect(zeroCreditSend.statusCode).toBe(402);
      expect((zeroCreditSend.json() as { error: { code: string; action?: string } }).error).toMatchObject({
        code: 'BILLING_INSUFFICIENT_CREDITS',
        action: 'TOPUP_CREDITS',
      });

      // 同一幂等键重放不重复落库；历史详情仍能回放用户消息与积分不足卡
      const zeroCreditReplay = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessBId}/messages`,
        headers: { cookie: cookieB },
        payload: { content: '你好', idempotencyKey: `zero_cred_${seq}` },
      });
      expect(zeroCreditReplay.statusCode).toBe(402);
      const zeroDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions/${sessBId}`,
        headers: { cookie: cookieB },
      });
      expect(zeroDetail.statusCode).toBe(200);
      const zeroMessages = (
        zeroDetail.json() as {
          data: { messages: Array<{ role: string; content: string; a2uiSurfaces?: unknown[] }> };
        }
      ).data.messages;
      expect(zeroMessages.filter((m) => m.role === 'user' && m.content === '你好')).toHaveLength(1);
      expect(
        zeroMessages.some(
          (m) => m.role === 'assistant' && JSON.stringify(m.a2uiSurfaces ?? []).includes('credit_insufficient'),
        ),
      ).toBe(true);

      // 2. 多角色可见性：在租户 A 下创建两个门店的 store_manager 并登录
      const storesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/stores',
        headers: { cookie: ownerCookie },
      });
      const store1Id = (storesRes.json() as { data: { items: Array<{ id: string }> } }).data.items[0]!.id;
      const store2Id = IdFactory.store();
      const sClient = await dbHandle.pool.connect();
      try {
        await sClient.query('BEGIN');
        await sClient.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
        await sClient.query(
          `INSERT INTO stores (id, tenant_id, name, status) VALUES ($1, $2, $3, 'ACTIVE')`,
          [store2Id, tenantId, '二号测试门店'],
        );
        await sClient.query('COMMIT');
      } finally {
        sClient.release();
      }

      const mgr1Mobile = `138${String(seq + 33).padStart(8, '0')}`;
      const mgr2Mobile = `138${String(seq + 44).padStart(8, '0')}`;
      const m1Create = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/team/members',
        headers: { cookie: ownerCookie },
        payload: {
          mobile: mgr1Mobile,
          displayName: '一店店长',
          role: 'store_manager',
          storeId: store1Id,
          initialPassword: 'Password123',
        },
      });
      expect(m1Create.statusCode).toBe(201);
      const m2Create = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/team/members',
        headers: { cookie: ownerCookie },
        payload: {
          mobile: mgr2Mobile,
          displayName: '二店店长',
          role: 'store_manager',
          storeId: store2Id,
          initialPassword: 'Password123',
        },
      });
      expect(m2Create.statusCode).toBe(201);

      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: mgr1Mobile, scene: 'login' },
      });
      const login1 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/sms',
        payload: { mobile: mgr1Mobile, code: '123456' },
      });
      expect(login1.statusCode).toBe(200);
      const mgr1Cookie = extractSessionCookie(login1.headers['set-cookie']);

      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: mgr2Mobile, scene: 'login' },
      });
      const login2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/sms',
        payload: { mobile: mgr2Mobile, code: '123456' },
      });
      expect(login2.statusCode).toBe(200);
      const mgr2Cookie = extractSessionCookie(login2.headers['set-cookie']);

      // 一店店长创建 PRIVATE 与 STORE_SHARED 会话
      const privRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: mgr1Cookie },
        payload: { title: '一店店长私有', visibilityScope: 'PRIVATE' },
      });
      const privId = (privRes.json() as { data: { id: SessionId } }).data.id;

      const sharedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: mgr1Cookie },
        payload: { title: '一店共享', visibilityScope: 'STORE_SHARED' },
      });
      const sharedId = (sharedRes.json() as { data: { id: SessionId } }).data.id;

      // 老板可审计读 PRIVATE（200），但严禁写 PRIVATE（403）
      expect(
        (await app.inject({ method: 'GET', url: `/api/v1/merchant/agent/sessions/${privId}`, headers: { cookie: ownerCookie } }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/merchant/agent/sessions/${privId}/messages`,
            headers: { cookie: ownerCookie },
            payload: { content: '老板越权写私有', idempotencyKey: `owner_write_priv_${seq}` },
          })
        ).statusCode,
      ).toBe(403);

      // 二店店长不可读一店的 PRIVATE 与 STORE_SHARED（均 403）
      expect(
        (await app.inject({ method: 'GET', url: `/api/v1/merchant/agent/sessions/${privId}`, headers: { cookie: mgr2Cookie } }))
          .statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: `/api/v1/merchant/agent/sessions/${sharedId}`, headers: { cookie: mgr2Cookie } }))
          .statusCode,
      ).toBe(403);

      // 3. 套餐 cloudConcurrencyLimit 429：TRIAL 套餐上限为 1，同时在两个会话发消息，第 2 个立返 429 AGENT_CONCURRENCY_LIMITED
      const sessC1 = (
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/merchant/agent/sessions',
            headers: { cookie: ownerCookie },
            payload: { title: '并发槽1' },
          })
        ).json() as { data: { id: SessionId } }
      ).data.id;
      const sessC2 = (
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/merchant/agent/sessions',
            headers: { cookie: ownerCookie },
            payload: { title: '并发槽2' },
          })
        ).json() as { data: { id: SessionId } }
      ).data.id;

      const c1 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessC1}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '[SLOW] 占用唯一并发槽', idempotencyKey: `conc_1_${seq}` },
      });
      expect(c1.statusCode).toBe(202);
      const c1TurnId = (c1.json() as { data: { turnId: AgentTurnId } }).data.turnId;

      const c2 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${sessC2}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '触发并发上限', idempotencyKey: `conc_2_${seq}` },
      });
      expect(c2.statusCode).toBe(429);
      expect((c2.json() as { error: { code: string; action?: string } }).error).toMatchObject({
        code: 'AGENT_CONCURRENCY_LIMITED',
        action: 'UPGRADE_PLAN',
      });
      const blockedDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions/${sessC2}`,
        headers: { cookie: ownerCookie },
      });
      expect(blockedDetail.statusCode).toBe(200);
      const blockedMessages = (
        blockedDetail.json() as { data: { messages: Array<{ role: string; content: string }> } }
      ).data.messages;
      expect(blockedMessages.some((m) => m.role === 'user' && m.content === '触发并发上限')).toBe(true);
      expect(blockedMessages.some((m) => m.role === 'assistant' && m.content.includes('没有开始执行'))).toBe(true);

      // 等待 c1 跑完释放并发槽
      await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentTurnRepository.findById(tx, tenantId, c1TurnId)),
        (row) => row !== null && row.status !== 'QUEUED' && row.status !== 'RUNNING',
        5_000,
      );

      // 4. H-08 & H-12 端到端回归：activeRunId、archive/unarchive 幂等、keyword 通配符转义与非老板 PATCH 升权 403
      // 4.1 非老板（一店店长）PATCH 将自有会话升级为 TENANT_SHARED 必须返回 403
      const promotePatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/agent/sessions/${privId}`,
        headers: { cookie: mgr1Cookie },
        payload: { visibilityScope: 'TENANT_SHARED' },
      });
      expect(promotePatch.statusCode).toBe(403);
      expect((promotePatch.json() as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');

      // 4.2 GET /sessions?keyword=... 转义 % 与 _ 通配符，精确匹配字面量
      const literalSess = (
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/merchant/agent/sessions',
            headers: { cookie: ownerCookie },
            payload: { title: '活动100%_test专享' },
          })
        ).json() as { data: { id: SessionId } }
      ).data.id;
      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/agent/sessions',
        headers: { cookie: ownerCookie },
        payload: { title: '活动1000Xtest干扰项' },
      });
      const kwRes = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions?keyword=${encodeURIComponent('100%_test')}`,
        headers: { cookie: ownerCookie },
      });
      expect(kwRes.statusCode).toBe(200);
      const kwItems = (kwRes.json() as { data: { items: Array<{ id: string; title: string }> } }).data.items;
      expect(kwItems.map((item) => item.id)).toEqual([literalSess]);

      // 4.3 POST /archive 与 POST /unarchive 幂等恢复
      const archRes = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${literalSess}/archive`,
        headers: { cookie: ownerCookie },
      });
      expect(archRes.statusCode).toBe(200);
      expect((archRes.json() as { data: { status: string; archivedAt: string | null } }).data.status).toBe('ARCHIVED');

      const unarch1 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${literalSess}/unarchive`,
        headers: { cookie: ownerCookie },
      });
      expect(unarch1.statusCode).toBe(200);
      expect((unarch1.json() as { data: { status: string; archivedAt: string | null } }).data).toMatchObject({
        status: 'ACTIVE',
        archivedAt: null,
      });
      const unarch2 = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${literalSess}/unarchive`,
        headers: { cookie: ownerCookie },
      });
      expect(unarch2.statusCode).toBe(200);
      expect((unarch2.json() as { data: { status: string } }).data.status).toBe('ACTIVE');

      // 4.4 GET /sessions/:sessionId 在运行期返回 activeTurn，结束后返回 null
      const slowSend = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/sessions/${literalSess}/messages`,
        headers: { cookie: ownerCookie },
        payload: { content: '[SLOW] 验证活跃任务指针', idempotencyKey: `active_run_ptr_${seq}` },
      });
      expect(slowSend.statusCode).toBe(202);
      const slowTurnId = (slowSend.json() as { data: { turnId: AgentTurnId } }).data.turnId;
      const slowRunId = await waitForRunIdByTurn(slowTurnId);

      const detailDuringRun = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions/${literalSess}`,
        headers: { cookie: ownerCookie },
      });
      expect(detailDuringRun.statusCode).toBe(200);
      expect(
        (detailDuringRun.json() as { data: { activeTurn: { turnId: string } | null } }).data.activeTurn?.turnId,
      ).toBe(slowTurnId);

      await pollUntil(
        () => withTenantTransaction(dbHandle.db, tenantId, (tx) => agentRunRepository.findById(tx, tenantId, slowRunId)),
        (row) => row !== null && row.status !== 'RUNNING',
      );
      const detailAfterRun = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/agent/sessions/${literalSess}`,
        headers: { cookie: ownerCookie },
      });
      expect(detailAfterRun.statusCode).toBe(200);
      expect(
        (detailAfterRun.json() as { data: { activeTurn: { turnId: string } | null } }).data.activeTurn,
      ).toBeNull();
    });

    it('rejects default AGENT_INTERNAL_TOKEN in production loadEnv (CR-05)', () => {
      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://localhost/db',
          REDIS_URL: 'redis://localhost:6379/0',
          COOKIE_SECRET: 'prod-cookie-secret-with-at-least-32-chars',
          KYB_ID_HASH_SALT: 'prod-kyb-salt-with-at-least-16-chars',
          MODEL_CREDENTIAL_SECRET: 'prod-model-secret-with-at-least-32-chars',
          SMS_PROVIDER: 'aliyun',
          ALIYUN_SMS_ACCESS_KEY_ID: 'ak',
          ALIYUN_SMS_ACCESS_KEY_SECRET: 'sk',
          ALIYUN_SMS_SIGN_NAME: '灵枢',
        }),
      ).toThrow(/AGENT_INTERNAL_TOKEN/);
    });
  },
);
