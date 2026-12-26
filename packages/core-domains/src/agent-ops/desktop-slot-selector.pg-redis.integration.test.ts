import { describe, expect, it } from 'vitest';
import {
  createDbPool,
  desktopRepository,
  storeRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys, type TenantContext } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createDesktopSlotSelector } from './desktop-slot-selector.js';

const logger = createLogger('desktop-slot-selector-test');

describe('createDesktopSlotSelector (PostgreSQL + Redis 真机集成测试)', () => {
  it('覆盖平台优先级、门店隔离、共享设备、冷却跳过、离线队列模式与冻结早退', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const storeFrozen = IdFactory.store();
    const devShared = IdFactory.desktopDevice();
    const devStoreA = IdFactory.desktopDevice();
    const devStoreB = IdFactory.desktopDevice();
    const slotDouyinA = IdFactory.desktopSlot();
    const slotXhsShared = IdFactory.desktopSlot();
    const slotDouyinBOffline = IdFactory.desktopSlot();

    const redisKeysToClean: string[] = [];

    const makeCtx = (overrides: Partial<TenantContext>): TenantContext => ({
      traceId: IdFactory.trace(),
      tenantId,
      userId: IdFactory.user(),
      role: 'store_manager',
      storeId: storeA,
      ...overrides,
    });

    try {
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await storeRepository.create(tx, { id: storeA, tenantId, name: '门店A', status: 'ACTIVE' });
        await storeRepository.create(tx, { id: storeB, tenantId, name: '门店B', status: 'ACTIVE' });
        await storeRepository.create(tx, { id: storeFrozen, tenantId, name: '冻结店', status: 'FROZEN' });

        for (const dev of [
          { id: devStoreA, storeId: storeA, name: '门店A主机' },
          { id: devShared, storeId: null, name: '总部共享主机' },
          { id: devStoreB, storeId: storeB, name: '门店B离线机' },
        ]) {
          await desktopRepository.insertDevice(tx, tenantId, {
            id: dev.id,
            storeId: dev.storeId,
            deviceName: dev.name,
            platform: 'macos',
            osVersion: '15.2',
            appVersion: '0.1.0',
            tokenHash: `hash_${dev.id}`,
            status: 'ACTIVE',
            paused: false,
            boundByUserId: 'usr_owner',
            lastSeenAt: new Date(),
          });
        }

        await desktopRepository.insertSlot(tx, tenantId, {
          id: slotDouyinA,
          deviceId: devStoreA,
          storeId: storeA,
          platform: 'douyin',
          accountLabel: '门店A抖音主号',
          purpose: 'CONTENT_PUBLISH',
          health: 'READY',
        });
        await desktopRepository.insertSlot(tx, tenantId, {
          id: slotXhsShared,
          deviceId: devShared,
          storeId: null,
          platform: 'xiaohongshu',
          accountLabel: '总部小红书共享号',
          purpose: 'GENERAL',
          health: 'READY',
        });
        await desktopRepository.insertSlot(tx, tenantId, {
          id: slotDouyinBOffline,
          deviceId: devStoreB,
          storeId: storeB,
          platform: 'douyin',
          accountLabel: '门店B抖音号',
          purpose: 'CONTENT_PUBLISH',
          health: 'READY',
        });
      });

      const onlineA = RedisKeys.desktopOnline(tenantId, devStoreA);
      const onlineShared = RedisKeys.desktopOnline(tenantId, devShared);
      redisKeysToClean.push(onlineA, onlineShared);
      await redisHandle.client.set(onlineA, JSON.stringify({ instanceId: 'i1' }), 'EX', 120);
      await redisHandle.client.set(onlineShared, JSON.stringify({ instanceId: 'i1' }), 'EX', 120);

      const selector = createDesktopSlotSelector({ db: dbHandle.db, redis: redisHandle.client });

      // 1. 冻结门店立即早退
      const frozenRes = await selector.selectSlot(makeCtx({ storeId: storeFrozen }), { purpose: 'content_search' });
      expect(frozenRes.matched).toBe(false);
      if (!frozenRes.matched) expect(frozenRes.gapReason).toBe('STORE_FROZEN');

      // 2. 未指定平台：抖音 > 小红书 > 知乎，同时返回 otherOnlinePlatforms=['xiaohongshu']
      const searchHit = await selector.selectSlot(makeCtx({ storeId: storeA }), { purpose: 'content_search' });
      expect(searchHit.matched).toBe(true);
      if (searchHit.matched) {
        expect(searchHit.slotId).toBe(slotDouyinA);
        expect(searchHit.platform).toBe('douyin');
        expect(searchHit.online).toBe(true);
        expect(searchHit.otherOnlinePlatforms).toEqual(['xiaohongshu']);
      }

      // 3. 抖音槽位进入风控冷却后，自动跳过并落到总部共享小红书槽位
      const cooldownKey = RedisKeys.desktopSlotCooldown(tenantId, slotDouyinA);
      redisKeysToClean.push(cooldownKey);
      await redisHandle.client.set(
        cooldownKey,
        JSON.stringify({ reason: 'RISK_CIRCUIT_OPEN', untilIso: new Date(Date.now() + 600_000).toISOString() }),
        'EX',
        900,
      );
      const afterCooldown = await selector.selectSlot(makeCtx({ storeId: storeA }), { purpose: 'content_search' });
      expect(afterCooldown.matched).toBe(true);
      if (afterCooldown.matched) {
        expect(afterCooldown.slotId).toBe(slotXhsShared);
        expect(afterCooldown.platform).toBe('xiaohongshu');
        expect(afterCooldown.effectiveStoreId).toBeNull();
      }

      // 4. 门店B店长看不到门店A槽位；默认在线模式不命中离线抖音，allowOffline=true 时回退选中并标记 online=false
      const storeBOnline = await selector.selectSlot(makeCtx({ storeId: storeB }), {
        purpose: 'viral_sweep',
        preferredPlatform: 'douyin',
      });
      expect(storeBOnline.matched).toBe(false);

      const storeBOffline = await selector.selectSlot(makeCtx({ storeId: storeB }), {
        purpose: 'viral_sweep',
        preferredPlatform: 'douyin',
        allowOffline: true,
      });
      expect(storeBOffline.matched).toBe(true);
      if (storeBOffline.matched) {
        expect(storeBOffline.slotId).toBe(slotDouyinBOffline);
        expect(storeBOffline.online).toBe(false);
      }

      // 5. geo_probe 无 generic 槽位时，兜底当前作用域任意在线健康槽位（总部共享小红书）
      const geoHit = await selector.selectSlot(makeCtx({ storeId: storeA }), { purpose: 'geo_probe' });
      expect(geoHit.matched).toBe(true);
      if (geoHit.matched) {
        expect(geoHit.slotId).toBe(slotXhsShared);
      }

      // 6. P2-1：存在在线设备但 explicitSlotId 未命中（scopePool 为空）时返回 NO_PLATFORM_SLOT，而非误报 ALL_OFFLINE
      const unmatchedSlotRes = await selector.selectSlot(makeCtx({ storeId: storeA }), {
        purpose: 'content_search',
        explicitSlotId: IdFactory.desktopSlot(),
      });
      expect(unmatchedSlotRes.matched).toBe(false);
      if (!unmatchedSlotRes.matched) {
        expect(unmatchedSlotRes.gapReason).toBe('NO_PLATFORM_SLOT');
      }
    } finally {
      if (redisKeysToClean.length > 0) {
        await redisHandle.client.del(...redisKeysToClean).catch(() => {});
      }
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM desktop_slots WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tenantId}'`);
      });
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
