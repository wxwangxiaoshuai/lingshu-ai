import {
  capabilityAuthRequestRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import {
  RedisKeys,
  type AgentRunId,
  type Logger,
  type TenantId,
} from '@lingshu/shared';

/**
 * 969 周期守护任务（每 5 分钟）：分批扫描并收敛超过 24 小时未完成的 PENDING 连接器授权请求（BR-08 / AC-07 / P1-4）。
 * - 批量收敛为 EXPIRED 并清空 tool_args；
 * - 向在线会话对应 Run 流发布 connector_auth 终态更新帧，避免僵尸挂起卡片。
 */
export function createCapabilityAuthExpireJob(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock?: DistributedLockPort;
  readonly logger: Logger;
}) {
  const lock = deps.lock ?? createRedisLock(deps.redis, deps.logger);

  return {
    async runOnce(opts?: { readonly batchSize?: number }): Promise<{
      readonly skipped: boolean;
      readonly expiredCount: number;
    }> {
      const acquired = await lock.acquire({
        target: { scope: 'system', resource: 'capability_auth_request_expiry' },
        ttlMs: 60_000,
        waitTimeoutMs: 0,
      });
      if (!acquired) {
        return { skipped: true, expiredCount: 0 };
      }

      try {
        const batchSize = Math.max(1, Math.min(100, opts?.batchSize ?? 100));
        const expiredRows = await withPlatformAdminTransaction(deps.db, (tx) =>
          capabilityAuthRequestRepository.expireOverdueBatchPlatform(tx, new Date(), batchSize),
        );
        for (const row of expiredRows) {
          const tenantId = row.tenantId as TenantId;
          const runId = row.runId as AgentRunId;
          const payload = JSON.stringify({
            event: 'a2ui.surface',
            data: {
              version: '1.0',
              updateDataModel: {
                surfaceId: `cauth_${row.id}`,
                path: '/status',
                value: 'EXPIRED',
              },
            },
          });
          await deps.redis
            .publish(RedisKeys.agentRunStreamNotify(tenantId, runId), payload)
            .catch(() => undefined);
        }
        if (expiredRows.length > 0) {
          deps.logger.info(
            { expiredCount: expiredRows.length },
            '定时清扫超时 PENDING 连接器授权挂起请求完成',
          );
        }
        return { skipped: false, expiredCount: expiredRows.length };
      } finally {
        await acquired.release().catch(() => undefined);
      }
    },
  };
}
