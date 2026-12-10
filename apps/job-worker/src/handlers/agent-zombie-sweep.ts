import type { RedisHandle } from '@lingshu/redis';
import { agentRunRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import {
  AGENT_HARNESS_CEILINGS,
  RedisKeys,
  type AgentRunId,
  type Logger,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';

export interface AgentZombieRunSweepDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly logger: Logger;
  /** 默认取最大单轮超时上限(600s) + 120s 宽限期，杜绝误杀仍在合法运行的长对话 */
  readonly staleThresholdMs?: number;
}

export interface AgentZombieRunSweepResult {
  readonly scanned: number;
  readonly swept: number;
  readonly skippedActiveLock: number;
}

/**
 * H-05：僵尸 RUNNING Agent Run 定时清扫任务（每 5 分钟运行）：
 * 1. 使用跨租户平台守护事务（PlatformTx）查询超时仍处于 RUNNING 的候选记录；
 * 2. 逐条核验 Redis 活跃写锁（ls:{tenantId}:agent:sess_active:{sessionId}），仅当无锁或已易主时
 *    将其收敛为 FAILED（turnEndReason='INTERNAL_ERROR', errorCode='AGENT_WORKER_CRASHED'）。
 */
export function createAgentZombieRunSweepJob(deps: AgentZombieRunSweepDeps) {
  const defaultThresholdMs = AGENT_HARNESS_CEILINGS.maxRunDurationMs.max + 120_000;

  return {
    async runOnce(opts?: { readonly batchSize?: number; readonly staleThresholdMs?: number }): Promise<AgentZombieRunSweepResult> {
      const batchSize = opts?.batchSize ?? 100;
      const thresholdMs = opts?.staleThresholdMs ?? deps.staleThresholdMs ?? defaultThresholdMs;
      const staleBefore = new Date(Date.now() - thresholdMs);

      const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentRunRepository.findStaleRunningRunsPlatform(tx, staleBefore, batchSize),
      );

      let swept = 0;
      let skippedActiveLock = 0;

      for (const run of candidates) {
        const lockKey = RedisKeys.agentSessionActive(run.tenantId as TenantId, run.sessionId as SessionId);
        const activeOwner = await deps.redis.get(lockKey);
        if (activeOwner === run.id) {
          skippedActiveLock += 1;
          continue;
        }

        const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentRunRepository.markZombieRunFailedPlatform(tx, run.id as AgentRunId),
        );
        if (updated) {
          swept += 1;
        }
      }

      if (swept > 0) {
        deps.logger.warn(
          { scanned: candidates.length, swept, skippedActiveLock, thresholdMs },
          '已完成僵尸 RUNNING Agent Run 清扫收敛',
        );
      }

      return {
        scanned: candidates.length,
        swept,
        skippedActiveLock,
      };
    },
  };
}
