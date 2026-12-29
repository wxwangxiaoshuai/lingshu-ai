import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createComplianceGuardService, createVersionedSnapshotCache } from '@lingshu/compliance';
import {
  createBillingQuoteService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import { createCreditQueryPort, createCreditService, createPgCreditStore } from '@lingshu/core-domains/credit';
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
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  seedOfficialAgentPresets,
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
  createPgDurableStore,
  createPgTenantProfileAdapter,
  createPgReadOnlyArchiveStore,
  createRedisAgentCoordinator,
  createSessionReplayQueryAdapter,
  createToolPlane,
  executeForkSandboxRun,
  resolveEffectiveSkills,
  type DurableCommitPort,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import type { ChatStreamChunk, ChatStreamRequest, ModelRuntimeClient } from '@lingshu/model-runtime';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type AgentRunId,
  type ComplianceWordId,
  type HitlApprovalId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import { createAgentMemoryService } from '../src/modules/agent/agent-memory.service.js';
import { createAgentOpsService } from '../src/modules/agent/agent-ops.service.js';
import { createAgentPresetService } from '../src/modules/agent/agent-preset.service.js';
import { createAgentSkillService } from '../src/modules/agent/agent-skill.service.js';
import { createMerchantAgentService } from '../src/modules/agent/agent.service.js';
import type { AgentWorkerClient } from '../src/modules/agent/agent-worker.client.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const describeIfLive = describe;

describeIfLive('971 分级 HITL、数据驱动 Preset、三层 Skill、L3 记忆与回放/观测/KillSwitch 真机集成验收（AC-01 ~ AC-09）', () => {
  const logger = createLogger('test-971-integration');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId = IdFactory.tenant();
  const storeAId = IdFactory.store();
  const storeBId = IdFactory.store();
  const ownerUserId = IdFactory.user();
  const managerUserId = IdFactory.user();
  const operatorUserId = IdFactory.user();
  const adminUserId = IdFactory.user();
  const customAgentCode = `custom_bot_${Date.now().toString(36).slice(-5)}`;
  const createdSkillCodes: string[] = [];
  const createdSessionIds: SessionId[] = [];
  const createdRunIds: AgentRunId[] = [];

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeAId,
    userId: ownerUserId,
    role: 'tenant_owner',
    entitlements: {
      planCode: 'LITE',
      cloudConcurrencyLimit: 5,
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator', 'acquisition', customAgentCode],
      customEnabledAgentsOverride: true,
    },
  };
  const managerStoreBCtx: TenantContext = {
    ...ownerCtx,
    storeId: storeBId,
    userId: managerUserId,
    role: 'store_manager',
  };
  const operatorCtx: TenantContext = {
    ...ownerCtx,
    storeId: storeAId,
    userId: operatorUserId,
    role: 'store_operator',
  };
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  let governanceRegistry: AgentToolGovernanceRegistry;
  let presetService: ReturnType<typeof createAgentPresetService>;
  let skillService: ReturnType<typeof createAgentSkillService>;
  let memoryService: ReturnType<typeof createAgentMemoryService>;
  let hitlService: ReturnType<typeof createAgentHitlService>;
  let opsService: ReturnType<typeof createAgentOpsService>;
  let merchantAgentService: ReturnType<typeof createMerchantAgentService>;
  let executor: ReturnType<typeof createAgentRunExecutor>;
  let replayQuery: ReturnType<typeof createSessionReplayQueryAdapter>;
  let durableStore: DurableCommitPort;
  let dispatchedRequests: Array<{ readonly resumeContext?: { readonly approvalId?: string } }>;
  let executedExternalCalls: Array<{ toolName: string; args: unknown; actorId: string }>;
  let llmScenario: 'L1_AND_L2_CONCURRENT' | 'RESUME_FINISH' | 'SLOW_FOR_KILL' | 'FORK_WRITE_TOOL';

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger, connectionTimeoutMillis: 15_000 });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await seedOfficialAgentPresets(dbHandle.db);

    dispatchedRequests = [];
    executedExternalCalls = [];
    llmScenario = 'L1_AND_L2_CONCURRENT';

    const mockCos = createMockTencentCosAdapter();
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(mockCos.adapter);
    const filePolicyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(filePolicyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry: filePolicyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });
    durableStore = createPgDurableStore({ db: dbHandle.db, fileService, fileQueryPort, logger });

    // 真实 980 合规服务（含违禁词 "绝对第一" 用于 AC-02 改稿二次复检测试）
    const complianceGuard = createComplianceGuardService({
      snapshotCache: createVersionedSnapshotCache({
        redis: redisHandle.client,
        logger,
        loader: {
          async load() {
            return {
              rules: [
                {
                  wordId: 'cword_test_block_1' as ComplianceWordId,
                  word: '绝对第一',
                  normalizedWord: '绝对第一',
                  matchMode: 'CONTAINS' as const,
                  safePhrases: [],
                  severity: 'BLOCK',
                  allowTenantWhitelist: false,
                  layer: 'PLATFORM_BASE',
                  category: 'ABSOLUTE_CLAIM',
                  legalBasis: '广告法第九条',
                  suggestedReplacement: '品质优选',
                },
              ],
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

    // 注册共享声明式治理契约（L1 查询、可代批 L2 发布、L3 强审批外呼）
    governanceRegistry = new AgentToolGovernanceRegistry();
    const l1Params = z.object({ tag: z.string().min(1) });
    const l2PublishParams = z.object({
      title: z.string().min(1).max(60),
      content: z.string().min(1).max(2000),
    });
    const l3OutboundParams = z.object({
      batchName: z.string().min(1),
    });

    governanceRegistry.register({
      name: 'mock_publish_note',
      description: '发布门店小红书笔记',
      parameters: l2PublishParams,
      requiredPermission: 'content.publish',
      hitlLevel: 'L2_INLINE_CONFIRM',
      actionType: 'content.publish',
      delegatable: true,
      complianceChannel: 'XIAOHONGSHU',
      extractComplianceText: (args) => `${args.title}\n${args.content}`,
      editableFieldDefs: [
        { key: 'title', label: '标题', maxLength: 60 },
        { key: 'content', label: '正文', multiline: true, maxLength: 2000 },
      ],
      isWriteExternal: true,
    });
    governanceRegistry.register({
      name: 'mock_batch_outbound',
      description: '批量发起 AI 外呼任务',
      parameters: l3OutboundParams,
      requiredPermission: 'lead.follow',
      hitlLevel: 'L3_STRONG_APPROVAL',
      actionType: 'outbound.batch_call',
      delegatable: true,
      isWriteExternal: true,
    });

    const extraTools: ToolSpec[] = [
      {
        name: 'mock_l1_lookup',
        description: '只读门店数据查询',
        parameters: l1Params,
        requiredPermission: 'workspace.chat',
        hitlLevel: 'L1_AUTO',
        async execute(_ctx, args) {
          return { ok: true, tag: args.tag, metrics: 42 };
        },
      },
      {
        name: 'mock_publish_note',
        description: '发布门店小红书笔记',
        parameters: l2PublishParams,
        requiredPermission: 'content.publish',
        hitlLevel: 'L2_INLINE_CONFIRM',
        actionType: 'content.publish',
        delegatable: true,
        complianceChannel: 'XIAOHONGSHU',
        isWriteExternal: true,
        recoveryPolicy: 'MANUAL_RECONCILE',
        async execute(ctx, args) {
          executedExternalCalls.push({ toolName: 'mock_publish_note', args, actorId: ctx.userId });
          return { ok: true, noteId: 'xhs_note_001', title: args.title };
        },
      },
      {
        name: 'mock_batch_outbound',
        description: '批量发起 AI 外呼任务',
        parameters: l3OutboundParams,
        requiredPermission: 'lead.follow',
        hitlLevel: 'L3_STRONG_APPROVAL',
        actionType: 'outbound.batch_call',
        delegatable: true,
        isWriteExternal: true,
        recoveryPolicy: 'MANUAL_RECONCILE',
        async execute(ctx, args) {
          executedExternalCalls.push({ toolName: 'mock_batch_outbound', args, actorId: ctx.userId });
          return { ok: true, batch: args.batchName };
        },
      },
    ];

    // 确定性 ModelRuntime 桩
    const mockModelRuntime = {
      async resolveEffectiveCapabilities(profileKey: string) {
        return { profileKey, thinkingPolicy: 'off', effectiveContextWindowTokens: 32000, modalities: {} };
      },
      chat: {
        async *stream(
          _ctx: TenantContext,
          req: ChatStreamRequest,
        ): AsyncIterable<ChatStreamChunk> {
          const mkFinish = (inputTokens: number, outputTokens: number, cacheHitTokens: number, chargedPoints: number) =>
            ({
              type: 'finish',
              meta: {
                usage: { inputUncachedTokens: inputTokens - cacheHitTokens, inputCachedTokens: cacheHitTokens, outputTokens },
                chargedPoints,
              },
            }) as unknown as ChatStreamChunk;

          if (llmScenario === 'L1_AND_L2_CONCURRENT') {
            yield { type: 'tool-call', toolCall: { toolCallId: 'tc_l1_1', toolName: 'mock_l1_lookup', args: { tag: 'sales' } } } as unknown as ChatStreamChunk;
            yield {
              type: 'tool-call',
              toolCall: {
                toolCallId: 'tc_l2_1',
                toolName: 'mock_publish_note',
                args: { title: '春日焕新', content: '欢迎到店体验新品护理，联系电话 13812345678' },
              },
            } as unknown as ChatStreamChunk;
            yield { type: 'tool-call', toolCall: { toolCallId: 'tc_l1_2', toolName: 'mock_l1_lookup', args: { tag: 'stock' } } } as unknown as ChatStreamChunk;
            yield mkFinish(100, 50, 20, 5);
            return;
          }
          if (llmScenario === 'FORK_WRITE_TOOL') {
            yield {
              type: 'tool-call',
              toolCall: {
                toolCallId: 'tc_fork_1',
                toolName: 'mock_publish_note',
                args: { title: '沙箱测试', content: '不应真正发布' },
              },
            } as unknown as ChatStreamChunk;
            yield { type: 'text-delta', delta: '沙箱复现完成，联系方式 13988887777' } as unknown as ChatStreamChunk;
            yield mkFinish(80, 30, 10, 3);
            return;
          }
          if (llmScenario === 'SLOW_FOR_KILL') {
            yield { type: 'text-delta', delta: '开始生成...' } as unknown as ChatStreamChunk;
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, 10_000);
              req.signal?.addEventListener('abort', () => {
                clearTimeout(t);
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
            yield mkFinish(100, 20, 0, 10);
            return;
          }
          yield { type: 'text-delta', delta: '已完成续跑并汇报结果。' } as unknown as ChatStreamChunk;
          yield mkFinish(120, 40, 60, 4);
        },
      },
    } as unknown as ModelRuntimeClient;

    const coordinator = createRedisAgentCoordinator(redisHandle.client);
    const circuitBreaker = createAgentCircuitBreaker(redisHandle.client);
    const tenantProfile = createPgTenantProfileAdapter({ db: dbHandle.db, logger });
    const presetResolver = createDbPresetResolverAdapter({ db: dbHandle.db });
    const skillCatalog = createDbSkillCatalogAdapter({ db: dbHandle.db, tenantProfile });
    const memorySlot = createDbMemorySlotAdapter({ db: dbHandle.db });
    const hitlGate = createDbHitlGateAdapter({ db: dbHandle.db, toolGovernanceRegistry: governanceRegistry });
    const tempHirePricingService = createPricingService({
      store: createPgCatalogPricingStore(dbHandle.db),
      cache: createRedisCatalogPricingCache(redisHandle.client, logger),
      logger,
    });
    const tempHireCreditStore = createPgCreditStore(dbHandle.db);
    const tempHireCreditQueryPort = createCreditQueryPort(tempHireCreditStore);
    const tempHireCreditService = createCreditService({
      store: tempHireCreditStore,
      gate: createRedisCreditGateAdapter(redisHandle.client),
      lock: createRedisLock(redisHandle.client, logger),
      logger,
      config: {
        redisAvailTtlSeconds: 21_600,
        maxActiveHoldsPerTenant: 100,
        maxSingleHoldPoints: 1_000_000,
        lowBalanceThresholdPoints: 100,
      },
    });
    await tempHireCreditService.grantCredits(ownerCtx, {
      bucketCategory: 'MONTHLY_PLAN',
      priority: 10,
      sourceDomain: 'ORDER',
      sourceType: 'SUBSCRIPTION',
      sourceRefId: `ord_971_preset_${tenantId}`,
      points: 100,
      unitValueMicros: 1000,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      idempotencyKey: `grant_971_preset_${tenantId}`,
    });
    const tempHireGate = createDbTempHireGateAdapter({
      db: dbHandle.db,
      billingQuoteService: createBillingQuoteService({
        pricingService: tempHirePricingService,
        creditQueryPort: tempHireCreditQueryPort,
        logger,
      }),
      // 907 默认全套餐放开全部正式员工，本回归测试显式注入 LITE 临时雇佣策略以持续验证底层 temp_hire_confirm 禁改稿防线
      getPlanAgentPolicy: async (planCode) =>
        planCode === 'LITE'
          ? {
              enabledAgents: ['orchestrator', 'acquisition'],
              tempHireableAgents: ['radar'],
            }
          : undefined,
    });
    const sessionStore = createPgReadOnlyArchiveStore({ db: dbHandle.db, fileQueryPort });

    const toolPlane = createToolPlane({
      tools: [
        ...createBuiltinAgentTools({ complianceGuard, fileQueryPort, skillCatalog }),
        ...extraTools,
      ],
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

    replayQuery = createSessionReplayQueryAdapter({ db: dbHandle.db, fileQueryPort });
    const llmPort = createModelRuntimeLlmAdapter(mockModelRuntime);

    const inProcessWorkerClient: AgentWorkerClient = {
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

    presetService = createAgentPresetService({ db: dbHandle.db, redis: redisHandle.client });
    skillService = createAgentSkillService({ db: dbHandle.db });
    memoryService = createAgentMemoryService({ db: dbHandle.db, toolGovernanceRegistry: governanceRegistry });
    hitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard,
      toolGovernanceRegistry: governanceRegistry,
      workerClient: inProcessWorkerClient,
      logger,
    });
    opsService = createAgentOpsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      workerClient: inProcessWorkerClient,
    });
    merchantAgentService = createMerchantAgentService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      creditQueryPort: {
        async getAccountSummary() {
          return {
            tenantId,
            status: 'ACTIVE',
            totalAvailablePoints: 1000,
            heldPoints: 0,
            signedNetAvailablePoints: 1000,
            lowBalanceAlert: false,
            updatedAt: new Date(),
          };
        },
      } as never,
      workerClient: inProcessWorkerClient,
      presetResolver,
      resolvePresetVersion: presetService.resolveVersionForNewSession,
      getPlanAgentPolicy: presetService.getPlanAgentPolicy,
      logger,
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    // 彻底零残留清理本地共享 PG & Redis 测试数据（不直引 drizzle-orm，遵守 T1 铁律）
    const client = await dbHandle.pool.connect().catch(() => null);
    if (client) {
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_thread_states WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM tenant_agent_memories WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM agent_skills WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tenantId]);
        for (const sc of createdSkillCodes) {
          await client.query('DELETE FROM agent_skills WHERE skill_code = $1', [sc]);
        }
        await client.query('DELETE FROM agent_preset_versions WHERE agent_code = $1', [customAgentCode]);
        await client.query('DELETE FROM agent_presets WHERE agent_code = $1', [customAgentCode]);
        await client.query('DELETE FROM credit_ledger_allocations WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM credit_ledger WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM credit_holds WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM credit_buckets WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM credit_accounts WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminUserId]);
        await client.query('COMMIT');
      } catch {
        await client.query('ROLLBACK').catch(() => {});
      } finally {
        client.release();
      }
    }

    const keysToDel: string[] = [
      RedisKeys.creditAvail(tenantId),
      RedisKeys.agentCircuitBreakerTenant(tenantId),
      RedisKeys.agentCircuitBreakerPreset(customAgentCode),
      RedisKeys.agentPresetVersionCache(customAgentCode),
    ];
    for (const rid of createdRunIds) {
      keysToDel.push(
        RedisKeys.tenant(tenantId, 'agent', `run_cancel:${rid}`),
      );
    }
    if (keysToDel.length > 0) {
      await redisHandle.client.del(...keysToDel).catch(() => {});
    }
    await redisHandle.close().catch(() => {});
    await dbHandle.close().catch(() => {});
  });

  it('AC-01 / AC-02 / AC-03 & DR-10: store_operator 触发可代批 L2 不被 403 拦截、多工具 L1 优先+全闭合+审批卡持久化、行内改稿 980 复检与跨角色代批 Resume', async () => {
    // 1. 临时给测试用 customAgentCode 发布包含 mock_l1_lookup + mock_publish_note 的版本（不污染官方 Seed）
    const created = await presetService.createPreset(adminCtx, {
      icon: 'robot',
      agentCode: customAgentCode,
      name: '测试营销专员',
      systemPrompt: '你是测试营销专员',
      allowedTools: ['read_attachment', 'skill_load', 'mock_l1_lookup', 'mock_publish_note', 'mock_batch_outbound'],
    });
    expect(created.preset.icon).toBe('robot');
    await presetService.publishVersion(adminCtx, customAgentCode, 1);

    const sessionId = IdFactory.session();
    createdSessionIds.push(sessionId);
    const runId = IdFactory.agentRun();
    createdRunIds.push(runId);

    const { threadId, turnId, fencingToken } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        storeId: storeAId,
        createdBy: operatorUserId,
        agentCode: 'orchestrator',
        presetVersion: 1,
        title: 'HITL 测试会话',
        visibilityScope: 'STORE_SHARED',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: customAgentCode,
        presetVersion: 1,
      });
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: operatorUserId,
        actorRole: 'store_operator',
        storeId: storeAId,
        traceId: operatorCtx.traceId,
        clientRequestId: `req_hitl_${runId}`,
        content: '帮我查数据并发布春日笔记',
        fileIds: [],
      });
      await agentRunRepository.create(tx, tenantId, {
        id: runId,
        sessionId,
        threadId: receipt.threadId,
        turnId: receipt.turnId,
        storeId: storeAId,
        triggeredBy: operatorUserId,
        traceId: operatorCtx.traceId,
        idempotencyKey: `idem_run_${runId}`,
        agentCode: customAgentCode,
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      });
      const fencingToken = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: receipt.turnId, workerId: 'hitl-replay', leaseTtlMs: 30000,
      });
      return { threadId: receipt.threadId, turnId: receipt.turnId, fencingToken };
    });

    // 2. store_operator（无 content.publish 权限）触发并发 [L1, L2(可代批), L1]
    llmScenario = 'L1_AND_L2_CONCURRENT';
    const suspendRes = await executor.executeRun({
      ctx: operatorCtx,
      sessionId,
      threadId,
      turnId,
      fencingToken,
      durableStore,
      runId,
      agentCode: customAgentCode,
      presetVersion: 1,
      userText: '帮我查数据并发布春日笔记',
      skipLockCheck: true,
      publishToStream: false,
    });

    expect(suspendRes.status).toBe('COMPLETED');
    expect(suspendRes.turnEndReason).toBe('HITL_SUSPENDED');
    expect(suspendRes.hitlApprovalId).toBeTruthy();
    const approvalId = suspendRes.hitlApprovalId as HitlApprovalId;

    // 3. 验证刷新详情页不丢失审批卡（plugin:lingshu/hitl-suspended -> a2uiSurfaces）且 tool/result 100% 闭合
    const detail = await merchantAgentService.getSessionDetail(ownerCtx, sessionId);
    const hasApprovalCard = detail.messages.some((m) =>
      m.a2uiSurfaces?.some((s) => 'updateComponents' in s && s.updateComponents.components.some((c) => c.component === 'hitl_approval')),
    );
    expect(hasApprovalCard).toBe(true);
    const toolResults = detail.messages.filter((m) => m.role === 'tool');
    expect(toolResults).toHaveLength(2); // 962 BR-09：2 个 L1 立即闭合，L2 挂起项不再写伪造 PENDING_HITL_APPROVAL tool/result

    // 4. 行内改稿命中 980 违禁词 "绝对第一" -> 返回 422 且审批单保持 PENDING
    await expect(
      hitlService.decideApproval(ownerCtx, approvalId, {
        decision: 'APPROVED_WITH_EDITS',
        editedArgs: { title: '绝对第一的护理', content: '效果绝对第一' },
        idempotencyKey: `idem_bad_edit_${approvalId}`,
      }),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422 });
    const stillPending = await hitlService.getApproval(ownerCtx, approvalId);
    expect(stillPending.status).toBe('PENDING');

    // 5. 老板跨角色代批 + 合规改稿 + 勾选记住偏好 -> 成功落库 diff 与 L3 记忆并派发 Resume
    const decided = await hitlService.decideApproval(ownerCtx, approvalId, {
      decision: 'APPROVED_WITH_EDITS',
      editedArgs: { title: '春日品质焕新', content: '欢迎到店体验温和新品护理' },
      rememberPreference: true,
      preferenceSummary: '小红书文案禁用夸张绝对化词汇',
      preferenceScope: 'TENANT',
      idempotencyKey: `idem_ok_edit_${approvalId}`,
    });
    expect(decided.approval.status).toBe('APPROVED_WITH_EDITS');
    expect(decided.approval.decidedBy).toBe(ownerUserId);
    expect(decided.approval.editDistanceBps).toBeGreaterThan(0);
    // 962 目标态：审批裁决与 signalTurn() 单事务提交，不再派生旧 Resume Run
  }, 20_000);

  it('AC-04 / AC-05: 渐进授权 L3 永禁降级 & LITE 临时雇佣入口确认流（禁改稿）', async () => {
    // 1. 尝试将 L3 强审批动作降级为 L1 自动 -> 422 HITL_PROGRESSIVE_TRUST_FORBIDDEN
    await expect(
      memoryService.setProgressiveTrust(ownerCtx, {
        storeId: storeAId,
        agentCode: customAgentCode,
        actionType: 'outbound.batch_call',
        upgradedToAuto: true,
      }),
    ).rejects.toMatchObject({ code: 'HITL_PROGRESSIVE_TRUST_FORBIDDEN', httpStatus: 422 });

    // 2. L2 允许显式确认降级，店长越权改他店返回 403
    await expect(
      memoryService.setProgressiveTrust(managerStoreBCtx, {
        storeId: storeAId,
        agentCode: customAgentCode,
        actionType: 'content.publish',
        upgradedToAuto: true,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });

    const upgraded = await memoryService.setProgressiveTrust(ownerCtx, {
      storeId: storeAId,
      agentCode: customAgentCode,
      actionType: 'content.publish',
      upgradedToAuto: true,
    });
    expect(upgraded.trustState?.upgradedToAuto).toBe(true);

    // 3. LITE 租户在后台交接生成的 radar 子会话首轮触发 temp_hire_confirm 卡且禁改稿
    const liteSessionId = IdFactory.session();
    createdSessionIds.push(liteSessionId);
    const liteSession = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.create(tx, tenantId, {
        id: liteSessionId,
        storeId: storeAId,
        createdBy: ownerUserId,
        agentCode: 'radar',
        presetVersion: 1,
        title: '临时雇佣测试',
        spawnSource: 'HANDOFF',
      }),
    );
    expect(liteSession.presetVersion).toBe(1);

    const thRunId = IdFactory.agentRun();
    createdRunIds.push(thRunId);
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentRunRepository.create(tx, tenantId, {
        id: thRunId,
        sessionId: liteSessionId,
        threadId: IdFactory.agentThread(),
        turnId: IdFactory.agentTurn(),
        storeId: storeAId,
        triggeredBy: ownerUserId,
        traceId: ownerCtx.traceId,
        idempotencyKey: `idem_th_${thRunId}`,
        agentCode: 'radar',
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      }),
    );

    const thRes = await executor.executeRun({
      ctx: ownerCtx,
      sessionId: liteSessionId,
      runId: thRunId,
      agentCode: 'radar',
      presetVersion: 1,
      userText: '帮我分析竞品评论区线索',
      skipLockCheck: true,
      publishToStream: false,
    });
    expect(thRes.turnEndReason).toBe('HITL_SUSPENDED');
    const thApprovalId = thRes.hitlApprovalId as HitlApprovalId;

    // 临时雇佣单禁止 APPROVED_WITH_EDITS
    await expect(
      hitlService.decideApproval(ownerCtx, thApprovalId, {
        decision: 'APPROVED_WITH_EDITS',
        editedArgs: {},
        idempotencyKey: `idem_th_edit_${thApprovalId}`,
      }),
    ).rejects.toMatchObject({ code: 'HITL_EDIT_NOT_SUPPORTED', httpStatus: 422 });
  });

  it('AC-06 / AC-07 / AC-08: 官方员工受保护禁删与 read_attachment 不回归、三层 Skill locked 防覆写、L3 记忆双作用域隔离', async () => {
    // 1. 删除受保护的 orchestrator 返回 422 AGENT_PRESET_PROTECTED
    await expect(presetService.deletePreset(adminCtx, 'orchestrator')).rejects.toMatchObject({
      code: 'AGENT_PRESET_PROTECTED',
      httpStatus: 422,
    });
    const resolver = createDbPresetResolverAdapter({ db: dbHandle.db });
    const orch = await resolver.resolve(ownerCtx, 'orchestrator');
    expect(orch.allowedTools).toContain('read_attachment');
    expect(orch.allowedTools).toContain('skill_load');

    // 2. 平台创建 locked=true 技能，租户同名创建被 403 AGENT_SKILL_LOCKED 拦截
    const lockedCode = `skill_locked_${Date.now().toString(36).slice(-5)}`;
    createdSkillCodes.push(lockedCode);
    const platformSkill = await skillService.createPlatformSkill(adminCtx, {
      icon: 'chart',
      skillCode: lockedCode,
      scope: 'PLATFORM',
      title: '平台合规铁律',
      preparation: { boundarySummary: '仅提供审校意见' },
      summary: '严禁夸大疗效',
      content: '正文：所有营销内容必须真实合规',
      locked: true,
    });
    expect(platformSkill.icon).toBe('chart');
    expect(platformSkill.preparation?.boundarySummary).toBe('仅提供审校意见');
    await expect(
      skillService.createTenantSkill(ownerCtx, {
        skillCode: lockedCode,
        title: '企图覆写',
        summary: '覆写摘要',
        content: '覆写正文',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_SKILL_LOCKED', httpStatus: 403 });

    // 验证 boundSkillCodes=[] 严格不加载平台/行业 Skill（DR-08）
    const filtered = resolveEffectiveSkills({
      platformSkills: [
        {
          id: 'askl_p1',
          icon: null,
          tenantId: PLATFORM_TENANT_ID,
          skillCode: lockedCode,
          scope: 'PLATFORM',
          category: 'general',
          industryCode: null,
          title: 't',
          summary: 's',
          content: 'c',
          preparation: null,
          sampleOutputTitle: null,
          sampleOutputContent: null,
          starterPrompt: null,
          requiredConnectors: [],
          requiredTools: [],
          requiredSystemPacks: [],
          locked: true,
          enabled: true,
          createdBy: adminUserId,
          updatedBy: adminUserId,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      industrySkills: [],
      tenantSkills: [],
      boundSkillCodes: [],
    });
    expect(filtered).toHaveLength(0);

    // 3. L3 记忆双作用域隔离：store_manager 写 TENANT 级记忆返回 403
    await expect(
      memoryService.createMemory(managerStoreBCtx, {
        scope: 'TENANT',
        category: 'TONE',
        memoryKey: 'brand_tone',
        content: '语气亲切专业',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN', httpStatus: 403 });
  });

  it('AC-09: 脱敏回放、Dry-Run Fork 沙箱隔离生产 COS/PG、4 维观测聚合与 Kill Switch 实时熔断', async () => {
    const targetSessionId = createdSessionIds[0]!;
    const beforeSnap = await replayQuery.getRawSnapshot(tenantId, targetSessionId);

    // 1. 回放时间轴递归脱敏手机号
    const timeline = await opsService.getSessionReplay(adminCtx, tenantId, targetSessionId);
    const serialized = JSON.stringify(timeline.events);
    expect(serialized).not.toContain('13812345678');
    expect(serialized).toContain('138****5678');

    // 2. Dry-Run Fork 沙箱：拦截外部写工具且生产 archiveVersion 零变化
    llmScenario = 'FORK_WRITE_TOOL';
    const callsBeforeFork = executedExternalCalls.length;
    const forkRes = await opsService.forkSessionSandbox(adminCtx, {
      tenantId,
      sessionId: targetSessionId,
      fromStepIndex: 2,
      presetVersion: 1,
      overrideUserText: '复现发布测试',
    });
    expect(forkRes.dryRunIntercepts.length).toBeGreaterThanOrEqual(1);
    expect(forkRes.finalText).not.toContain('13988887777');
    expect(executedExternalCalls.length).toBe(callsBeforeFork);
    const afterSnap = await replayQuery.getRawSnapshot(tenantId, targetSessionId);
    expect(afterSnap.session.lastEventSeq).toBe(beforeSnap.session.lastEventSeq);
    expect(afterSnap.session.coldArchiveFileId).toBe(beforeSnap.session.coldArchiveFileId);

    // 3. 4 维观测聚合（合法时间窗返回 summary + series；>30 天窗返 422）
    const now = new Date();
    const obs = await opsService.queryObservability({
      from: new Date(now.getTime() - 24 * 3600 * 1000),
      to: new Date(now.getTime() + 60_000),
      granularity: 'hour',
      tenantId,
    });
    expect(obs.summary.totalRuns).toBeGreaterThanOrEqual(2);
    expect(obs.summary.approvedWithEditsCount).toBeGreaterThanOrEqual(1);
    expect(obs.series.length).toBeGreaterThanOrEqual(1);

    await expect(
      opsService.queryObservability({
        from: new Date(now.getTime() - 35 * 24 * 3600 * 1000),
        to: now,
        granularity: 'day',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });

    // 4. 单 Run ADMIN_KILLED 强停（复用 Cancel 通道 -> ADMIN_KILLED + wastedCredits）
    const killRunId = IdFactory.agentRun();
    createdRunIds.push(killRunId);
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentRunRepository.create(tx, tenantId, {
        id: killRunId,
        sessionId: targetSessionId,
        threadId: IdFactory.agentThread(),
        turnId: IdFactory.agentTurn(),
        storeId: storeAId,
        triggeredBy: ownerUserId,
        traceId: ownerCtx.traceId,
        idempotencyKey: `idem_kill_${killRunId}`,
        agentCode: customAgentCode,
        presetVersion: 1,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
      }),
    );
    await opsService.killRun(adminCtx, { tenantId, runId: killRunId, reason: '运维紧急演练' });
    llmScenario = 'SLOW_FOR_KILL';
    const killedRes = await executor.executeRun({
      ctx: ownerCtx,
      sessionId: targetSessionId,
      runId: killRunId,
      agentCode: customAgentCode,
      presetVersion: 1,
      userText: '长耗时任务',
      skipLockCheck: true,
      publishToStream: false,
    });
    expect(killedRes.status).toBe('ABORTED');
    expect(killedRes.turnEndReason).toBe('ADMIN_KILLED');
    expect(killedRes.appError?.code).toBe('AGENT_ADMIN_KILLED');

    // 5. 租户级实时熔断开关生效（503 AGENT_CIRCUIT_OPEN）并在测试结束关闭
    await opsService.setCircuitBreaker(adminCtx, {
      targetType: 'TENANT',
      targetId: tenantId,
      enabled: true,
      reason: '异常刷量紧急熔断',
      ttlSeconds: 300,
    });
    await expect(
      merchantAgentService.sendMessage(ownerCtx, targetSessionId, {
        content: '熔断期间发消息',
        idempotencyKey: `idem_cb_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'AGENT_CIRCUIT_OPEN', httpStatus: 503 });
    const circuitDetail = await merchantAgentService.getSessionDetail(ownerCtx, targetSessionId);
    expect(circuitDetail.messages.some((m) => m.role === 'user' && m.content === '熔断期间发消息')).toBe(true);
    expect(circuitDetail.messages.some((m) => m.role === 'assistant' && m.content.includes('没有开始执行'))).toBe(true);
    await opsService.setCircuitBreaker(adminCtx, {
      targetType: 'TENANT',
      targetId: tenantId,
      enabled: false,
      reason: '解除熔断',
    });
  }, 20_000);
});
