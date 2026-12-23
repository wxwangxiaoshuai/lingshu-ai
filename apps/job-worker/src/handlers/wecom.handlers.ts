import {
  wecomActionJobRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  MAINTENANCE_JOB_NAMES,
  WECOM_REALTIME_JOB_NAMES,
  WECOM_WELCOME_JOB_NAMES,
  type JobEnvelope,
  type JobQueuePort,
  type Logger,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type UserId,
  type WecomActionJobId,
  type WecomSessionId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import { createLeadEnrichmentService, type LeadIngestPort } from '@lingshu/core-domains/lead';
import {
  createWecomConnectionService,
  createWecomHandoffMuteService,
  createWecomIdentityService,
  createWecomKfSyncService,
  createWecomMockGateway,
  createWecomProdGateway,
  createWecomSessionHostService,
  createWecomTagEnrichService,
  createWecomWelcomeService,
  type WecomAssetSearchPort,
  type WecomComplianceGuardPort,
  type WecomKbSearchPort,
  type WecomModelPort,
} from '@lingshu/core-domains/wecom';

const SYSTEM_WECOM_WORKER_USER = 'usr_system_wecom_worker' as UserId;

export interface CreateWecomWorkerHandlersDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly jobQueue: JobQueuePort;
  readonly leadIngestPort: LeadIngestPort;
  readonly meteringService: Pick<MeteringService, 'estimateAndHold' | 'settleAggregatedCommit' | 'releaseHold'>;
  readonly creditQueryPort: CreditQueryPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly modelPort: WecomModelPort;
  readonly kbSearchPort?: WecomKbSearchPort;
  readonly assetSearchPort?: WecomAssetSearchPort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly logger: Logger;
}

function buildTenantCtx(envelope: JobEnvelope<unknown>): TenantContext {
  return {
    tenantId: envelope.tenantId as TenantId,
    userId: SYSTEM_WECOM_WORKER_USER,
    role: 'tenant_owner',
    traceId: envelope.traceId,
  };
}

/** 装配 apps/job-worker 全部企微异步任务处理器（隔离 wecom_realtime / wecom_welcome / async / maintenance） */
export function createWecomWorkerHandlers(deps: CreateWecomWorkerHandlersDeps) {
  const keyRing = resolveCredentialKeyRing(process.env);
  const gateway =
    process.env.WECOM_ADAPTER_MODE === 'prod'
      ? createWecomProdGateway({
          redis: deps.redis,
          lock: deps.lock,
          logger: deps.logger,
          apiBaseUrl: process.env.WECOM_API_BASE_URL,
        })
      : createWecomMockGateway().gateway;

  const connectionService = createWecomConnectionService({
    db: deps.db,
    gateway,
    keyRing,
    logger: deps.logger,
    getTenantPlanCode: deps.getTenantPlanCode,
  });
  const identityService = createWecomIdentityService({
    db: deps.db,
    leadIngestPort: deps.leadIngestPort,
    jobQueue: deps.jobQueue,
  });
  const welcomeService = createWecomWelcomeService({
    db: deps.db,
    gateway,
    connectionService,
    identityService,
    keyRing,
    logger: deps.logger,
  });
  const handoffMuteService = createWecomHandoffMuteService({
    db: deps.db,
    lock: deps.lock,
    gateway,
    connectionService,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });
  const kfSyncService = createWecomKfSyncService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    connectionService,
    identityService,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });
  const sessionHostService = createWecomSessionHostService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    connectionService,
    handoffMuteService,
    meteringService: deps.meteringService,
    complianceGuard: deps.complianceGuard,
    modelPort: deps.modelPort,
    kbSearchPort: deps.kbSearchPort,
    assetSearchPort: deps.assetSearchPort,
    jobQueue: deps.jobQueue,
    getTenantPlanCode: deps.getTenantPlanCode,
    logger: deps.logger,
  });
  const leadEnrichmentPort = createLeadEnrichmentService(deps.db);
  const tagEnrichService = createWecomTagEnrichService({
    db: deps.db,
    lock: deps.lock,
    jobQueue: deps.jobQueue,
    gateway,
    connectionService,
    leadEnrichmentPort,
    creditQueryPort: deps.creditQueryPort,
    meteringService: deps.meteringService,
    modelPort: deps.modelPort,
    logger: deps.logger,
  });

  const realtimeHandlers = new Map<string, (env: JobEnvelope<unknown>) => Promise<unknown>>([
    [
      WECOM_REALTIME_JOB_NAMES.KF_SYNC_MSG,
      async (env) => {
        const p = env.payload as { openKfId: string; token: string };
        return kfSyncService.syncWecomKfMessages(buildTenantCtx(env), p);
      },
    ],
    [
      WECOM_REALTIME_JOB_NAMES.KF_DEBOUNCE_REPLY,
      async (env) => {
        const p = env.payload as { sessionId: WecomSessionId; expectedSeq: number };
        await sessionHostService.handleDebouncedKfReply(buildTenantCtx(env), p);
        return { ok: true };
      },
    ],
  ]);

  const welcomeHandlers = new Map<string, (env: JobEnvelope<unknown>) => Promise<unknown>>([
    [
      WECOM_WELCOME_JOB_NAMES.CONTACT_WELCOME,
      async (env) => {
        const p = env.payload as { actionJobId: WecomActionJobId };
        await welcomeService.executeWelcomeJob(buildTenantCtx(env), p.actionJobId);
        return { ok: true };
      },
    ],
  ]);

  const asyncHandlers = new Map<string, (env: JobEnvelope<unknown>) => Promise<unknown>>([
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_INGEST,
      async (env) => {
        const p = env.payload as { actionJobId: WecomActionJobId };
        await welcomeService.executeIngestJob(buildTenantCtx(env), p.actionJobId);
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_LEAD_ENRICH_AND_TAG,
      async (env) => {
        const p = env.payload as { actionJobId: WecomActionJobId };
        await tagEnrichService.executeEnrichJob(buildTenantCtx(env), p.actionJobId);
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
      async (env) => {
        const p = env.payload as { actionJobId: WecomActionJobId };
        await tagEnrichService.executeTagJob(buildTenantCtx(env), p.actionJobId);
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_SERVICE_STATE_RETRY,
      async (env) => {
        const p = env.payload as { sessionId: WecomSessionId };
        await handoffMuteService.retryServiceStateSync(buildTenantCtx(env), p.sessionId);
        return { ok: true };
      },
    ],
  ]);

  const maintenanceHandlers = new Map<string, (env: JobEnvelope<unknown>) => Promise<unknown>>([
    [
      MAINTENANCE_JOB_NAMES.WECOM_MUTE_EXPIRY_SWEEP,
      async () => {
        await handoffMuteService.sweepMuteExpiryBatch(new Date());
        return { ok: true };
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.WECOM_ACTION_JOB_SWEEP,
      async () => {
        const now = new Date();
        const deferUntil = new Date(now.getTime() + 30_000);

        // P0-9 / P1-7：批量过期超时 WELCOME，并恢复全部租约过期僵死任务
        const maintenanceStats = await withPlatformAdminTransaction(deps.db, async (tx) => {
          const expiredWelcome = await wecomActionJobRepository.expireOverdueWelcomeJobsPlatform(tx, now);
          const recovered = await wecomActionJobRepository.recoverExpiredLeasesPlatform(tx, now);
          return { expiredWelcome, ...recovered };
        });

        // 按类型独立扫描到期/漏投任务（WELCOME 走 wecom_welcome，INGEST/ENRICH/TAG 走 async_workload）
        const [welcomeDue, ingestDue, enrichDue, tagDue] = await withPlatformAdminTransaction(
          deps.db,
          async (tx) => {
            const [w, ing, enr, t] = await Promise.all([
              wecomActionJobRepository.scanDueJobsPlatform(tx, {
                kind: 'WELCOME',
                statuses: ['PENDING', 'READY'],
                now,
                limit: 100,
              }),
              wecomActionJobRepository.scanDueJobsPlatform(tx, {
                kind: 'INGEST',
                statuses: ['PENDING', 'READY'],
                now,
                limit: 100,
              }),
              wecomActionJobRepository.scanDueJobsPlatform(tx, {
                kind: 'ENRICH',
                statuses: ['READY', 'PENDING'],
                now,
                limit: 100,
              }),
              wecomActionJobRepository.scanDueJobsPlatform(tx, {
                kind: 'TAG',
                statuses: ['READY', 'PENDING'],
                now,
                limit: 100,
              }),
            ]);
            // P1-7：推后已扫到任务的 next_run_at 防止前 100 条积压饿死第 101 条
            const allIds = [...w, ...ing, ...enr, ...t].map((item) => item.id);
            await wecomActionJobRepository.deferNextRunAtPlatform(tx, allIds, deferUntil);
            return [w, ing, enr, t] as const;
          },
        );

        for (const item of welcomeDue) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.WECOM_WELCOME,
            WECOM_WELCOME_JOB_NAMES.CONTACT_WELCOME,
            {
              traceId: IdFactory.trace(),
              tenantId: item.tenantId,
              idempotencyKey: `wecom:welcome:${item.id}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'schedule',
              payload: { actionJobId: item.id },
            },
            { attempts: 1 },
          );
        }

        for (const item of ingestDue) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_INGEST,
            {
              traceId: IdFactory.trace(),
              tenantId: item.tenantId,
              idempotencyKey: `wecom:ingest:${item.id}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'schedule',
              payload: { actionJobId: item.id },
            },
            { attempts: 3, backoffDelayMs: 3_000 },
          );
        }

        for (const item of enrichDue) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_LEAD_ENRICH_AND_TAG,
            {
              traceId: IdFactory.trace(),
              tenantId: item.tenantId,
              idempotencyKey: `wecom:enrich:${item.id}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'schedule',
              payload: { actionJobId: item.id },
            },
            { attempts: 2, backoffDelayMs: 3_000 },
          );
        }

        for (const item of tagDue) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
            {
              traceId: IdFactory.trace(),
              tenantId: item.tenantId,
              idempotencyKey: `wecom:tag:${item.id}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'schedule',
              payload: { actionJobId: item.id },
            },
            { attempts: 3, backoffDelayMs: 3_000 },
          );
        }

        return {
          ...maintenanceStats,
          welcomeDispatched: welcomeDue.length,
          ingestDispatched: ingestDue.length,
          enrichDispatched: enrichDue.length,
          tagDispatched: tagDue.length,
        };
      },
    ],
  ]);

  return {
    realtimeHandlers,
    welcomeHandlers,
    asyncHandlers,
    maintenanceHandlers,
  };
}
