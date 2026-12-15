import { describe, expect, it, vi } from 'vitest';
import { AppError, createLogger } from '@lingshu/shared';
import { createModelDriftSweepJob } from './model-drift-sweep.handler.js';

describe('model-drift-sweep.handler', () => {
  const logger = createLogger('test:drift-sweep-job');

  it('正常调用 modelRuntime.adminOps.sweepModelDrifts 并返回汇总', async () => {
    const summary = {
      scannedProviders: 2,
      skippedProviders: 1,
      failedProviders: 0,
      missingCount: 1,
      capabilityDriftCount: 0,
      newlyDetectedCount: 1,
      checkedAt: new Date().toISOString(),
    };
    const sweepModelDrifts = vi.fn(async () => summary);
    const job = createModelDriftSweepJob({
      modelRuntime: { adminOps: { sweepModelDrifts } as never },
      logger,
    });

    const res = await job.runOnce();
    expect(res).toEqual(summary);
    expect(sweepModelDrifts).toHaveBeenCalledTimes(1);
  });

  it('遇人工触发持锁冲突（RESOURCE_CONFLICT）时正常跳过不抛错', async () => {
    const sweepModelDrifts = vi.fn(async () => {
      throw AppError.conflict('巡检正在进行中，请稍候', 'RESOURCE_CONFLICT');
    });
    const job = createModelDriftSweepJob({
      modelRuntime: { adminOps: { sweepModelDrifts } as never },
      logger,
    });

    const res = await job.runOnce();
    expect(res).toEqual({ skipped: true, reason: '巡检正在进行中，请稍候' });
  });
});
