import { downgradeHandsEntryToReconcileInTx } from '@lingshu/agent-runtime';
import {
  agentSignalRepository,
  desktopRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DesktopSweeperCandidate,
  type LingShuDb,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  isGeoDesktopActionCode,
  isViralDesktopActionCode,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type Logger,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';

const MAX_BATCHES_PER_TICK = 5;
const BATCH_SIZE = 100;
const OFFLINE_SWEEPER_LOCK_RESOURCE = 'desktop_offline_queue_sweeper';
const RUNNING_SWEEPER_LOCK_RESOURCE = 'desktop_running_timeout_sweeper';

export interface DesktopSweeperRedisClient {
  publish(channel: string, message: string): Promise<number>;
}

function groupByTenant(items: readonly DesktopSweeperCandidate[]): Map<TenantId, DesktopSweeperCandidate[]> {
  const map = new Map<TenantId, DesktopSweeperCandidate[]>();
  for (const item of items) {
    const tid = item.tenantId as TenantId;
    const list = map.get(tid) ?? [];
    list.push(item);
    map.set(tid, list);
  }
  return map;
}

async function runWithOptionalLock<T>(
  lock: DistributedLockPort | undefined,
  resource: string,
  ttlMs: number,
  fallback: T,
  fn: () => Promise<T>,
): Promise<T> {
  if (!lock) return fn();
  const handle = await lock.acquire({
    target: { scope: 'system', resource },
    ttlMs,
  });
  if (!handle) return fallback;
  try {
    return await fn();
  } finally {
    await handle.release().catch(() => {});
  }
}

export interface DesktopSweeperGeoSettledHook {
  (payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId?: string;
    readonly probeResultId?: string;
    readonly terminalClass: 'EXPIRED' | 'FAILED_AFTER_DISPATCH' | 'RECONCILE_REQUIRED';
  }): Promise<void>;
}

/** Feature 931：桌面端超时回调（R2-P1-3：931 NEED_HUMAN/RUNNING/DISPATCHING 超时一律保守转 NEEDS_RECONCILE） */
export interface DesktopSweeperViralSettledHook {
  (payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId: string;
    readonly publishItemId?: string;
    readonly terminalClass: 'EXPIRED' | 'RECONCILE_REQUIRED';
  }): Promise<void>;
}

export interface DesktopSweeperCommentScanSettledHook {
  (payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId: string;
    readonly succeeded: false;
    readonly failureReasonZh: string;
  }): Promise<void>;
}

export interface DesktopSweeperPoiReviewsSettledHook {
  (payload: {
    readonly tenantId: TenantId;
    readonly executionId: string;
    readonly snapshotId: string;
    readonly status: 'CANCELLED' | 'FAILED';
    readonly platform: 'dianping' | 'douyin';
    readonly errorMessage: string;
  }): Promise<void>;
}

/**
 * 守护任务 1（每 5 分钟）：扫描离线待领超过 24h 的任务 -> EXPIRED + signalTurn(FAILED) + 管家播报 + 4 域终态入队
 * （绝不触 ManualReconcile；支持分布式锁、稳定 (ts, id) 游标与按租户异常隔离）
 */
export async function runDesktopOfflineQueueSweeper(deps: {
  readonly db: LingShuDb;
  readonly redis: DesktopSweeperRedisClient;
  readonly lock?: DistributedLockPort;
  readonly logger?: Logger;
  readonly enqueueGeoDesktopSettled?: DesktopSweeperGeoSettledHook;
  readonly enqueueViralDesktopSettled?: DesktopSweeperViralSettledHook;
  readonly enqueueCommentScanSettled?: DesktopSweeperCommentScanSettledHook;
  readonly enqueueMapPoiReviewsSettled?: DesktopSweeperPoiReviewsSettledHook;
  readonly pushBriefNotification?: (
    tenantId: TenantId,
    payload: { readonly code: string; readonly taskTitle: string },
  ) => Promise<void>;
  readonly now?: Date;
}): Promise<{ readonly expiredCount: number }> {
  return runWithOptionalLock(deps.lock, OFFLINE_SWEEPER_LOCK_RESOURCE, 60_000, { expiredCount: 0 }, async () => {
    const now = deps.now ?? new Date();
    let expiredCount = 0;
    let cursor: { readonly ts: Date; readonly id: string } | undefined;
    const failedTenants = new Set<TenantId>();

    for (let round = 0; round < MAX_BATCHES_PER_TICK; round++) {
      const expiredBatch = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopRepository.listExpiredOfflineExecutionsPlatform(tx, now, BATCH_SIZE, cursor),
      );
      if (expiredBatch.length === 0) break;
      const lastItem = expiredBatch[expiredBatch.length - 1]!;
      cursor = { ts: lastItem.cursorTs, id: lastItem.id };

      const byTenant = groupByTenant(expiredBatch);
      for (const [tenantId, items] of byTenant) {
        if (failedTenants.has(tenantId)) continue;
        const wakes: AgentTurnId[] = [];
        const expiredForBrief: DesktopSweeperCandidate[] = [];
        const geoSettledList: Array<{
          readonly tenantId: TenantId;
          readonly desktopExecutionId?: string;
          readonly probeResultId?: string;
          readonly terminalClass: 'EXPIRED';
        }> = [];
        const viralSettledList: Array<{
          readonly tenantId: TenantId;
          readonly desktopExecutionId: string;
          readonly publishItemId?: string;
          readonly terminalClass: 'EXPIRED';
        }> = [];
        const commentScanSettledList: Array<{
          readonly tenantId: TenantId;
          readonly desktopExecutionId: string;
          readonly succeeded: false;
          readonly failureReasonZh: string;
        }> = [];
        const poiReviewsSettledList: Array<{
          readonly tenantId: TenantId;
          readonly executionId: string;
          readonly snapshotId: string;
          readonly status: 'CANCELLED';
          readonly platform: 'dianping' | 'douyin';
          readonly errorMessage: string;
        }> = [];

        try {
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            for (const item of items) {
              const updated = await desktopRepository.markOfflineExpiredIfStillQueued(tx, tenantId, item.id, now);
              if (!updated) continue;
              expiredForBrief.push(item);
              expiredCount += 1;
              if (isGeoDesktopActionCode(updated.actionCode)) {
                geoSettledList.push({
                  tenantId,
                  desktopExecutionId: updated.ledgerEntryId ?? updated.id,
                  probeResultId:
                    typeof updated.argsJson?.['probeResultId'] === 'string'
                      ? (updated.argsJson['probeResultId'] as string)
                      : undefined,
                  terminalClass: 'EXPIRED',
                });
              }
              if (isViralDesktopActionCode(updated.actionCode)) {
                viralSettledList.push({
                  tenantId,
                  desktopExecutionId: updated.ledgerEntryId ?? updated.id,
                  publishItemId:
                    typeof updated.argsJson?.['publishItemId'] === 'string'
                      ? (updated.argsJson['publishItemId'] as string)
                      : undefined,
                  terminalClass: 'EXPIRED',
                });
              }

              if (updated.actionCode === 'comments.scan') {
                commentScanSettledList.push({
                  tenantId,
                  desktopExecutionId: updated.id,
                  succeeded: false,
                  failureReasonZh: '桌面端超过 24 小时未上线，离线待领评论巡检已自动作废',
                });
              }
              if (updated.actionCode === 'poi.reviews.scan' && typeof updated.argsJson?.['snapshotId'] === 'string') {
                poiReviewsSettledList.push({
                  tenantId,
                  executionId: updated.id,
                  snapshotId: updated.argsJson['snapshotId'] as string,
                  status: 'CANCELLED',
                  platform: updated.argsJson['platform'] === 'douyin' ? 'douyin' : 'dianping',
                  errorMessage: '桌面端超过 24 小时未上线，离线待领 POI 评价采集已自动作废',
                });
              }

              if (updated.ledgerEntryId && updated.actionCode !== 'comments.scan' && updated.actionCode !== 'poi.reviews.scan') {
                const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
                  signalKey: SignalKeys.exec(updated.ledgerEntryId as AgentLedgerEntryId),
                  idempotencyKey: `desktop_expired:${updated.id}`,
                  targetStatus: 'FAILED',
                  resultJson: {
                    ok: false,
                    errorCode: 'DESKTOP_OFFLINE_EXPIRED_24H',
                    output: '桌面端超过 24 小时未上线，离线待领任务已自动作废，未向目标平台发送任何操作',
                  },
                  now,
                });
                if (sig.shouldPublishWake && sig.turnId) wakes.push(sig.turnId);
              }
            }
          });
        } catch (err) {
          failedTenants.add(tenantId);
          deps.logger?.error({ err, tenantId, itemCount: items.length }, '桌面端离线队列过期清扫单租户事务失败，已隔离跳过');
          continue;
        }

        if (geoSettledList.length > 0 && deps.enqueueGeoDesktopSettled) {
          await Promise.allSettled(geoSettledList.map((p) => deps.enqueueGeoDesktopSettled!(p)));
        }
        if (viralSettledList.length > 0 && deps.enqueueViralDesktopSettled) {
          await Promise.allSettled(viralSettledList.map((p) => deps.enqueueViralDesktopSettled!(p)));
        }
        if (commentScanSettledList.length > 0 && deps.enqueueCommentScanSettled) {
          await Promise.allSettled(commentScanSettledList.map((p) => deps.enqueueCommentScanSettled!(p)));
        }
        if (poiReviewsSettledList.length > 0 && deps.enqueueMapPoiReviewsSettled) {
          await Promise.allSettled(poiReviewsSettledList.map((p) => deps.enqueueMapPoiReviewsSettled!(p)));
        }
        if (wakes.length > 0) {
          const pubRes = await Promise.allSettled(
            wakes.map((turnId) => deps.redis.publish(RedisKeys.agentTurnWakeChannel(), turnId)),
          );
          const failed = pubRes.filter((r) => r.status === 'rejected').length;
          if (failed > 0) {
            deps.logger?.warn({ tenantId, failed }, '离线过期清扫发布 Turn 唤醒部分失败');
          }
        }
        if (deps.pushBriefNotification && expiredForBrief.length > 0) {
          const notifyRes = await Promise.allSettled(
            expiredForBrief.map((item) =>
              deps.pushBriefNotification!(tenantId, {
                code: 'DESKTOP_OFFLINE_EXPIRED',
                taskTitle: item.taskTitle,
              }),
            ),
          );
          const failed = notifyRes.filter((r) => r.status === 'rejected').length;
          if (failed > 0) {
            deps.logger?.warn({ tenantId, failed }, '离线过期清扫推送管家播报部分失败');
          }
        }
      }

      if (expiredBatch.length < BATCH_SIZE) break;
    }

    return { expiredCount };
  });
}

/**
 * 守护任务 2（每 1 分钟）：
 * - NEED_HUMAN 超 10m -> FAILED + signalTurn(FAILED)（释放唯一部分索引）；
 * - RUNNING 超 15m 或滞留 DISPATCHING 超 30s -> RECONCILE_REQUIRED + 同事务调用 downgradeHandsEntryToReconcileInTx。
 */
export async function runDesktopRunningTimeoutSweeper(deps: {
  readonly db: LingShuDb;
  readonly redis: DesktopSweeperRedisClient;
  readonly lock?: DistributedLockPort;
  readonly logger?: Logger;
  readonly enqueueGeoDesktopSettled?: DesktopSweeperGeoSettledHook;
  readonly enqueueViralDesktopSettled?: DesktopSweeperViralSettledHook;
  readonly enqueueCommentScanSettled?: DesktopSweeperCommentScanSettledHook;
  readonly enqueueMapPoiReviewsSettled?: DesktopSweeperPoiReviewsSettledHook;
  readonly now?: Date;
}): Promise<{ readonly failedCount: number; readonly reconciledCount: number }> {
  return runWithOptionalLock(
    deps.lock,
    RUNNING_SWEEPER_LOCK_RESOURCE,
    50_000,
    { failedCount: 0, reconciledCount: 0 },
    async () => {
      const now = deps.now ?? new Date();
      let failedCount = 0;
      let reconciledCount = 0;
      let cursor: { readonly ts: Date; readonly id: string } | undefined;
      const failedTenants = new Set<TenantId>();

      for (let round = 0; round < MAX_BATCHES_PER_TICK; round++) {
        const timedOutBatch = await withPlatformAdminTransaction(deps.db, (tx) =>
          desktopRepository.listTimedOutActiveExecutionsPlatform(tx, now, BATCH_SIZE, cursor),
        );
        if (timedOutBatch.length === 0) break;
        const lastItem = timedOutBatch[timedOutBatch.length - 1]!;
        cursor = { ts: lastItem.cursorTs, id: lastItem.id };

        const byTenant = groupByTenant(timedOutBatch);
        for (const [tenantId, items] of byTenant) {
          if (failedTenants.has(tenantId)) continue;
          const wakes: AgentTurnId[] = [];
          const committedSessions: Array<{ sessionId: SessionId; lastSeq: number }> = [];
          const geoSettledList: Array<{
            readonly tenantId: TenantId;
            readonly desktopExecutionId?: string;
            readonly probeResultId?: string;
            readonly terminalClass: 'FAILED_AFTER_DISPATCH' | 'RECONCILE_REQUIRED';
          }> = [];
          const viralSettledList: Array<{
            readonly tenantId: TenantId;
            readonly desktopExecutionId: string;
            readonly publishItemId?: string;
            readonly terminalClass: 'RECONCILE_REQUIRED';
          }> = [];
          const commentScanSettledList: Array<{
            readonly tenantId: TenantId;
            readonly desktopExecutionId: string;
            readonly succeeded: false;
            readonly failureReasonZh: string;
          }> = [];
          const poiReviewsSettledList: Array<{
            readonly tenantId: TenantId;
            readonly executionId: string;
            readonly snapshotId: string;
            readonly status: 'FAILED';
            readonly platform: 'dianping' | 'douyin';
            readonly errorMessage: string;
          }> = [];

          try {
            await withTenantTransaction(deps.db, tenantId, async (tx) => {
              for (const item of items) {
                if (item.status === 'NEED_HUMAN') {
                  const failed = await desktopRepository.markHumanTakeoverTimeout(tx, tenantId, item.id, now);
                  if (!failed) continue;
                  failedCount += 1;
                  if (isGeoDesktopActionCode(failed.actionCode)) {
                    geoSettledList.push({
                      tenantId,
                      desktopExecutionId: failed.ledgerEntryId ?? failed.id,
                      probeResultId:
                        typeof failed.argsJson?.['probeResultId'] === 'string'
                          ? (failed.argsJson['probeResultId'] as string)
                          : undefined,
                      terminalClass: 'FAILED_AFTER_DISPATCH',
                    });
                  }
                  if (isViralDesktopActionCode(failed.actionCode)) {
                    viralSettledList.push({
                      tenantId,
                      desktopExecutionId: failed.ledgerEntryId ?? failed.id,
                      publishItemId:
                        typeof failed.argsJson?.['publishItemId'] === 'string'
                          ? (failed.argsJson['publishItemId'] as string)
                          : undefined,
                      terminalClass: 'RECONCILE_REQUIRED',
                    });
                  }
                  if (failed.actionCode === 'comments.scan') {
                    commentScanSettledList.push({
                      tenantId,
                      desktopExecutionId: failed.id,
                      succeeded: false,
                      failureReasonZh: '本机人工验证超时，评论巡检已安全终止',
                    });
                  }
                  if (failed.actionCode === 'poi.reviews.scan' && typeof failed.argsJson?.['snapshotId'] === 'string') {
                    poiReviewsSettledList.push({
                      tenantId,
                      executionId: failed.id,
                      snapshotId: failed.argsJson['snapshotId'] as string,
                      status: 'FAILED',
                      platform: failed.argsJson['platform'] === 'douyin' ? 'douyin' : 'dianping',
                      errorMessage: '本机人工验证超时，POI 评价采集已安全终止',
                    });
                  }
                  if (failed.ledgerEntryId && failed.actionCode !== 'comments.scan' && failed.actionCode !== 'poi.reviews.scan') {
                    const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
                      signalKey: SignalKeys.exec(failed.ledgerEntryId as AgentLedgerEntryId),
                      idempotencyKey: `desktop_human_timeout:${failed.id}`,
                      targetStatus: 'FAILED',
                      resultJson: {
                        ok: false,
                        errorCode: 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT',
                        output: '本机人工验证超时，任务已安全终止',
                      },
                      now,
                    });
                    if (sig.shouldPublishWake && sig.turnId) wakes.push(sig.turnId);
                  }
                } else {
                  const reconciled = await desktopRepository.markActiveReconcileRequired(tx, tenantId, item.id, now);
                  if (!reconciled) continue;
                  reconciledCount += 1;
                  if (isGeoDesktopActionCode(reconciled.actionCode)) {
                    geoSettledList.push({
                      tenantId,
                      desktopExecutionId: reconciled.ledgerEntryId ?? reconciled.id,
                      probeResultId:
                        typeof reconciled.argsJson?.['probeResultId'] === 'string'
                          ? (reconciled.argsJson['probeResultId'] as string)
                          : undefined,
                      terminalClass: 'RECONCILE_REQUIRED',
                    });
                  }
                  if (isViralDesktopActionCode(reconciled.actionCode)) {
                    viralSettledList.push({
                      tenantId,
                      desktopExecutionId: reconciled.ledgerEntryId ?? reconciled.id,
                      publishItemId:
                        typeof reconciled.argsJson?.['publishItemId'] === 'string'
                          ? (reconciled.argsJson['publishItemId'] as string)
                          : undefined,
                      terminalClass: 'RECONCILE_REQUIRED',
                    });
                  }
                  if (reconciled.actionCode === 'comments.scan') {
                    commentScanSettledList.push({
                      tenantId,
                      desktopExecutionId: reconciled.id,
                      succeeded: false,
                      failureReasonZh: '桌面端执行失联超时，评论巡检已中止',
                    });
                  }
                  if (reconciled.actionCode === 'poi.reviews.scan' && typeof reconciled.argsJson?.['snapshotId'] === 'string') {
                    poiReviewsSettledList.push({
                      tenantId,
                      executionId: reconciled.id,
                      snapshotId: reconciled.argsJson['snapshotId'] as string,
                      status: 'FAILED',
                      platform: reconciled.argsJson['platform'] === 'douyin' ? 'douyin' : 'dianping',
                      errorMessage: '桌面端执行失联超时，POI 评价采集已中止',
                    });
                  }
                  if (reconciled.turnId && reconciled.ledgerEntryId) {
                    const downgraded = await downgradeHandsEntryToReconcileInTx(
                      tx,
                      tenantId,
                      reconciled.turnId as AgentTurnId,
                      reconciled.ledgerEntryId as AgentLedgerEntryId,
                      now,
                      {
                        reason: 'DESKTOP_EXECUTION_TIMEOUT_15M',
                        summary: '已下发至桌面端执行后失联超时，请核对目标平台是否已发布后再选择处理方式',
                      },
                    );
                    if (downgraded) committedSessions.push(downgraded);
                  }
                }
              }
            });
          } catch (err) {
            failedTenants.add(tenantId);
            deps.logger?.error({ err, tenantId, itemCount: items.length }, '桌面端在线超时清扫单租户事务失败，已隔离跳过');
            continue;
          }

          if (geoSettledList.length > 0 && deps.enqueueGeoDesktopSettled) {
            await Promise.allSettled(geoSettledList.map((p) => deps.enqueueGeoDesktopSettled!(p)));
          }
          if (viralSettledList.length > 0 && deps.enqueueViralDesktopSettled) {
            await Promise.allSettled(viralSettledList.map((p) => deps.enqueueViralDesktopSettled!(p)));
          }
          if (commentScanSettledList.length > 0 && deps.enqueueCommentScanSettled) {
            await Promise.allSettled(commentScanSettledList.map((p) => deps.enqueueCommentScanSettled!(p)));
          }
          if (poiReviewsSettledList.length > 0 && deps.enqueueMapPoiReviewsSettled) {
            await Promise.allSettled(poiReviewsSettledList.map((p) => deps.enqueueMapPoiReviewsSettled!(p)));
          }
          if (committedSessions.length > 0) {
            const pubRes = await Promise.allSettled(
              committedSessions.map((s) =>
                deps.redis.publish(RedisKeys.agentSessionCommittedChannel(tenantId, s.sessionId), String(s.lastSeq)),
              ),
            );
            const failed = pubRes.filter((r) => r.status === 'rejected').length;
            if (failed > 0) {
              deps.logger?.warn({ tenantId, failed }, '在线超时清扫发布会话提交事件部分失败');
            }
          }
          if (wakes.length > 0) {
            const pubRes = await Promise.allSettled(
              wakes.map((turnId) => deps.redis.publish(RedisKeys.agentTurnWakeChannel(), turnId)),
            );
            const failed = pubRes.filter((r) => r.status === 'rejected').length;
            if (failed > 0) {
              deps.logger?.warn({ tenantId, failed }, '在线超时清扫发布 Turn 唤醒部分失败');
            }
          }
        }

        if (timedOutBatch.length < BATCH_SIZE) break;
      }

      return { failedCount, reconciledCount };
    },
  );
}
