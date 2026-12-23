import { afterAll, describe, expect, it, vi } from 'vitest';
import { IdFactory, createLogger, type HoldId, type StoreId, type TenantContext, type TenantId } from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import {
  cleanupViralTestTenantFixtures,
  createDbPool,
  viralRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { executeViralVideoRenderJob, type ViralVideoRenderDeps } from './viral-video-render.handler.js';

/** 评审 P1-A 回归：终态（SUCCEEDED/FAILED）渲染任务被重复投递时，不得再渲染、释放 Hold 或回退状态 */
describe('Feature 931 渲染任务终态幂等守卫', () => {
  const tenantId = `tn_test931r_${Date.now().toString(36)}` as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const logger = createLogger('viral-render-idem-test', 'silent');
  let dbPool: ReturnType<typeof createDbPool> | null = null;

  afterAll(async () => {
    if (dbPool) {
      await cleanupViralTestTenantFixtures(dbPool.db, tenantId, { includeRelatedTenantData: true });
      await dbPool.close();
    }
  });

  it.each(['SUCCEEDED', 'FAILED'] as const)('%s 状态重复消费直接忽略', async (status) => {
    const env = requireTestEnv({ database: true });
    dbPool = dbPool ?? createDbPool({ connectionString: env.databaseUrl!, logger });
    const db = dbPool.db;
    const renderJobId = IdFactory.viralRenderJob();
    const draftId = IdFactory.viralDraft();
    await withTenantTransaction(db, tenantId, (tx) =>
      viralRepository.createRenderJobIdempotent(tx, tenantId, {
        id: renderJobId,
        storeId,
        draftId,
        draftVersion: 1,
        lightVideoPath: 'PHOTO_KEN_BURNS',
        status,
        holdId: 'hold_done',
        settlementStatus: status === 'SUCCEEDED' ? 'SETTLED' : 'RELEASED',
        idempotencyKey: `idem_${renderJobId}`,
      }),
    );
    const releaseHold = vi.fn();
    const settleAggregatedCommit = vi.fn();
    const synthesize = vi.fn();
    const deps = {
      db,
      logger,
      cos: { downloadToFile: vi.fn(), uploadVideoStream: vi.fn(), deleteBestEffort: vi.fn() },
      speech: { synthesize },
      metering: { releaseHold, settleAggregatedCommit },
    } as unknown as ViralVideoRenderDeps;

    await executeViralVideoRenderJob(deps, {
      tenantId,
      renderJobId,
      draftId,
      draftVersion: 1,
      holdId: 'hold_done' as HoldId,
      ctx: { tenantId, storeId, userId: IdFactory.user(), role: 'tenant_owner' } as unknown as TenantContext,
    });

    expect(releaseHold).not.toHaveBeenCalled();
    expect(settleAggregatedCommit).not.toHaveBeenCalled();
    expect(synthesize).not.toHaveBeenCalled();
    const row = await withTenantTransaction(db, tenantId, (tx) =>
      viralRepository.findRenderJobById(tx, tenantId, renderJobId),
    );
    expect(row?.status).toBe(status);
  });
});
