import { agentRunRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import {
  AGENT_HARNESS_CEILINGS,
  type AgentRunId,
  type Logger,
} from '@lingshu/shared';

export interface AgentZombieRunSweepDeps {
  readonly db: LingShuDb;
  readonly logger: Logger;
  /** 默认取最大单轮超时上限(600s) + 120s 宽限期，杜绝误杀仍在合法运行的长对话 */
  readonly staleThresholdMs?: number;
}

export interface AgentZombieRunSweepResult {
  readonly scanned: number;
  readonly swept: number;
}

/**
 * CHG-03：孤立 RUNNING Agent Run 观测记录收口任务（每 5 分钟运行）：
 * - 不再检查旧 Redis 写锁，改为通过 findOrphanRunningRunsPlatform 仅匹配：
 *   「对应 agent_turns 已非 RUNNING，或已有更新的接管 Run 存在」的孤立观测记录；
 * - 仅将孤立观测 Run 收口为 ABORTED（AGENT_WORKER_CRASHED），绝不干扰可被兼容 Worker 接管的过期 Turn。
 */
export function createAgentZombieRunSweepJob(deps: AgentZombieRunSweepDeps) {
  const defaultThresholdMs = AGENT_HARNESS_CEILINGS.maxRunDurationMs.max + 120_000;

  return {
    async runOnce(opts?: {
      readonly batchSize?: number;
      readonly staleThresholdMs?: number;
    }): Promise<AgentZombieRunSweepResult> {
      const batchSize = opts?.batchSize ?? 100;
      const thresholdMs = opts?.staleThresholdMs ?? deps.staleThresholdMs ?? defaultThresholdMs;
      const staleBefore = new Date(Date.now() - thresholdMs);

      const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentRunRepository.findOrphanRunningRunsPlatform(tx, staleBefore, batchSize),
      );

      let swept = 0;
      for (const run of candidates) {
        const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentRunRepository.markOrphanRunAbortedPlatform(tx, run.id as AgentRunId),
        );
        if (updated) {
          swept += 1;
        }
      }

      if (swept > 0) {
        deps.logger.warn(
          { scanned: candidates.length, swept, thresholdMs },
          '已完成孤立 RUNNING Agent Run 观测记录收口',
        );
      }

      return {
        scanned: candidates.length,
        swept,
      };
    },
  };
}
