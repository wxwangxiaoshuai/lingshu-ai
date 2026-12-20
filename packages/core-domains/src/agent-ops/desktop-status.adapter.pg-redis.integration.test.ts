import { describe, expect, it } from 'vitest';
import { createDbPool, desktopRepository, withPlatformAdminTransaction, withTenantTransaction } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createRedisDesktopStatusPort } from './desktop-status.adapter.js';

const logger = createLogger('desktop-status-test');

describe('createRedisDesktopStatusPort (PostgreSQL + Redis 真机集成测试)', () => {
  it('按租户与门店准确统计在线/离线设备数并清理测试数据', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const devOnline = IdFactory.desktopDevice();
    const devOffline = IdFactory.desktopDevice();
    const onlineKey = RedisKeys.desktopOnline(tenantId, devOnline);

    try {
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await desktopRepository.insertDevice(tx, tenantId, {
          id: devOnline,
          storeId: storeA,
          deviceName: '门店A在线机',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
          tokenHash: 'hash_online',
          status: 'ACTIVE',
          paused: false,
          boundByUserId: 'usr_owner',
          lastSeenAt: new Date(),
        });
        await desktopRepository.insertDevice(tx, tenantId, {
          id: devOffline,
          storeId: storeB,
          deviceName: '门店B离线机',
          platform: 'windows',
          osVersion: '11',
          appVersion: '0.1.0',
          tokenHash: 'hash_offline',
          status: 'ACTIVE',
          paused: false,
          boundByUserId: 'usr_owner',
          lastSeenAt: new Date(Date.now() - 10 * 60_000),
        });
      });

      await redisHandle.client.set(
        onlineKey,
        JSON.stringify({ instanceId: 'inst-1', connectionSeq: 'seq-1', paused: false }),
        'EX',
        65,
      );

      const port = createRedisDesktopStatusPort({ db: dbHandle.db, redis: redisHandle.client });

      const allStatus = await port.getDesktopStatus({ tenantId });
      expect(allStatus.status).toBe('CONNECTED');
      expect(allStatus.totalBoundCount).toBe(2);
      expect(allStatus.onlineCount).toBe(1);
      expect(allStatus.offlineDevices.map((d) => d.deviceId)).toEqual([devOffline]);

      const storeAStatus = await port.getDesktopStatus({ tenantId, storeId: storeA });
      expect(storeAStatus.totalBoundCount).toBe(1);
      expect(storeAStatus.onlineCount).toBe(1);
      expect(storeAStatus.offlineDevices).toHaveLength(0);
    } finally {
      await redisHandle.client.del(onlineKey).catch(() => {});
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id = '${tenantId}'`);
      });
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
