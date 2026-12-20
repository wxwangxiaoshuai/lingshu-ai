import type { LeadSlaSweepService } from '@lingshu/core-domains/lead';
import type { DistributedLockPort, JobHandler } from '@lingshu/redis';
import type { Logger, TenantId } from '@lingshu/shared';

export interface LeadSlaSweepHandlerDeps {
  readonly leadSlaSweepService: LeadSlaSweepService;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}

/**
 * 0 积分线索防漏单与预约到期定时巡检处理器（Feature 944 / P1-2）：
 * 经系统级分布式非阻塞锁防止多实例 job-worker 并发重扫。
 */
export function createLeadSlaSweepHandler(deps: LeadSlaSweepHandlerDeps): JobHandler {
  return async (ctx) => {
    const lockHandle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'lead:sla_sweep_lock' },
      ttlMs: 60_000,
      maxDurationMs: 900_000,
      waitTimeoutMs: 0,
      autoRenew: true,
      traceId: ctx.envelope.traceId,
    });
    if (!lockHandle) {
      return { skipped: true, reason: 'lock_busy' };
    }
    try {
      const payload = (ctx.envelope.payload ?? {}) as { tenantId?: string };
      const res = await deps.leadSlaSweepService.runSweepPlatform({
        guard: lockHandle,
        ...(payload.tenantId ? { tenantId: payload.tenantId as TenantId } : {}),
      });
      deps.logger.info(
        {
          traceId: ctx.envelope.traceId,
          scannedTenants: res.scannedTenants,
          slaAlertsSent: res.slaAlertsSent,
          followUpAlertsSent: res.followUpAlertsSent,
        },
        '线索防漏单 0 积分巡检完成',
      );
      return { skipped: false, ...res };
    } finally {
      await lockHandle.release().catch(() => {});
    }
  };
}
