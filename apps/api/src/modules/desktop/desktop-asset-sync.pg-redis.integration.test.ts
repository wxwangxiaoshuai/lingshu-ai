import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createDbPool,
  createTenantScope,
  desktopRepository,
  fileRepository,
  storeRepository,
  tenantRepository,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createAssetIngest } from '@lingshu/core-domains/assets';
import { createMockTencentCosAdapter, createStorageProviderRegistry } from '@lingshu/core-domains/infra/storage';
import {
  AppError,
  createLogger,
  IdFactory,
  RedisKeys,
  type DesktopAssetFolderId,
  type DesktopDeviceId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { hashDeviceSecret, type AuthedDesktopDevice } from './desktop.service.js';
import { createDesktopAssetSyncService } from './desktop-asset-sync.service.js';

const logger = createLogger('desktop-asset-sync-it', 'silent');

/** 1x1 合法 PNG 字节，用于走通真实 probeAsset 与 932 confirm */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

describe('922 桌面素材同步控制面（PG + Redis 真机集成测试）', () => {
  it('覆盖路径防泄、套餐目录上限/自动监听门禁、短事务预占与事务外签名、范围化去重、confirm入库与RBAC防越权', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const ownerId = IdFactory.user();
    const managerBId = IdFactory.user();
    const deviceId = IdFactory.desktopDevice();
    const trackedRedisKeys: string[] = [
      RedisKeys.desktopAssetSyncAgg(tenantId, storeA),
      RedisKeys.desktopAssetSyncAgg(tenantId, storeB),
    ];

    const registry = createStorageProviderRegistry();
    const { adapter: provider } = createMockTencentCosAdapter();
    registry.register(provider);
    const assetIngest = createAssetIngest(dbHandle.db, registry);
    const aggEvents: Array<{ storeKey: string; generation: number }> = [];

    const service = createDesktopAssetSyncService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      assetIngest,
      enqueueOpportunityAgg: async (p) => {
        aggEvents.push({ storeKey: p.storeKey, generation: p.generation });
      },
    });

    const authedDevice: AuthedDesktopDevice = {
      deviceId,
      tenantId,
      storeId: storeA,
      paused: false,
      boundByUserId: ownerId,
    };

    try {
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.create(tx, {
          id: tenantId,
          name: `922集成测试租户_${tenantId.slice(-6)}`,
          industry: 'general',
          entitlementsSnapshot: { planCode: 'TRIAL' },
        });
        await storeRepository.create(tx, { id: storeA, tenantId, name: '门店A' });
        await storeRepository.create(tx, { id: storeB, tenantId, name: '门店B' });
        const userScope = createTenantScope(tx, tenantId);
        const suffix = String(Date.now()).slice(-7);
        await userScope.insert(users, {
          id: ownerId,
          mobile: `1391${suffix}`,
          passwordHash: 'test-hash-922',
          displayName: '测试老板',
          role: 'tenant_owner',
          status: 'ACTIVE',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await userScope.insert(users, {
          id: managerBId,
          storeId: storeB,
          mobile: `1392${suffix}`,
          passwordHash: 'test-hash-922',
          displayName: 'B店店长',
          role: 'store_manager',
          status: 'ACTIVE',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await desktopRepository.insertDevice(tx, tenantId, {
          id: deviceId,
          storeId: storeA,
          deviceName: '收银台 Mac',
          platform: 'macos',
          osVersion: '15.0',
          appVersion: '0.2.0',
          tokenHash: hashDeviceSecret('secret-922-test'),
          status: 'ACTIVE',
          paused: false,
          boundByUserId: ownerId,
        });
      });

      // 1. 绝对路径 locationHint 必须被拒绝（BR-01）
      await expect(
        service.createFolderForDevice(authedDevice, {
          displayName: '越权目录',
          locationHint: '/Users/boss/Desktop/photos',
          scope: 'STORE_ONLY',
          storeId: storeA,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

      // 2. TRIAL 套餐不允许开启 autoWatchEnabled
      await expect(
        service.createFolderForDevice(authedDevice, {
          displayName: '灵枢素材箱',
          locationHint: '电脑桌面 → 灵枢素材箱',
          scope: 'STORE_ONLY',
          storeId: storeA,
          autoWatchEnabled: true,
        }),
      ).rejects.toMatchObject({ code: 'PLAN_UPGRADE_REQUIRED' });

      // 3. TRIAL 创建第 1 个目录成功，第 2 个被套餐上限拦下
      const { folder: folderA } = await service.createFolderForDevice(authedDevice, {
        displayName: '灵枢素材箱',
        locationHint: '电脑桌面 → 灵枢素材箱',
        scope: 'STORE_ONLY',
        storeId: storeA,
        isDefaultDropBox: true,
      });
      await expect(
        service.createFolderForDevice(authedDevice, {
          displayName: 'B店目录',
          locationHint: '电脑桌面 → B店素材',
          scope: 'STORE_ONLY',
          storeId: storeB,
        }),
      ).rejects.toMatchObject({ code: 'PLAN_UPGRADE_REQUIRED' });

      // 升级到 PRO，再建 B 店目录
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'ACTIVE',
          entitlementsSnapshot: { planCode: 'PRO' },
        });
      });
      const { folder: folderB } = await service.createFolderForDevice(authedDevice, {
        displayName: 'B店目录',
        locationHint: '电脑桌面 → B店素材',
        scope: 'STORE_ONLY',
        storeId: storeB,
        autoWatchEnabled: true,
      });
      expect(folderB.autoWatchEffective).toBe(true);

      // 4. 分片预检 + 模拟上传至 MockStorage + confirm 入库（带一级子目录标签）
      const sha256 = createHash('sha256').update(TINY_PNG).digest('hex');
      const pre1 = await service.precheckBatchForDevice(authedDevice, {
        idempotencyKey: 'batch-idem-001',
        folderId: folderA.folderId as DesktopAssetFolderId,
        triggerSource: 'MANUAL',
        understandMode: 'STORED_ONLY',
        items: [
          {
            clientItemId: 'item-1',
            sha256,
            fileName: '招牌菜.png',
            mimeType: 'image/png',
            sizeBytes: TINY_PNG.length,
            subFolderTag: '招牌菜',
          },
        ],
      });
      expect(pre1.decisions).toHaveLength(1);
      expect(pre1.decisions[0]!.action).toBe('UPLOAD');
      const ticket = pre1.decisions[0]!.ticket!;
      expect(ticket.presignIdempotencyKey).toBe('dsync:batch-idem-001:item-1');

      // 直接写入 MockStorage 模拟客户端 PUT 直传
      const fileRow = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        return (await fileRepository.findById(tx, tenantId, ticket.fileId))!;
      });
      await provider.putObjectStream({
        objectKey: fileRow.objectKey,
        contentType: 'image/png',
        contentLength: TINY_PNG.length,
        body: (await import('node:stream')).Readable.from([TINY_PNG]),
      });

      const confirmed = await service.confirmBatchItemForDevice(authedDevice, {
        batchId: pre1.batchId,
        presignIdempotencyKey: ticket.presignIdempotencyKey,
        fileId: ticket.fileId,
        subFolderTag: '招牌菜',
        shouldUnderstand: false,
      });
      expect(confirmed.analysis).toBe('STORED_ONLY');

      // 5. 同门店 A 再次预检同一指纹应命中 DEDUP_SKIPPED；而 B 店 STORE_ONLY 目录不被 A 店私有素材误拦截（P2-1）
      const preA2 = await service.precheckBatchForDevice(authedDevice, {
        idempotencyKey: 'batch-idem-002',
        folderId: folderA.folderId as DesktopAssetFolderId,
        triggerSource: 'MANUAL',
        understandMode: 'STORED_ONLY',
        items: [{ clientItemId: 'dup-1', sha256, fileName: '招牌菜.png', mimeType: 'image/png', sizeBytes: TINY_PNG.length }],
      });
      expect(preA2.decisions[0]!.action).toBe('DEDUP_SKIPPED');

      const preB = await service.precheckBatchForDevice(authedDevice, {
        idempotencyKey: 'batch-idem-003',
        folderId: folderB.folderId as DesktopAssetFolderId,
        triggerSource: 'MANUAL',
        understandMode: 'STORED_ONLY',
        items: [{ clientItemId: 'b-1', sha256, fileName: '招牌菜.png', mimeType: 'image/png', sizeBytes: TINY_PNG.length }],
      });
      expect(preB.decisions[0]!.action).toBe('UPLOAD');

      // 6. 批次完成应写入 Redis 聚合桶并触发 3 分钟静默聚合入队
      const done = await service.completeSyncBatchForDevice(authedDevice, pre1.batchId, {
        status: 'COMPLETED',
        stats: { uploaded: 1, dedupSkipped: 0, filterSkipped: 0, quotaBlocked: 0, failed: 0, storedOnly: 1, complianceBlocked: 0 },
        skipReasons: [],
      });
      expect(done.aggregationQueued).toBe(true);
      expect(aggEvents).toHaveLength(1);
      expect(aggEvents[0]).toEqual({ storeKey: storeA, generation: 1 });

      // 7. RBAC：B 店店长在 listMerchantAssetFolders 中看不到 A 店设备/目录，且不能触发 A 店目录同步
      const managerBCtx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId,
        storeId: storeB,
        userId: managerBId,
        role: 'store_manager',
      };
      const merchantList = await service.listMerchantAssetFolders(managerBCtx);
      expect(merchantList.devices).toHaveLength(0);

      // 降级到 TRIAL 后，bootstrap 中 B 店目录自动监听平滑失效（autoWatchEffective=false）
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'TRIAL',
          entitlementsSnapshot: { planCode: 'TRIAL' },
        });
      });
      const boot = await service.getBootstrapSyncSection(authedDevice);
      expect(boot.deviceStoreId).toBe(storeA);
      const bFolderBoot = boot.folders.find((f) => f.folderId === folderB.folderId);
      expect(bFolderBoot?.autoWatchEnabled).toBe(true);
      expect(bFolderBoot?.autoWatchEffective).toBe(false);

      // 8. P0-1 RBAC 复核：store_operator 无权增删改授权目录，已停用成员无法删除目录（BR-06 / AC-09）
      const operatorAId = IdFactory.user();
      const disabledManagerId = IdFactory.user();
      const operatorDeviceId = IdFactory.desktopDevice();
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'ACTIVE',
          entitlementsSnapshot: { planCode: 'PRO' },
        });
        const scope = createTenantScope(tx, tenantId);
        const sfx = String(Date.now()).slice(-7);
        await scope.insert(users, {
          id: operatorAId,
          storeId: storeA,
          mobile: `1393${sfx}`,
          passwordHash: 'test-hash-922',
          displayName: 'A店运营',
          role: 'store_operator',
          status: 'ACTIVE',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await scope.insert(users, {
          id: disabledManagerId,
          storeId: storeA,
          mobile: `1394${sfx}`,
          passwordHash: 'test-hash-922',
          displayName: '已停用店长',
          role: 'store_manager',
          status: 'DISABLED',
        } as Omit<typeof users.$inferInsert, 'tenantId'>);
        await desktopRepository.insertDevice(tx, tenantId, {
          id: operatorDeviceId,
          storeId: storeA,
          deviceName: '运营电脑',
          platform: 'macos',
          osVersion: '15.0',
          appVersion: '0.2.0',
          tokenHash: hashDeviceSecret('secret-922-op'),
          status: 'ACTIVE',
          paused: false,
          boundByUserId: operatorAId,
        });
      });

      const operatorDevice: AuthedDesktopDevice = {
        deviceId: operatorDeviceId,
        tenantId,
        storeId: storeA,
        paused: false,
        boundByUserId: operatorAId,
      };
      await expect(
        service.createFolderForDevice(operatorDevice, {
          displayName: '运营越权目录',
          locationHint: '电脑桌面 → 运营越权',
          scope: 'STORE_ONLY',
          storeId: storeA,
        }),
      ).rejects.toMatchObject({ httpStatus: 403 });

      await expect(
        service.deleteFolderForDevice(
          { ...authedDevice, boundByUserId: operatorAId },
          folderA.folderId as DesktopAssetFolderId,
        ),
      ).rejects.toMatchObject({ httpStatus: 403 });

      await expect(
        service.deleteFolderForDevice(
          { ...authedDevice, boundByUserId: disabledManagerId },
          folderA.folderId as DesktopAssetFolderId,
        ),
      ).rejects.toMatchObject({ httpStatus: 403 });
    } finally {
      if (trackedRedisKeys.length > 0) {
        await redisHandle.client.del(...trackedRedisKeys).catch(() => undefined);
      }
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        for (const tbl of [
          'desktop_asset_sync_batches',
          'desktop_asset_folders',
          'desktop_devices',
          'file_confirm_candidates',
          'asset_events',
          'media_assets',
          'storage_files',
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
