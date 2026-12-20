import { describe, expect, it } from 'vitest';
import {
  createDbPool,
  desktopRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import { createLogger, IdFactory } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import {
  runDesktopOfflineQueueSweeper,
  runDesktopRunningTimeoutSweeper,
} from './desktop-sweeper.handler.js';

const logger = createLogger('desktop-sweeper-test');

describe('desktop-sweeper handlers (PostgreSQL + Redis 真机集成测试)', () => {
  it('覆盖 24h 离线队列过期清扫、10m 人工接管超时 FAILED、15m 在线超时 RECONCILE_REQUIRED 与分布式锁防重入', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    const lock = createRedisLock(redisHandle.client, logger);

    const tenantId = IdFactory.tenant();
    const deviceId = IdFactory.desktopDevice();
    const slotOffline = IdFactory.desktopSlot();
    const slotHuman = IdFactory.desktopSlot();
    const slotRunning = IdFactory.desktopSlot();
    const now = new Date();
    const past = new Date(now.getTime() - 60_000);

    const offlineExecId = IdFactory.desktopExecution();
    const humanExecId = IdFactory.desktopExecution();
    const runningExecId = IdFactory.desktopExecution();

    try {
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await desktopRepository.insertDevice(tx, tenantId, {
          id: deviceId,
          deviceName: '清扫测试电脑',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
          tokenHash: 'hash_sweep',
          status: 'ACTIVE',
          paused: false,
          boundByUserId: 'usr_owner',
        });
        for (const sid of [slotOffline, slotHuman, slotRunning]) {
          await desktopRepository.insertSlot(tx, tenantId, {
            id: sid,
            deviceId,
            platform: 'zhihu',
            accountLabel: `槽位-${sid.slice(-4)}`,
            purpose: 'CONTENT_PUBLISH',
            health: 'READY',
          });
        }
        await desktopRepository.enqueueOfflineExecution(tx, tenantId, {
          id: offlineExecId,
          deviceId,
          idempotencyKey: `idem:${offlineExecId}`,
          maxQueuePerDevice: 20,
          queuedExpiresAt: past,
          payload: {
            id: offlineExecId,
            deviceId,
            slotId: slotOffline,
            idempotencyKey: `idem:${offlineExecId}`,
            actionCode: 'web.probe',
            dispatchMode: 'OFFLINE_DEFERRED',
            status: 'QUEUED_OFFLINE',
            taskTitle: '超期离线任务',
            argsJson: {},
          },
        });
        // 构造已超时 NEED_HUMAN 任务
        const humanLedger = IdFactory.agentLedgerEntry();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: humanExecId,
            deviceId,
            slotId: slotHuman,
            ledgerEntryId: humanLedger,
            idempotencyKey: `idem:${humanExecId}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'zhihu.article',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '人工超时任务',
            argsJson: {},
          },
          past,
        );
        await desktopRepository.markRunningAfterAck(tx, tenantId, humanLedger, new Date(now.getTime() + 60_000), past);
        await desktopRepository.markExecutionNeedHuman(tx, tenantId, deviceId, humanLedger, past, past);

        // 构造已超时 RUNNING 任务
        const runningLedger = IdFactory.agentLedgerEntry();
        await desktopRepository.claimSlotForDispatch(
          tx,
          tenantId,
          {
            id: runningExecId,
            deviceId,
            slotId: slotRunning,
            ledgerEntryId: runningLedger,
            idempotencyKey: `idem:${runningExecId}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'zhihu.article',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '失联超时任务',
            argsJson: {},
          },
          past,
        );
        await desktopRepository.markRunningAfterAck(tx, tenantId, runningLedger, past, past);
      });

      const briefs: string[] = [];
      // 验证分布式锁防重入：先占锁，sweeper 应立即跳过返 0；释放后正常清扫
      const heldLock = await lock.acquire({
        target: { scope: 'system', resource: 'desktop_offline_queue_sweeper' },
        ttlMs: 10_000,
      });
      expect(heldLock).not.toBeNull();
      try {
        const skippedRes = await runDesktopOfflineQueueSweeper({
          db: dbHandle.db,
          redis: redisHandle.client,
          lock,
          logger,
          now,
        });
        expect(skippedRes.expiredCount).toBe(0);
      } finally {
        await heldLock!.release();
      }

      const offlineRes = await runDesktopOfflineQueueSweeper({
        db: dbHandle.db,
        redis: redisHandle.client,
        lock,
        logger,
        now,
        pushBriefNotification: async (_tid, p) => {
          briefs.push(p.taskTitle);
        },
      });
      expect(offlineRes.expiredCount).toBeGreaterThanOrEqual(1);
      expect(briefs).toContain('超期离线任务');

      const runningRes = await runDesktopRunningTimeoutSweeper({
        db: dbHandle.db,
        redis: redisHandle.client,
        lock,
        logger,
        now,
      });
      expect(runningRes.failedCount).toBeGreaterThanOrEqual(1);
      expect(runningRes.reconciledCount).toBeGreaterThanOrEqual(1);

      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const rOffline = await desktopRepository.findExecutionById(tx, tenantId, offlineExecId);
        const rHuman = await desktopRepository.findExecutionById(tx, tenantId, humanExecId);
        const rRunning = await desktopRepository.findExecutionById(tx, tenantId, runningExecId);
        expect(rOffline?.status).toBe('EXPIRED');
        expect(rHuman?.status).toBe('FAILED');
        expect(rRunning?.status).toBe('RECONCILE_REQUIRED');
        expect(rRunning?.runningDeadlineAt).toBeNull();
      });
    } finally {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM desktop_executions WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM desktop_slots WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id = '${tenantId}'`);
      });
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
