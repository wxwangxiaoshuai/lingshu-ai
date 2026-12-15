import { AppError, type Logger } from '@lingshu/shared';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';

/**
 * 955 每日 04:00 上游模型漂移巡检守护任务处理器（P0-1 薄封装）：
 * - 直接复用 modelRuntime.adminOps.sweepModelDrifts()，严禁引用 apps/api；
 * - 若遇人工触发持锁冲突（RESOURCE_CONFLICT），记 info 日志正常跳过不标任务失败。
 */
export function createModelDriftSweepJob(deps: {
  readonly modelRuntime: Pick<ModelRuntimeClient, 'adminOps'>;
  readonly logger: Logger;
}) {
  return {
    async runOnce(input?: { readonly providerId?: string }) {
      try {
        const result = await deps.modelRuntime.adminOps.sweepModelDrifts(
          input?.providerId ? { providerId: input.providerId } : undefined,
        );
        deps.logger.info(result, 'scheduled_model_drift_sweep_done');
        return result;
      } catch (err) {
        if (err instanceof AppError && err.code === 'RESOURCE_CONFLICT') {
          deps.logger.info({ reason: err.message }, 'scheduled_model_drift_sweep_skipped_locked');
          return { skipped: true, reason: err.message };
        }
        throw err;
      }
    },
  };
}
