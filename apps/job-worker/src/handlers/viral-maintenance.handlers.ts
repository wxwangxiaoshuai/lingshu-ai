import {
  VIRAL_DESKTOP_TIMEOUTS_MS,
  type HoldId,
  type Logger,
  type TenantId,
  type ViralPublishItemId,
  type ViralRenderJobId,
} from '@lingshu/shared';
import { viralRepository, withPlatformAdminTransaction, withTenantTransaction, type LingShuDb } from '@lingshu/db';

const MAX_SWEEP_BATCHES = 5;

/**
 * Feature 931 周期守护与异步补偿处理器集合（两段式游标扫描：PlatformTx 分页取列表 -> TenantTx 逐租户隔离执行，防大批次饿死）
 */
export function createViralMaintenanceHandlers(deps: {
  readonly db: LingShuDb;
  readonly logger: Logger;
  readonly settlePendingRenderJob?: (input: {
    readonly tenantId: TenantId;
    readonly renderJobId: ViralRenderJobId;
    readonly holdId: HoldId;
    readonly payload: Record<string, unknown>;
  }) => Promise<void>;
  readonly onPublishTimedOut?: (tenantId: TenantId, publishItemId: ViralPublishItemId) => Promise<void>;
  readonly onMetricsCollectDue?: (tenantId: TenantId, publishItemId: ViralPublishItemId, windowType: string) => Promise<void>;
  readonly onScheduledPublishDue?: (tenantId: TenantId, publishItemId: ViralPublishItemId) => Promise<void>;
  readonly onAttributionRetryDue?: (tenantId: TenantId, publishItemId: ViralPublishItemId) => Promise<void>;
}) {
  return {
    /** 1. 追爆成片产物落库后待聚合结算幂等补结（P0-1，稳定游标分页防单条失败饿死后续） */
    async runSettlementRecovery(): Promise<{ readonly settledCount: number }> {
      let settledCount = 0;
      let cursor: { readonly afterTs: Date; readonly afterId: string } | undefined;
      for (let page = 0; page < MAX_SWEEP_BATCHES; page += 1) {
        const pending = await withPlatformAdminTransaction(deps.db, (tx) =>
          viralRepository.listPendingSettlementRenderJobsPlatform(tx, 50, cursor),
        );
        if (pending.length === 0) break;
        for (const job of pending) {
          if (!job.holdId || !job.settlementPayloadJson || !deps.settlePendingRenderJob) continue;
          try {
            await deps.settlePendingRenderJob({
              tenantId: job.tenantId as TenantId,
              renderJobId: job.id as ViralRenderJobId,
              holdId: job.holdId as HoldId,
              payload: job.settlementPayloadJson,
            });
            await withTenantTransaction(deps.db, job.tenantId as TenantId, (tx) =>
              viralRepository.updateRenderJob(tx, job.tenantId as TenantId, job.id as ViralRenderJobId, {
                settlementStatus: 'SETTLED',
              }),
            );
            settledCount += 1;
          } catch (err) {
            deps.logger.error({ err, tenantId: job.tenantId, renderJobId: job.id }, '追爆成片补结失败，等待下轮重试');
          }
        }
        const last = pending[pending.length - 1]!;
        if (!last.finishedAt || pending.length < 50) break;
        cursor = { afterTs: last.finishedAt, afterId: last.id };
      }
      return { settledCount };
    },

    /** 2. 追爆桌面发布 30s / 15m / 30m 超时保守转 NEEDS_RECONCILE（SQL 层过滤阈值 + 游标分页防饿死，P1-6） */
    async runPublishTimeoutSweep(now = new Date()): Promise<{ readonly reconciledCount: number }> {
      let reconciledCount = 0;
      let cursor: { readonly afterTs: Date; readonly afterId: string } | undefined;
      for (let page = 0; page < MAX_SWEEP_BATCHES; page += 1) {
        const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
          viralRepository.listTimedOutPublishCandidatesPlatform(tx, 100, { now, cursor }),
        );
        if (candidates.length === 0) break;
        for (const item of candidates) {
          if (!item.stageStartedAt) continue;
          const elapsedMs = now.getTime() - item.stageStartedAt.getTime();
          const limitMs =
            item.status === 'DISPATCHING'
              ? VIRAL_DESKTOP_TIMEOUTS_MS.DISPATCH_ACK
              : item.status === 'NEED_HUMAN'
                ? VIRAL_DESKTOP_TIMEOUTS_MS.NEED_HUMAN
                : VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD;
          if (elapsedMs < limitMs) continue;
          try {
            if (deps.onPublishTimedOut) {
              await deps.onPublishTimedOut(item.tenantId as TenantId, item.id as ViralPublishItemId);
            } else {
              await withTenantTransaction(deps.db, item.tenantId as TenantId, (tx) =>
                viralRepository.updatePublishItem(tx, item.tenantId as TenantId, item.id as ViralPublishItemId, {
                  status: 'NEEDS_RECONCILE',
                  failureConfirmedUnsubmitted: false,
                }),
              );
            }
            reconciledCount += 1;
          } catch (err) {
            deps.logger.error({ err, tenantId: item.tenantId, publishItemId: item.id }, '追爆发布超时收敛失败');
          }
        }
        const last = candidates[candidates.length - 1]!;
        if (!last.stageStartedAt || candidates.length < 100) break;
        cursor = { afterTs: last.stageStartedAt, afterId: last.id };
      }
      return { reconciledCount };
    },

    /** 3. 追爆已发作品 24h / 72h / 7d 衰减窗口回采调度（游标分页防饿死） */
    async runMetricsSweep(now = new Date()): Promise<{ readonly dispatchedCount: number }> {
      let dispatchedCount = 0;
      let cursor: { readonly afterTs: Date; readonly afterId: string } | undefined;
      for (let page = 0; page < MAX_SWEEP_BATCHES; page += 1) {
        const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
          viralRepository.listDueMetricsCollectCandidatesPlatform(tx, now, 100, cursor),
        );
        if (candidates.length === 0) break;
        for (const item of candidates) {
          if (!item.nextCollectWindow || !deps.onMetricsCollectDue) continue;
          try {
            await deps.onMetricsCollectDue(
              item.tenantId as TenantId,
              item.id as ViralPublishItemId,
              item.nextCollectWindow,
            );
            dispatchedCount += 1;
          } catch (err) {
            deps.logger.error({ err, tenantId: item.tenantId, publishItemId: item.id }, '追爆互动回采调度失败');
          }
        }
        const last = candidates[candidates.length - 1]!;
        if (!last.nextCollectDueAt || candidates.length < 100) break;
        cursor = { afterTs: last.nextCollectDueAt, afterId: last.id };
      }
      return { dispatchedCount };
    },

    /** 4. 到点排期作品自动转入 DISPATCHING 并触发派发（游标分页防饿死） */
    async runScheduledPublishSweep(now = new Date()): Promise<{ readonly dispatchedCount: number }> {
      let dispatchedCount = 0;
      let cursor: { readonly afterTs: Date; readonly afterId: string } | undefined;
      for (let page = 0; page < MAX_SWEEP_BATCHES; page += 1) {
        const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
          viralRepository.listDueScheduledPublishCandidatesPlatform(tx, now, 100, cursor),
        );
        if (candidates.length === 0) break;
        for (const item of candidates) {
          try {
            if (deps.onScheduledPublishDue) {
              await deps.onScheduledPublishDue(item.tenantId as TenantId, item.id as ViralPublishItemId);
            } else {
              await withTenantTransaction(deps.db, item.tenantId as TenantId, (tx) =>
                viralRepository.updatePublishItem(tx, item.tenantId as TenantId, item.id as ViralPublishItemId, {
                  status: 'DISPATCHING',
                  stageStartedAt: now,
                }),
              );
            }
            dispatchedCount += 1;
          } catch (err) {
            deps.logger.error({ err, tenantId: item.tenantId, publishItemId: item.id }, '追爆排期到点派发失败');
          }
        }
        const last = candidates[candidates.length - 1]!;
        if (!last.scheduledAt || candidates.length < 100) break;
        cursor = { afterTs: last.scheduledAt, afterId: last.id };
      }
      return { dispatchedCount };
    },

    /** 5. 944 软归因规则待补录作品重试扫描（游标分页防饿死） */
    async runAttributionRetrySweep(): Promise<{ readonly retriedCount: number }> {
      let retriedCount = 0;
      let cursor: { readonly afterTs: Date; readonly afterId: string } | undefined;
      for (let page = 0; page < MAX_SWEEP_BATCHES; page += 1) {
        const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
          viralRepository.listAttributionRetryCandidatesPlatform(tx, 100, cursor),
        );
        if (candidates.length === 0) break;
        for (const item of candidates) {
          if (!deps.onAttributionRetryDue) continue;
          try {
            await deps.onAttributionRetryDue(item.tenantId as TenantId, item.id as ViralPublishItemId);
            retriedCount += 1;
          } catch (err) {
            deps.logger.error({ err, tenantId: item.tenantId, publishItemId: item.id }, '追爆 944 归因补录失败');
          }
        }
        const last = candidates[candidates.length - 1]!;
        if (!last.updatedAt || candidates.length < 100) break;
        cursor = { afterTs: last.updatedAt, afterId: last.id };
      }
      return { retriedCount };
    },
  };
}
