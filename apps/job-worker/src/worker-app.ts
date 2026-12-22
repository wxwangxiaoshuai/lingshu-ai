import { createAssetWorker,createAssetMaintenance,createAssetAttemptDispatchSweep } from '@lingshu/core-domains/assets';
import { createRedisAgentCoordinator, createRedisDesktopHandsGateway } from '@lingshu/agent-runtime';
import {
  runDesktopOfflineQueueSweeper,
  runDesktopRunningTimeoutSweeper,
} from './handlers/desktop-sweeper.handler.js';
import {
  createPgDesktopHandsGatewayStore,
  createRedisDesktopStatusPort,
  createPgCustomRoutineTurnDispatchAdapter,
  createProactiveBriefAggregator,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
} from '@lingshu/core-domains/agent-ops';
import { calculateUsageMetering, createRedisCreditGateAdapter } from '@lingshu/billing';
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
  createDbPool,
  modelInvocationLogRepository,
  withPlatformAdminTransaction,
} from '@lingshu/db';
import {
  createJiebaTokenizer,
  createKbIngestPipeline,
  createKbReindexService,
} from '@lingshu/kb';
import { createKbWorkerHandlers } from './handlers/kb-handlers.js';
import { createAgentZombieRunSweepJob } from './handlers/agent-zombie-sweep.js';
import { createAgentColdArchiveJob } from './handlers/agent-cold-archive.handler.js';
import { createAgentHandsCompletionHandler } from './handlers/agent-hands-completion.handler.js';
import { createAgentWaitDeadlineSweepJob } from './handlers/agent-wait-deadline-sweep.handler.js';
import { createLeadSlaSweepHandler } from './handlers/lead-sla-sweep.handler.js';
import { createGeoMaintenanceHandlers } from './handlers/geo/geo-maintenance.handlers.js';
import { createGeoAsyncHandlers } from './handlers/geo/geo-async.handlers.js';
import {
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
  type BullMqQueueRegistry,
  type JobHandler,
} from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  buildFreshDeliveryId,
  createLogger,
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
  const leadSlaSweepService = createLeadSlaSweepService({ db: dbPool.db });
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
  const proactiveBriefAggregator = createProactiveBriefAggregator({
    db: dbPool.db,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort: proactiveDesktopPort,
  });
  const proactiveProbeRunner = createProactiveProbeRunner({
    db: dbPool.db,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort: proactiveDesktopPort,
  });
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
        }),
    ],
    [
      MAINTENANCE_JOB_NAMES.DESKTOP_RUNNING_TIMEOUT_SWEEP,
      async () =>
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
        }),
    ],
    [MAINTENANCE_JOB_NAMES.GEO_LIFECYCLE_SWEEP, geoMaintenanceHandlers.lifecycleSweep],
    [MAINTENANCE_JOB_NAMES.GEO_SOURCE_GRAPH_REBUILD, geoMaintenanceHandlers.sourceGraphRebuild],
    [MAINTENANCE_JOB_NAMES.GEO_CRAWLER_STATS_FLUSH, geoMaintenanceHandlers.crawlerStatsFlush],
    [MAINTENANCE_JOB_NAMES.GEO_SYNDICATE_SCHEDULE_SWEEP, geoMaintenanceHandlers.syndicateScheduleSweep],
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
  ]);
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

  const workerHost = createBullMqWorkerHost({
    redisUrl: env.REDIS_URL,
    queueRegistry,
    logger,
    workers: [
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
    ],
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
      // 严格停机顺序：停拉新任务并等待在途完成 -> 关桌面 RPC 网关 -> 关 Queue -> 关 redisGeneral -> 关 PG
      await workerHost.close();
      await desktopHandsGateway.close();
      await desktopRpcSub.quit().catch((err) => {
        logger.warn({ err }, '关闭 job-worker 桌面端 RPC PubSub 连接失败');
      });
      await queueRegistry.close();
      await redisGeneral.close();
      await dbPool.close();
    },
  };
}
