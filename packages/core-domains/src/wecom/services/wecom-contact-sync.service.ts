import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomNurtureSyncRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomContactSyncRunRow,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  type JobQueuePort,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomContactSyncRunId,
} from '@lingshu/shared';
import { decryptCredentialPayload, type CredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { LeadIngestPort } from '../../lead/ports.js';
import type { WecomDecryptedCredentials, WecomGatewayPort } from '../ports.js';

const MAX_PAGES_PER_JOB_STEP = 2;
const DEFAULT_SYNC_MAX_CAP = 5000;

export interface WecomContactSyncServiceDeps {
  readonly db: LingShuDb;
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly keyRing: CredentialKeyRing;
  readonly leadIngest: LeadIngestPort;
  readonly jobQueue: JobQueuePort;
  readonly logger: Logger;
}

export function createWecomContactSyncService(deps: WecomContactSyncServiceDeps) {
  async function enqueueSyncStep(
    ctx: TenantContext,
    runId: WecomContactSyncRunId,
    memberIdx: number,
    nextCursor: string | null,
    opts?: { readonly delayMs?: number; readonly retryCount?: number },
  ): Promise<void> {
    const retryGen = opts?.retryCount ?? 0;
    const idem = `wcsync:${ctx.tenantId}:${runId}:${memberIdx}:${nextCursor ?? 'start'}:r${retryGen}`;
    await deps.jobQueue.enqueue(
      JOB_QUEUES.ASYNC_WORKLOAD,
      ASYNC_WORKLOAD_JOB_NAMES.WECOM_CONTACT_SYNC_STEP,
      {
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        idempotencyKey: idem,
        deliveryId: idem,
        triggerSource: 'event',
        payload: { runId },
      },
      opts?.delayMs ? { delayMs: opts.delayMs } : undefined,
    );
  }

  async function triggerSync(
    ctx: TenantContext,
    input: {
      readonly triggerSource: 'MANUAL' | 'DAILY_CRON';
      readonly filterTagIds?: readonly string[];
      readonly maxCap?: number;
      readonly delayMs?: number;
    },
  ): Promise<WecomContactSyncRunRow> {
    const triggerSource = input.triggerSource ?? 'MANUAL';
    if (triggerSource === 'MANUAL') {
      assertPermission(ctx, 'connector.manage');
    }
    const run = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (!ent.allowExternalContactSync) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '当前套餐不支持存量外部联系人同步，请升级套餐后使用。',
          action: 'UPGRADE_PLAN',
        });
      }
      const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
      if (!conn || conn.status !== 'ACTIVE') {
        throw AppError.of({
          code: 'WECOM_CONNECTION_INACTIVE',
          httpStatus: 409,
          message: '企业微信未连接或连接已失效，请先完成接入检测。',
        });
      }
      const existingLatest = await wecomNurtureSyncRepository.findLatestSyncRun(tx, ctx.tenantId, conn.id);
      if (existingLatest && (existingLatest.status === 'RUNNING' || existingLatest.status === 'PAUSED_RATE_LIMIT')) {
        return existingLatest;
      }
      const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id);
      const activeUserIds = members.filter((m) => m.isActive).map((m) => m.wecomUserId);
      return wecomNurtureSyncRepository.createSyncRun(tx, ctx.tenantId, {
        connectionId: conn.id,
        triggerSource,
        filterTagIds: input.filterTagIds ?? [],
        memberUserIds: activeUserIds,
        maxCap: input.maxCap ?? DEFAULT_SYNC_MAX_CAP,
        createdByUserId: triggerSource === 'MANUAL' ? ctx.userId : null,
      });
    });

    await enqueueSyncStep(ctx, run.id, run.cursorMemberIdx, run.cursorNextPage, {
      delayMs: input.delayMs,
      retryCount: run.retryCount,
    });
    return run;
  }

  async function getLatestSyncRun(ctx: TenantContext): Promise<WecomContactSyncRunRow | null> {
    assertPermission(ctx, 'lead.view');
    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureSyncRepository.findLatestSyncRun(tx, ctx.tenantId),
    );
  }

  /** 逐页短任务（单次最多 2 页 <= 200 人）：批量写身份 + 944 ingestLeadsBatch + 乐观游标续投 */
  async function executeSyncStep(ctx: TenantContext, runId: WecomContactSyncRunId): Promise<WecomContactSyncRunRow | null> {
    if (!deps.gateway.batchGetExternalContactsByUser) {
      throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 501, message: '当前企微网关未实现存量同步接口' });
    }
    return deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:contact-sync:${runId}` },
        ttlMs: 30_000,
        autoRenew: true,
        maxDurationMs: 120_000,
      },
      async (handle) => {
        const loaded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const run = await wecomNurtureSyncRepository.findSyncRunById(tx, ctx.tenantId, runId);
          if (!run || (run.status !== 'RUNNING' && run.status !== 'PAUSED_RATE_LIMIT')) return null;
          const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, run.connectionId);
          if (!conn || conn.status !== 'ACTIVE') return null;
          const [members, activeStores] = await Promise.all([
            wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id),
            storeRepository.listActiveByTenant(tx, ctx.tenantId),
          ]);
          const memberStoreMap = new Map<string, StoreId>();
          for (const m of members) {
            if (m.storeId) memberStoreMap.set(m.wecomUserId, m.storeId);
          }
          const primaryStoreId = (activeStores[0]?.id ?? ctx.storeId) as StoreId | undefined;
          const creds = decryptCredentialPayload<WecomDecryptedCredentials>(conn.encryptedCredentials, deps.keyRing);
          return { run, creds, memberStoreMap, primaryStoreId };
        });
        if (!loaded || !loaded.primaryStoreId) return null;

        let { run } = loaded;
        let memberIdx = run.cursorMemberIdx;
        let nextCursor = run.cursorNextPage ?? undefined;
        let totalProcessed = run.syncedCount + run.mergedCount;
        let pagesDone = 0;
        const filterTagSet = new Set(run.filterTagIdsJson);

        while (
          pagesDone < MAX_PAGES_PER_JOB_STEP &&
          memberIdx < run.memberUserIdsJson.length &&
          totalProcessed < run.maxCap
        ) {
          await handle.checkpoint('remote');
          // 每页外调前轻量 PG 只读复核连接仍 ACTIVE 且任务未被撤权取消
          const stillAlive = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const [curRun, curConn] = await Promise.all([
              wecomNurtureSyncRepository.findSyncRunById(tx, ctx.tenantId, runId),
              wecomConnectionRepository.findById(tx, ctx.tenantId, run.connectionId),
            ]);
            return Boolean(
              curConn &&
                curConn.status === 'ACTIVE' &&
                curRun &&
                (curRun.status === 'RUNNING' || curRun.status === 'PAUSED_RATE_LIMIT'),
            );
          });
          if (!stillAlive) return null;

          const batchUserIds = run.memberUserIdsJson.slice(memberIdx, memberIdx + 20);
          let page: Awaited<ReturnType<NonNullable<WecomGatewayPort['batchGetExternalContactsByUser']>>>;
          try {
            page = await deps.gateway.batchGetExternalContactsByUser!(
              ctx.tenantId,
              run.connectionId,
              loaded.creds,
              {
                userIds: batchUserIds,
                cursor: nextCursor,
                limit: Math.min(100, run.maxCap - totalProcessed),
              },
            );
          } catch (err) {
            const isRateLimit = err instanceof AppError && (err.httpStatus === 429 || err.retryable);
            const nextRetryCount = run.retryCount + 1;
            const shouldRetry = isRateLimit && nextRetryCount <= 3;
            const nextRetryAt = new Date(Date.now() + 60_000);
            const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomNurtureSyncRepository.updateSyncProgressIfActive(tx, ctx.tenantId, runId, {
                status: shouldRetry ? 'PAUSED_RATE_LIMIT' : 'FAILED',
                retryCount: nextRetryCount,
                nextRetryAt: shouldRetry ? nextRetryAt : null,
                lastErrorCode: err instanceof AppError ? err.code : 'WECOM_GATEWAY_FAILED',
                finishedAt: shouldRetry ? null : new Date(),
              }),
            );
            if (shouldRetry && updated) {
              await enqueueSyncStep(ctx, runId, memberIdx, nextCursor ?? null, {
                delayMs: 60_000,
                retryCount: nextRetryCount,
              });
            }
            return updated;
          }

          const filtered =
            filterTagSet.size === 0
              ? page.items
              : page.items.filter((item) => item.corpTagIds.some((tid) => filterTagSet.has(tid)));
          const skippedDelta = page.items.length - filtered.length;
          const remaining = Math.max(0, run.maxCap - totalProcessed);
          const cappedItems = filtered.slice(0, remaining);

          let syncedDelta = 0;
          let mergedDelta = 0;
          if (cappedItems.length > 0 && deps.leadIngest.ingestLeadsBatch) {
            const ingestRes = await deps.leadIngest.ingestLeadsBatch(
              ctx,
              cappedItems.map((item) => ({
                idempotencyKey: `wcsync:${run.connectionId}:${item.externalUserId}`,
                storeId: loaded.memberStoreMap.get(item.followWecomUserId) ?? loaded.primaryStoreId!,
                customerName: item.nickname,
                wecomExternalUserId: item.externalUserId,
                sourceChannel: 'WECOM_PRIVATE',
                touchedAt: item.createTimeSec ? new Date(item.createTimeSec * 1000) : new Date(),
              })),
            );
            syncedDelta = ingestRes.createdCount;
            mergedDelta = ingestRes.mergedCount;
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomNurtureSyncRepository.upsertSyncedContactsBatch(
                tx,
                ctx.tenantId,
                run.connectionId,
                cappedItems.map((item) => ({
                  ...item,
                  leadId: ingestRes.leadIdByExternalUserId.get(item.externalUserId) ?? null,
                })),
              ),
            );
          }

          totalProcessed += syncedDelta + mergedDelta;
          pagesDone += 1;

          const hitCapMidPage = filtered.length > remaining;
          if (page.nextCursor && !hitCapMidPage) {
            nextCursor = page.nextCursor;
          } else if (!hitCapMidPage) {
            memberIdx += batchUserIds.length;
            nextCursor = undefined;
          }

          const progressed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomNurtureSyncRepository.updateSyncProgressIfActive(tx, ctx.tenantId, runId, {
              status: 'RUNNING',
              cursorMemberIdx: memberIdx,
              cursorNextPage: nextCursor ?? null,
              syncedDelta,
              mergedDelta,
              skippedDelta,
            }),
          );
          if (!progressed) return null;
          run = progressed;
          if (hitCapMidPage) break;
        }

        const hasMoreMembers = memberIdx < run.memberUserIdsJson.length || Boolean(nextCursor);
        if (hasMoreMembers && totalProcessed < run.maxCap) {
          await enqueueSyncStep(ctx, runId, memberIdx, nextCursor ?? null, { retryCount: run.retryCount });
          return run;
        }

        const reachedCap = totalProcessed >= run.maxCap && hasMoreMembers;
        const finished = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const now = new Date();
          const done = await wecomNurtureSyncRepository.updateSyncProgressIfActive(tx, ctx.tenantId, runId, {
            status: reachedCap ? 'CAP_REACHED' : 'COMPLETED',
            finishedAt: now,
          });
          if (done) {
            await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, run.connectionId, {
              lastSyncedAt: now,
              lastContactSyncAt: now,
            });
          }
          return done;
        });
        deps.logger.info(
          { tenantId: ctx.tenantId, runId, status: finished?.status, totalProcessed },
          'wecom contact sync step completed',
        );
        return finished;
      },
    );
  }

  return { triggerSync, getLatestSyncRun, executeSyncStep };
}
