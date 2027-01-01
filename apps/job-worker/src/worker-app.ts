import { createReadStream } from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { createAssetWorker,createAssetMaintenance,createAssetAttemptDispatchSweep } from '@lingshu/core-domains/assets';
import { createRedisAgentCoordinator, createRedisDesktopHandsGateway } from '@lingshu/agent-runtime';
import { createWecomModelNurtureAdapter, resolveAssetFilenameByMime } from '@lingshu/core-domains/wecom';
import { createWecomWorkerHandlers } from './handlers/wecom.handlers.js';
import {
  runDesktopOfflineQueueSweeper,
  runDesktopRunningTimeoutSweeper,
} from './handlers/desktop-sweeper.handler.js';
import {
  createViralDesktopSettledHandler,
  type ViralDesktopSettledJobPayload,
} from './viral-desktop-settled.handler.js';
import {
  createCommentRadarSurfaceEmitter,
  createCommentScanSettledHandler,
  finalizeCommentPatrolRun,
  sweepTimedOutCommentScanBatches,
  type CommentScanSettledJobPayload,
} from './handlers/comment-scan-settled.handler.js';
import { createMapPoiReviewsSettledHandler } from './handlers/map-poi-reviews-settled.handler.js';
import {
  createDesktopAssetOpportunityHandler,
  type DesktopAssetSyncOpportunityPayload,
} from './handlers/desktop-asset-opportunity.handler.js';
import {
  createLegalAsyncHandlers,
  type LegalAwaitingConfirmTimeoutJobPayload,
  type LegalContractDiffJobPayload,
  type LegalContractReviewJobPayload,
  type LegalFilePurgeJobPayload,
} from './handlers/legal-async.handlers.js';
import {
  createCredentialVaultService,
  createPlatformConnectorInvoker,
  createResilienceExecutor,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
} from '@lingshu/capability-hub';
import {
  createContractDiffService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createLegalFileStorageAdapter,
  createLegalLlmAdapter,
  createLegalOfficialKbFallbackAdapter,
  createLegalPlaybookService,
  type LegalAsyncJobPort,
} from '@lingshu/core-domains/legal';
import {
  createMapPoiRadarService,
  createMapProviderFromEnv,
  createModelMapAiGeneratorAdapter,
} from '@lingshu/core-domains/map-radar';
import {
  createCommentMiningBusinessContextAdapter,
  createCommentMiningComplianceAdapter,
  createCommentMiningDesktopDispatcherAdapter,
  createCommentMiningLlmAdapter,
  createCommentMiningService,
  getMaxPatrolAccounts,
} from '@lingshu/core-domains/comment-mining';
import { createDesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import { commentMiningRepository } from '@lingshu/db';
import {
  createPgDesktopHandsGatewayStore,
  createRedisDesktopStatusPort,
  createPgCustomRoutineTurnDispatchAdapter,
  createProactiveBriefAggregator,
  createWeatherIntelService,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
} from '@lingshu/core-domains/agent-ops';
import {
  calculateUsageMetering,
  createRedisCreditGateAdapter,
  getViralPlanEntitlements,
  resolveTenantQuota,
} from '@lingshu/billing';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditMaintenanceJobs,
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  createStorageOrphanSweepJob,
  registerAgentFileScenePolicies,
  registerGeoFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createPaymentChannelRegistry,
  createWechatPayAdapters,
  createZeroAmountAdapter,
  type MockWechatGatewayState,
} from '@lingshu/core-domains/infra/payment';
import {
  createMockTencentCosAdapter,
  createProdTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  createOrderFulfillmentRegistry,
  createRefundService,
  type RefundService,
  createOrderService,
  createOrderTimeoutSweepJob,
  createPgOrderStore,
  createRedisOrderSyncThrottle,
} from '@lingshu/core-domains/order';
import {
  createPgSubscriptionStore,
  createPgTenantEntitlementPort,
  createPlanRefundHooks,
  createRefundPlanService,
  createSubscriptionLifecycleJobs,
  createTenantEntitlementSyncer,
  registerSubscriptionFulfillmentHandlers,
} from '@lingshu/core-domains/subscription';
import {
  anchorRows,
  createDbPool,
  desktopRepository,
  modelInvocationLogRepository,
  subscriptionRepository,
  wecomActionJobRepository,
  wecomConnectionRepository,
  tenantRepository,
  userRepository,
  viralRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import {
  createJiebaTokenizer,
  createKbIngestPipeline,
  createKbReindexService,
  createKbSearchService,
} from '@lingshu/kb';
import { createKbWorkerHandlers } from './handlers/kb-handlers.js';
import { createAgentZombieRunSweepJob } from './handlers/agent-zombie-sweep.js';
import { createAgentColdArchiveJob } from './handlers/agent-cold-archive.handler.js';
import { createAgentHandsCompletionHandler } from './handlers/agent-hands-completion.handler.js';
import { createAgentWaitDeadlineSweepJob } from './handlers/agent-wait-deadline-sweep.handler.js';
import { createLeadSlaSweepHandler } from './handlers/lead-sla-sweep.handler.js';
import { createGeoMaintenanceHandlers } from './handlers/geo/geo-maintenance.handlers.js';
import { createGeoAsyncHandlers } from './handlers/geo/geo-async.handlers.js';
import { createViralMaintenanceHandlers } from './handlers/viral-maintenance.handlers.js';
import { createLegalLedgerAlertSweepHandler } from './handlers/legal-ledger-alert-sweep.handler.js';
import { executeViralVideoRenderJob } from './handlers/viral-video-render.handler.js';
import { createAssetDistribution } from '@lingshu/core-domains/assets';
import { createLeadAttributionRuleSyncService } from '@lingshu/core-domains/lead';
import {
  createViralBenchmarkSweepExecutor,
  createViralDesktopDispatchAdapter,
  createViralPublishService,
  createViralRoiService,
  type ViralCoreDeps,
} from '@lingshu/core-domains/viral';
import {
  createBochaWebSearchAdapter,
  createGeoAnchorService,
  createGeoCreditPrecheckAdapter,
  createGeoDesktopDispatchAdapter,
  createGeoJobEnqueueAdapter,
  createPgFieldGuard,createGeoComplianceAdapter,
} from '@lingshu/core-domains/geo';
import {
  createLeadAttributionQueryService,
  createLeadHandoffBusService,
  createLeadSlaSweepService,
} from '@lingshu/core-domains/lead';
import { createModelDriftSweepJob } from './handlers/model-drift-sweep.handler.js';
import { createOpsHealthWatchdogHandler } from './handlers/ops-health-watchdog.handler.js';
import { createRecoveryScanJob } from './handlers/recovery-scan.job.js';
import {
  createProactiveMorningFlushHandler,
  createProactiveRoutineExecuteHandler,
  createProactiveRoutineSweepHandler,
  createProactiveThresholdProbeHandler,
} from './handlers/proactive/index.js';
import {
  createModelBillingAdapter,
  createModelFileResolverAdapter,
  createModelMediaStorageAdapter,
  createAssetModelBounds,createAssetModelRunner,createModelRuntime,
  type ModelRuntimeInstance,
} from '@lingshu/model-runtime';
import {
  createBullMqQueueRegistry,
  createBullMqWorkerHost,
  createRedisClient,
  createRedisLock,
  createRedisOpsAlertDedupStore,
  type BullMqQueueRegistry,
  type JobHandler,
} from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  buildFreshDeliveryId,
  createLogger,
  createWecomOpsAlertClient,
  IdFactory,
  JOB_QUEUES,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_NAMES,
  RedisKeys,
  type GeoAnchorPageId,
  type Logger,
  type ModelAsyncJobId,
  type PlanCode,
  type SubscriptionStatus,
  type TenantId,
} from '@lingshu/shared';
import type { JobWorkerEnv } from './config/env.js';
import type { ReadyCheckResult } from './health-server.js';
import { assertRequiredJobHandlers } from './job-handler-coverage.js';

export interface BuildJobWorkerAppOptions {
  readonly env: JobWorkerEnv;
  readonly logger?: Logger;
  /** 仅用于集成测试命名空间隔离，必须以 `ls:bullmq` 开头 */
  readonly bullmqPrefix?: string;
  /** 可选扩展处理器（如测试或后续业务队列处理器注入） */
  readonly extraMaintenanceHandlers?: ReadonlyMap<string, JobHandler>;
  readonly asyncWorkloadHandlers?: ReadonlyMap<string, JobHandler>;
  /** 仅非生产 mock 测试模式可选注入微信模拟状态 */
  readonly mockWechatGatewayState?: MockWechatGatewayState;
}

export interface JobWorkerApp {
  readonly logger: Logger;
  readonly queueRegistry: BullMqQueueRegistry;
  readonly modelRuntime: ModelRuntimeInstance;
  isReady(): Promise<ReadyCheckResult>;
  start(): Promise<void>;
  close(): Promise<void>;
}

function extractMaintenancePayload(raw: unknown): {
  readonly batchSize?: number;
  readonly tenantId?: TenantId;
} {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const batchSize =
    typeof obj.batchSize === 'number' && Number.isInteger(obj.batchSize) && obj.batchSize > 0
      ? obj.batchSize
      : undefined;
  const tenantId =
    typeof obj.tenantId === 'string' && obj.tenantId.startsWith('tn_')
      ? (obj.tenantId as TenantId)
      : undefined;
  return { batchSize, tenantId };
}

/**
 * apps/job-worker 独立进程 Composition Root：
 * - 连接严格隔离：Queue 组共用 1 条非阻塞 bullmq 连接，每个 Worker 独占 1 条独立 bullmq 连接；
 * - 统一托管 Wave 1 全部 9 项周期守护任务，并预留 async_workload 租户异步重负载队列。
 */
export async function buildJobWorkerApp(opts: BuildJobWorkerAppOptions): Promise<JobWorkerApp> {
  const { env } = opts;
  const logger = opts.logger ?? createLogger('job-worker', env.LOG_LEVEL);

  const dbPool = createDbPool({ connectionString: env.DATABASE_URL, logger });
  const redisGeneral = createRedisClient({ url: env.REDIS_URL, purpose: 'general', logger });
  const lock = createRedisLock(redisGeneral.client, logger);
  const queueRegistry = createBullMqQueueRegistry({
    redisUrl: env.REDIS_URL,
    logger,
    prefix: opts.bullmqPrefix,
  });

  // 1. 支付渠道与存储适配器
  const channelRegistry = createPaymentChannelRegistry();
  const wechat = createWechatPayAdapters({
    mode: env.WECHAT_PAY_MODE,
    prodConfig:
      env.WECHAT_PAY_MODE === 'prod'
        ? {
            mchId: env.WECHAT_PAY_MCH_ID ?? '',
            appId: env.WECHAT_PAY_APP_ID ?? '',
            serialNo: env.WECHAT_PAY_SERIAL_NO ?? '',
            privateKey: env.WECHAT_PAY_PRIVATE_KEY ?? '',
            apiV3Key: env.WECHAT_PAY_API_V3_KEY ?? '',
            platformPublicKey: env.WECHAT_PAY_PLATFORM_PUBLIC_KEY ?? '',
            notifyUrl: env.WECHAT_PAY_NOTIFY_URL ?? '',
            refundNotifyUrl: env.WECHAT_PAY_REFUND_NOTIFY_URL ?? '',
          }
        : undefined,
    mockState: opts.mockWechatGatewayState,
    logger,
  });
  channelRegistry.register(wechat.nativeAdapter);
  channelRegistry.register(wechat.jsapiAdapter);
  channelRegistry.register(createZeroAmountAdapter());

  const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
  if (env.TENCENT_COS_MODE === 'prod') {
    storageRegistry.register(
      createProdTencentCosAdapter({
        secretId: env.TENCENT_COS_SECRET_ID ?? '',
        secretKey: env.TENCENT_COS_SECRET_KEY ?? '',
        bucket: env.TENCENT_COS_BUCKET ?? '',
        region: env.TENCENT_COS_REGION ?? '',
        endpoint: env.TENCENT_COS_ENDPOINT,
        logger,
      }),
    );
  } else {
    const apiOrigin = (env.API_INTERNAL_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
    storageRegistry.register(
      createMockTencentCosAdapter({
        baseDownloadUrl: `${apiOrigin}/api/v1/public/storage/mock-download`,
        baseUploadUrl: `${apiOrigin}/api/v1/public/storage/mock-upload`,
      }).adapter,
    );
  }

  // 2. 装配 4 组共 9 项周期守护任务（全部具备系统级非阻塞锁）
  const creditAvailTtlSeconds = env.CREDIT_REDIS_AVAIL_TTL_SECONDS ?? 21_600;
  const creditStore = createPgCreditStore(dbPool.db);
  const creditGate = createRedisCreditGateAdapter(redisGeneral.client);
  const creditService = createCreditService({
    store: creditStore,
    gate: creditGate,
    lock,
    logger,
    config: {
      redisAvailTtlSeconds: creditAvailTtlSeconds,
      maxActiveHoldsPerTenant: env.CREDIT_MAX_ACTIVE_HOLDS_PER_TENANT ?? 100,
      maxSingleHoldPoints: env.CREDIT_MAX_SINGLE_HOLD_POINTS ?? 1_000_000,
      lowBalanceThresholdPoints: env.CREDIT_LOW_BALANCE_THRESHOLD_POINTS ?? 100,
    },
  });
  const creditQueryPort = createCreditQueryPort(creditStore);
  const creditJobs = createCreditMaintenanceJobs({
    store: creditStore,
    gate: creditGate,
    creditService,
    lock,
    logger,
    redisAvailTtlSeconds: creditAvailTtlSeconds,
  });

  const subStore = createPgSubscriptionStore(dbPool.db);
  const tenantEntitlementPort = createPgTenantEntitlementPort(dbPool.db);
  const entitlementSync = createTenantEntitlementSyncer({ subStore, tenantEntitlementPort });
  const subscriptionLifecycleJobs = createSubscriptionLifecycleJobs({
    subStore,
    creditService,
    creditQueryPort,
    entitlementSync,
    lock,
    logger,
    onTenantLifecycleChanged: async (tenantId, reason) => {
      const idempotencyKey = `geo_lifecycle_${tenantId}_${reason}_${Math.floor(Date.now() / 60_000)}`;
      await queueRegistry.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.GEO_LIFECYCLE_RECONCILE,
        {
          tenantId,
          traceId: `geo_life_${tenantId}` as import('@lingshu/shared').TraceId,
          idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: { tenantId, reason },
        },
      );
    },
  });

  // 注册订阅/加油包履约处理器，保障 order.timeout-sweep 遇渠道已付时自动完成补单履约（P0-1）
  const orderStore = createPgOrderStore(dbPool.db);
  const orderFulfillmentRegistry = createOrderFulfillmentRegistry();
  // 预约退款派发需要订单退款服务与计划钩子；refundService 在下方 orderStore 就绪后装配（延迟引用打破循环）
  let refundServiceRef: RefundService | undefined;
  const refundPlanService = createRefundPlanService({
    db: dbPool.db,
    subStore,
    entitlementSync,
    logger,
    creditService,
    lock,
    get refundService() {
      return refundServiceRef;
    },
  });
  const planRefundHooks = createPlanRefundHooks({ subStore, refundPlanService });
  registerSubscriptionFulfillmentHandlers(orderFulfillmentRegistry, {
    subStore,
    creditService,
    entitlementSync,
    logger,
    beforeRefundCreate: planRefundHooks.beforeRefundCreate,
    onOrderRefunded: planRefundHooks.onOrderRefunded,
    onOrderRefundFailed: planRefundHooks.onOrderRefundFailed,
  });
  refundServiceRef = createRefundService({
    orderStore,
    channelRegistry,
    fulfillmentRegistry: orderFulfillmentRegistry,
    lock,
    logger,
  });
  const orderSyncThrottle = createRedisOrderSyncThrottle(redisGeneral.client);
  const orderService = createOrderService({
    orderStore,
    channelRegistry,
    fulfillmentRegistry: orderFulfillmentRegistry,
    lock,
    syncThrottle: orderSyncThrottle,
    syncThrottleMs: env.ORDER_SYNC_THROTTLE_MS,
    logger,
  });
  const orderTimeoutSweepJob = createOrderTimeoutSweepJob({
    orderStore,
    orderService,
    lock,
    logger,
  });

  const fileStore = createPgFileStore(dbPool.db);
  const filePolicyRegistry = createFileScenePolicyRegistry();
  registerAgentFileScenePolicies(filePolicyRegistry);
  registerGeoFileScenePolicies(filePolicyRegistry);
  filePolicyRegistry.register({
    bizDomain: 'model_runtime',
    bizScene: 'generated_media',
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'],
    maxSizeBytes: 300 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  filePolicyRegistry.register({
    bizDomain: 'model_runtime',
    bizScene: 'generated_audio',
    allowedMimeTypes: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus', 'audio/flac', 'audio/pcm'],
    maxSizeBytes: 100 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  filePolicyRegistry.register({
    bizDomain: 'kb',
    bizScene: 'document',
    allowedMimeTypes: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
      'text/markdown',
      'text/plain',
    ],
    maxSizeBytes: 50 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'CLIENT_PRESIGN',
    requiredPermission: 'kb.manage',
  });
  filePolicyRegistry.register({
    bizDomain: 'kb',
    bizScene: 'image',
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    maxSizeBytes: 20 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'CLIENT_PRESIGN',
    requiredPermission: 'kb.manage',
  });
  filePolicyRegistry.register({
    bizDomain: 'kb',
    bizScene: 'extracted_asset',
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    maxSizeBytes: 20 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  filePolicyRegistry.register({
    bizDomain: 'viral',
    bizScene: 'rendered_video',
    allowedMimeTypes: ['video/mp4'],
    maxSizeBytes: 200 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  const fileService = createFileService({
    fileStore,
    policyRegistry: filePolicyRegistry,
    storageRegistry,
    logger,
  });
  const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

  // 2.5 装配全模态 ModelRuntime（共享 catalog-pricing + 993 流式转存 + BullMQ 轮询队列）
  const catalogPricingStore = createPgCatalogPricingStore(dbPool.db);
  const catalogPricingCache = createRedisCatalogPricingCache(redisGeneral.client, logger);
  const pricingService = createPricingService({
    store: catalogPricingStore,
    cache: catalogPricingCache,
    logger,
  });
  const meteringService = createMeteringService({
    pricingService,
    creditService,
    creditQueryPort,
    tenantAccessGuard: createPgTenantAccessGuard(dbPool.db),
    logger,
  });
  const modelRuntime = createModelRuntime({
    db: dbPool.db,
    redis: redisGeneral.client,
    redisLock: lock,
    credentialSecret: env.MODEL_CREDENTIAL_SECRET,
    webhookBaseUrl: env.MODEL_RUNTIME_WEBHOOK_BASE_URL,
    ssrfOptions: { allowHttpForLocalMock: env.NODE_ENV !== 'production' },
    billingPort: createModelBillingAdapter({
      pricingService,
      meteringService,
      calculateUsageMetering,
    }),
    fileResolver: createModelFileResolverAdapter({ fileQueryPort }),
    mediaStoragePort: createModelMediaStorageAdapter({ fileService, fileQueryPort }),
    asyncQueuePort: {
      async enqueuePollJob(input) {
        await queueRegistry.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL,
          {
            traceId: input.traceId,
            tenantId: input.tenantId,
            idempotencyKey: `poll:${input.jobId}`,
            deliveryId: buildFreshDeliveryId(),
            triggerSource: 'event',
            payload: { jobId: input.jobId },
          },
          { delayMs: input.delayMs, priority: input.priority ?? 5, attempts: 1 },
        );
      },
    },
  });

  // D5：向 model_async_jobs 终态分发器注册 AGENT_HANDS_EXECUTION，真实桥接至 signalTurn()
  modelRuntime.client.asyncOps.completionRegistry.register(
    'AGENT_HANDS_EXECUTION',
    createAgentHandsCompletionHandler({ db: dbPool.db, redis: redisGeneral.client }),
  );

  const storageOrphanSweepJob = createStorageOrphanSweepJob({
    sweepAssets: createAssetMaintenance(dbPool.db,storageRegistry,logger,queueRegistry),
    fileStore,
    storageRegistry,
    lock,
    logger,
  });

  const kbTokenizer = createJiebaTokenizer();
  const kbIngestPipeline = createKbIngestPipeline({
    db: dbPool.db,
    redis: redisGeneral.client,
    redisLock: lock,
    modelRuntime: modelRuntime.client,
    meteringService,
    fileService,
    fileQueryPort,
    tokenizer: kbTokenizer,
    logger,
    internalApiOrigin: (env.API_INTERNAL_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, ''),
  });
  const kbReindexService = createKbReindexService({
    db: dbPool.db,
    redis: redisGeneral.client,
    modelRuntime: modelRuntime.client,
    jobQueue: queueRegistry,
    logger,
  });
  const kbHandlers = createKbWorkerHandlers({
    db: dbPool.db,
    jobQueue: queueRegistry,
    kbIngestPipeline,
    kbReindexService,
  });

  const agentZombieRunSweepJob = createAgentZombieRunSweepJob({
    db: dbPool.db,
    logger,
  });
  const agentColdArchiveJob = createAgentColdArchiveJob({
    db: dbPool.db,
    fileService,
    fileQueryPort,
    logger,
  });
  const leadHandoffBus = createLeadHandoffBusService({
    db: dbPool.db,
    redis: redisGeneral.client,
    creditQueryPort,
  });
  const leadSlaSweepService = createLeadSlaSweepService({
    db: dbPool.db,
    onFollowUpDueInTx: async (tx, tenantId, leads, now) => {
      const conn = await wecomConnectionRepository.findActiveByTenant(tx, tenantId);
      if (!conn || !conn.agentId) return [];
      const members = await wecomConnectionRepository.listMembers(tx, tenantId, conn.id);
      const memberByUserId = new Map<string, string>(
        members
          .filter((m) => m.isActive && m.boundUserId)
          .map((m) => [m.boundUserId as string, m.wecomUserId]),
      );
      const inserted: Array<{ readonly leadId: import('@lingshu/shared').LeadId; readonly actionJobId: string }> = [];
      for (const lead of leads) {
        const wecomUserId = lead.assigneeUserId ? memberByUserId.get(lead.assigneeUserId) : undefined;
        if (!wecomUserId) continue;
        const { row: job } = await wecomActionJobRepository.createOrGet(tx, tenantId, {
          connectionId: conn.id,
          storeId: (lead.storeId ?? null) as import('@lingshu/shared').StoreId | null,
          subjectId: lead.id,
          kind: 'FOLLOWUP_REMINDER',
          status: 'READY',
          idempotencyKey: `followup_reminder:${lead.id}:${now.toISOString().slice(0, 10)}`,
          snapshotCipher: JSON.stringify({
            leadId: lead.id,
            leadName: lead.customerName ?? '意向客户',
            wecomUserId,
            nextFollowUpAt: lead.nextFollowUpAt?.toISOString() ?? null,
          }),
          nextRunAt: now,
        });
        if (job) {
          inserted.push({ leadId: lead.id as import('@lingshu/shared').LeadId, actionJobId: job.id });
        }
      }
      return inserted;
    },
    onFollowUpDueAfterCommit: async (tenantId, items) => {
      for (const item of items) {
        await queueRegistry.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH,
          {
            tenantId,
            traceId: IdFactory.trace(),
            idempotencyKey: `wecom:followup_reminder:${item.actionJobId}`,
            deliveryId: buildFreshDeliveryId(),
            triggerSource: 'schedule',
            payload: { actionJobId: item.actionJobId },
          },
          { attempts: 3, backoffDelayMs: 3_000 },
        );
      }
    },
  });
  const leadSlaSweepHandler = createLeadSlaSweepHandler({
    leadSlaSweepService,
    lock,
    logger,
  });
  const geoPublicBaseUrl = process.env.GEO_PUBLIC_BASE_URL || 'http://localhost:3010';
  const leadAttributionQueryPort = createLeadAttributionQueryService({ db: dbPool.db });
  const fieldGuard = createPgFieldGuard({
    db: dbPool.db,
    redis: redisGeneral.client,
    logger,
  });
  const geoComplianceCheck=createGeoComplianceAdapter(fieldGuard);
  // 932 双向闭环：供异步素材理解变 BLOCKED 时同事务下线引用该素材的线上 GEO 名片并失效公开缓存。
  const geoAnchorForAssetHook = createGeoAnchorService({
    db: dbPool.db,
    subscriptionReader: {
      async getTenantSubscriptionSnapshot() {
        return { planCode: 'TRIAL' as PlanCode, status: 'TRIAL' as SubscriptionStatus, gracePeriodEnd: null };
      },
    },
    complianceCheck: geoComplianceCheck,
    publicCache: {
      async invalidateAnchorSlug(tenantSlug, storeSlug) {
        await redisGeneral.client.del(
          RedisKeys.geoSsrPage(tenantSlug, storeSlug),
          RedisKeys.geoLlmsTxt(tenantSlug, storeSlug),
        );
      },
      async bumpIndexVersion() {
        return redisGeneral.client.incr(RedisKeys.geoIndexVersion());
      },
      async recordCrawlerHit(anchorPageId, dayKey) {
        await redisGeneral.client.hincrby(RedisKeys.geoCrawlerHitsDay(dayKey), anchorPageId, 1);
      },
    },
  });
  const processAsset=createAssetWorker({
    db:dbPool.db,redis:redisGeneral.client,storage:storageRegistry,lock,compliance:fieldGuard,queue:queueRegistry,
    meter:meteringService,credit:creditQueryPort,creditStore,refundConsumption:creditService.refundConsumption,pricing:pricingService,
    models:createAssetModelBounds(modelRuntime),run:createAssetModelRunner(modelRuntime.client),
    onGeoAnchorsBlocked: async (tx, ctx, anchorPageIds) => {
      const slugs = await geoAnchorForAssetHook.handleBlockedAssetInTx(
        tx,
        ctx,
        anchorPageIds as GeoAnchorPageId[],
      );
      return () => geoAnchorForAssetHook.invalidatePublicAnchors(slugs);
    },
  });
  const sweepAssetAttempts=createAssetAttemptDispatchSweep(dbPool.db,logger,queueRegistry);
  const geoCreditPrecheck = createGeoCreditPrecheckAdapter(creditQueryPort);
  const geoJobEnqueue = createGeoJobEnqueueAdapter(queueRegistry);
  // Feature 934/935：为 job-worker 装配跨实例桌面端 RPC 网关，打通 3 引擎单槽位接力与 PRO 周期真探针派发
  const desktopRpcSub = redisGeneral.client.duplicate();
  const desktopHandsGateway = await createRedisDesktopHandsGateway({
    callerInstanceId: `job-worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    redis: redisGeneral.client,
    pubSubSubscriber: desktopRpcSub,
    store: createPgDesktopHandsGatewayStore(dbPool.db),
    logger,
  });
  const geoDesktopDispatch = createGeoDesktopDispatchAdapter({
    db: dbPool.db,
    redis: redisGeneral.client,
    handsGateway: desktopHandsGateway,
  });
  const geoMaintenanceHandlers = createGeoMaintenanceHandlers({
    db: dbPool.db,
    redis: redisGeneral.client,
    lock,
    logger,
    publicBaseUrl: geoPublicBaseUrl,
    complianceCheck: geoComplianceCheck,
    leadAttributionQuery: leadAttributionQueryPort,
    desktopDispatch: geoDesktopDispatch,
    jobEnqueue: geoJobEnqueue,
  });
  const geoAsyncHandlers = createGeoAsyncHandlers({
    db: dbPool.db,
    redis: redisGeneral.client,
    logger,
    publicBaseUrl: geoPublicBaseUrl,
    complianceCheck: geoComplianceCheck,
    creditPrecheck: geoCreditPrecheck,
    desktopDispatch: geoDesktopDispatch,
    jobEnqueue: geoJobEnqueue,
  });
  const agentWaitDeadlineSweepJob = createAgentWaitDeadlineSweepJob({
    db: dbPool.db,
    redis: redisGeneral.client,
    lock,
    creditService,
    onLeadHandoffExpiredInTx: (tx, tenantId, input) =>
      leadHandoffBus.onHandoffSettledInTx(tx, tenantId, {
        ...input,
        outcome: 'EXPIRED',
        finalText: '',
        errorCode: 'HANDOFF_EXPIRED',
      }),
    logger,
  });
  const modelDriftSweepJob = createModelDriftSweepJob({
    modelRuntime: modelRuntime.client,
    logger,
  });
  const opsAlertClient = createWecomOpsAlertClient({
    webhookUrl: env.OPS_ALERT_WECOM_WEBHOOK_URL,
    envLabel: env.OPS_ALERT_ENV_LABEL ?? env.NODE_ENV,
    defaultDedupSeconds: env.OPS_ALERT_DEDUP_SECONDS,
    dedupStore: createRedisOpsAlertDedupStore(redisGeneral.client),
    logger,
  });
  const opsHealthWatchdog = createOpsHealthWatchdogHandler({
    db: dbPool.db,
    pingDb: () => dbPool.ping(),
    redis: redisGeneral.client,
    pingRedis: () => redisGeneral.ping(),
    jobControl: queueRegistry,
    opsAlertClient,
    logger,
    apiHealthUrl: env.API_INTERNAL_HEALTH_URL,
    agentWorkerHealthUrl: env.AGENT_WORKER_INTERNAL_HEALTH_URL,
  });

  const recoveryScanJob = createRecoveryScanJob({
    db: dbPool.db,
    logger,
  });

  const agentCoordinator = createRedisAgentCoordinator(redisGeneral.client);
  const proactiveCreditQueryAdapter = createProactiveCreditQueryAdapter({
    db: dbPool.db,
    creditQueryPort,
  });
  const proactiveDesktopPort = createRedisDesktopStatusPort({
    db: dbPool.db,
    redis: redisGeneral.client,
  });
  const proactiveRoutineService = createProactiveRoutineService({
    db: dbPool.db,
    creditQueryPort: proactiveCreditQueryAdapter,
  });
  const weatherFetch = createSsrfSafeFetch({
    allowLocalhostDev: process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true',
  });
  const weatherPlatformInvoker = createPlatformConnectorInvoker({
    db: dbPool.db,
    redis: redisGeneral.client,
    credentialVault: createCredentialVaultService({
      db: dbPool.db,
      redis: redisGeneral.client,
      keyRing: resolveCredentialKeyRing(process.env),
      fetchImpl: weatherFetch,
      logger,
    }),
    resilienceExecutor: createResilienceExecutor(redisGeneral.client),
    meteringService,
    fetchImpl: weatherFetch,
    logger,
  });
  const weatherIntelService = createWeatherIntelService({
    db: dbPool.db,
    platformInvoker: weatherPlatformInvoker,
    logger,
  });
  const proactiveBriefAggregator = createProactiveBriefAggregator({
    db: dbPool.db,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort: proactiveDesktopPort,
    weatherIntelService,
  });
  const proactiveProbeRunner = createProactiveProbeRunner({
    db: dbPool.db,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort: proactiveDesktopPort,
  });
  const viralLeadRuleSync = createLeadAttributionRuleSyncService();
  const viralAssetDist = createAssetDistribution({
    db: dbPool.db,
    version: async () => 'v0',
  });
  const viralLeadQuery = createLeadAttributionQueryService({ db: dbPool.db });
  const viralDesktopDispatch = createViralDesktopDispatchAdapter({
    db: dbPool.db,
    redis: redisGeneral.client,
    handsGateway: desktopHandsGateway,
    logger,
  });
  const viralWebSearch =
    process.env.WEB_SEARCH_PROVIDER === 'bocha' && process.env.BOCHA_API_KEY?.trim()
      ? createBochaWebSearchAdapter({
          apiKey: process.env.BOCHA_API_KEY.trim(),
          baseUrl: process.env.BOCHA_API_BASE_URL,
          logger,
        })
      : undefined;
  const runViralBenchmarkSweep = createViralBenchmarkSweepExecutor({
    db: dbPool.db,
    webSearchProvider: viralWebSearch,
    dispatchBenchmarkSweep: viralDesktopDispatch.dispatchBenchmarkSweep,
    logger,
  });

  const viralCoreDeps: ViralCoreDeps = {
    db: dbPool.db,
    creditGate: {
      getSpendablePoints: async (tCtx) => {
        const summary = await creditQueryPort.getAccountSummary(tCtx);
        return summary.signedNetAvailablePoints;
      },
    },
    compliance: { checkFields: async () => ({ status: 'PASS', hits: [] }) },
    assets: {
      syncAssetReferencesInTx: async () => ({ count: 0 }),
      syncAssetReferencesSystemInTx: (tx, tenantId, items) =>
        viralAssetDist.syncAssetReferencesSystemInTx(tx, tenantId, items),
      recordAssetUsageSystemInTx: (tx, tenantId, item) =>
        viralAssetDist.recordAssetUsageSystemInTx(tx, tenantId, item),
      syncWorkAttributionContributionInTx: (tx, tenantId, input) =>
        viralAssetDist.syncWorkAttributionContributionInTx(tx, tenantId, input),
    },
    hands: {
      async assertSlotAuthorizedForPublish(tx, tenantId, input) {
        const slot = await desktopRepository.findSlotById(tx, tenantId, input.slotId);
        if (!slot) throw new Error('VIRAL_SLOT_NOT_FOUND');
        if (slot.storeId && slot.storeId !== input.storeId) throw new Error('VIRAL_SLOT_STORE_MISMATCH');
        if (slot.platform !== input.platform) throw new Error('VIRAL_SLOT_PLATFORM_MISMATCH');
        const dev = await desktopRepository.findDeviceById(tx, tenantId, slot.deviceId as never);
        if (!dev || dev.status !== 'ACTIVE') throw new Error('VIRAL_DEVICE_INACTIVE');
        return { accountDisplayName: slot.accountLabel || `${slot.platform}账号` };
      },
      dispatchPublishExecution: viralDesktopDispatch.dispatchPublishExecution,
      cancelExecutionBestEffort: async (tenantId, desktopExecutionId, reason) => {
        await desktopHandsGateway
          .sendCancel(
            {
              traceId: `viral_cancel_${desktopExecutionId}` as import('@lingshu/shared').TraceId,
              tenantId,
              userId: 'usr_system' as import('@lingshu/shared').UserId,
              role: 'tenant_owner',
            },
            { executionId: desktopExecutionId as never, reason },
          )
          .catch((err) => {
            logger.warn({ err, tenantId, desktopExecutionId, reason }, '追爆取消桌面执行尽力通知失败');
          });
      },
    },
    entitlements: {
      async resolve(tx, tenantId) {
        const [tenant, sub] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
        ]);
        const planCode = (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
        const baseViral = getViralPlanEntitlements(planCode);
        const snap = (tenant?.entitlementsSnapshot ?? {}) as { viral?: Partial<import('@lingshu/shared').ViralPlanEntitlements> };
        const now = new Date();
        return {
          planCode,
          viral: { ...baseViral, ...(snap.viral ?? {}) },
          currentPeriodStart: sub?.currentPeriodStart ?? new Date(now.getTime() - 86_400_000),
          currentPeriodEnd: sub?.currentPeriodEnd ?? new Date(now.getTime() + 30 * 86_400_000),
        };
      },
    },
    actorVerifier: {
      assertActorAndTenantActiveInTx: async () => {},
      async assertAuthorizerActiveInTx(tx, tenantId, authorizerUserId, storeId, requiredPermissions) {
        const [tenant, user] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          userRepository.findById(tx, tenantId, authorizerUserId),
        ]);
        if (!tenant || tenant.status === 'FROZEN_READONLY' || tenant.status === 'ARCHIVED' || tenant.status === 'INACTIVE') {
          throw new Error('TENANT_FROZEN_READONLY');
        }
        if (!user || user.status !== 'ACTIVE') throw new Error('AUTH_ACCOUNT_DISABLED');
        const { hasAllPermissions } = await import('@lingshu/shared');
        if (!hasAllPermissions(user.role, requiredPermissions)) throw new Error('FORBIDDEN');
        if (user.role !== 'tenant_owner' && user.storeId !== storeId) throw new Error('FORBIDDEN');
      },
    },
    leadRuleSync: viralLeadRuleSync,
    leadQuery: viralLeadQuery,
  };
  const viralPublishService = createViralPublishService(viralCoreDeps);
  const viralRoiService = createViralRoiService(viralCoreDeps);

  let wecomNurtureRoutineTriggerFn:
    | ((input: {
        readonly ctx: import('@lingshu/shared').TenantContext;
        readonly routine: { readonly id: string; readonly routineType: string; readonly storeId: import('@lingshu/shared').StoreId | null };
        readonly windowKey: string;
      }) => Promise<{ readonly skippedCredit?: boolean; readonly summaryText: string; readonly bullets?: readonly string[] }>)
    | null = null;
  let commentPatrolRoutineTriggerFn:
    | NonNullable<Parameters<typeof createProactiveRoutineExecutor>[0]['commentPatrolRoutineTrigger']>
    | null = null;
  let mapDistrictPatrolTriggerFn:
    | NonNullable<Parameters<typeof createProactiveRoutineExecutor>[0]['mapDistrictPatrolTrigger']>
    | null = null;
  const proactiveRoutineExecutor = createProactiveRoutineExecutor({
    db: dbPool.db,
    lock,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    briefAggregator: proactiveBriefAggregator,
    probeRunner: proactiveProbeRunner,
    concurrencySlot: {
      acquire: (tenantId, runSlotId, limit, ttlMs) =>
        agentCoordinator.acquireConcurrencySlot({
          tenantId,
          runId: runSlotId as import('@lingshu/shared').AgentRunId,
          limit,
          leaseMs: ttlMs,
        }),
    },
    customRoutineTurnDispatch: createPgCustomRoutineTurnDispatchAdapter({
      db: dbPool.db,
      publishTurnWake: async (turnId) => {
        await agentCoordinator.publishTurnWake(turnId as import('@lingshu/shared').AgentTurnId);
      },
    }),
    wecomNurtureRoutineTrigger: async (input) => {
      if (!wecomNurtureRoutineTriggerFn) {
        return { summaryText: '企微养熟模块初始化中' };
      }
      return wecomNurtureRoutineTriggerFn(input);
    },
    geoPeriodicProbeTrigger: async ({ ctx, routine, windowKey }) => {
      const keywords = await geoAsyncHandlers.probeService.listKeywords(ctx);
      const activeIds = keywords
        .filter((k) => k.status === 'ACTIVE')
        .map((k) => k.id as import('@lingshu/shared').GeoKeywordId);
      if (activeIds.length === 0) {
        return { reservedWords: 0, summaryText: '当前暂无活跃意图词，已跳过本次周期真探针' };
      }
      const res = await geoAsyncHandlers.probeService.triggerProbe(ctx, {
        probeMode: 'DESKTOP_REAL',
        keywordIds: activeIds,
        idempotencyKey: `routine_geo_probe:${routine.id}:${windowKey}`,
        triggerSource: 'PROACTIVE_ROUTINE',
      });
      return {
        probeRunId: res.probeRunId,
        reservedWords: res.reservedWords,
        summaryText: `已触发 ${res.reservedWords} 个意图词的桌面端三引擎周期真探针`,
      };
    },
    viralBenchmarkSweepTrigger: async ({ ctx }) => runViralBenchmarkSweep({ ctx }),
    commentPatrolRoutineTrigger: async (input) => {
      if (!commentPatrolRoutineTriggerFn) {
        throw new Error('公域评论每日巡检执行器尚未就绪');
      }
      return commentPatrolRoutineTriggerFn(input);
    },
    mapDistrictPatrolTrigger: async (input) => {
      if (!mapDistrictPatrolTriggerFn) {
        return { hasAnomaly: false, summaryText: '商圈竞品巡检执行器尚未就绪', bullets: [] };
      }
      return mapDistrictPatrolTriggerFn(input);
    },
  });
  const proactiveSweepHandler = createProactiveRoutineSweepHandler({
    db: dbPool.db,
    queuePort: queueRegistry,
    logger,
  });
  const proactiveExecuteHandler = createProactiveRoutineExecuteHandler({
    executor: proactiveRoutineExecutor,
    queuePort: queueRegistry,
  });
  const proactiveProbeHandler = createProactiveThresholdProbeHandler(proactiveProbeRunner);
  const proactiveMorningFlushHandler = createProactiveMorningFlushHandler(proactiveProbeRunner);

  const viralMaintenanceHandlers = createViralMaintenanceHandlers({
    db: dbPool.db,
    logger,
    settlePendingRenderJob: async ({ tenantId, renderJobId, holdId, payload }) => {
      const actualPoints = Number(payload['actualPoints'] ?? 0);
      const costCnyMicros = Number(payload['costCnyMicros'] ?? 0);
      await creditService.commitHold(
        {
          traceId: `viral_settle_${renderJobId}` as import('@lingshu/shared').TraceId,
          tenantId,
          userId: 'usr_system' as import('@lingshu/shared').UserId,
          role: 'tenant_owner',
        },
        {
          holdId,
          actualPoints: Math.max(0, Math.trunc(actualPoints)),
          costCnyMicros: Math.max(0, Math.trunc(costCnyMicros)),
        },
      );
    },
    // R2-P0-2：统一委派 viralPublishService.settlePublishOutcome，保障状态机守卫、932/944 副作用与父任务同步
    onPublishTimedOut: async (tenantId, publishItemId) => {
      await viralPublishService.settlePublishOutcome(tenantId, {
        publishItemId,
        outcome: 'TIMEOUT_OR_DISCONNECTED',
      });
    },
    // R2-P0-3：真实派发 935 互动回采任务并推进下一衰减窗口
    onMetricsCollectDue: async (tenantId, publishItemId, windowType) => {
      const item = await withTenantTransaction(dbPool.db, tenantId, (tx) =>
        viralRepository.findPublishItemById(tx, tenantId, publishItemId),
      );
      if (!item || item.status !== 'PUBLISHED') return;
      await viralDesktopDispatch.dispatchMetricsCollect(tenantId, {
        publishItemId,
        storeId: item.storeId as import('@lingshu/shared').StoreId,
        accountSlotId: item.accountSlotId as import('@lingshu/shared').DesktopSlotId,
        platform: item.platform,
        windowType: windowType === '24H' || windowType === '72H' || windowType === '168H' ? windowType : '24H',
        platformWorkId: item.platformWorkId,
        publishedUrl: item.publishedUrl,
      });
      await withTenantTransaction(dbPool.db, tenantId, (tx) =>
        viralRepository.updatePublishItem(tx, tenantId, publishItemId, {
          metricsStatus: 'SCHEDULED',
          nextCollectWindow: windowType === '24H' ? '72H' : windowType === '72H' ? '168H' : null,
          nextCollectDueAt:
            windowType === '24H'
              ? new Date(Date.now() + 48 * 3_600_000)
              : windowType === '72H'
                ? new Date(Date.now() + 96 * 3_600_000)
                : null,
        }),
      );
    },
    // R2-P0-3：排期到点复核授权人/槽位后派发 935 并回写 desktopExecutionId
    onScheduledPublishDue: async (tenantId, publishItemId) => {
      await viralPublishService.dispatchDueScheduledItem(tenantId, publishItemId);
    },
    onAttributionRetryDue: async (tenantId, publishItemId) => {
      await withTenantTransaction(dbPool.db, tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, tenantId, publishItemId);
        if (!item) return;
        const draft = await viralRepository.findDraftById(tx, tenantId, item.draftId as never);
        if (!draft) return;
        const hook = (draft.attributionHookJson ?? {}) as { type?: string; token?: string };
        if (hook.token && hook.type && hook.type !== 'NONE') {
          await viralLeadRuleSync.upsertSoftAttributionRule(tx, tenantId, {
            storeId: item.storeId as import('@lingshu/shared').StoreId,
            sourceChannel: 'VIRAL_CONTENT',
            sourceObjectId: draft.attributionSourceObjectId,
            sourceObjectName: draft.title,
            keywordCode: hook.type === 'SECRET_CODE' ? hook.token : undefined,
            wecomStateTag: hook.type === 'QRCODE' ? hook.token : undefined,
            pageParamToken: hook.type === 'PAGE_PARAM' ? hook.token : undefined,
          });
        }
        await viralRepository.updatePublishItem(tx, tenantId, publishItemId, {
          attributionSyncStatus: 'SYNCED',
        });
      });
    },
  });

  const viralRenderHandlers = new Map<string, JobHandler>([
    [
      ASYNC_WORKLOAD_JOB_NAMES.VIRAL_VIDEO_RENDER,
      async (ctx) => {
        const p = ctx.envelope.payload as {
          renderJobId?: string;
          tenantId?: string;
          storeId?: string;
          draftId?: string;
          draftVersion?: number;
          userId?: string;
          role?: string;
        };
        if (!p.renderJobId || !p.tenantId || !p.draftId) {
          return { skipped: true };
        }
        const tenantId = p.tenantId as import('@lingshu/shared').TenantId;
        const renderJobId = p.renderJobId as import('@lingshu/shared').ViralRenderJobId;
        const jobRow = await withTenantTransaction(dbPool.db, tenantId, (tx) =>
          viralRepository.findRenderJobById(tx, tenantId, renderJobId),
        );
        if (!jobRow) return { skipped: true };
        await executeViralVideoRenderJob(
          {
            db: dbPool.db,
            logger,
            speech: {
              // R2-P0-1：完整透传 saveToCos 与 AGGREGATE_TO_PARENT 聚合计费上下文，并回传 billingSummary
              synthesize: async (tCtx, req) => {
                const res = await modelRuntime.client.speech.synthesize(tCtx, {
                  target: req.target,
                  idempotencyKey: req.idempotencyKey,
                  text: req.text,
                  voiceId: req.voiceId,
                  saveToCos: req.saveToCos,
                  billingContext: req.billingContext,
                });
                return {
                  fileId: res.fileId,
                  durationMs: res.durationMs,
                  voiceFallbackApplied: res.voiceFallbackApplied,
                  meta: { invocationId: res.meta.invocationId, modelKey: res.meta.modelKey },
                  billingSummary: {
                    points: res.billingSummary.points,
                    costCnyMicros: res.billingSummary.costCnyMicros,
                  },
                };
              },
            },
            metering: {
              settleAggregatedCommit: async (tCtx, input) => {
                await creditService.commitHold(tCtx, {
                  holdId: input.holdId,
                  actualPoints: input.actualPoints,
                  costCnyMicros: input.costCnyMicros,
                });
              },
              releaseHold: async (tCtx, input) => {
                await creditService.releaseHold(tCtx, {
                  holdId: input.holdId,
                  reason: input.failureReason,
                });
              },
            },
            // R2-P0-1：注入真实 storageRegistry / fileQueryPort / fileService 实现 COS 下载、上传与清理
            cos: {
              downloadToFile: async (fileIdOrKey, destPath) => {
                const buf = fileIdOrKey.startsWith('file_')
                  ? (await fileQueryPort.getObjectBuffer(tenantId, fileIdOrKey as import('@lingshu/shared').FileId)).buffer
                  : await storageRegistry.getDefault().getObjectBuffer(fileIdOrKey);
                await fsPromises.writeFile(destPath, buf);
                return destPath;
              },
              uploadVideoStream: async (tid, localPath) => {
                const ingested = await fileService.ingestServerStream(
                  {
                    traceId: ctx.envelope.traceId,
                    tenantId: tid,
                    storeId: (p.storeId ?? jobRow.storeId) as import('@lingshu/shared').StoreId,
                    userId: (p.userId ?? 'usr_system') as import('@lingshu/shared').UserId,
                    role: (p.role ?? 'tenant_owner') as import('@lingshu/shared').UserRole,
                  },
                  {
                    bizDomain: 'viral',
                    bizScene: 'rendered_video',
                    fileName: `${renderJobId}.mp4`,
                    mimeType: 'video/mp4',
                    stream: createReadStream(localPath),
                    idempotencyKey: `viral_render_mp4:${tid}:${renderJobId}`,
                  },
                );
                return ingested.fileId;
              },
              deleteBestEffort: async (tid, fileId) => {
                try {
                  const row = await withTenantTransaction(dbPool.db, tid, (tx) =>
                    fileStore.findById(tx, tid, fileId as import('@lingshu/shared').FileId),
                  );
                  if (row?.objectKey) {
                    await storageRegistry.getDefault().deleteObject(row.objectKey);
                  }
                } catch (err) {
                  logger.warn({ err, tenantId: tid, fileId }, '清理追爆临时音频对象失败，已忽略');
                }
              },
              exists: async (cosKey) => {
                try {
                  const head = await storageRegistry.getDefault().headObject(cosKey);
                  return head.exists;
                } catch {
                  return false;
                }
              },
            },
          },
          {
            tenantId,
            renderJobId,
            draftId: p.draftId as import('@lingshu/shared').ViralDraftId,
            draftVersion: Number(p.draftVersion ?? jobRow.draftVersion),
            holdId: (jobRow.holdId ?? '') as import('@lingshu/shared').HoldId,
            ctx: {
              traceId: ctx.envelope.traceId,
              tenantId,
              storeId: (p.storeId ?? jobRow.storeId) as import('@lingshu/shared').StoreId,
              userId: (p.userId ?? 'usr_system') as import('@lingshu/shared').UserId,
              role: (p.role ?? 'tenant_owner') as import('@lingshu/shared').UserRole,
            },
          },
        );
        return { ok: true, renderJobId };
      },
    ],
  ]);

  const maintenanceHandlers = new Map<string, JobHandler>([
    [
      MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return orderTimeoutSweepJob.sweepExpiredOrders({ batchSize: p.batchSize });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.CREDIT_HOLD_EXPIRY,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return creditJobs.holdExpirySweepJob.runOnce({ ...p, traceId: ctx.envelope.traceId });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.CREDIT_BUCKET_EXPIRY,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return creditJobs.bucketExpirySweepJob.runOnce({ ...p, traceId: ctx.envelope.traceId });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.CREDIT_RECONCILIATION,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return creditJobs.reconciliationJob.runOnce({ ...p, traceId: ctx.envelope.traceId });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.SUBSCRIPTION_MONTHLY_GRANT,
      async () => {
        // 952 §3.3：按月发分前先复核到期预约退款，避免撤销期被误发分
        await refundPlanService.replayDueScheduledRefundPlans();
        return subscriptionLifecycleJobs.runMonthlyGrantJob();
      },
    ],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_CREDIT_CARRYOVER, () => subscriptionLifecycleJobs.runCreditCarryoverJob()],
    [
      MAINTENANCE_JOB_NAMES.SUBSCRIPTION_DOWNGRADE_SWITCH,
      async () => {
        // 952 §3.3：先回放到期预约退款，再执行降档切换，避免已受理退订被降档覆盖
        const replay = await refundPlanService.replayDueScheduledRefundPlans();
        const res = await subscriptionLifecycleJobs.runDowngradeSwitchJob();
        return { ...res, scheduledRefundReplay: replay };
      },
    ],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_LIFECYCLE_EXPIRY, () => subscriptionLifecycleJobs.runLifecycleExpiryJob()],
    [
      MAINTENANCE_JOB_NAMES.STORAGE_ORPHAN_SWEEP,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return storageOrphanSweepJob.runOnce({ batchSize: p.batchSize, traceId: ctx.envelope.traceId });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.ASSET_ATTEMPT_SWEEP,
      (ctx) => sweepAssetAttempts(ctx.envelope.traceId),
    ],
    [
      MAINTENANCE_JOB_NAMES.MODEL_INVOCATION_BODY_PURGE,
      async (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        const batchSize = p.batchSize ?? 1000;
        const now = Date.now();
        const bodyCutoff = new Date(now - 30 * 24 * 60 * 60 * 1000);
        const logCutoff = new Date(now - 180 * 24 * 60 * 60 * 1000);
        return withPlatformAdminTransaction(dbPool.db, async (tx) => {
          const bodiesPurged = await modelInvocationLogRepository.purgeExpiredBodiesPlatform(
            tx,
            bodyCutoff,
            batchSize,
          );
          const logsDeleted = await modelInvocationLogRepository.deleteExpiredLogsPlatform(
            tx,
            logCutoff,
            batchSize,
          );
          return { bodiesPurged, logsDeleted };
        });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.MODEL_ASYNC_RECONCILE,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return modelRuntime.client.asyncOps.reconcileStaleJobs(p.batchSize ?? 100);
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.MODEL_DRIFT_SWEEP,
      () => modelDriftSweepJob.runOnce(),
    ],
    [MAINTENANCE_JOB_NAMES.KB_VECTOR_SWEEP, kbHandlers.vectorSweep],
    [MAINTENANCE_JOB_NAMES.KB_SEARCH_LOG_PURGE, kbHandlers.searchLogPurge],
    [
      MAINTENANCE_JOB_NAMES.AGENT_ZOMBIE_RUN_SWEEP,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return agentZombieRunSweepJob.runOnce({ batchSize: p.batchSize });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return agentColdArchiveJob.runOnce({ batchSize: p.batchSize });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.AGENT_WAIT_DEADLINE_SWEEP,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return agentWaitDeadlineSweepJob.runOnce({ batchSize: p.batchSize });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.RECOVERY_RECONCILE_SCAN,
      (ctx) => {
        const p = extractMaintenancePayload(ctx.envelope.payload);
        return recoveryScanJob.runOnce({ batchSize: p.batchSize });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.OPS_HEALTH_WATCHDOG,
      () => opsHealthWatchdog.runOnce(),
    ],
    [MAINTENANCE_JOB_NAMES.PROACTIVE_ROUTINE_SWEEP, proactiveSweepHandler],
    [MAINTENANCE_JOB_NAMES.PROACTIVE_THRESHOLD_PROBE, proactiveProbeHandler],
    [MAINTENANCE_JOB_NAMES.PROACTIVE_MORNING_FLUSH, proactiveMorningFlushHandler],
    [MAINTENANCE_JOB_NAMES.LEAD_SLA_FOLLOWUP_SWEEP, leadSlaSweepHandler],
    [
      MAINTENANCE_JOB_NAMES.DESKTOP_OFFLINE_QUEUE_SWEEP,
      async () =>
        runDesktopOfflineQueueSweeper({
          db: dbPool.db,
          redis: redisGeneral.client,
          lock,
          logger,
          enqueueGeoDesktopSettled: (p) =>
            geoJobEnqueue.enqueueDesktopExecSettled({
              tenantId: p.tenantId,
              desktopExecutionId: p.desktopExecutionId,
              probeResultId: p.probeResultId as import('@lingshu/shared').GeoProbeResultId | undefined,
              terminalClass: p.terminalClass,
            }),
          // R2-P1-5：935 离线队列 24h 过期同步回调 931 释放 932 占用与 TRIAL 体验额度
          enqueueViralDesktopSettled: async (p) => {
            await queueRegistry.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.VIRAL_DESKTOP_EXEC_SETTLED,
              {
                tenantId: p.tenantId,
                traceId: `viral_offline_exp_${p.desktopExecutionId}` as import('@lingshu/shared').TraceId,
                idempotencyKey: `viral_offline_exp:${p.tenantId}:${p.desktopExecutionId}`,
                deliveryId: buildFreshDeliveryId(),
                triggerSource: 'schedule',
                payload: {
                  tenantId: p.tenantId,
                  desktopExecutionId: p.desktopExecutionId,
                  publishItemId: p.publishItemId,
                  outcome: 'PRE_SUBMIT_ABORTED',
                },
              },
            );
          },
          enqueueCommentScanSettled: async (p) => {
            await queueRegistry.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.COMMENT_SCAN_SETTLED,
              {
                tenantId: p.tenantId,
                traceId: `comment_offline_exp_${p.desktopExecutionId}` as import('@lingshu/shared').TraceId,
                idempotencyKey: `comment_settled_${p.tenantId}_${p.desktopExecutionId}`,
                deliveryId: buildFreshDeliveryId(),
                triggerSource: 'schedule',
                payload: p as unknown as Record<string, unknown>,
              },
            );
          },
          enqueueMapPoiReviewsSettled: async (p) => {
            await queueRegistry.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.MAP_POI_REVIEWS_SETTLED,
              {
                tenantId: p.tenantId,
                traceId: `poi_offline_exp_${p.executionId}` as import('@lingshu/shared').TraceId,
                idempotencyKey: `map_poi_settled_${p.tenantId}_${p.executionId}`,
                deliveryId: buildFreshDeliveryId(),
                triggerSource: 'schedule',
                payload: p as unknown as Record<string, unknown>,
              },
            );
          },
        }),
    ],
    [
      MAINTENANCE_JOB_NAMES.DESKTOP_RUNNING_TIMEOUT_SWEEP,
      async () => {
        const [desktopSweep, commentScanTimedOut] = await Promise.all([
          runDesktopRunningTimeoutSweeper({
            db: dbPool.db,
            redis: redisGeneral.client,
            lock,
            logger,
            enqueueGeoDesktopSettled: (p) =>
              geoJobEnqueue.enqueueDesktopExecSettled({
                tenantId: p.tenantId,
                desktopExecutionId: p.desktopExecutionId,
                probeResultId: p.probeResultId as import('@lingshu/shared').GeoProbeResultId | undefined,
                terminalClass: p.terminalClass,
              }),
            enqueueViralDesktopSettled: async (p) => {
              await queueRegistry.enqueue(
                JOB_QUEUES.ASYNC_WORKLOAD,
                ASYNC_WORKLOAD_JOB_NAMES.VIRAL_DESKTOP_EXEC_SETTLED,
                {
                  tenantId: p.tenantId,
                  traceId: `viral_timeout_${p.desktopExecutionId}` as import('@lingshu/shared').TraceId,
                  idempotencyKey: `viral_timeout_settled:${p.tenantId}:${p.desktopExecutionId}`,
                  deliveryId: `dlv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                  triggerSource: 'schedule',
                  payload: {
                    tenantId: p.tenantId,
                    desktopExecutionId: p.desktopExecutionId,
                    publishItemId: p.publishItemId,
                    outcome: 'TIMEOUT_OR_DISCONNECTED',
                  },
                },
              );
            },
            enqueueCommentScanSettled: async (p) => {
              await queueRegistry.enqueue(
                JOB_QUEUES.ASYNC_WORKLOAD,
                ASYNC_WORKLOAD_JOB_NAMES.COMMENT_SCAN_SETTLED,
                {
                  tenantId: p.tenantId,
                  traceId: `comment_timeout_${p.desktopExecutionId}` as import('@lingshu/shared').TraceId,
                  idempotencyKey: `comment_settled_${p.tenantId}_${p.desktopExecutionId}`,
                  deliveryId: buildFreshDeliveryId(),
                  triggerSource: 'schedule',
                  payload: p as unknown as Record<string, unknown>,
                },
              );
            },
            enqueueMapPoiReviewsSettled: async (p) => {
              await queueRegistry.enqueue(
                JOB_QUEUES.ASYNC_WORKLOAD,
                ASYNC_WORKLOAD_JOB_NAMES.MAP_POI_REVIEWS_SETTLED,
                {
                  tenantId: p.tenantId,
                  traceId: `poi_timeout_${p.executionId}` as import('@lingshu/shared').TraceId,
                  idempotencyKey: `map_poi_settled_${p.tenantId}_${p.executionId}`,
                  deliveryId: buildFreshDeliveryId(),
                  triggerSource: 'schedule',
                  payload: p as unknown as Record<string, unknown>,
                },
              );
            },
          }),
          sweepTimedOutCommentScanBatches({
            db: dbPool.db,
            routineService: proactiveRoutineService,
            logger,
          }),
        ]);
        return { ...desktopSweep, commentScanTimedOut };
      },
    ],
    [MAINTENANCE_JOB_NAMES.GEO_LIFECYCLE_SWEEP, geoMaintenanceHandlers.lifecycleSweep],
    [MAINTENANCE_JOB_NAMES.GEO_SOURCE_GRAPH_REBUILD, geoMaintenanceHandlers.sourceGraphRebuild],
    [MAINTENANCE_JOB_NAMES.GEO_CRAWLER_STATS_FLUSH, geoMaintenanceHandlers.crawlerStatsFlush],
    [MAINTENANCE_JOB_NAMES.GEO_SYNDICATE_SCHEDULE_SWEEP, geoMaintenanceHandlers.syndicateScheduleSweep],
    [MAINTENANCE_JOB_NAMES.VIRAL_SETTLEMENT_RECOVERY, () => viralMaintenanceHandlers.runSettlementRecovery()],
    [MAINTENANCE_JOB_NAMES.VIRAL_METRICS_SWEEP, () => viralMaintenanceHandlers.runMetricsSweep()],
    [MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_SCHEDULE_SWEEP, () => viralMaintenanceHandlers.runScheduledPublishSweep()],
    [MAINTENANCE_JOB_NAMES.VIRAL_PUBLISH_TIMEOUT_SWEEP, () => viralMaintenanceHandlers.runPublishTimeoutSweep()],
    [MAINTENANCE_JOB_NAMES.VIRAL_ATTRIBUTION_RETRY_SWEEP, () => viralMaintenanceHandlers.runAttributionRetrySweep()],
    [
      MAINTENANCE_JOB_NAMES.LEGAL_LEDGER_ALERT_SWEEP,
      () => createLegalLedgerAlertSweepHandler({ db: dbPool.db, logger })(),
    ],
  ]);

  const asyncWorkloadHandlers = new Map<string, JobHandler>([
    [
      ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL,
      async (ctx) => {
        const raw = ctx.envelope.payload as { jobId?: string } | null;
        if (!raw?.jobId) return { skipped: true };
        await modelRuntime.client.asyncOps.processPollTick(raw.jobId as ModelAsyncJobId);
        return { ok: true, jobId: raw.jobId };
      },
    ],
    [ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND,processAsset],
    [ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, kbHandlers.ingestDocument],
    [ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX, kbHandlers.reindex],
    [ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, kbHandlers.cleanupDeleted],
    [ASYNC_WORKLOAD_JOB_NAMES.PROACTIVE_ROUTINE_EXECUTE, proactiveExecuteHandler],
    [ASYNC_WORKLOAD_JOB_NAMES.GEO_LIFECYCLE_RECONCILE, geoAsyncHandlers.lifecycleReconcile],
    [ASYNC_WORKLOAD_JOB_NAMES.GEO_ANCHOR_FRESHNESS_CHECK, geoAsyncHandlers.anchorFreshnessCheck],
    [ASYNC_WORKLOAD_JOB_NAMES.GEO_DESKTOP_EXEC_SETTLED, geoAsyncHandlers.desktopExecSettled],
    [ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_DELAYED_DISPATCH, geoAsyncHandlers.syndicateDelayedDispatch],
    [ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_BACKFILL_URL, geoAsyncHandlers.syndicateBackfillUrl],
    [
      ASYNC_WORKLOAD_JOB_NAMES.VIRAL_DESKTOP_EXEC_SETTLED,
      async (ctx) => {
        const handler = createViralDesktopSettledHandler({
          db: dbPool.db,
          viralPublishService,
          viralRoiService,
        });
        return handler(ctx.envelope.payload as ViralDesktopSettledJobPayload);
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.VIRAL_LEAD_ATTRIBUTION_RECALC,
      async (ctx) => {
        const p = ctx.envelope.payload as {
          tenantId?: string;
          affectedSourceObjectIds?: string[];
        };
        if (!p.tenantId || !Array.isArray(p.affectedSourceObjectIds) || p.affectedSourceObjectIds.length === 0) {
          return { skipped: true };
        }
        return viralRoiService.recalcAttributionForSourceObjects(
          p.tenantId as import('@lingshu/shared').TenantId,
          p.affectedSourceObjectIds,
        );
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.COMMENT_SCAN_SETTLED,
      async (ctx) => {
        if (!commentScanSettledHandlerFn) {
          return { skipped: true };
        }
        await commentScanSettledHandlerFn(
          ctx.envelope.payload as unknown as CommentScanSettledJobPayload,
        );
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.MAP_POI_REVIEWS_SETTLED,
      async (ctx) => {
        if (!mapPoiReviewsSettledHandlerFn) {
          return { skipped: true };
        }
        await mapPoiReviewsSettledHandlerFn({
          tenantId: ctx.envelope.tenantId as import('@lingshu/shared').TenantId,
          traceId: ctx.envelope.traceId,
          payload: ctx.envelope.payload,
        });
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.DESKTOP_ASSET_SYNC_OPPORTUNITY,
      async (ctx) => {
        const handler = createDesktopAssetOpportunityHandler({
          db: dbPool.db,
          redis: redisGeneral.client,
          logger,
          queue: queueRegistry,
          resolveGapContext: async (tenantId, storeId) =>
            withTenantTransaction(dbPool.db, tenantId, async (tx) => {
              const [tenant, brandAnchors, storeAnchors, wecomConn] = await Promise.all([
                tenantRepository.findById(tx, tenantId),
                anchorRows(tx, tenantId, 'BRAND_SHARED'),
                storeId ? anchorRows(tx, tenantId, storeId) : Promise.resolve([]),
                wecomConnectionRepository.findActiveByTenant(tx, tenantId),
              ]);
              const quota = resolveTenantQuota(tenant?.entitlementsSnapshot ?? {});
              const filledSlots = new Set([...brandAnchors, ...storeAnchors].map((r) => r.slot));
              const missingAnchorSlots = (['STORE_ENV', 'HERO_PRODUCT', 'CREDENTIAL_PROOF'] as const).filter(
                (slot) => !filledSlots.has(slot),
              );
              return {
                missingAnchorSlots,
                geoEnabled: quota.planCode !== 'TRIAL',
                viralEnabled: true,
                wecomBound: Boolean(wecomConn),
              };
            }),
        });
        return handler(ctx.envelope.payload as unknown as DesktopAssetSyncOpportunityPayload);
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_REVIEW,
      async (ctx) => {
        const allowLocalhostDev = process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true';
        const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev });
        const credentialVault = createCredentialVaultService({
          db: dbPool.db,
          redis: redisGeneral.client,
          keyRing: resolveCredentialKeyRing(process.env),
          fetchImpl,
          logger,
        });
        const invoker = createPlatformConnectorInvoker({
          db: dbPool.db,
          redis: redisGeneral.client,
          credentialVault,
          resilienceExecutor: createResilienceExecutor(redisGeneral.client),
          meteringService,
          fetchImpl,
          logger,
        });
        const legalFileStorage = createLegalFileStorageAdapter({
          fileQueryPort,
          fileStore,
          storageRegistry,
          logger,
        });
        const legalLlm = createLegalLlmAdapter({ modelRuntime: modelRuntime.client, logger });
        const legalKbFallback = createLegalOfficialKbFallbackAdapter({
          logger,
          async search({ tenantId, query, topK }) {
            const res = await wecomKbSearchService.search(
              {
                tenantId,
                userId: 'usr_system_legal' as import('@lingshu/shared').UserId,
                role: 'tenant_owner',
                traceId: ctx.envelope.traceId,
              },
              { query, topK, callerSource: 'agent_chat' },
            );
            return res.hits.map((h) => ({ title: h.documentTitle, content: h.content }));
          },
        });
        const legalAsyncJobs: LegalAsyncJobPort = {
          async enqueueContractReview(input) {
            const q = queueRegistry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
            const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_REVIEW, input, {
              jobId: `legal_review_${input.reviewId}_${Date.now()}`,
            });
            return String(job.id ?? input.reviewId);
          },
          async enqueueContractDiff(input) {
            const q = queueRegistry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
            const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_DIFF, input, {
              jobId: `legal_diff_${input.diffId}`,
            });
            return String(job.id ?? input.diffId);
          },
          async enqueueFilePurge(input) {
            const q = queueRegistry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
            const entityId = input.entityId || input.reviewId || 'unknown';
            const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_FILE_PURGE, input, {
              jobId: `legal_purge_${entityId}`,
            });
            return String(job.id ?? entityId);
          },
          async enqueueAwaitingConfirmTimeout(input) {
            const q = queueRegistry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
            const job = await q.add(ASYNC_WORKLOAD_JOB_NAMES.LEGAL_AWAITING_CONFIRM_TIMEOUT, input, {
              delay: input.delayMs,
              jobId: `legal_await_timeout_${input.reviewId}`,
            });
            return String(job.id ?? input.reviewId);
          },
        };
        const handlers = createLegalAsyncHandlers({
          contractReviewService: createContractReviewService({
            db: dbPool.db,
            redis: redisGeneral.client,
            authorityService: createLegalAuthorityService({
              invoker,
              kbFallback: legalKbFallback,
              creditQuery: creditQueryPort,
            }),
            counterpartyService: createCounterpartyRiskService({
              db: dbPool.db,
              invoker,
              creditQuery: creditQueryPort,
            }),
            creditQuery: creditQueryPort,
            playbookQuery: createLegalPlaybookService({ db: dbPool.db }),
            fileStorage: legalFileStorage,
            llm: legalLlm,
            asyncJobs: legalAsyncJobs,
          }),
          contractDiffService: createContractDiffService({
            db: dbPool.db,
            creditQuery: creditQueryPort,
            fileStorage: legalFileStorage,
            llm: legalLlm,
            asyncJobs: legalAsyncJobs,
          }),
          logger,
        });
        await handlers.handleContractReview(ctx.envelope.payload as unknown as LegalContractReviewJobPayload);
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.LEGAL_CONTRACT_DIFF,
      async (ctx) => {
        const legalFileStorage = createLegalFileStorageAdapter({
          fileQueryPort,
          fileStore,
          storageRegistry,
          logger,
        });
        const diffService = createContractDiffService({
          db: dbPool.db,
          creditQuery: creditQueryPort,
          fileStorage: legalFileStorage,
        });
        await diffService.executeDiff(
          {
            tenantId: ctx.envelope.tenantId as import('@lingshu/shared').TenantId,
            userId: (ctx.envelope.payload as unknown as LegalContractDiffJobPayload).userId,
            role: (ctx.envelope.payload as unknown as LegalContractDiffJobPayload).role,
            traceId: ctx.envelope.traceId,
          },
          (ctx.envelope.payload as unknown as LegalContractDiffJobPayload).diffId,
        );
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.LEGAL_FILE_PURGE,
      async (ctx) => {
        const payload = ctx.envelope.payload as unknown as LegalFilePurgeJobPayload;
        const legalFileStorage = createLegalFileStorageAdapter({
          fileQueryPort,
          fileStore,
          storageRegistry,
          logger,
        });
        await legalFileStorage.purgeFiles(payload.tenantId, payload.fileIds);
        logger.info(
          { entityId: payload.entityId ?? payload.reviewId, tenantId: payload.tenantId, count: payload.fileIds.length },
          '法务原件 COS 异步物理销毁任务已完成',
        );
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.LEGAL_AWAITING_CONFIRM_TIMEOUT,
      async (ctx) => {
        const payload = ctx.envelope.payload as unknown as LegalAwaitingConfirmTimeoutJobPayload;
        const allowLocalhostDev = process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true';
        const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev });
        const invoker = createPlatformConnectorInvoker({
          db: dbPool.db,
          redis: redisGeneral.client,
          credentialVault: createCredentialVaultService({
            db: dbPool.db,
            redis: redisGeneral.client,
            keyRing: resolveCredentialKeyRing(process.env),
            fetchImpl,
            logger,
          }),
          resilienceExecutor: createResilienceExecutor(redisGeneral.client),
          meteringService,
          fetchImpl,
          logger,
        });
        const service = createContractReviewService({
          db: dbPool.db,
          redis: redisGeneral.client,
          authorityService: createLegalAuthorityService({ invoker, creditQuery: creditQueryPort }),
          counterpartyService: createCounterpartyRiskService({ db: dbPool.db, invoker, creditQuery: creditQueryPort }),
          creditQuery: creditQueryPort,
          playbookQuery: createLegalPlaybookService({ db: dbPool.db }),
        });
        await service.handleAwaitingConfirmTimeout(
          {
            tenantId: payload.tenantId,
            userId: 'usr_system_credit' as import('@lingshu/shared').UserId,
            role: 'tenant_owner',
            traceId: payload.traceId,
          },
          payload.reviewId,
        );
        return { ok: true };
      },
    ],
  ]);
  let commentScanSettledHandlerFn: ((payload: CommentScanSettledJobPayload) => Promise<void>) | null = null;
  let mapPoiReviewsSettledHandlerFn:
    | ((input: {
        readonly tenantId: import('@lingshu/shared').TenantId;
        readonly traceId?: import('@lingshu/shared').TraceId;
        readonly payload: unknown;
      }) => Promise<void>)
    | null = null;
  const wecomWorkerLock = createRedisLock(redisGeneral.client, logger);
  const wecomLeadEventBus = (await import('@lingshu/core-domains/lead')).createLeadDomainEventBus();
  const wecomLeadIngestPort = (await import('@lingshu/core-domains/lead')).createLeadIngestService({
    db: dbPool.db,
    redis: redisGeneral.client,
    eventBus: wecomLeadEventBus,
    handoffBus: {
      async dispatchLeadHandoff() {
        return {
          handoffState: 'NONE',
          handoffId: null,
          toAgentCode: null,
          toAgentName: null,
          degradedCode: null,
          degradedReasonZh: null,
        };
      },
      async onHandoffSettledInTx() {
        return { handoffState: 'NONE' };
      },
    },
  });
  const wecomKbSearchService = createKbSearchService({
    db: dbPool.db,
    modelRuntime: modelRuntime.client,
    tokenizer: kbTokenizer,
    logger,
  });
  const wecomHandlers = createWecomWorkerHandlers({
    db: dbPool.db,
    redis: redisGeneral.client,
    lock: wecomWorkerLock,
    jobQueue: queueRegistry,
    leadIngestPort: wecomLeadIngestPort,
    meteringService,
    creditQueryPort,
    complianceGuard: {
      async checkFields(ctx, input) {
        return fieldGuard.checkFields(ctx, input);
      },
      async rewriteFields(ctx, input) {
        return fieldGuard.rewriteFields(ctx, input);
      },
    },
    kbSearchPort: {
      async search(ctx, input) {
        const res = await wecomKbSearchService.search(ctx, {
          query: input.query,
          storeId: input.storeId,
          topK: input.topK ?? 3,
          callerSource: 'wecom_cs',
        });
        return res.hits.map((h) => ({
          chunkId: h.parentChunkId,
          title: h.documentTitle,
          content: h.content,
        }));
      },
    },
    assetSearchPort: {
      async searchStorePhotos(ctx, input) {
        const items = await viralAssetDist.searchAssetsForSystem(
          ctx.tenantId,
          input.storeId,
          input.query,
          input.limit ?? 2,
        );
        return items.map((it) => ({
          assetId: it.assetId,
          title: it.title,
          storageKey: `${ctx.tenantId}::${it.fileId}`,
        }));
      },
      async resolveAssetsForWecomDispatch(ctx, tenantId, storeId, assetIds) {
        return viralAssetDist.resolveAssetsForWecomDispatch(ctx, tenantId, storeId, assetIds);
      },
      async downloadAssetBuffer(storageKey, providerCode, mimeType) {
        const sep = storageKey.indexOf('::');
        if (sep > 0) {
          const tid = storageKey.slice(0, sep) as import('@lingshu/shared').TenantId;
          const fileId = storageKey.slice(sep + 2) as import('@lingshu/shared').FileId;
          const res = await fileQueryPort.getObjectBuffer(tid, fileId);
          return { buffer: res.buffer, filename: resolveAssetFilenameByMime(fileId, mimeType) };
        }
        const storage = providerCode ? storageRegistry.get(providerCode) : storageRegistry.getDefault();
        const buffer = await storage.getObjectBuffer(storageKey);
        return { buffer, filename: resolveAssetFilenameByMime(storageKey, mimeType) };
      },
    },
    modelPort: {
      ...createWecomModelNurtureAdapter(modelRuntime.client),
      async transcribeSpeech(ctx, input) {
        const asrRes = await modelRuntime.client.speech.transcribe(ctx, {
          target: { mode: 'profile', profileKey: 'speech.asr' },
          idempotencyKey: `${input.billingContext.parentBizKey}:asr:${input.wavBuffer.length}`,
          source: {
            buffer: input.wavBuffer,
            mimeType: 'audio/wav',
            fileName: 'wecom-voice.wav',
          },
          billingContext: input.billingContext,
        });
        return {
          text: asrRes.text,
          usage: {
            invocationId: asrRes.meta.invocationId ?? 'wecom_asr',
            modelKey: asrRes.meta.modelKey ?? 'speech.asr',
            capabilityFamily: 'speech.asr',
            points: asrRes.billingSummary.points,
            costCnyMicros: asrRes.billingSummary.costCnyMicros,
          },
        };
      },
      async describeImage(ctx, input) {
        const dataUrl = `data:${input.mimeType};base64,${input.imageBuffer.toString('base64')}`;
        const res = await modelRuntime.client.chat.invoke(ctx, {
          target: { mode: 'profile', profileKey: 'chat.multimodal' },
          idempotencyKey: `${input.billingContext.parentBizKey}:vl:${input.imageBuffer.length}`,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: '请简明描述这张客户发来的图片内容，提取商品、型号、价格或关键文字信息，不超过120字。' },
                { type: 'image', imageUrl: dataUrl, mimeType: input.mimeType },
              ],
            },
          ],
          billingContext: input.billingContext,
        });
        return {
          text: res.text.trim() || '[客户图片]',
          usage: {
            invocationId: res.meta.invocationId ?? 'wecom_vl',
            modelKey: res.meta.modelKey ?? 'chat.multimodal',
            capabilityFamily: 'LLM',
            points: res.meta.chargedPoints ?? 1,
            costCnyMicros: res.meta.costCnyMicros ?? 0,
          },
        };
      },
      async generateKfReply(ctx, input) {
        const res = await modelRuntime.client.chat.invoke(ctx, {
          target: { mode: 'profile', profileKey: 'chat.fast' },
          idempotencyKey: `${input.billingContext.parentBizKey}:llm`,
          messages: [
            { role: 'system', content: input.systemPrompt },
            ...input.history,
            { role: 'user', content: input.customerMessage },
          ],
          billingContext: input.billingContext,
        });
        return {
          replyText: res.text || '您好，收到您的咨询，门店顾问将尽快为您解答。',
          needsHandoff: false,
          usage: {
            invocationId: res.meta.invocationId ?? 'wecom_llm',
            modelKey: res.meta.modelKey ?? 'chat.fast',
            capabilityFamily: 'LLM',
            points: res.meta.chargedPoints ?? 1,
            costCnyMicros: res.meta.costCnyMicros ?? 0,
          },
        };
      },
      async extractLeadEnrichment(ctx, input) {
        const candidateDesc = input.candidateTags
          .map((t) => `${t.tagId}（${t.groupName}/${t.tagName}）`)
          .join('、');
        const res = await modelRuntime.client.chat.invoke(ctx, {
          target: { mode: 'profile', profileKey: 'chat.fast' },
          idempotencyKey: `${input.billingContext.parentBizKey}:enrich`,
          messages: [
            {
              role: 'system',
              content:
                '你是线索意向与企微标签结构化抽取助手。请仅输出严格 JSON：{"intentLevel":"A"|"B"|"C","intentTag":string|null,"summaryNote":string,"matchedTagIds":string[]}。' +
                'matchedTagIds 只能从给定的候选 tagId 列表中挑选，严禁自造 ID。',
            },
            {
              role: 'user',
              content: `对话记录：\n${input.conversationSummary}\n\n候选标签：\n${candidateDesc || '无'}`,
            },
          ],
          billingContext: input.billingContext,
        });
        let parsed: {
          intentLevel?: 'A' | 'B' | 'C';
          intentTag?: string | null;
          summaryNote?: string;
          matchedTagIds?: string[];
        } = {};
        try {
          const jsonMatch = res.text.match(/\{[\s\S]*\}/u);
          if (jsonMatch) parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
        } catch {
          parsed = {};
        }
        const intentLevel =
          parsed.intentLevel === 'A' || parsed.intentLevel === 'B' || parsed.intentLevel === 'C'
            ? parsed.intentLevel
            : 'B';
        const allowedSet = new Set(input.candidateTags.map((t) => t.tagId));
        const matchedTagIds = Array.isArray(parsed.matchedTagIds)
          ? parsed.matchedTagIds.filter((id): id is string => typeof id === 'string' && allowedSet.has(id))
          : [];
        return {
          intentLevel,
          intentTag: typeof parsed.intentTag === 'string' ? parsed.intentTag.slice(0, 60) : null,
          summaryNote: typeof parsed.summaryNote === 'string' ? parsed.summaryNote.slice(0, 200) : undefined,
          matchedTagIds,
          usage: {
            invocationId: res.meta.invocationId ?? 'wecom_enrich',
            modelKey: res.meta.modelKey ?? 'chat.fast',
            capabilityFamily: 'LLM',
            points: res.meta.chargedPoints ?? 1,
            costCnyMicros: res.meta.costCnyMicros ?? 0,
          },
        };
      },
    },
    getTenantPlanCode: async (ctx) => {
      const sub = await withTenantTransaction(dbPool.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      return (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
    },
    logger,
  });

  wecomNurtureRoutineTriggerFn = wecomHandlers.nurtureRoutineTrigger;

  // Feature 924：装配公域评论区高意向挖掘结算器与 946 PUBLIC_COMMENT_PATROL 异步派发器
  const commentSlotSelector = createDesktopSlotSelector({
    db: dbPool.db,
    redis: redisGeneral.client,
  });
  const commentMiningService = createCommentMiningService({
    db: dbPool.db,
    lock,
    slotSelector: commentSlotSelector,
    entitlementPort: {
      async getActivePlanCode(tenantId) {
        const sub = await withTenantTransaction(dbPool.db, tenantId, (tx) =>
          subscriptionRepository.findByTenant(tx, tenantId),
        );
        return sub?.planCode ?? 'TRIAL';
      },
    },
    creditPort: {
      async getAvailablePoints(tenantId) {
        const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
        return { availablePoints: summary.availablePoints };
      },
    },
    desktopDispatcher: createCommentMiningDesktopDispatcherAdapter({
      db: dbPool.db,
      redis: redisGeneral.client,
      slotSelector: commentSlotSelector,
      handsGateway: desktopHandsGateway,
    }),
    leadIngestPort: wecomLeadIngestPort,
    llmPort: createCommentMiningLlmAdapter(modelRuntime.client.chat),
    compliancePort: createCommentMiningComplianceAdapter(fieldGuard),
    businessContextPort: createCommentMiningBusinessContextAdapter({
      db: dbPool.db,
    }),
    surfaceEmitter: createCommentRadarSurfaceEmitter({
      db: dbPool.db,
      redis: redisGeneral.client,
      logger,
    }),
    patrolFinalizer: {
      async onBatchSettledForRoutineRun({ tenantId, routineId, routineRunId }) {
        await finalizeCommentPatrolRun(
          { db: dbPool.db, routineService: proactiveRoutineService, logger },
          {
            tenantId,
            routineId: routineId as import('@lingshu/shared').ProactiveRoutineId,
            routineRunId: routineRunId as import('@lingshu/shared').ProactiveRoutineRunId,
          },
        );
      },
    },
  });
  commentScanSettledHandlerFn = createCommentScanSettledHandler({
    db: dbPool.db,
    redis: redisGeneral.client,
    logger,
    commentMiningService,
    routineService: proactiveRoutineService,
  });

  // Feature 923（R2-P1-1 & 946）：装配地图门店 POI 竞品雷达服务、桌面端回执结算消费者与定期商圈巡检执行器
  const mapRadarComplianceAdapter = createCommentMiningComplianceAdapter(fieldGuard);
  const mapPoiRadarService = createMapPoiRadarService({
    db: dbPool.db,
    mapProvider: createMapProviderFromEnv(process.env),
    entitlementPort: {
      async getActivePlanCode(tenantId) {
        const sub = await withTenantTransaction(dbPool.db, tenantId, (tx) =>
          subscriptionRepository.findByTenant(tx, tenantId),
        );
        return sub?.planCode ?? 'TRIAL';
      },
    },
    creditPrecheck: {
      async assertSufficientPoints(tenantId, minRequiredPoints) {
        const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
        if (summary.availablePoints < minRequiredPoints) {
          throw new Error(`可用能量点不足（剩余 ${summary.availablePoints} 点）`);
        }
      },
    },
    compliancePort: {
      async checkText(ctx, text) {
        const res = await mapRadarComplianceAdapter.checkAndRewritePublicReply(ctx, text);
        return { passed: res.passed, sanitizedText: res.finalText };
      },
    },
    aiGenerator: createModelMapAiGeneratorAdapter({
      modelRuntime: modelRuntime.client,
    }),
    businessProfilePort: {
      async getTenantProfileSummary(tenantId) {
        const { tenantRepository, storeRepository } = await import('@lingshu/db');
        return withTenantTransaction(dbPool.db, tenantId, async (tx) => {
          const [tenant, storeList] = await Promise.all([
            tenantRepository.findById(tx, tenantId),
            storeRepository.listByTenant(tx, tenantId),
          ]);
          const primary = storeList.find((s) => s.status === 'ACTIVE') ?? storeList[0];
          return {
            industry: tenant?.industry || '实体门店',
            defaultCity: primary?.city || '北京',
            defaultDistrict: primary?.name || '核心商圈',
            businessSummary: tenant?.name || '本店',
          };
        });
      },
      async getStoreInfo(tenantId, storeId) {
        const { storeRepository } = await import('@lingshu/db');
        return withTenantTransaction(dbPool.db, tenantId, async (tx) => {
          const found = storeId
            ? await storeRepository.findById(tx, tenantId, storeId)
            : (await storeRepository.listByTenant(tx, tenantId))[0];
          if (!found) return null;
          return {
            id: found.id as import('@lingshu/shared').StoreId,
            name: found.name,
            city: found.city,
            address: found.address,
            latitude: found.latitude ?? null,
            longitude: found.longitude ?? null,
          };
        });
      },
    },
    cardStateSyncPort: {
      async publishLeadRadarImported() {},
      async publishPoiRadarUpdated(ctx, input) {
        const { agentEventRepository, agentSessionRepository, agentThreadRepository } = await import('@lingshu/db');
        const committed = await withTenantTransaction(dbPool.db, ctx.tenantId, async (tx) => {
          const session = await agentSessionRepository.findById(tx, ctx.tenantId, input.sessionId);
          if (!session) return null;
          const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, input.sessionId);
          if (!thread) return null;
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: input.sessionId,
            threadId: thread.id as import('@lingshu/shared').AgentThreadId,
            turnId: null,
            runId: null,
            events: [
              {
                eventType: 'card/state_updated',
                payloadJson: {
                  cardKind: 'map_poi_competitor_radar',
                  refId: input.snapshotId,
                  status: input.patch.enhancementStatus,
                  mapPoiRadarPatch: input.patch,
                },
                ignorable: true,
              },
            ],
          });
          return seqs.length > 0 ? { sessionId: input.sessionId, lastSeq: seqs[seqs.length - 1]! } : null;
        });
        if (committed) {
          await redisGeneral.client
            .publish(
              RedisKeys.agentSessionCommittedChannel(ctx.tenantId, committed.sessionId),
              String(committed.lastSeq),
            )
            .catch(() => {});
        }
      },
    },
    logger,
  });
  mapPoiReviewsSettledHandlerFn = createMapPoiReviewsSettledHandler({
    mapPoiRadarService,
    logger,
  });
  mapDistrictPatrolTriggerFn = async ({ ctx, routine }) => {
    const prev = routine.storeId
      ? await mapPoiRadarService.getLatestStoreRadar(ctx, routine.storeId as import('@lingshu/shared').StoreId)
      : null;
    const res = await mapPoiRadarService.runStorePoiAuditAndRadar(ctx, {
      storeId: (routine.storeId as import('@lingshu/shared').StoreId | null) ?? ctx.storeId ?? null,
      triggerSource: 'PROACTIVE_ROUTINE',
    });
    if (res.kind !== 'READY') {
      return { hasAnomaly: false, summaryText: res.message, bullets: [] };
    }
    const prevScore = prev?.latestSnapshot?.healthScore ?? res.snapshot.healthScore;
    const prevCompNames = new Set((prev?.latestSnapshot?.competitors ?? []).map((c) => c.name));
    const newComps = res.snapshot.competitors.filter((c) => !c.locked && !prevCompNames.has(c.name));
    const scoreDropped = res.snapshot.healthScore < prevScore;
    if (!scoreDropped && newComps.length === 0) {
      return {
        hasAnomaly: false,
        summaryText: '商圈 POI 与周边竞品格局平稳，本次静默完成',
        bullets: [],
      };
    }
    const bullets: string[] = [];
    if (scoreDropped) {
      bullets.push(`自家门店 POI 一致性健康分由 ${prevScore} 降至 ${res.snapshot.healthScore}，建议及时核对认领`);
    }
    if (newComps.length > 0) {
      bullets.push(`周边新增关注竞品：${newComps.map((c) => c.name).slice(0, 3).join('、')}`);
    }
    return {
      hasAnomaly: true,
      summaryText: bullets.join('；'),
      bullets,
    };
  };
  commentPatrolRoutineTriggerFn = async ({ ctx, routine, runId }) => {
    const sub = await withTenantTransaction(dbPool.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    const planCode = sub?.planCode ?? 'TRIAL';
    const maxAccounts = getMaxPatrolAccounts(planCode);
    if (maxAccounts <= 0) {
      return {
        dispatchedCount: 0,
        skippedReasonZh: '当前套餐不支持每日自动评论巡检，升级专业版或企业版后可启用',
        summaryText: '套餐不支持每日自动评论巡检',
      };
    }
    const prefs = await withTenantTransaction(dbPool.db, ctx.tenantId, (tx) =>
      commentMiningRepository.getPreferences(tx, ctx.tenantId),
    );
    const snapshot = await commentSlotSelector.listEnrichedSlots(ctx);
    const configuredIds = prefs?.patrolSlotIdsJson ?? [];
    const targetSlots =
      configuredIds.length > 0
        ? snapshot.slots.filter((s) => configuredIds.includes(s.slotId)).slice(0, maxAccounts)
        : snapshot.slots.slice(0, maxAccounts);

    let dispatchedCount = 0;
    for (const slot of targetSlots) {
      const res = await commentMiningService.precheckAndDispatchScan(ctx, {
        mode: 'OWN_WORKS',
        platform: (slot.platform as import('@lingshu/shared').CommentPlatform) ?? 'douyin',
        slotId: slot.slotId,
        triggerSource: 'ROUTINE',
        routineId: routine.id,
        routineRunId: runId,
      });
      if (res.status === 'DISPATCHED') {
        dispatchedCount += 1;
      }
    }
    return {
      dispatchedCount,
      skippedReasonZh: dispatchedCount === 0 ? '暂无可用巡检账号槽位，本轮已跳过' : undefined,
      summaryText: `已向 ${dispatchedCount} 个账号槽位异步派发自家作品评论区巡检`,
    };
  };

  for (const [name, handler] of wecomHandlers.maintenanceHandlers) {
    maintenanceHandlers.set(name, (ctx) => handler(ctx.envelope));
  }
  for (const [name, handler] of wecomHandlers.asyncHandlers) {
    asyncWorkloadHandlers.set(name, (ctx) => handler(ctx.envelope));
  }
  const wecomRealtimeJobHandlers = new Map<string, JobHandler>();
  for (const [name, handler] of wecomHandlers.realtimeHandlers) {
    wecomRealtimeJobHandlers.set(name, (ctx) => handler(ctx.envelope));
  }
  const wecomWelcomeJobHandlers = new Map<string, JobHandler>();
  for (const [name, handler] of wecomHandlers.welcomeHandlers) {
    wecomWelcomeJobHandlers.set(name, (ctx) => handler(ctx.envelope));
  }

  if (opts.asyncWorkloadHandlers) {
    for (const [name, handler] of opts.asyncWorkloadHandlers) {
      asyncWorkloadHandlers.set(name, handler);
    }
  }

  if (opts.extraMaintenanceHandlers) {
    for (const [name, handler] of opts.extraMaintenanceHandlers) {
      maintenanceHandlers.set(name, handler);
    }
  }

  const workers = [
    {
      queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
      concurrency: env.JOB_MAINTENANCE_CONCURRENCY,
      handlers: maintenanceHandlers,
    },
    {
      queueName: JOB_QUEUES.ASYNC_WORKLOAD,
      concurrency: 5,
      handlers: asyncWorkloadHandlers,
    },
    {
      queueName: JOB_QUEUES.VIRAL_MEDIA_RENDER,
      concurrency: 2,
      handlers: viralRenderHandlers,
    },
    {
      queueName: JOB_QUEUES.WECOM_REALTIME,
      concurrency: 10,
      handlers: wecomRealtimeJobHandlers,
    },
    {
      queueName: JOB_QUEUES.WECOM_WELCOME,
      concurrency: 5,
      handlers: wecomWelcomeJobHandlers,
    },
  ] as const;
  // 调度计划会按 SSOT 全量注册；缺处理器时必须启动失败，避免周期任务持续写入「未注册任务处理器」
  assertRequiredJobHandlers(workers);

  const workerHost = createBullMqWorkerHost({
    redisUrl: env.REDIS_URL,
    queueRegistry,
    logger,
    workers: [...workers],
  });

  let shuttingDown = false;
  let closed = false;

  return {
    logger,
    queueRegistry,
    modelRuntime,

    async isReady(): Promise<ReadyCheckResult> {
      if (shuttingDown || closed) {
        return { ready: false, checks: { shuttingDown: false } };
      }
      // 仅探活非阻塞连接，绝不触碰 Worker 阻塞连接
      const [pgOk, redisGeneralOk, queueRedisOk] = await Promise.all([
        dbPool.ping(),
        redisGeneral.ping(),
        queueRegistry.ping(),
      ]);
      const workersRunning = workerHost.isRunning();
      return {
        ready: pgOk && redisGeneralOk && queueRedisOk && workersRunning,
        checks: {
          pg: pgOk,
          redisGeneral: redisGeneralOk,
          queueRedis: queueRedisOk,
          workers: workersRunning,
        },
      };
    },

    async start() {
      if (env.JOB_SCHEDULERS_ENABLED) {
        for (const def of MAINTENANCE_JOB_DEFINITIONS) {
          await queueRegistry.upsertScheduler(def.queueName, {
            schedulerId: def.schedulerId,
            jobName: def.jobName,
            pattern: def.defaultCron,
            tz: def.tz,
            payload: {},
          });
        }
        logger.info({ count: MAINTENANCE_JOB_DEFINITIONS.length }, '已幂等注册全部东八区周期守护任务计划');
      }
      await workerHost.start();
      logger.info({ concurrency: env.JOB_MAINTENANCE_CONCURRENCY }, 'job-worker BullMQ 消费引擎已启动');
    },

    async close() {
      if (closed) return;
      shuttingDown = true;
      closed = true;
      // 严格停机顺序且逐项隔离异常，确保前序释放失败不跳过 PG/Redis 连接回收（D-12）
      const steps: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
        ['workerHost', () => workerHost.close()],
        ['desktopHandsGateway', () => desktopHandsGateway.close()],
        ['desktopRpcSub', () => desktopRpcSub.quit()],
        ['queueRegistry', () => queueRegistry.close()],
        ['redisGeneral', () => redisGeneral.close()],
        ['dbPool', () => dbPool.close()],
      ];
      for (const [name, fn] of steps) {
        try {
          await fn();
        } catch (err) {
          logger.warn({ err, resource: name }, '关闭 job-worker 资源失败，继续释放其余资源');
        }
      }
    },
  };
}
