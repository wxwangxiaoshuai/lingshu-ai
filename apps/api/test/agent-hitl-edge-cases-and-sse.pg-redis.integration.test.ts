import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkAgentAccess } from '@lingshu/billing';
import { createComplianceGuardService, createVersionedSnapshotCache } from '@lingshu/compliance';
import type { CreditService } from '@lingshu/core-domains/credit';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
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
} from '@lingshu/core-domains/infra/storage';
import {
  agentRunRepository,
  agentSessionRepository,
  catalogPricingRepository,
  createDbPool,
  hitlApprovalRepository,
  seedOfficialAgentPresets,
  tenantAgentMemoryRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  AgentToolGovernanceRegistry,
  createAgentCircuitBreaker,
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createCircuitBreakerPlugin,
  createDbHitlGateAdapter,
  createDbMemorySlotAdapter,
  createDbPresetResolverAdapter,
  createDbSkillCatalogAdapter,
  createDbTempHireGateAdapter,
  createDualChannelOutputPipeline,
  createModelRuntimeLlmAdapter,
  createPgTenantProfileAdapter,
  createRedisAgentCoordinator,
  createSessionPgCosStore,
  createSessionReplayQueryAdapter,
  createToolPlane,
  executeForkSandboxRun,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import type { ChatStreamChunk, ChatStreamRequest, ModelRuntimeClient } from '@lingshu/model-runtime';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SseEvent,
  type AgentRunId,
  type HitlApprovalId,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import { createAgentMemoryService } from '../src/modules/agent/agent-memory.service.js';
import { createAgentOpsService } from '../src/modules/agent/agent-ops.service.js';
import { createAgentPresetService, loadPlanAgentPolicy } from '../src/modules/agent/agent-preset.service.js';
import { createAgentSkillService } from '../src/modules/agent/agent-skill.service.js';
import { createAgentSseStreamHub, type AgentSseStreamHub } from '../src/modules/agent/agent-sse-hub.js';
import { streamRunFromRedis } from '../src/modules/agent/agent-sse.gateway.js';
import type { AgentWorkerClient, AgentWorkerDispatchRequest } from '../src/modules/agent/agent-worker.client.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;
const describeIfLive = testDbUrl && testRedisUrl ? describe : describe.skip;

/** 构造轻量 Fastify req/reply 桩，用于直接驱动 streamRunFromRedis 捕获真实 SSE 帧 */
function createMockSsePipe() {
  const reqRaw = new EventEmitter();
  const chunks: string[] = [];
  let ended = false;
  const replyRaw = {
    writeHead: () => {},
    write: (chunk: string) => {
      chunks.push(chunk);
      return true;
    },
    end: () => {
      ended = true;
    },
  };
  return {
    req: { raw: reqRaw } as never,
    reply: { hijack: () => {}, raw: replyRaw } as never,
    getChunks: () => chunks.join(''),
    isEnded: () => ended,
    closeClient: () => reqRaw.emit('close'),
  };
}

describeIfLive('971 补齐验收：CR-02~CR-07 回归与 AC-01~AC-09 / T6 SSE 真机集成测试', () => {
  const logger = createLogger('test-971-edge-cases');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let sseHub: AgentSseStreamHub;

  const tenantAId = IdFactory.tenant();
  const tenantBId = IdFactory.tenant();
  const storeAId = IdFactory.store();
  const storeBId = IdFactory.store();
  const ownerAId = IdFactory.user();
  const managerStoreAId = IdFactory.user();
  const managerStoreBId = IdFactory.user();
  const operatorA1Id = IdFactory.user();
  const operatorA2Id = IdFactory.user();
  const ownerBId = IdFactory.user();
  const adminUserId = IdFactory.user();

  const suffix = Date.now().toString(36).slice(-5);
  const customBotCode = `edge_bot_${suffix}`;
  const tempHireCustomBot = `vip_advisor_${suffix}`;
  const createdSkillCodes: string[] = [];
  const createdSessionIds: SessionId[] = [];
  const createdRunIds: AgentRunId[] = [];
  const createdPresetCodes: string[] = [customBotCode, tempHireCustomBot];

  const ownerACtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantAId,
    storeId: storeAId,
    userId: ownerAId,
    role: 'tenant_owner',
    entitlements: {
      planCode: 'LITE',
      cloudConcurrencyLimit: 5,
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator', 'acquisition', customBotCode],
      customEnabledAgentsOverride: true,
    },
  };
  const liteTenantACtx: TenantContext = {
    ...ownerACtx,
    entitlements: {
      planCode: 'LITE',
      cloudConcurrencyLimit: 5,
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator', 'acquisition'],
    },
  };
  const managerStoreACtx: TenantContext = {
    ...ownerACtx,
    storeId: storeAId,
    userId: managerStoreAId,
    role: 'store_manager',
  };
  const managerStoreBCtx: TenantContext = {
    ...ownerACtx,
    storeId: storeBId,
    userId: managerStoreBId,
    role: 'store_manager',
  };
  const managerNoStoreCtx: TenantContext = {
    ...ownerACtx,
    storeId: undefined,
    userId: managerStoreBId,
    role: 'store_manager',
  };
  const operatorA1Ctx: TenantContext = {
    ...ownerACtx,
    storeId: storeAId,
    userId: operatorA1Id,
    role: 'store_operator',
  };
  const operatorA2Ctx: TenantContext = {
    ...ownerACtx,
    storeId: storeAId,
    userId: operatorA2Id,
    role: 'store_operator',
  };
  const ownerBCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantBId,
    storeId: storeBId,
    userId: ownerBId,
    role: 'tenant_owner',
  };
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  let coordinator: ReturnType<typeof createRedisAgentCoordinator>;
  let governanceRegistry: AgentToolGovernanceRegistry;
  let presetService: ReturnType<typeof createAgentPresetService>;
  let skillService: ReturnType<typeof createAgentSkillService>;
  let memoryService: ReturnType<typeof createAgentMemoryService>;
  let hitlService: ReturnType<typeof createAgentHitlService>;
  let opsService: ReturnType<typeof createAgentOpsService>;
  let executor: ReturnType<typeof createAgentRunExecutor>;
  let tempHireGate: ReturnType<typeof createDbTempHireGateAdapter>;
  let dispatchedRequests: AgentWorkerDispatchRequest[];
  let capturedSystemPrompts: string[];
  let creditBalancePoints = 0;
  let creditConsumeCalls: Array<{ points: number; meterKey: string; idempotencyKey: string }> = [];
  let llmScenario:
    | 'TRIGGER_L2'
    | 'SIMPLE_REPLY'
    | 'FORK_READONLY_SKILL_AND_L2_OVERRIDE'
    | 'SLOW_FOR_KILL';
  let forkSkillCode = '';

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    sseHub = createAgentSseStreamHub({
      readRedis: redisHandle.client,
      redisUrl: testRedisUrl!,
      logger,
    });
    await seedOfficialAgentPresets(dbHandle.db);

    dispatchedRequests = [];
    capturedSystemPrompts = [];
    llmScenario = 'SIMPLE_REPLY';

    const mockCos = createMockTencentCosAdapter();
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(mockCos.adapter);
    const filePolicyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(filePolicyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry: filePolicyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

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

    governanceRegistry = new AgentToolGovernanceRegistry();
    const publishParams = z.object({ title: z.string().min(1), content: z.string().min(1) });
    const readonlyParams = z.object({ key: z.string().min(1) });

    governanceRegistry.register({
      name: 'edge_publish_note',
      description: '发布测试笔记',
      parameters: publishParams,
      requiredPermission: 'content.publish',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'content.publish',
      delegatable: true,
      isWriteExternal: true,
    });
    governanceRegistry.register({
      name: 'edge_readonly_report',
      description: '只读报表工具（可被 hitlActionOverrides 升级测试）',
      parameters: readonlyParams,
      requiredPermission: 'workspace.chat',
      hitlLevel: 'L1_AUTO',
      actionType: 'report.export',
      isWriteExternal: false,
    });

    const extraTools: ToolSpec[] = [
      {
        name: 'edge_publish_note',
        description: '发布测试笔记',
        parameters: publishParams,
        requiredPermission: 'content.publish',
        hitlLevel: 'L2_INLINE_CONFIRM',
        actionType: 'content.publish',
        delegatable: true,
        isWriteExternal: true,
        async execute(_ctx, args) {
          return { ok: true, title: args.title };
        },
      },
      {
        name: 'edge_readonly_report',
        description: '只读报表工具',
        parameters: readonlyParams,
        requiredPermission: 'workspace.chat',
        hitlLevel: 'L1_AUTO',
        actionType: 'report.export',
        isWriteExternal: false,
        async execute(_ctx, args) {
          return { ok: true, reportKey: args.key };
        },
      },
    ];

    const mockModelRuntime = {
      chat: {
        async *stream(_ctx: TenantContext, req: ChatStreamRequest): AsyncIterable<ChatStreamChunk> {
          const sysMsg = req.messages.find((m) => m.role === 'system');
          if (sysMsg && typeof sysMsg.content === 'string') {
            capturedSystemPrompts.push(sysMsg.content);
          }
          const mkFinish = (inTok: number, outTok: number, cacheTok: number, pts: number) =>
            ({
              type: 'finish',
              meta: {
                usage: { inputUncachedTokens: inTok - cacheTok, inputCachedTokens: cacheTok, outputTokens: outTok },
                chargedPoints: pts,
              },
            }) as unknown as ChatStreamChunk;

          if (llmScenario === 'TRIGGER_L2') {
            yield {
              type: 'tool-call',
              toolCall: {
                toolCallId: `tc_pub_${Date.now()}`,
                toolName: 'edge_publish_note',
                args: { title: '新品上新', content: '欢迎到店体验' },
              },
            } as unknown as ChatStreamChunk;
            yield mkFinish(100, 30, 10, 4);
            return;
          }
          if (llmScenario === 'FORK_READONLY_SKILL_AND_L2_OVERRIDE') {
            const hasToolMsg = req.messages.some((m) => m.role === 'tool');
            if (!hasToolMsg) {
              yield {
                type: 'tool-call',
                toolCall: { toolCallId: 'tc_fork_skill', toolName: 'skill_load', args: { skillCode: forkSkillCode } },
              } as unknown as ChatStreamChunk;
              yield {
                type: 'tool-call',
                toolCall: { toolCallId: 'tc_fork_ro', toolName: 'edge_readonly_report', args: { key: 'daily' } },
              } as unknown as ChatStreamChunk;
              yield mkFinish(90, 25, 0, 2);
              return;
            }
            yield { type: 'text-delta', delta: '沙箱只读工具复现完成' } as unknown as ChatStreamChunk;
            yield mkFinish(90, 25, 0, 2);
            return;
          }
          if (llmScenario === 'SLOW_FOR_KILL') {
            yield { type: 'text-delta', delta: '准备执行长任务...' } as unknown as ChatStreamChunk;
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, 10_000);
              req.signal?.addEventListener('abort', () => {
                clearTimeout(t);
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
            yield mkFinish(80, 20, 0, 5);
            return;
          }
          yield { type: 'text-delta', delta: '收到，已为您处理完成。' } as unknown as ChatStreamChunk;
          yield mkFinish(100, 30, 50, 3);
        },
      },
    } as unknown as ModelRuntimeClient;

    coordinator = createRedisAgentCoordinator(redisHandle.client);
    const circuitBreaker = createAgentCircuitBreaker(redisHandle.client);
    const tenantProfile = createPgTenantProfileAdapter({ db: dbHandle.db, logger });
    const presetResolver = createDbPresetResolverAdapter({ db: dbHandle.db });
    const skillCatalog = createDbSkillCatalogAdapter({ db: dbHandle.db, tenantProfile });
    const memorySlot = createDbMemorySlotAdapter({ db: dbHandle.db });
    const hitlGate = createDbHitlGateAdapter({ db: dbHandle.db, toolGovernanceRegistry: governanceRegistry });
    tempHireGate = createDbTempHireGateAdapter({
      db: dbHandle.db,
      getPlanAgentPolicy: (planCode) => loadPlanAgentPolicy(dbHandle.db, planCode),
      getTempHireUnitPoints: async () => {
        const meter = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          catalogPricingRepository.findMeterByKey(tx, 'agent.temp_hire'),
        );
        const charge = meter?.chargeConfig as { strategy?: string; pointsPerUnit?: number } | null;
        return charge?.strategy === 'FIXED_POINTS' && typeof charge.pointsPerUnit === 'number'
          ? charge.pointsPerUnit
          : 20;
      },
    });
    const sessionStore = createSessionPgCosStore({ db: dbHandle.db, fileService, fileQueryPort, coordinator, logger });

    const toolPlane = createToolPlane({
      tools: [...createBuiltinAgentTools({ complianceGuard, fileQueryPort, skillCatalog }), ...extraTools],
      complianceGuard,
      hitlGate,
      fileService,
      logger,
    });

    executor = createAgentRunExecutor({
      db: dbHandle.db,
      modelRuntime: mockModelRuntime,
      complianceGuard,
      fileQueryPort,
      sessionStore,
      coordinator,
      toolPlane,
      presetResolver,
      skillCatalog,
      memorySlot,
      tenantProfile,
      tempHireGate,
      plugins: [createCircuitBreakerPlugin(circuitBreaker)],
      logger,
    });

    const replayQuery = createSessionReplayQueryAdapter({ db: dbHandle.db, fileQueryPort });
    const llmPort = createModelRuntimeLlmAdapter(mockModelRuntime);

    const inProcessWorkerClient: AgentWorkerClient = {
      async dispatchRun(req) {
        dispatchedRequests.push(req);
      },
      async forkSandbox(req) {
        return executeForkSandboxRun(
          {
            replayQuery,
            llmPort,
            toolPlane,
            outputPipelineFactory: ({ ctx, mode, sink }) =>
              createDualChannelOutputPipeline({ ctx, mode, complianceGuard, emitter: sink, logger }),
            attachmentResolver: {
              async resolve() {
                return { userImages: [], documentAttachments: [] };
              },
            },
            presetResolver,
            skillCatalog,
            memorySlot,
            tenantProfile,
            logger,
          },
          req,
        );
      },
    };

    const mockPricingService = {
      async getActiveMeterByKey(key: string) {
        if (key !== 'agent.temp_hire') return null;
        return {
          meterKey: 'agent.temp_hire',
          chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 20 },
          costConfig: { mode: 'FLAT_UNIT', unitCostMicros: 30_000 },
        };
      },
    } as unknown as PricingService;

    const mockCreditService = {
      async consumeDirect(_ctx: TenantContext, input: { points: number; meterKey: string; idempotencyKey: string }) {
        if (creditBalancePoints < input.points) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: '积分余额不足，请先充值',
          });
        }
        creditBalancePoints -= input.points;
        creditConsumeCalls.push({
          points: input.points,
          meterKey: input.meterKey,
          idempotencyKey: input.idempotencyKey,
        });
        return { ok: true };
      },
    } as unknown as CreditService;

    presetService = createAgentPresetService({ db: dbHandle.db, redis: redisHandle.client });
    skillService = createAgentSkillService({ db: dbHandle.db });
    memoryService = createAgentMemoryService({ db: dbHandle.db, toolGovernanceRegistry: governanceRegistry });
    hitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard,
      toolGovernanceRegistry: governanceRegistry,
      workerClient: inProcessWorkerClient,
      pricingService: mockPricingService,
      creditService: mockCreditService,
      logger,
    });
    opsService = createAgentOpsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      workerClient: inProcessWorkerClient,
    });

    await presetService.createPreset(adminCtx, {
      agentCode: customBotCode,
      name: '边界测试专员',
      systemPrompt: '你是边界测试专员',
      allowedTools: ['skill_load', 'edge_publish_note', 'edge_readonly_report'],
      hitlActionOverrides: { 'report.export': 'L2_INLINE_CONFIRM' },
    });
    await presetService.publishVersion(adminCtx, customBotCode, 1);

    await presetService.createPreset(adminCtx, {
      agentCode: tempHireCustomBot,
      name: 'VIP 动态顾问',
      systemPrompt: '你是 VIP 动态顾问',
      allowedTools: ['skill_load'],
    });
    await presetService.publishVersion(adminCtx, tempHireCustomBot, 1);
  });

  afterAll(async () => {
    const client = await dbHandle.pool.connect().catch(() => null);
    if (client) {
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const tid of [tenantAId, tenantBId]) {
          await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM tenant_agent_memories WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_skills WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tid]);
        }
        for (const sc of createdSkillCodes) {
          await client.query('DELETE FROM agent_skills WHERE skill_code = $1', [sc]);
        }
        for (const pc of createdPresetCodes) {
          await client.query('DELETE FROM agent_preset_versions WHERE agent_code = $1', [pc]);
          await client.query('DELETE FROM agent_presets WHERE agent_code = $1', [pc]);
        }
        await client.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminUserId]);
        await client.query('COMMIT');
      } catch {
        await client.query('ROLLBACK').catch(() => {});
      } finally {
        client.release();
      }
    }

    const keysToDel: string[] = [];
    for (const sid of createdSessionIds) {
      keysToDel.push(RedisKeys.agentSessionActive(tenantAId, sid), RedisKeys.agentSessionQueue(tenantAId, sid));
    }
    for (const rid of createdRunIds) {
      keysToDel.push(
        RedisKeys.agentRunStream(tenantAId, rid),
        RedisKeys.agentRunCancelKey(tenantAId, rid),
      );
    }
    for (const pc of createdPresetCodes) {
      keysToDel.push(RedisKeys.agentPresetVersionCache(pc));
    }
    if (keysToDel.length > 0) {
      await redisHandle.client.del(...keysToDel).catch(() => {});
    }
    await sseHub.close().catch(() => {});
    await redisHandle.close().catch(() => {});
    await dbHandle.close().catch(() => {});
  });

  async function createSessionAndRun(
    ctx: TenantContext,
    agentCode: string,
    presetVersion = 1,
  ): Promise<{ sessionId: SessionId; runId: AgentRunId }> {
    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();
    createdSessionIds.push(sessionId);
    createdRunIds.push(runId);
    await withTenantTransaction(dbHandle.db, ctx.tenantId, async (tx) => {
      await agentSessionRepository.create(tx, ctx.tenantId, {
        id: sessionId,
        storeId: ctx.storeId ?? null,
        createdBy: ctx.userId,
        agentCode,
        presetVersion,
        title: '边界测试会话',
        visibilityScope: 'STORE_SHARED',
      });
      await agentRunRepository.create(tx, ctx.tenantId, {
        id: runId,
        sessionId,
        storeId: ctx.storeId ?? null,
        triggeredBy: ctx.userId,
        traceId: ctx.traceId,
        idempotencyKey: `idem_run_${runId}`,
        agentCode,
        presetVersion,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      });
    });
    return { sessionId, runId };
  }

  it('AC-01: 同会话同 actionType 自动作废旧 PENDING 单 & 写锁忙时审批入队 QUEUED 并由 releaseAndDrainQueue 接力不误删', async () => {
    const { sessionId, runId: run1 } = await createSessionAndRun(ownerACtx, customBotCode);
    llmScenario = 'TRIGGER_L2';
    const r1 = await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: run1,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '第一次发布',
      skipLockCheck: true,
      publishToStream: false,
    });
    const firstApprovalId = r1.hitlApprovalId as HitlApprovalId;
    expect(firstApprovalId).toBeTruthy();

    // 同会话再次触发同 actionType -> 自动作废旧 PENDING 单为 CANCELLED
    const run2 = IdFactory.agentRun();
    createdRunIds.push(run2);
    await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      agentRunRepository.create(tx, tenantAId, {
        id: run2,
        sessionId,
        storeId: storeAId,
        triggeredBy: ownerAId,
        traceId: ownerACtx.traceId,
        idempotencyKey: `idem_run_${run2}`,
        agentCode: customBotCode,
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      }),
    );
    const r2 = await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: run2,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '第二次发布',
      skipLockCheck: true,
      publishToStream: false,
    });
    const secondApprovalId = r2.hitlApprovalId as HitlApprovalId;
    expect(secondApprovalId).not.toBe(firstApprovalId);

    const oldRow = await hitlService.getApproval(ownerACtx, firstApprovalId);
    expect(oldRow.status).toBe('CANCELLED');

    // 模拟挂起期间普通对话占锁 -> 审批提交进入 QUEUED -> 占锁结束后 drain 取出 HITL_RESUME
    const activeNormalRunId = IdFactory.agentRun();
    createdRunIds.push(activeNormalRunId);
    const acq = await coordinator.acquireOrEnqueue({
      tenantId: tenantAId,
      sessionId,
      candidateRunId: activeNormalRunId,
      policy: 'QUEUE_COALESCE',
      payload: {
        kind: 'USER_MESSAGE',
        idempotencyKey: `idem_norm_${activeNormalRunId}`,
        triggeredBy: ownerAId,
        role: 'tenant_owner',
        traceId: ownerACtx.traceId,
        content: '占锁普通对话',
        fileIds: [],
        thinkingMode: 'AUTO',
        enqueuedAtIso: new Date().toISOString(),
      },
    });
    expect(acq.outcome).toBe('DISPATCH');

    const decided = await hitlService.decideApproval(ownerACtx, secondApprovalId, {
      decision: 'APPROVED',
      idempotencyKey: `idem_queued_${secondApprovalId}`,
    });
    expect(decided.resume).toEqual({ mode: 'QUEUED', activeRunId: activeNormalRunId });

    // 占锁普通对话结束释放写锁并 drain 队列，应自动拉起 HITL_RESUME 且不丢失
    const nextRunId = IdFactory.agentRun();
    createdRunIds.push(nextRunId);
    const drained = await coordinator.finishOrDequeue({
      tenantId: tenantAId,
      sessionId,
      currentRunId: activeNormalRunId,
      nextRunId,
    });
    expect(drained.outcome).toBe('COALESCE_NEXT');
    if (drained.outcome === 'COALESCE_NEXT') {
      expect(drained.items.some((p) => p.kind === 'HITL_RESUME' && p.resumeContext?.approvalId === secondApprovalId)).toBe(true);
      await coordinator.releaseLockIfOwner(tenantAId, sessionId, drained.nextRunId);
    }
  });

  it('AC-02 & CR-03: 并发双击幂等不报 409、异单复键 409、无权角色重放 403、门店为空与同店 store_operator IDOR 防护', async () => {
    const { sessionId, runId } = await createSessionAndRun(operatorA1Ctx, customBotCode);
    llmScenario = 'TRIGGER_L2';
    const suspended = await executor.executeRun({
      ctx: operatorA1Ctx,
      sessionId,
      runId,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '运营发起发布',
      skipLockCheck: true,
      publishToStream: false,
    });
    const approvalId = suspended.hitlApprovalId as HitlApprovalId;

    // 1. 同店其他 store_operator 调用 getApproval 报 403（IDOR 防护）
    await expect(hitlService.getApproval(operatorA2Ctx, approvalId)).rejects.toMatchObject({
      code: 'AUTH_FORBIDDEN',
      httpStatus: 403,
    });
    // 2. storeId 为空的非老板调用 getApproval / decideApproval 报 403（不再跳过门店校验）
    await expect(hitlService.getApproval(managerNoStoreCtx, approvalId)).rejects.toMatchObject({
      code: 'AUTH_FORBIDDEN',
      httpStatus: 403,
    });
    await expect(
      hitlService.decideApproval(managerNoStoreCtx, approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_nostore_${approvalId}`,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });

    // 3. 并发双击同一 idempotencyKey：全部成功，1 次真实决策 + 1 次 idempotentHit=true，不误报 409
    const sharedKey = `idem_double_${approvalId}`;
    const [resA, resB] = await Promise.all([
      hitlService.decideApproval(managerStoreACtx, approvalId, {
        decision: 'APPROVED',
        idempotencyKey: sharedKey,
      }),
      hitlService.decideApproval(managerStoreACtx, approvalId, {
        decision: 'APPROVED',
        idempotencyKey: sharedKey,
      }),
    ]);
    const hits = [resA, resB].filter((r) => 'idempotentHit' in r && r.idempotentHit);
    expect(hits).toHaveLength(1);
    expect(resA.approval.status).toBe('APPROVED');
    expect(resB.approval.status).toBe('APPROVED');

    // 4. 无权角色（异店店长 / 运营）携带已用 idempotencyKey 重放 -> 必须 403，不泄露审批结果
    await expect(
      hitlService.decideApproval(managerStoreBCtx, approvalId, {
        decision: 'APPROVED',
        idempotencyKey: sharedKey,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });
    await expect(
      hitlService.decideApproval(operatorA1Ctx, approvalId, {
        decision: 'APPROVED',
        idempotencyKey: sharedKey,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });

    // 5. 复用同一 idempotencyKey 到另一审批单 -> 返回 409 HITL_IDEMPOTENCY_KEY_CONFLICT
    const otherApprovalId = IdFactory.hitlApproval();
    await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, tenantAId, {
        id: otherApprovalId,
        storeId: storeAId,
        sessionId,
        runId,
        agentCode: customBotCode,
        actionType: 'content.publish',
        toolName: 'edge_publish_note',
        toolCallId: `tc_other_${Date.now()}`,
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'content.publish',
        title: '另一单',
        summary: '另一单摘要',
        originalArgs: { title: 't', content: 'c' },
        requestedBy: ownerAId,
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );
    await expect(
      hitlService.decideApproval(ownerACtx, otherApprovalId, {
        decision: 'APPROVED',
        idempotencyKey: sharedKey,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT', httpStatus: 409 });
  });

  it('AC-03 & CR-06: 拒绝带原因自动重试 vs 无原因静默结束、24h 超期惰性 409 与批量清扫', async () => {
    const { sessionId, runId } = await createSessionAndRun(ownerACtx, customBotCode);

    const makePending = async (actionType: string, expiresAt: Date): Promise<HitlApprovalId> => {
      const id = IdFactory.hitlApproval();
      await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
        hitlApprovalRepository.replacePendingAndCreate(tx, tenantAId, {
          id,
          storeId: storeAId,
          sessionId,
          runId,
          agentCode: customBotCode,
          actionType,
          toolName: 'edge_publish_note',
          toolCallId: `tc_${id}`,
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'content.publish',
          title: '测试单',
          summary: '测试摘要',
          originalArgs: { title: 't', content: 'c' },
          requestedBy: ownerAId,
          expiresAt,
        }),
      );
      return id;
    };

    // 1. 带 reason 拒绝 -> 自动派发 Resume 重试
    const rejWithReasonId = await makePending('content.publish.r1', new Date(Date.now() + 3600_000));
    const rej1 = await hitlService.decideApproval(ownerACtx, rejWithReasonId, {
      decision: 'REJECTED',
      reason: '标题不够吸引人，请换一个风格',
      idempotencyKey: `idem_rej1_${rejWithReasonId}`,
    });
    expect(rej1.approval.status).toBe('REJECTED');
    expect(rej1.resume.mode).toBe('DISPATCHED');
    const dispatchedRej = dispatchedRequests.find((r) => r.resumeContext?.approvalId === rejWithReasonId);
    expect(dispatchedRej?.resumeContext?.rejectionReason).toBe('标题不够吸引人，请换一个风格');
    if (rej1.resume.mode === 'DISPATCHED') {
      createdRunIds.push(rej1.resume.runId);
      await coordinator.releaseLockIfOwner(tenantAId, sessionId, rej1.resume.runId);
      await coordinator.releaseConcurrencySlot(tenantAId, rej1.resume.runId);
    }

    // 2. 无 reason 拒绝 -> 静默结束（mode: NONE）
    const rejSilentId = await makePending('content.publish.r2', new Date(Date.now() + 3600_000));
    const rej2 = await hitlService.decideApproval(ownerACtx, rejSilentId, {
      decision: 'REJECTED',
      idempotencyKey: `idem_rej2_${rejSilentId}`,
    });
    expect(rej2.approval.status).toBe('REJECTED');
    expect(rej2.resume.mode).toBe('NONE');

    // 3. 已超期审批单 -> decideApproval 惰性 409 HITL_APPROVAL_EXPIRED
    const expiredId1 = await makePending('content.publish.e1', new Date(Date.now() - 60_000));
    await expect(
      hitlService.decideApproval(ownerACtx, expiredId1, {
        decision: 'APPROVED',
        idempotencyKey: `idem_exp1_${expiredId1}`,
      }),
    ).rejects.toMatchObject({ code: 'HITL_APPROVAL_EXPIRED', httpStatus: 409 });

    // 4. listApprovals 批量惰性过期 + 平台 expireOverduePendingPlatform 单次批量 SQL 清扫（CR-06）
    const expiredId2 = await makePending('content.publish.e2', new Date(Date.now() - 60_000));
    const expiredId3 = await makePending('content.publish.e3', new Date(Date.now() - 60_000));
    const listed = await hitlService.listApprovals(ownerACtx, { sessionId });
    expect(listed.items.find((r) => r.id === expiredId2)?.status).toBe('EXPIRED');
    expect(listed.items.find((r) => r.id === expiredId3)?.status).toBe('EXPIRED');

    const expiredId4 = await makePending('content.publish.e4', new Date(Date.now() - 60_000));
    const expiredId5 = await makePending('content.publish.e5', new Date(Date.now() - 60_000));
    const swept = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      hitlApprovalRepository.expireOverduePendingPlatform(tx, new Date(), 200),
    );
    expect(swept).toBeGreaterThanOrEqual(2);
    expect((await hitlService.getApproval(ownerACtx, expiredId4)).status).toBe('EXPIRED');
    expect((await hitlService.getApproval(ownerACtx, expiredId5)).status).toBe('EXPIRED');
  });

  it('AC-04: 渐进授权 5 次原样批准计数状态机（1~4 -> 改稿不累加 -> 第 5 次触发升级信号 -> 驳回归零）', async () => {
    const { sessionId, runId } = await createSessionAndRun(ownerACtx, customBotCode);
    const trustAction = `content.trust_${suffix}`;

    const decideOne = async (decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED') => {
      const id = IdFactory.hitlApproval();
      await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
        hitlApprovalRepository.replacePendingAndCreate(tx, tenantAId, {
          id,
          storeId: storeAId,
          sessionId,
          runId,
          agentCode: customBotCode,
          actionType: trustAction,
          toolName: 'edge_publish_note',
          toolCallId: `tc_trust_${id}`,
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'content.publish',
          title: '信任测试',
          summary: '信任测试',
          originalArgs: { title: '原标题', content: '原正文' },
          requestedBy: ownerAId,
          expiresAt: new Date(Date.now() + 3600_000),
        }),
      );
      const res = await hitlService.decideApproval(ownerACtx, id, {
        decision,
        ...(decision === 'APPROVED_WITH_EDITS'
          ? { editedArgs: { title: '修改标题', content: '修改正文' } }
          : {}),
        idempotencyKey: `idem_trust_${id}`,
      });
      if (res.resume.mode === 'DISPATCHED') {
        createdRunIds.push(res.resume.runId);
        await coordinator.releaseLockIfOwner(tenantAId, sessionId, res.resume.runId);
        await coordinator.releaseConcurrencySlot(tenantAId, res.resume.runId);
      }
      return res;
    };

    for (let i = 1; i <= 4; i++) {
      const r = await decideOne('APPROVED');
      expect('progressiveTrust' in r && r.progressiveTrust?.consecutiveApprovedCount).toBe(i);
      expect('progressiveTrust' in r && r.progressiveTrust?.eligibleForUpgradeToAuto).toBe(false);
    }

    // 第 5 次改稿：不累加，仍为 4
    const edited = await decideOne('APPROVED_WITH_EDITS');
    expect('progressiveTrust' in edited && edited.progressiveTrust?.consecutiveApprovedCount).toBe(4);
    expect('progressiveTrust' in edited && edited.progressiveTrust?.eligibleForUpgradeToAuto).toBe(false);

    // 第 6 次原样批准：达到 5，触发 eligibleForUpgradeToAuto=true
    const fifthApproved = await decideOne('APPROVED');
    expect('progressiveTrust' in fifthApproved && fifthApproved.progressiveTrust?.consecutiveApprovedCount).toBe(5);
    expect('progressiveTrust' in fifthApproved && fifthApproved.progressiveTrust?.eligibleForUpgradeToAuto).toBe(true);

    // 第 7 次驳回：归零
    const rejected = await decideOne('REJECTED');
    expect('progressiveTrust' in rejected && rejected.progressiveTrust?.consecutiveApprovedCount).toBe(0);
    expect('progressiveTrust' in rejected && rejected.progressiveTrust?.eligibleForUpgradeToAuto).toBe(false);
  });

  it('AC-05 & CR-02: 985 动态配置 tempHireableAgents 真实拦截与单价展示、余额不足 402 保 PENDING、充值扣费后同会话免扣放行', async () => {
    // 1. 验证未授权员工（DENIED）在 tempHireGate 被 403 拦截，严禁静默 ALLOW（CR-02 修复点）
    const { sessionId: deniedSid, runId: deniedRid } = await createSessionAndRun(liteTenantACtx, tempHireCustomBot);
    await expect(
      tempHireGate.evaluateBeforeRun({
        ctx: liteTenantACtx,
        sessionId: deniedSid,
        runId: deniedRid,
        agentCode: tempHireCustomBot,
        userText: '尝试白嫖未配置员工',
        fileIds: [],
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });

    // 2. 临时将 tempHireCustomBot 注入 985 PLAN_LITE catalog_skus.payload.tempHireableAgents，finally 必还原
    const liteSku = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const skus = await catalogPricingRepository.listActiveSkus(tx, 'PLAN');
      return skus.find((s) => s.planCode === 'LITE') ?? null;
    });
    const originalPayload = liteSku?.payload ? { ...(liteSku.payload as Record<string, unknown>) } : null;

    try {
      if (liteSku) {
        const nextTempHireable = [
          ...(Array.isArray((originalPayload as Record<string, unknown>)?.tempHireableAgents)
            ? ((originalPayload as Record<string, unknown>).tempHireableAgents as string[])
            : ['radar', 'voice_outbound', 'legal', 'live_host', 'multi_store_brain', 'private_skill']),
          tempHireCustomBot,
        ];
        await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          catalogPricingRepository.updateSku(tx, liteSku.skuCode, {
            payload: { ...(originalPayload ?? {}), tempHireableAgents: nextTempHireable },
          }),
        );
      }

      const targetAgent = liteSku ? tempHireCustomBot : 'radar';
      const { sessionId, runId } = await createSessionAndRun(liteTenantACtx, targetAgent);
      const gateRes = await tempHireGate.evaluateBeforeRun({
        ctx: liteTenantACtx,
        sessionId,
        runId,
        agentCode: targetAgent,
        userText: '请帮我做竞品诊断',
        fileIds: [],
      });
      expect(gateRes.decision).toBe('SUSPEND_HITL');
      if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');
      expect(gateRes.summary).toContain('20 积分');

      // 3. 余额不足 0 积分 -> 批准返回 402 且审批单保持 PENDING
      creditBalancePoints = 0;
      await expect(
        hitlService.decideApproval(ownerACtx, gateRes.approvalId as HitlApprovalId, {
          decision: 'APPROVED',
          idempotencyKey: `idem_th_402_${gateRes.approvalId}`,
        }),
      ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });
      expect((await hitlService.getApproval(ownerACtx, gateRes.approvalId as HitlApprovalId)).status).toBe('PENDING');

      // 4. 充值后批准 -> 一次性扣除 20 积分并写入 session.tempHiredAgents
      creditBalancePoints = 100;
      const beforeConsumes = creditConsumeCalls.length;
      const okDecide = await hitlService.decideApproval(ownerACtx, gateRes.approvalId as HitlApprovalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_th_ok_${gateRes.approvalId}`,
      });
      expect(okDecide.approval.status).toBe('APPROVED');
      expect(creditConsumeCalls.length).toBe(beforeConsumes + 1);
      expect(creditConsumeCalls.at(-1)?.points).toBe(20);
      expect(creditConsumeCalls.at(-1)?.meterKey).toBe('agent.temp_hire');
      if (okDecide.resume.mode === 'DISPATCHED') {
        createdRunIds.push(okDecide.resume.runId);
        await coordinator.releaseLockIfOwner(tenantAId, sessionId, okDecide.resume.runId);
        await coordinator.releaseConcurrencySlot(tenantAId, okDecide.resume.runId);
      }

      // 5. 同会话第 2 轮直接 ALLOW，免重复扣费
      const secondTurnGate = await tempHireGate.evaluateBeforeRun({
        ctx: liteTenantACtx,
        sessionId,
        runId,
        agentCode: targetAgent,
        userText: '继续追问第二轮',
        fileIds: [],
      });
      expect(secondTurnGate).toEqual({ decision: 'ALLOW' });
    } finally {
      if (liteSku && originalPayload) {
        await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          catalogPricingRepository.updateSku(tx, liteSku.skuCode, { payload: originalPayload }),
        );
      }
    }
  });

  it('AC-06 / AC-07 & CR-04: 985 套餐动态联动(_customEnabledAgentsOverride)、Preset 代际保留回滚、INDUSTRY/租户启用受 locked 拦截', async () => {
    // 1. 985 套餐正向联动：普通老租户随 planPolicy 实时生效；_customEnabledAgentsOverride=true 定制租户不被覆盖
    const dynamicPolicy = { enabledAgents: ['orchestrator', 'acquisition', customBotCode] };
    expect(
      checkAgentAccess(
        {
          canExecuteActiveAiTasks: true,
          allowTempHire: true,
          enabledAgents: ['orchestrator', 'acquisition'],
          planCode: 'LITE',
        },
        customBotCode,
        dynamicPolicy,
      ).decision,
    ).toBe('INCLUDED');
    expect(
      checkAgentAccess(
        {
          canExecuteActiveAiTasks: true,
          allowTempHire: false,
          enabledAgents: ['orchestrator'],
          planCode: 'ENTERPRISE',
          customEnabledAgentsOverride: true,
        },
        customBotCode,
        dynamicPolicy,
      ).decision,
    ).toBe('DENIED');

    // 2. Preset v1 -> 发布 v2 -> 新会话走 v2、老会话显式保留 v1 -> 回滚发布 v1
    await presetService.createVersion(adminCtx, customBotCode, {
      systemPrompt: '你是边界测试专员 v2',
      allowedTools: ['skill_load', 'edge_publish_note', 'edge_readonly_report'],
      changeNote: 'v2 升级',
    });
    await presetService.publishVersion(adminCtx, customBotCode, 2);
    expect(await presetService.resolveVersionForNewSession(tenantAId, customBotCode)).toBe(2);
    const resolver = createDbPresetResolverAdapter({ db: dbHandle.db });
    const v1Resolved = await resolver.resolve(ownerACtx, customBotCode, { pinnedVersion: 1 });
    const v2Resolved = await resolver.resolve(ownerACtx, customBotCode, { pinnedVersion: 2 });
    expect(v1Resolved.prompt).toContain('你是边界测试专员');
    expect(v2Resolved.prompt).toContain('v2');
    await presetService.publishVersion(adminCtx, customBotCode, 1);
    expect(await presetService.resolveVersionForNewSession(tenantAId, customBotCode)).toBe(1);

    // 3. CR-04：平台 locked=true 技能禁止创建同名 INDUSTRY 技能，且禁止租户重新启用（updateTenantSkill enabled:true）
    const lockSkillCode = `sk_lock_${suffix}`;
    createdSkillCodes.push(lockSkillCode);
    // 先创建租户禁用态技能，再由平台锁定，验证租户尝试 enabled:true 被 403 拦截
    const tenantDisabledSkill = await skillService.createTenantSkill(ownerACtx, {
      skillCode: lockSkillCode,
      title: '租户草稿技能',
      summary: '草稿',
      content: '正文',
      enabled: false,
    });
    await skillService.createPlatformSkill(adminCtx, {
      skillCode: lockSkillCode,
      scope: 'PLATFORM',
      title: '平台强锁技能',
      summary: '不可覆写',
      content: '平台强制规范正文',
      locked: true,
    });
    await expect(
      skillService.createPlatformSkill(adminCtx, {
        skillCode: lockSkillCode,
        scope: 'INDUSTRY',
        industryCode: 'BEAUTY',
        title: '企图覆写行业技能',
        summary: '覆写',
        content: '覆写正文',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_SKILL_LOCKED', httpStatus: 403 });
    await expect(
      skillService.updateTenantSkill(ownerACtx, tenantDisabledSkill.id as never, { enabled: true }),
    ).rejects.toMatchObject({ code: 'AGENT_SKILL_LOCKED', httpStatus: 403 });
  });

  it('AC-08 / CR-05 / CR-07: L3 记忆 1000 Token 裁剪、stablePrefixHash 稳定、跨租户 RLS 隔离、Fork 沙箱只读工具放行且零写库、观测 avgStepsX100', async () => {
    // 1. 写入超 1000 Token 记忆（多条长偏好），验证裁剪 + 连续两轮 System Prompt 层 3 字节级一致 + 跨租户 RLS 隔离
    for (let i = 0; i < 6; i++) {
      await memoryService.createMemory(ownerACtx, {
        scope: 'TENANT',
        category: 'TONE',
        memoryKey: `long_pref_${i}`,
        content: `品牌偏好规则${i}：${'始终使用真诚克制的专业顾问口吻，禁止夸大承诺。'.repeat(18)}`,
        weight: 100 - i,
      });
    }
    const slot = createDbMemorySlotAdapter({ db: dbHandle.db });
    const summaryA = await slot.buildMemorySummary(ownerACtx, customBotCode);
    expect(summaryA).toBeTruthy();
    expect(summaryA!.length).toBeGreaterThan(0);
    expect(summaryA!.length).toBeLessThanOrEqual(2200);
    // 租户 B 在 RLS 下绝不可见租户 A 的记忆
    const tenantBMemories = await withTenantTransaction(dbHandle.db, tenantBId, (tx) =>
      tenantAgentMemoryRepository.list(tx, tenantBId),
    );
    expect(tenantBMemories).toHaveLength(0);

    // 连续两轮运行，验证注入给 LLM 的 System Prompt 完全一致（Prompt Cache 前缀稳定）
    capturedSystemPrompts = [];
    llmScenario = 'SIMPLE_REPLY';
    const { sessionId, runId: run1 } = await createSessionAndRun(ownerACtx, customBotCode);
    await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: run1,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '第一轮问候',
      skipLockCheck: true,
      publishToStream: false,
    });
    const run2 = IdFactory.agentRun();
    createdRunIds.push(run2);
    await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      agentRunRepository.create(tx, tenantAId, {
        id: run2,
        sessionId,
        storeId: storeAId,
        triggeredBy: ownerAId,
        traceId: ownerACtx.traceId,
        idempotencyKey: `idem_stable_${run2}`,
        agentCode: customBotCode,
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      }),
    );
    await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: run2,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '第二轮问候',
      skipLockCheck: true,
      publishToStream: false,
    });
    expect(capturedSystemPrompts.length).toBeGreaterThanOrEqual(2);
    expect(capturedSystemPrompts[0]).toBe(capturedSystemPrompts[1]);

    // 2. CR-05：Fork 沙箱以 platform_admin 调用内置只读 skill_load 及被 hitlActionOverrides 升级为 L2 的只读工具
    //    必须执行成功且不向 hitl_approvals 写入任何脏行
    forkSkillCode = `sk_fork_${suffix}`;
    createdSkillCodes.push(forkSkillCode);
    await skillService.createTenantSkill(ownerACtx, {
      skillCode: forkSkillCode,
      title: '沙箱可加载技能',
      summary: '供 Fork 沙箱测试 skill_load',
      content: '沙箱技能正文内容 XYZ',
    });
    const approvalsBefore = await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      hitlApprovalRepository.list(tx, tenantAId, { sessionId, limit: 50 }),
    );
    llmScenario = 'FORK_READONLY_SKILL_AND_L2_OVERRIDE';
    const forkRes = await opsService.forkSessionSandbox(adminCtx, {
      tenantId: tenantAId,
      sessionId,
      fromStepIndex: 1,
      presetVersion: 1,
      overrideUserText: '沙箱调用只读技能和被升级只读工具',
    });
    expect(forkRes.finalText).toContain('沙箱只读工具复现完成');
    const approvalsAfter = await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      hitlApprovalRepository.list(tx, tenantAId, { sessionId, limit: 50 }),
    );
    expect(approvalsAfter.length).toBe(approvalsBefore.length);

    // 3. CR-07：4 维观测聚合返回 totalSteps 与 avgStepsX100
    const now = new Date();
    const obs = await opsService.queryObservability({
      from: new Date(now.getTime() - 24 * 3600 * 1000),
      to: new Date(now.getTime() + 60_000),
      granularity: 'hour',
      tenantId: tenantAId,
    });
    expect(obs.summary.totalSteps).toBeGreaterThanOrEqual(2);
    expect(obs.summary.avgStepsX100).toBe(
      Math.round((obs.summary.totalSteps / obs.summary.totalRuns) * 100),
    );
    expect(obs.summary.avgStepsX100).toBeGreaterThan(0);
  });

  it('T6 SSE 实时帧：经 AgentSseStreamHub 端到端推送 hitl_approval + done(HITL_SUSPENDED) 与 ADMIN_KILLED error 帧', async () => {
    // 1. HITL_SUSPENDED 实时帧：a2ui(hitl_approval) + done(HITL_SUSPENDED)
    const { sessionId, runId: hitlRunId } = await createSessionAndRun(ownerACtx, customBotCode);
    llmScenario = 'TRIGGER_L2';
    const pipe1 = createMockSsePipe();
    const ssePromise1 = streamRunFromRedis({
      hub: sseHub,
      req: pipe1.req,
      reply: pipe1.reply,
      tenantId: tenantAId,
      runId: hitlRunId,
      runStatus: 'RUNNING',
      keepaliveIntervalMs: 300,
      onClientUnexpectedDisconnect: async () => {},
    });
    const res1 = await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: hitlRunId,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '触发 SSE HITL 帧',
      skipLockCheck: true,
      publishToStream: true,
    });
    const doneEvt = SseEvent.done('0-0', {
      runId: hitlRunId,
      turnEndReason: res1.turnEndReason,
      ...(res1.hitlApprovalId ? { hitlApprovalId: res1.hitlApprovalId } : {}),
    });
    await coordinator.appendStreamEvent({
      tenantId: tenantAId,
      runId: hitlRunId,
      event: { event: doneEvt.event, data: doneEvt.data },
      ttlSeconds: 60,
      maxLen: 200,
    });
    await ssePromise1;
    const rawSse1 = pipe1.getChunks();
    expect(rawSse1).toContain('event: a2ui');
    expect(rawSse1).toContain('hitl_approval');
    expect(rawSse1).toContain('event: done');
    expect(rawSse1).toContain('HITL_SUSPENDED');

    // 2. ADMIN_KILLED 实时帧：event: error + AGENT_ADMIN_KILLED
    const killRunId = IdFactory.agentRun();
    createdRunIds.push(killRunId);
    await withTenantTransaction(dbHandle.db, tenantAId, (tx) =>
      agentRunRepository.create(tx, tenantAId, {
        id: killRunId,
        sessionId,
        storeId: storeAId,
        triggeredBy: ownerAId,
        traceId: ownerACtx.traceId,
        idempotencyKey: `idem_sse_kill_${killRunId}`,
        agentCode: customBotCode,
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      }),
    );
    await opsService.killRun(adminCtx, { tenantId: tenantAId, runId: killRunId, reason: 'SSE 强停演练' });
    llmScenario = 'SLOW_FOR_KILL';
    const pipe2 = createMockSsePipe();
    const ssePromise2 = streamRunFromRedis({
      hub: sseHub,
      req: pipe2.req,
      reply: pipe2.reply,
      tenantId: tenantAId,
      runId: killRunId,
      runStatus: 'RUNNING',
      keepaliveIntervalMs: 300,
      onClientUnexpectedDisconnect: async () => {},
    });
    const res2 = await executor.executeRun({
      ctx: ownerACtx,
      sessionId,
      runId: killRunId,
      agentCode: customBotCode,
      presetVersion: 1,
      userText: '触发 SSE ADMIN_KILLED 帧',
      skipLockCheck: true,
      publishToStream: true,
    });
    expect(res2.appError?.code).toBe('AGENT_ADMIN_KILLED');
    const errEvt = SseEvent.error('0-0', res2.appError!, ownerACtx.traceId);
    await coordinator.appendStreamEvent({
      tenantId: tenantAId,
      runId: killRunId,
      event: { event: errEvt.event, data: errEvt.data },
      ttlSeconds: 60,
      maxLen: 200,
    });
    await ssePromise2;
    const rawSse2 = pipe2.getChunks();
    expect(rawSse2).toContain('event: error');
    expect(rawSse2).toContain('AGENT_ADMIN_KILLED');
  });
});
