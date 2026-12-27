import { describe, expect, it } from 'vitest';
import {
  createDbPool,
  createTenantScope,
  desktopAssetSyncRepo,
  insertAsset,
  proactiveBroadcastRepository,
  storeRepository,
  tenantRepository,
  users,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys, type AssetId } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createDesktopAssetOpportunityHandler } from './desktop-asset-opportunity.handler.js';

const logger = createLogger('desktop-asset-opportunity-it', 'silent');

describe('922 3分钟静默聚合、机会诊断与 946 播报（PG + Redis 真机集成测试）', () => {
  it('覆盖旧 generation 静默退出、夜间静默晨间合并、PRO 收件人(老板+本店店长)播报与日限 2 条频控', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const ownerId = IdFactory.user();
    const managerAId = IdFactory.user();
    const deviceId = IdFactory.desktopDevice();
    const assetPassId = IdFactory.asset();
    const assetBlockedId = IdFactory.asset();
    const daytime = new Date('2026-12-27T02:30:00.000Z'); // 东八区 10:30
    const nighttime = new Date('2026-12-27T14:30:00.000Z'); // 东八区 22:30

    const aggKey = RedisKeys.desktopAssetSyncAgg(tenantId, storeA);
    const dailyKey = RedisKeys.desktopAssetSyncBriefDaily(tenantId, storeA, '20261227');
    const dailyKeyNext = RedisKeys.desktopAssetSyncBriefDaily(tenantId, storeA, '20261228');

    try {
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.create(tx, {
          id: tenantId,
          name: `922播报测试_${tenantId.slice(-6)}`,
          industry: 'general',
          status: 'ACTIVE',
          entitlementsSnapshot: { planCode: 'PRO' },
        });
        await storeRepository.create(tx, { id: storeA, tenantId, name: '旗舰店' });
        const scope = createTenantScope(tx, tenantId);
        const suffix = String(Date.now()).slice(-7);
        await scope.insert(users, {
          id: ownerId,
          mobile: `1371${suffix}`,
          passwordHash: 'hash',
          displayName: '老板',
          role: 'tenant_owner',
          status: 'ACTIVE',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await scope.insert(users, {
          id: managerAId,
          storeId: storeA,
          mobile: `1372${suffix}`,
          passwordHash: 'hash',
          displayName: '旗舰店长',
          role: 'store_manager',
          status: 'ACTIVE',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await insertAsset(tx, tenantId, {
          id: assetPassId,
          fileId: IdFactory.file(),
          source: 'DESKTOP_SYNC',
          originKey: 'desktop_sync:test1',
          uploadedBy: ownerId,
          scope: 'STORE_ONLY',
          storeId: storeA,
          status: 'ACTIVE',
          sizeBytes: 1024,
          fingerprint: 'fp_pass_01',
          mediaType: 'VIDEO',
          mimeType: 'video/mp4',
          hasAudio: true,
          title: '门头实拍.mp4',
          description: '',
          tags: ['门头'],
          semanticTags: ['门店环境'],
          shotRole: 'HOOK',
          analysis: 'READY',
          mediaComplete: true,
          visualLight: 'PASS',
          textLight: 'PASS',
          light: 'PASS',
          usageCount: 0,
          leads: 0,
          impressions: 0,
          revision: 1,
        });
        await insertAsset(tx, tenantId, {
          id: assetBlockedId,
          fileId: IdFactory.file(),
          source: 'DESKTOP_SYNC',
          originKey: 'desktop_sync:test2',
          uploadedBy: ownerId,
          scope: 'STORE_ONLY',
          storeId: storeA,
          status: 'ACTIVE',
          sizeBytes: 1024,
          fingerprint: 'fp_blocked_01',
          mediaType: 'IMAGE',
          mimeType: 'image/png',
          hasAudio: false,
          title: '违规宣传.png',
          description: '',
          tags: [],
          semanticTags: [],
          shotRole: 'GENERAL',
          analysis: 'READY',
          mediaComplete: true,
          visualLight: 'BLOCKED',
          textLight: 'BLOCKED',
          light: 'BLOCKED',
          usageCount: 0,
          leads: 0,
          impressions: 0,
          revision: 1,
        });
      });

      const batch1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        desktopAssetSyncRepo.ensureSyncBatch(tx, tenantId, {
          idempotencyKey: 'opp-b1',
          deviceId,
          folderId: null,
          storeId: storeA,
          triggerSource: 'AUTO_WATCH',
          understandMode: 'LATEST_20',
        }),
      );

      // 1. 旧 generation 静默退出
      await redisHandle.client.set(
        aggKey,
        JSON.stringify({ generation: 2, batchIds: [batch1.id], assetIds: [assetPassId, assetBlockedId] }),
        'EX',
        300,
      );
      const dayHandler = createDesktopAssetOpportunityHandler({
        db: dbHandle.db,
        redis: redisHandle.client,
        logger,
        now: () => daytime,
        pollIntervalMs: 0,
        maxWaitMs: 0,
      });
      const superseded = await dayHandler({ tenantId, storeKey: storeA, storeId: storeA, generation: 1 });
      expect(superseded.outcome).toBe('SUPERSEDED_BY_NEWER_BATCH');

      // 2. 夜间静默窗口应延长 aggKey TTL 超过次晨 08:30 延迟，并以目标次晨日期合并键顺延（P0-2）
      const enqueuedMorning: Array<{ deliveryId: string; delayMs: number }> = [];
      const nightHandler = createDesktopAssetOpportunityHandler({
        db: dbHandle.db,
        redis: redisHandle.client,
        logger,
        now: () => nighttime,
        pollIntervalMs: 0,
        maxWaitMs: 0,
        queue: {
          enqueue: async (_q, _n, envl, opts) => {
            enqueuedMorning.push({ deliveryId: envl.deliveryId, delayMs: opts?.delayMs ?? 0 });
            return { jobId: envl.deliveryId, queueName: 'async_workload', deduplicated: false };
          },
          upsertScheduler: async () => undefined,
        },
      });
      const deferred = await nightHandler({ tenantId, storeKey: storeA, storeId: storeA, generation: 2 });
      expect(deferred.outcome).toBe('DEFERRED_TO_MORNING');
      expect(enqueuedMorning[0]?.deliveryId).toBe(`desktop_sync_morning:${tenantId}:${storeA}:20261228`);
      const extendedTtl = await redisHandle.client.ttl(aggKey);
      expect(extendedTtl).toBeGreaterThan(Math.floor(enqueuedMorning[0]!.delayMs / 1000));

      // 次晨 08:30 isMorningFlush 消费：aggKey 未过期，成功投递给老板 + 本店店长
      const morningTime = new Date('2026-12-28T00:30:00.000Z'); // 东八区 08:30
      const morningHandler = createDesktopAssetOpportunityHandler({
        db: dbHandle.db,
        redis: redisHandle.client,
        logger,
        now: () => morningTime,
        pollIntervalMs: 0,
        maxWaitMs: 0,
      });
      const morningEmitted = await morningHandler({
        tenantId,
        storeKey: storeA,
        storeId: storeA,
        generation: 2,
        isMorningFlush: true,
      });
      expect(morningEmitted.outcome).toBe('EMITTED');
      const unreadOwner = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        proactiveBroadcastRepository.countUnread(tx, tenantId, ownerId),
      );
      const unreadManager = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        proactiveBroadcastRepository.countUnread(tx, tenantId, managerAId),
      );
      expect(unreadOwner).toBe(1);
      expect(unreadManager).toBe(1);

      // 3. 日间消费同样正常投递
      await redisHandle.client.set(
        aggKey,
        JSON.stringify({ generation: 2, batchIds: [batch1.id], assetIds: [assetPassId, assetBlockedId] }),
        'EX',
        300,
      );
      const emitted = await dayHandler({ tenantId, storeKey: storeA, storeId: storeA, generation: 2 });
      expect(emitted.outcome).toBe('EMITTED');

      // 4. 日限 2 条频控：第 3 次被 SKIPPED_RATE_LIMIT
      await redisHandle.client.set(dailyKey, '2', 'EX', 300);
      await redisHandle.client.set(
        aggKey,
        JSON.stringify({ generation: 3, batchIds: [batch1.id], assetIds: [assetPassId as AssetId] }),
        'EX',
        300,
      );
      const limited = await dayHandler({ tenantId, storeKey: storeA, storeId: storeA, generation: 3 });
      expect(limited.outcome).toBe('SKIPPED_RATE_LIMIT');
    } finally {
      await redisHandle.client.del(aggKey, dailyKey, dailyKeyNext).catch(() => undefined);
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        for (const tbl of [
          'proactive_broadcast_items',
          'desktop_asset_sync_batches',
          'media_assets',
          'users',
          'stores',
        ]) {
          await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
        }
        await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
        await client.query('COMMIT');
      } catch {
        await client.query('ROLLBACK').catch(() => undefined);
      } finally {
        client.release();
      }
      await redisHandle.close().catch(() => undefined);
      await dbHandle.close().catch(() => undefined);
    }
  });
});
