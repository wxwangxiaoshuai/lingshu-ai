import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  proactiveRoutineRepository,
  subscriptionRepository,
  wecomActionJobRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  wecomNurtureSyncRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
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
  type WecomContactSyncRunId,
  type WecomSessionId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  createLeadEnrichmentService,
  createLeadNurtureQueryPort,
  type LeadIngestPort,
} from '@lingshu/core-domains/lead';
import {
  createWecomConnectionService,
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomHandoffMuteService,
  createWecomIdentityService,
  createWecomKfSyncService,
  createWecomMockGateway,
  createWecomMomentsService,
  createWecomNurtureRoutineTrigger,
  createWecomProdGateway,
  createWecomSessionHostService,
  createWecomTagEnrichService,
  createWecomWakeupService,
  createWecomWelcomeMemoryService,
  createWecomWelcomeService,
  type WecomAssetSearchPort,
  type WecomComplianceGuardPort,
  type WecomKbSearchPort,
  type WecomModelPort,
} from '@lingshu/core-domains/wecom';

const SYSTEM_WECOM_WORKER_USER = 'usr_system_wecom_worker' as UserId;

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const current = items[cursor]!;
      cursor += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function stableHashBucket(input: string, mod: number): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) % mod;
}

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
    redis: deps.redis,
    gateway,
    connectionService,
    identityService,
    keyRing,
    logger: deps.logger,
  });
  const leadNurtureQuery = createLeadNurtureQueryPort(deps.db);
  const contactSyncService = createWecomContactSyncService({
    db: deps.db,
    lock: deps.lock,
    gateway,
    keyRing,
    leadIngest: deps.leadIngestPort,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });
  const welcomeMemoryService = createWecomWelcomeMemoryService({
    db: deps.db,
    redis: deps.redis,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    logger: deps.logger,
  });
  const wakeupService = createWecomWakeupService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    keyRing,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    leadNurtureQuery,
    assetSearchPort: deps.assetSearchPort,
    logger: deps.logger,
  });
  const momentsService = createWecomMomentsService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    keyRing,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    assetSearchPort: deps.assetSearchPort,
    logger: deps.logger,
  });
  const feedbackService = createWecomFeedbackService({
    db: deps.db,
    redis: deps.redis,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    leadNurtureQuery,
    logger: deps.logger,
  });
  const nurtureRoutineTrigger = createWecomNurtureRoutineTrigger({
    wakeupService,
    momentsService,
    feedbackService,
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
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_CONTACT_SYNC_STEP,
      async (env) => {
        const p = env.payload as { runId: WecomContactSyncRunId };
        await contactSyncService.executeSyncStep(buildTenantCtx(env), p.runId);
        return { ok: true };
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_WELCOME_MEMORY_PREPARE,
      async (env) => {
        const p = env.payload as {
          sessionId: WecomSessionId;
          unionid: string;
          intentSummary: string;
        };
        return welcomeMemoryService.prepareWelcomeMemory(buildTenantCtx(env), {
          ...p,
          idempotencyKey: env.idempotencyKey,
        });
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_ENTITLEMENT_RECONCILE,
      async (env) => {
        const ctx = buildTenantCtx(env);
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
          const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
          const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
          if (!ent.allowAutoWakeupRoutine || !ent.allowAutoMomentsSchedule) {
            const routines = await proactiveRoutineRepository.listActiveOrPaused(tx, ctx.tenantId);
            for (const r of routines) {
              if (
                r.status === 'ACTIVE' &&
                ((r.routineType === 'WECOM_WAKEUP_SCAN' && !ent.allowAutoWakeupRoutine) ||
                  (r.routineType === 'WECOM_MOMENTS_SCHEDULE' && !ent.allowAutoMomentsSchedule))
              ) {
                await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, r.id, {
                  status: 'PAUSED_MANUAL',
                  statusReason: '套餐已调整为轻量版，自动沉默巡检与朋友圈周排期已暂停，历史记录仍可随时查看。',
                });
              }
            }
            if (conn) {
              await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
                autoWakeupEnabled: ent.allowAutoWakeupRoutine ? conn.autoWakeupEnabled : false,
                autoMomentsEnabled: ent.allowAutoMomentsSchedule ? conn.autoMomentsEnabled : false,
              } as never);
            }
          }
        });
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
    [
      MAINTENANCE_JOB_NAMES.WECOM_NURTURE_RECEIPT_POLL,
      async () => {
        const now = new Date();
        const staleBefore2m = new Date(now.getTime() - 2 * 60 * 1000);
        const staleSync5m = new Date(now.getTime() - 5 * 60 * 1000);
        const pollSince72h = new Date(now.getTime() - 72 * 3600 * 1000);

        const { stuckDispatches, stuckMoments, activeDispatches, activeMoments, staleSyncs } =
          await withPlatformAdminTransaction(deps.db, async (tx) => {
            const [sd, sm, ad, am, ss] = await Promise.all([
              wecomNurtureRepository.listStuckPendingDispatchesPlatform(tx, staleBefore2m, 200),
              wecomNurtureRepository.listStuckDispatchingMomentsPlatform(tx, staleBefore2m, 200),
              wecomNurtureRepository.listActiveDispatchesForPollPlatform(tx, pollSince72h, 200),
              wecomNurtureRepository.listActiveMomentsForPollPlatform(tx, pollSince72h, 200),
              wecomNurtureSyncRepository.listStaleSyncRunsPlatform(tx, staleSync5m, now, 100),
            ]);
            return { stuckDispatches: sd, stuckMoments: sm, activeDispatches: ad, activeMoments: am, staleSyncs: ss };
          });

        await runWithConcurrency(stuckDispatches, 5, async (d) => {
          await wakeupService
            .recoverStuckDispatch(
              { tenantId: d.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              d,
            )
            .catch(() => undefined);
        });
        await runWithConcurrency(stuckMoments, 5, async (m) => {
          await momentsService
            .recoverStuckMomentsTask(
              { tenantId: m.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              m,
            )
            .catch(() => undefined);
        });
        await runWithConcurrency(activeDispatches, 5, async (d) => {
          await wakeupService
            .pollDispatchReceipt(
              { tenantId: d.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              d.id,
            )
            .catch(() => undefined);
        });
        await runWithConcurrency(activeMoments, 5, async (m) => {
          await momentsService
            .pollMomentsReceipt(
              { tenantId: m.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              m.id,
            )
            .catch(() => undefined);
        });
        await runWithConcurrency(staleSyncs, 5, async (s) => {
          const ctx: TenantContext = {
            tenantId: s.tenantId,
            userId: SYSTEM_WECOM_WORKER_USER,
            role: 'tenant_owner',
            traceId: IdFactory.trace(),
          };
          if (s.retryCount >= 3) {
            await withTenantTransaction(deps.db, s.tenantId, (tx) =>
              wecomNurtureSyncRepository.updateSyncProgressIfActive(tx, s.tenantId, s.id, {
                status: 'FAILED',
                lastErrorCode: 'SYNC_STALE_RETRY_EXHAUSTED',
                finishedAt: now,
              }),
            );
          } else {
            // P1-04：僵尸恢复前先递增 retryCount 并刷 updatedAt，防失败时每 10 分钟无限重跑
            const bumped = await withTenantTransaction(deps.db, s.tenantId, (tx) =>
              wecomNurtureSyncRepository.updateSyncProgressIfActive(tx, s.tenantId, s.id, {
                status: 'RUNNING',
                retryCount: s.retryCount + 1,
                nextRetryAt: null,
              }),
            );
            if (bumped) {
              await contactSyncService.executeSyncStep(ctx, s.id).catch(() => undefined);
            }
          }
        });
        return {
          stuckDispatches: stuckDispatches.length,
          stuckMoments: stuckMoments.length,
          activeDispatches: activeDispatches.length,
          activeMoments: activeMoments.length,
          staleSyncs: staleSyncs.length,
        };
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.WECOM_CONTACT_SYNC_DAILY,
      async () => {
        // P1-04：每日 03:30 错峰触发增量同步（平台只读枚举活跃连接，按租户分散在 0~3600s 内防惊群）
        const activeConns = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomConnectionRepository.listActiveConnectionsPlatform(tx, 500),
        );
        let triggered = 0;
        let skipped = 0;
        await runWithConcurrency(activeConns, 5, async (conn) => {
          const ctx: TenantContext = {
            tenantId: conn.tenantId,
            userId: SYSTEM_WECOM_WORKER_USER,
            role: 'tenant_owner',
            traceId: IdFactory.trace(),
          };
          const delayMs = stableHashBucket(conn.tenantId, 3600) * 1000;
          try {
            await contactSyncService.triggerSync(ctx, { triggerSource: 'DAILY_CRON', delayMs });
            triggered += 1;
          } catch {
            skipped += 1;
          }
        });
        return { ok: true, totalConnections: activeConns.length, triggered, skipped };
      },
    ],
  ]);

  return {
    realtimeHandlers,
    welcomeHandlers,
    asyncHandlers,
    maintenanceHandlers,
    nurtureRoutineTrigger,
  };
}
