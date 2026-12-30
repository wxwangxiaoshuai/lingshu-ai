import type { RedisHandle } from '@lingshu/redis';
import {
  RedisKeys,
  type JobControlPort,
  type Logger,
  type OpsAlertClient,
} from '@lingshu/shared';
import {
  recoveryAuditRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';

type RedisClient = RedisHandle['client'];

export interface OpsHealthWatchdogDeps {
  readonly db: LingShuDb;
  readonly pingDb: () => Promise<boolean>;
  readonly redis: RedisClient;
  readonly pingRedis: () => Promise<boolean>;
  readonly jobControl: Pick<JobControlPort, 'listQueueOverviews'>;
  readonly opsAlertClient: OpsAlertClient;
  readonly logger: Logger;
  readonly apiHealthUrl?: string;
  readonly agentWorkerHealthUrl?: string;
  readonly dlqDeltaThreshold?: number;
  readonly overdueHoldMinutes?: number;
  readonly fetchFn?: typeof fetch;
}

export interface OpsHealthWatchdogReport {
  readonly pgOk: boolean;
  readonly redisOk: boolean;
  readonly apiReady: boolean | null;
  readonly agentWorkerReady: boolean | null;
  readonly dlqDeltas: Record<string, number>;
  readonly overdueHeldCount: number;
  readonly alertsTriggered: number;
}

const DLQ_SNAPSHOT_TTL_SECONDS = 86_400;

async function probeReadyz(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: AbortSignal.timeout(3000),
    });
    return { ok: res.ok, detail: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 902 运维健康巡检守护任务（每 5 分钟执行一次，严格无状态）：
 * 1. 探活 PG / Redis；
 * 2. 探活 API / Agent-Worker `/readyz`（若配置内部健康检查 URL）；
 * 3. 基于 Redis Hash `ls:platform:ops:dlq:snapshot` 对比各 BullMQ 队列 failed+dlq 增量，超阈值发 WARN 告警；
 * 4. 经 PlatformTx 统计超期 10 分钟仍滞留 HELD 状态的积分冻结单，>0 发 CRITICAL 告警。
 */
export function createOpsHealthWatchdogHandler(deps: OpsHealthWatchdogDeps) {
  const fetchImpl = deps.fetchFn ?? fetch;
  const dlqDeltaThreshold = deps.dlqDeltaThreshold ?? 5;
  const overdueHoldMinutes = deps.overdueHoldMinutes ?? 10;

  return {
    async runOnce(now = new Date()): Promise<OpsHealthWatchdogReport> {
      let alertsTriggered = 0;

      const [pgOk, redisOk] = await Promise.all([
        deps.pingDb().catch(() => false),
        deps.pingRedis().catch(() => false),
      ]);

      if (!pgOk) {
        const res = await deps.opsAlertClient.notify({
          severity: 'CRITICAL',
          fingerprint: 'watchdog:pg_down',
          title: 'PostgreSQL 健康探活失败',
          module: 'apps/job-worker',
          summary: '5 分钟健康巡检检测到 PostgreSQL 无法响应 SELECT 1',
          suggestion: '立即检查本机 postgres 容器状态与连接池占用',
        });
        if (res.delivered) alertsTriggered += 1;
      }

      if (!redisOk) {
        const res = await deps.opsAlertClient.notify({
          severity: 'CRITICAL',
          fingerprint: 'watchdog:redis_down',
          title: 'Redis 健康探活失败',
          module: 'apps/job-worker',
          summary: '5 分钟健康巡检检测到 Redis 无法响应 PING',
          suggestion: '立即检查本机 redis 容器状态与内存使用率',
        });
        if (res.delivered) alertsTriggered += 1;
      }

      let apiReady: boolean | null = null;
      if (deps.apiHealthUrl) {
        const probe = await probeReadyz(deps.apiHealthUrl, fetchImpl);
        apiReady = probe.ok;
        if (!probe.ok) {
          const res = await deps.opsAlertClient.notify({
            severity: 'CRITICAL',
            fingerprint: 'watchdog:api_readyz_failed',
            title: 'API 服务 /readyz 探活异常',
            module: 'apps/job-worker',
            summary: `目标 ${deps.apiHealthUrl} 探活失败：${probe.detail}`,
            suggestion: '查看 docker compose logs api 与最近 5xx 日志',
          });
          if (res.delivered) alertsTriggered += 1;
        }
      }

      let agentWorkerReady: boolean | null = null;
      if (deps.agentWorkerHealthUrl) {
        const probe = await probeReadyz(deps.agentWorkerHealthUrl, fetchImpl);
        agentWorkerReady = probe.ok;
        if (!probe.ok) {
          const res = await deps.opsAlertClient.notify({
            severity: 'CRITICAL',
            fingerprint: 'watchdog:agent_worker_readyz_failed',
            title: 'Agent-Worker /readyz 探活异常',
            module: 'apps/job-worker',
            summary: `目标 ${deps.agentWorkerHealthUrl} 探活失败：${probe.detail}`,
            suggestion: '查看 docker compose logs agent-worker 并确认 AGENT_WORKER_HOST=0.0.0.0',
          });
          if (res.delivered) alertsTriggered += 1;
        }
      }

      // 基于 Redis Hash 快照计算 BullMQ DLQ/Failed 增量（进程内零状态）
      const dlqDeltas: Record<string, number> = {};
      if (redisOk) {
        try {
          const overviews = await deps.jobControl.listQueueOverviews();
          const snapshotKey = RedisKeys.opsDlqSnapshot();
          const prevMap = await deps.redis.hgetall(snapshotKey);
          const nextFields: Record<string, string> = {};
          const spikedQueues: string[] = [];

          for (const ov of overviews) {
            const currentFailed = ov.counts.failed + ov.counts.dlq;
            const prevFailed = prevMap[ov.queueName] !== undefined ? Number(prevMap[ov.queueName]) : currentFailed;
            const delta = Math.max(0, currentFailed - (Number.isFinite(prevFailed) ? prevFailed : currentFailed));
            dlqDeltas[ov.queueName] = delta;
            nextFields[ov.queueName] = String(currentFailed);
            if (delta >= dlqDeltaThreshold) {
              spikedQueues.push(`${ov.queueName}(+${delta}, 总${currentFailed})`);
            }
          }

          if (Object.keys(nextFields).length > 0) {
            await deps.redis.hset(snapshotKey, nextFields);
            await deps.redis.expire(snapshotKey, DLQ_SNAPSHOT_TTL_SECONDS);
          }

          if (spikedQueues.length > 0) {
            const res = await deps.opsAlertClient.notify({
              severity: 'WARN',
              fingerprint: `watchdog:dlq_spike:${spikedQueues.map((s) => s.split('(')[0]).sort().join(',')}`,
              title: 'BullMQ 任务失败/死信队列增量积压',
              module: 'apps/job-worker',
              summary: `过去巡检周期新增失败/死信任务达到阈值（>=${dlqDeltaThreshold}）：${spikedQueues.join('、')}`,
              suggestion: '登录管理端任务中心查看失败堆栈，排查后按需执行 DLQ 安全重放',
            });
            if (res.delivered) alertsTriggered += 1;
          }
        } catch (err) {
          deps.logger.warn({ err }, 'ops_watchdog_dlq_check_failed');
        }
      }

      // 经 PlatformTx 统计超期仍滞留 HELD 状态的积分预冻结数
      let overdueHeldCount = 0;
      if (pgOk) {
        try {
          const cutoff = new Date(now.getTime() - overdueHoldMinutes * 60_000);
          overdueHeldCount = await withPlatformAdminTransaction(deps.db, (tx) =>
            recoveryAuditRepository.countOverdueCreditHoldsPlatform(tx, cutoff),
          );
          if (overdueHeldCount > 0) {
            const res = await deps.opsAlertClient.notify({
              severity: 'CRITICAL',
              fingerprint: 'watchdog:overdue_credit_holds',
              title: '存在超期未回收的积分预冻结（HELD）',
              module: 'apps/job-worker',
              summary: `检测到 ${overdueHeldCount} 笔已超期 ${overdueHoldMinutes} 分钟仍处于 HELD 状态的积分冻结单`,
              details: { overdueHeldCount, overdueHoldMinutes },
              suggestion: '检查 credit.hold-expiry 守护任务是否正常运行，避免商家积分被长期锁定',
            });
            if (res.delivered) alertsTriggered += 1;
          }
        } catch (err) {
          deps.logger.warn({ err }, 'ops_watchdog_overdue_hold_check_failed');
        }
      }

      return {
        pgOk,
        redisOk,
        apiReady,
        agentWorkerReady,
        dlqDeltas,
        overdueHeldCount,
        alertsTriggered,
      };
    },
  };
}
