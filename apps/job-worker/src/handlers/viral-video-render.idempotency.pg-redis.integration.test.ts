import { promises as fs } from 'node:fs';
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

  it('PLATFORM_ABSORBED（holdId: null）时 TTS 走 PLATFORM_WAIVED，跳过结算且终态为 SETTLED', async () => {
    const env = requireTestEnv({ database: true });
    dbPool = dbPool ?? createDbPool({ connectionString: env.databaseUrl!, logger });
    const db = dbPool.db;
    const renderJobId = IdFactory.viralRenderJob();
    const draftId = IdFactory.viralDraft();
    const userId = IdFactory.user();
    await withTenantTransaction(db, tenantId, async (tx) => {
      await viralRepository.upsertDraft(tx, tenantId, {
        id: draftId,
        storeId,
        taskId: IdFactory.viralTask(),
        platform: 'douyin',
        contentFormat: 'LIGHT_VIDEO',
        contentSnapshotHash: `hash_${draftId}`,
        attributionSourceObjectId: `src_${draftId}`,
        title: '平台承担渲染测试草稿',
        bodyText: '正文',
        hashtagsJson: [],
        storyboardJson: [{ segmentId: 'seg_1', spokenText: '欢迎光临体验本店特色服务', durationSec: 15, caption: '欢迎光临' }],
        videoPackJson: { voiceId: 'voice_female_warm', bgmId: 'bgm_none' },
      });
      await viralRepository.createRenderJobIdempotent(tx, tenantId, {
        id: renderJobId,
        storeId,
        draftId,
        draftVersion: 1,
        lightVideoPath: 'PHOTO_KEN_BURNS',
        status: 'QUEUED',
        holdId: null,
        settlementStatus: 'SETTLED',
        idempotencyKey: `idem_abs_${renderJobId}`,
      });
    });

    const releaseHold = vi.fn();
    const settleAggregatedCommit = vi.fn();
    const synthesize = vi.fn().mockResolvedValue({
      fileId: 'file_tts_mock',
      durationMs: 15_000,
      voiceFallbackApplied: true,
      meta: { invocationId: 'inv_tts_abs', modelKey: 'tts.mock' },
      billingSummary: { points: 0, costCnyMicros: 1200 },
    });
    const deps: ViralVideoRenderDeps = {
      db,
      logger,
      cos: {
        downloadToFile: vi.fn(async (_src, destPath) => {
          await fs.writeFile(destPath, 'mock-mp3');
          return destPath;
        }),
        uploadVideoStream: vi.fn().mockResolvedValue('file_vid_abs'),
        deleteBestEffort: vi.fn().mockResolvedValue(undefined),
      },
      speech: { synthesize },
      metering: { releaseHold, settleAggregatedCommit },
      runFfmpeg: async (args) => {
        await fs.writeFile(args[args.length - 1]!, 'mock-mp4');
      },
      probeLocalFile: async () => ({ width: 1080, height: 1920, durationMs: 15_000 }),
    };

    await executeViralVideoRenderJob(deps, {
      tenantId,
      renderJobId,
      draftId,
      draftVersion: 1,
      holdId: null,
      ctx: { tenantId, storeId, userId, role: 'tenant_owner' } as unknown as TenantContext,
    });

    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(synthesize.mock.calls[0]?.[1]?.billingContext).toEqual({
      mode: 'PLATFORM_WAIVED',
      reason: 'VIRAL_VIDEO_RENDER_PLATFORM_ABSORBED',
    });
    expect(settleAggregatedCommit).not.toHaveBeenCalled();
    expect(releaseHold).not.toHaveBeenCalled();

    const row = await withTenantTransaction(db, tenantId, (tx) =>
      viralRepository.findRenderJobById(tx, tenantId, renderJobId),
    );
    expect(row?.status).toBe('SUCCEEDED');
    expect(row?.settlementStatus).toBe('SETTLED');
    expect(row?.settlementPayloadJson).toBeNull();
  });

  it('草稿版本过期早退时闭合 renderJob 终态为 CANCELLED 且 RELEASED/SETTLED', async () => {
    const env = requireTestEnv({ database: true });
    dbPool = dbPool ?? createDbPool({ connectionString: env.databaseUrl!, logger });
    const db = dbPool.db;
    const renderJobId = IdFactory.viralRenderJob();
    const draftId = IdFactory.viralDraft();
    await withTenantTransaction(db, tenantId, async (tx) => {
      await viralRepository.upsertDraft(tx, tenantId, {
        id: draftId,
        storeId,
        taskId: IdFactory.viralTask(),
        platform: 'douyin',
        contentFormat: 'LIGHT_VIDEO',
        contentSnapshotHash: `hash_stale_${draftId}`,
        attributionSourceObjectId: `src_stale_${draftId}`,
        title: '过期版本测试草稿',
        bodyText: '正文',
        hashtagsJson: [],
        storyboardJson: [],
        videoPackJson: {},
      });
      await viralRepository.createRenderJobIdempotent(tx, tenantId, {
        id: renderJobId,
        storeId,
        draftId,
        draftVersion: 99,
        lightVideoPath: 'PHOTO_KEN_BURNS',
        status: 'QUEUED',
        holdId: 'hold_stale_1',
        settlementStatus: 'PENDING',
        idempotencyKey: `idem_stale_${renderJobId}`,
      });
    });

    const releaseHold = vi.fn().mockResolvedValue(undefined);
    const deps = {
      db,
      logger,
      cos: { downloadToFile: vi.fn(), uploadVideoStream: vi.fn(), deleteBestEffort: vi.fn() },
      speech: { synthesize: vi.fn() },
      metering: { releaseHold, settleAggregatedCommit: vi.fn() },
    } as unknown as ViralVideoRenderDeps;

    await executeViralVideoRenderJob(deps, {
      tenantId,
      renderJobId,
      draftId,
      draftVersion: 99,
      holdId: 'hold_stale_1' as HoldId,
      ctx: { tenantId, storeId, userId: IdFactory.user(), role: 'tenant_owner' } as unknown as TenantContext,
    });

    expect(releaseHold).toHaveBeenCalledTimes(1);
    const row = await withTenantTransaction(db, tenantId, (tx) =>
      viralRepository.findRenderJobById(tx, tenantId, renderJobId),
    );
    expect(row?.status).toBe('CANCELLED');
    expect(row?.settlementStatus).toBe('RELEASED');
    expect(row?.errorCode).toBe('DRAFT_SUPERSEDED_OR_CANCELLED');
  });
});
