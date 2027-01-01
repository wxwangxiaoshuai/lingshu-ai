import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  proactiveBroadcastRepository,
  proactiveRoutineRepository,
  subscriptionRepository,
  userRepository,
  wecomActionJobRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  wecomNurtureSyncRepository,
  wecomSidebarRepository,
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
  createLeadSidebarPort,
  type LeadIngestPort,
} from '@lingshu/core-domains/lead';
import {
  createWecomConnectionService,
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomGroupBroadcastService,
  createWecomGroupHealthService,
  createWecomGroupService,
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
  evictSidebarSessionsForMember,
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
  const leadSidebarPort = createLeadSidebarPort({ db: deps.db });
  const fallbackAssetPort: WecomAssetSearchPort = deps.assetSearchPort ?? {
    async searchStorePhotos() {
      return [];
    },
    async resolveAssetsForWecomDispatch() {
      return [];
    },
    async downloadAssetBuffer() {
      return { buffer: Buffer.alloc(0), filename: 'asset.jpg' };
    },
  };
  const groupService = createWecomGroupService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    connectionService,
    identityService,
    leadSidebarPort,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    assetSearchPort: fallbackAssetPort,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });
  const groupBroadcastService = createWecomGroupBroadcastService({
    db: deps.db,
    redis: deps.redis,
    lock: deps.lock,
    gateway,
    connectionService,
    creditQuery: deps.creditQueryPort,
    meteringService: deps.meteringService as MeteringService,
    modelPort: deps.modelPort,
    complianceGuard: deps.complianceGuard,
    assetSearchPort: fallbackAssetPort,
    logger: deps.logger,
  });
  const groupHealthService = createWecomGroupHealthService({
    db: deps.db,
    redis: deps.redis,
    gateway,
    connectionService,
    logger: deps.logger,
  });
  const nurtureRoutineTrigger = createWecomNurtureRoutineTrigger({
    wakeupService,
    momentsService,
    feedbackService,
    groupHealthService,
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
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_GROUP_CHAT_SYNC,
      async (env) => {
        const p = env.payload as { chatId: string; round?: number };
        return groupService.executeGroupChatSync(buildTenantCtx(env), { chatId: p.chatId, round: p.round });
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH,
      async (env) => {
        const ctx = buildTenantCtx(env);
        const p = env.payload as { actionJobId: WecomActionJobId };
        const now = new Date();
        const leaseToken = IdFactory.trace();
        const claimed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.claimLeaseAtomically(tx, ctx.tenantId, {
            jobId: p.actionJobId,
            allowedStatuses: ['PENDING', 'READY'],
            nextStatus: 'SENDING',
            leaseToken,
            leaseMs: 60_000,
            now,
          }),
        );
        if (!claimed) return { skipped: true };

        let payloadJson: { leadId?: string; leadName?: string; wecomUserId?: string; nextFollowUpAt?: string } = {};
        if (claimed.snapshotCipher) {
          try {
            payloadJson = JSON.parse(claimed.snapshotCipher) as typeof payloadJson;
          } catch {
            payloadJson = {};
          }
        }
        const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
        );
        const fallbackSidebarBase = (process.env.WECOM_PUBLIC_MEDIA_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, '');
        const sidebarBase = connCtx?.connection.sidebarDomain
          ? `https://${connCtx.connection.sidebarDomain.replace(/^https?:\/\//, '').replace(/\/$/, '')}`
          : fallbackSidebarBase;
        if (!connCtx || !connCtx.connection.agentId || !payloadJson.wecomUserId || (!gateway.sendAppTemplateCard && !gateway.sendAppMessage)) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, claimed.id, {
              status: 'SKIPPED',
              expectedLeaseToken: leaseToken,
              clearLease: true,
              lastErrorCode: 'WECOM_REMINDER_TARGET_UNAVAILABLE',
            }),
          );
          return { skipped: true };
        }
        try {
          const url = `${sidebarBase}/wecom-sidebar/reminder?leadId=${encodeURIComponent(payloadJson.leadId ?? '')}`;
          if (gateway.sendAppTemplateCard) {
            await gateway.sendAppTemplateCard(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
              toWecomUserId: payloadJson.wecomUserId,
              mainTitle: '预约跟进到期提醒',
              subTitle: payloadJson.leadName ?? '意向客户',
              desc: '已到预约跟进时间，点击进入侧边栏查看客户资料与承诺详情。',
              cardActionUrl: url,
            });
          } else {
            await gateway.sendAppMessage(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
              toWecomUserId: payloadJson.wecomUserId,
              content: `预约跟进提醒：${payloadJson.leadName ?? '意向客户'} 已到预约跟进时间，请点击查看详情：${url}`,
            });
          }
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.updateStatus(tx, ctx.tenantId, claimed.id, {
              status: 'DONE',
              expectedLeaseToken: leaseToken,
              clearLease: true,
            }),
          );
          return { ok: true };
        } catch {
          const attemptsNow = claimed.attempts;
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            attemptsNow >= 3
              ? wecomActionJobRepository.updateStatus(tx, ctx.tenantId, claimed.id, {
                  status: 'FAILED',
                  expectedLeaseToken: leaseToken,
                  clearLease: true,
                  lastErrorCode: 'WECOM_REMINDER_PUSH_FAILED',
                })
              : wecomActionJobRepository.updateStatus(tx, ctx.tenantId, claimed.id, {
                  status: 'READY',
                  expectedLeaseToken: leaseToken,
                  clearLease: true,
                  nextRunAt: new Date(Date.now() + 60_000 * attemptsNow),
                  lastErrorCode: 'WECOM_REMINDER_PUSH_RETRY',
                }),
          );
          return { ok: false, retry: attemptsNow < 3 };
        }
      },
    ],
    [
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_PLG_BOSS_NOTIFY,
      async (env) => {
        const ctx = buildTenantCtx(env);
        const p = env.payload as {
          monthKey: string;
          milestone: 80 | 100;
          used: number;
          limit: number;
          actorName?: string;
        };
        const { owners, ownerWecomUserIds, connCtx } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const members = await userRepository.listByTenant(tx, ctx.tenantId);
          const ownerUsers = members.filter((m) => m.status === 'ACTIVE' && m.role === 'tenant_owner');
          if (ownerUsers.length === 0) return { owners: [], ownerWecomUserIds: [] as string[], connCtx: null };
          const title =
            p.milestone >= 100
              ? `企微侧边栏 AI 助攻本月免费额度已用完（${p.used}/${p.limit}）`
              : `企微侧边栏 AI 助攻本月已用达 80%（${p.used}/${p.limit}）`;
          const summaryText =
            p.milestone >= 100
              ? `本月侧边栏 AI 助攻免费额度已达上限（${p.used}/${p.limit}），升级标准版可立即解锁不限量助攻。`
              : `本月侧边栏 AI 助攻免费额度已使用 ${p.used}/${p.limit}，建议提前升级标准版避免导购中断。`;
          await proactiveBroadcastRepository.insertMany(
            tx,
            ctx.tenantId,
            ownerUsers.map((o) => ({
              userId: o.id as UserId,
              broadcastKind: 'THRESHOLD_ALERT' as const,
              title,
              cardPayload: {
                title,
                tone: p.milestone >= 100 ? ('danger' as const) : ('warning' as const),
                broadcastKind: 'THRESHOLD_ALERT' as const,
                timestampLabel: new Date().toISOString().slice(0, 16).replace('T', ' '),
                summaryText,
                primaryNavPath: '/settings/billing',
                primaryNavLabel: '升级标准版解锁不限量助攻',
              },
            })),
          );
          const activeConn = await connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
          const wecomStaff = activeConn
            ? await wecomConnectionRepository.listMembers(tx, ctx.tenantId, activeConn.connection.id)
            : [];
          const ownerIdSet = new Set(ownerUsers.map((o) => o.id));
          const bossWecomIds = wecomStaff
            .filter((s) => s.boundUserId && ownerIdSet.has(s.boundUserId) && s.isActive)
            .map((s) => s.wecomUserId);
          return { owners: ownerUsers, ownerWecomUserIds: bossWecomIds, connCtx: activeConn };
        });
        if (owners.length > 0 && connCtx && ownerWecomUserIds.length > 0 && gateway.sendAppMessage) {
          const msg =
            p.milestone >= 100
              ? `【畅营家助攻提醒】本月企微侧边栏 AI 助攻免费额度已用完（${p.used}/${p.limit}），请前往畅营家工作台升级套餐以免影响一线导购使用。`
              : `【畅营家助攻提醒】本月企微侧边栏 AI 助攻已使用 ${p.used}/${p.limit}（达 80%），建议提前在畅营家工作台升级标准版解锁不限量。`;
          for (const wecomUid of ownerWecomUserIds) {
            await gateway
              .sendAppMessage(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
                toWecomUserId: wecomUid,
                content: msg,
              })
              .catch(() => undefined);
          }
        }
        return { ok: true };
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
          if (!ent.allowAutoWakeupRoutine || !ent.allowAutoMomentsSchedule || !ent.allowGroupHealthRoutine) {
            const routines = await proactiveRoutineRepository.listActiveOrPaused(tx, ctx.tenantId);
            for (const r of routines) {
              if (
                r.status === 'ACTIVE' &&
                ((r.routineType === 'WECOM_WAKEUP_SCAN' && !ent.allowAutoWakeupRoutine) ||
                  (r.routineType === 'WECOM_MOMENTS_SCHEDULE' && !ent.allowAutoMomentsSchedule) ||
                  (r.routineType === 'WECOM_GROUP_HEALTH_PATROL' && !ent.allowGroupHealthRoutine))
              ) {
                await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, r.id, {
                  status: 'PAUSED_MANUAL',
                  statusReason: '套餐权益已调整，自动巡检任务已暂停，历史记录仍可随时查看。',
                });
              }
            }
            if (conn) {
              await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
                autoWakeupEnabled: ent.allowAutoWakeupRoutine ? conn.autoWakeupEnabled : false,
                autoMomentsEnabled: ent.allowAutoMomentsSchedule ? conn.autoMomentsEnabled : false,
                autoGroupHealthEnabled: ent.allowGroupHealthRoutine ? conn.autoGroupHealthEnabled : false,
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

        // 按类型独立扫描到期/漏投任务（WELCOME 走 wecom_welcome，INGEST/ENRICH/TAG/FOLLOWUP_REMINDER 走 async_workload）
        const [welcomeDue, ingestDue, enrichDue, tagDue, reminderDue] = await withPlatformAdminTransaction(
          deps.db,
          async (tx) => {
            const [w, ing, enr, t, rem] = await Promise.all([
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
              wecomActionJobRepository.scanDueJobsPlatform(tx, {
                kind: 'FOLLOWUP_REMINDER',
                statuses: ['READY', 'PENDING'],
                now,
                limit: 100,
              }),
            ]);
            // P1-7：推后已扫到任务的 next_run_at 防止前 100 条积压饿死第 101 条
            const allIds = [...w, ...ing, ...enr, ...t, ...rem].map((item) => item.id);
            await wecomActionJobRepository.deferNextRunAtPlatform(tx, allIds, deferUntil);
            return [w, ing, enr, t, rem] as const;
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

        for (const item of reminderDue) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH,
            {
              traceId: IdFactory.trace(),
              tenantId: item.tenantId,
              idempotencyKey: `wecom:followup_reminder:${item.id}`,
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
          reminderDispatched: reminderDue.length,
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

        let failedCount = 0;
        await runWithConcurrency(stuckDispatches, 5, async (d) => {
          await wakeupService
            .recoverStuckDispatch(
              { tenantId: d.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              d,
            )
            .catch((err) => {
              failedCount += 1;
              deps.logger.warn({ err, tenantId: d.tenantId, dispatchId: d.id }, '企微僵尸群发恢复失败');
            });
        });
        await runWithConcurrency(stuckMoments, 5, async (m) => {
          await momentsService
            .recoverStuckMomentsTask(
              { tenantId: m.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              m,
            )
            .catch((err) => {
              failedCount += 1;
              deps.logger.warn({ err, tenantId: m.tenantId, momentId: m.id }, '企微僵尸朋友圈恢复失败');
            });
        });
        await runWithConcurrency(activeDispatches, 5, async (d) => {
          await wakeupService
            .pollDispatchReceipt(
              { tenantId: d.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              d.id,
            )
            .catch((err) => {
              failedCount += 1;
              deps.logger.warn({ err, tenantId: d.tenantId, dispatchId: d.id }, '企微群发回执轮询失败');
            });
        });
        await runWithConcurrency(activeMoments, 5, async (m) => {
          await momentsService
            .pollMomentsReceipt(
              { tenantId: m.tenantId, userId: SYSTEM_WECOM_WORKER_USER, role: 'tenant_owner', traceId: IdFactory.trace() },
              m.id,
            )
            .catch((err) => {
              failedCount += 1;
              deps.logger.warn({ err, tenantId: m.tenantId, momentId: m.id }, '企微朋友圈回执轮询失败');
            });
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
              await contactSyncService.executeSyncStep(ctx, s.id).catch((err) => {
                failedCount += 1;
                deps.logger.warn({ err, tenantId: s.tenantId, syncId: s.id }, '企微僵尸联系人同步恢复失败');
              });
            }
          }
        });
        return {
          stuckDispatches: stuckDispatches.length,
          stuckMoments: stuckMoments.length,
          activeDispatches: activeDispatches.length,
          activeMoments: activeMoments.length,
          staleSyncs: staleSyncs.length,
          failedCount,
        };
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.WECOM_CONTACT_SYNC_DAILY,
      async () => {
        // P1-04 & D-08：按游标全量分页枚举活跃企微连接，消除 500 户截断饥饿并记录失败日志
        let totalConnections = 0;
        let triggered = 0;
        let skipped = 0;
        let afterId: import('@lingshu/shared').WecomConnectionId | undefined;
        for (let page = 0; page < 40; page++) {
          const activeConns = await withPlatformAdminTransaction(deps.db, (tx) =>
            wecomConnectionRepository.listActiveConnectionsPlatform(tx, 500, afterId),
          );
          if (activeConns.length === 0) break;
          afterId = activeConns[activeConns.length - 1]!.id;
          totalConnections += activeConns.length;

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
            } catch (err) {
              skipped += 1;
              deps.logger.warn({ err, tenantId: conn.tenantId, connectionId: conn.id }, '每日企微联系人增量同步触发失败');
            }
          });
          if (activeConns.length < 500) break;
        }
        return { ok: true, totalConnections, triggered, skipped };
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.WECOM_GROUP_RECEIPT_POLL,
      async () => {
        return groupBroadcastService.pollReceiptsPlatform({ now: new Date() });
      },
    ],
    [
      MAINTENANCE_JOB_NAMES.WECOM_MEMBER_STATUS_RECONCILE,
      async () => {
        const now = new Date();
        let totalConnections = 0;
        let syncedTenants = 0;
        let deactivatedMembers = 0;
        let failedCount = 0;
        let afterId: import('@lingshu/shared').WecomConnectionId | undefined;
        for (let page = 0; page < 40; page++) {
          const activeConns = await withPlatformAdminTransaction(deps.db, (tx) =>
            wecomConnectionRepository.listActiveConnectionsPlatform(tx, 500, afterId),
          );
          if (activeConns.length === 0) break;
          afterId = activeConns[activeConns.length - 1]!.id;
          totalConnections += activeConns.length;

          await runWithConcurrency(activeConns, 5, async (conn) => {
            try {
              const connCtx = await withTenantTransaction(deps.db, conn.tenantId, (tx) =>
                connectionService.getActiveConnectionWithCreds(tx, conn.tenantId),
              );
              if (!connCtx) return;
              const liveMembers = await gateway.listMembers(conn.tenantId, connCtx.connection.id, connCtx.creds);
              const liveIds = liveMembers.map((m) => m.wecomUserId);
              const liveIdSet = new Set(liveIds);
              const dbMembers = await withTenantTransaction(deps.db, conn.tenantId, (tx) =>
                wecomConnectionRepository.listMembers(tx, conn.tenantId, conn.id),
              );
              const toEvict = dbMembers.filter((m) => m.isActive && !liveIdSet.has(m.wecomUserId));
              if (toEvict.length > 0) {
                await withTenantTransaction(deps.db, conn.tenantId, (tx) =>
                  wecomConnectionRepository.deactivateMembersNotInList(tx, conn.tenantId, conn.id, liveIds),
                );
                for (const m of toEvict) {
                  await evictSidebarSessionsForMember(deps.redis, conn.tenantId, m.id);
                  deactivatedMembers += 1;
                }
              }
              syncedTenants += 1;
            } catch (err) {
              failedCount += 1;
              deps.logger.warn(
                { err, tenantId: conn.tenantId, connectionId: conn.id },
                '企微离职员工状态对账失败，已隔离跳过',
              );
            }
          });
          if (activeConns.length < 500) break;
        }
        // R4-P1-5：180 天滚动保留清理 wecom_sidebar_events
        const cutoff = new Date(now.getTime() - 180 * 24 * 3600 * 1000);
        const purgedEvents = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomSidebarRepository.purgeOldSidebarEventsPlatform(tx, cutoff, 5000),
        );
        return { ok: true, totalConnections, syncedTenants, deactivatedMembers, failedCount, purgedEvents };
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
