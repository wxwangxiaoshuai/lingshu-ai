import { describe, expect, it } from 'vitest';
import {
  IdFactory,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { sql } from 'drizzle-orm';
import { createDbPool, withPlatformAdminTransaction, withTenantTransaction } from '../client.js';
import { desktopDevices } from '../schema/desktop.js';
import { desktopRepository } from './desktop.repo.js';

describe('desktopRepository (PostgreSQL 真机集成测试)', () => {
  it('验证多租户隔离、唯一部分索引 SAVEPOINT 防 25P02、RETRY 幂等键派生、终态释放/迟到回调与 20 条离线上限', async () => {
    const env = requireTestEnv({ database: true });
    const handle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    const deviceA = IdFactory.desktopDevice();
    const slotA = IdFactory.desktopSlot();
    const ledgerId = IdFactory.agentLedgerEntry();
    const now = new Date();

    try {
      await withTenantTransaction(handle.db, tenantA, async (tx) => {
        await desktopRepository.insertDevice(tx, tenantA, {
          id: deviceA,
          deviceName: '测试 Mac',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
          tokenHash: 'hash_a',
          status: 'ACTIVE',
          paused: false,
          boundByUserId: 'usr_test_a',
        });
        await desktopRepository.insertSlot(tx, tenantA, {
          id: slotA,
          deviceId: deviceA,
          platform: 'zhihu',
          accountLabel: '知乎主号',
          purpose: 'CONTENT_PUBLISH',
          health: 'READY',
        });
      });

      // 1. 跨租户不可见
      const crossDevice = await withTenantTransaction(handle.db, tenantB, (tx) =>
        desktopRepository.findDeviceById(tx, tenantB, deviceA),
      );
      expect(crossDevice).toBeNull();

      // 2. 同槽位原子占位：第一次成功，第二次在 SAVEPOINT 内捕获 SLOT_BUSY 且不触发外层 25P02
      await withTenantTransaction(handle.db, tenantA, async (tx) => {
        const exec1 = IdFactory.desktopExecution();
        const first = await desktopRepository.claimSlotForDispatch(
          tx,
          tenantA,
          {
            id: exec1,
            deviceId: deviceA,
            slotId: slotA,
            ledgerEntryId: ledgerId,
            idempotencyKey: `idem:${ledgerId}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'zhihu.article',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '测试发布 1',
            argsJson: { mode: 'DRAFT' },
          },
          now,
        );
        expect(first).toEqual({ acquired: true, id: exec1 });

        const exec2 = IdFactory.desktopExecution();
        const second = await desktopRepository.claimSlotForDispatch(
          tx,
          tenantA,
          {
            id: exec2,
            deviceId: deviceA,
            slotId: slotA,
            idempotencyKey: `idem:other:${exec2}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'web.probe',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '测试并发撞槽',
            argsJson: { url: 'https://example.com' },
          },
          now,
        );
        expect(second).toEqual({ acquired: false, reason: 'SLOT_BUSY' });

        // 证明外层事务未进入 25P02 中止态，仍可继续查询
        const count = await desktopRepository.countActiveSlots(tx, tenantA);
        expect(count).toBe(1);
      });

      // 3. 解绑将 DISPATCHING 转为 RECONCILE_REQUIRED，释放唯一部分索引
      await withTenantTransaction(handle.db, tenantA, async (tx) => {
        const res = await desktopRepository.revokeDeviceAndCleanup(tx, tenantA, deviceA, 'usr_admin', now);
        expect(res.inFlightReconcile.length).toBe(1);
      });

      // 4. ManualReconcile -> RETRY 复用同一 ledgerEntryId：自动派生 :r1 幂等键并重新占槽；随后测试 NEED_HUMAN -> 恢复 -> COMPLETED 释放槽位
      await withTenantTransaction(handle.db, tenantA, async (tx) => {
        // 4a. 对 RECONCILE_REQUIRED 旧行追加迟到回调，不覆写终态
        const prevRow = await desktopRepository.findLatestExecutionByLedgerId(tx, tenantA, ledgerId);
        expect(prevRow?.status).toBe('RECONCILE_REQUIRED');
        const withLate = await desktopRepository.appendLateCallbackToReconcile(
          tx,
          tenantA,
          deviceA,
          prevRow!.id,
          { status: 'COMPLETED', output: 'late_ok' },
          now,
        );
        expect(withLate?.status).toBe('RECONCILE_REQUIRED');
        expect((withLate?.resultJson as Record<string, unknown>)?.lateCallback).toBeDefined();

        const retryExec = IdFactory.desktopExecution();
        const retry = await desktopRepository.claimSlotForDispatch(
          tx,
          tenantA,
          {
            id: retryExec,
            deviceId: deviceA,
            slotId: slotA,
            ledgerEntryId: ledgerId,
            idempotencyKey: `idem:${ledgerId}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'zhihu.article',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '重试发布 1',
            argsJson: { mode: 'DRAFT' },
          },
          now,
        );
        expect(retry).toEqual({ acquired: true, id: retryExec });
        const row = await desktopRepository.findExecutionById(tx, tenantA, retryExec);
        expect(row?.idempotencyKey).toBe(`idem:${ledgerId}:r1`);

        // 4b. ack -> RUNNING -> NEED_HUMAN -> 恢复 RUNNING -> COMPLETED 自动释放唯一部分索引
        const running = await desktopRepository.markRunningAfterAck(
          tx,
          tenantA,
          ledgerId,
          new Date(now.getTime() + 15 * 60_000),
          now,
        );
        expect(running?.status).toBe('RUNNING');
        const needHuman = await desktopRepository.markExecutionNeedHuman(
          tx,
          tenantA,
          deviceA,
          ledgerId,
          new Date(now.getTime() + 10 * 60_000),
          now,
        );
        expect(needHuman?.status).toBe('NEED_HUMAN');
        expect(needHuman?.runningDeadlineAt).toBeNull();
        const resumed = await desktopRepository.markExecutionResumedFromHuman(
          tx,
          tenantA,
          deviceA,
          ledgerId,
          new Date(now.getTime() + 15 * 60_000),
          now,
        );
        expect(resumed?.status).toBe('RUNNING');
        expect(resumed?.humanDeadlineAt).toBeNull();
        const completed = await desktopRepository.markExecutionTerminalResult(
          tx,
          tenantA,
          deviceA,
          retryExec,
          { status: 'COMPLETED', resultJson: { ok: true } },
          now,
        );
        expect(completed?.status).toBe('COMPLETED');

        // 槽位已释放，新任务可立即占位
        const nextExec = IdFactory.desktopExecution();
        const nextClaim = await desktopRepository.claimSlotForDispatch(
          tx,
          tenantA,
          {
            id: nextExec,
            deviceId: deviceA,
            slotId: slotA,
            idempotencyKey: `idem:after_complete:${nextExec}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: 'web.probe',
            dispatchMode: 'SYNC_REALTIME',
            taskTitle: '完成后继续占位',
            argsJson: {},
          },
          now,
        );
        expect(nextClaim).toEqual({ acquired: true, id: nextExec });
      });

      // 5. 离线入队上限校验（真实插满 20 条后第 21 条返 QUEUE_FULL）与 expired 过滤
      await withTenantTransaction(handle.db, tenantA, async (tx) => {
        await desktopRepository.updateDeviceMeta(tx, tenantA, deviceA, { lastSeenAt: now });
        await tx
          .update(desktopDevices)
          .set({ status: 'ACTIVE' })
          .where(sql`${desktopDevices.id} = ${deviceA} AND ${desktopDevices.tenantId} = ${tenantA}`);
        const future = new Date(now.getTime() + 60_000);
        const past = new Date(now.getTime() - 60_000);
        const qExpired = IdFactory.desktopExecution();
        const rExpired = await desktopRepository.enqueueOfflineExecution(tx, tenantA, {
          id: qExpired,
          deviceId: deviceA,
          idempotencyKey: `q:${qExpired}`,
          maxQueuePerDevice: 20,
          queuedExpiresAt: past,
          payload: {
            id: qExpired,
            deviceId: deviceA,
            slotId: slotA,
            idempotencyKey: `q:${qExpired}`,
            actionCode: 'web.probe',
            dispatchMode: 'OFFLINE_DEFERRED',
            status: 'QUEUED_OFFLINE',
            taskTitle: '已过期',
            argsJson: {},
          },
        });
        expect(rExpired).toEqual({ accepted: true, rowId: qExpired });

        const unexpiredIds: string[] = [];
        for (let i = 0; i < 19; i++) {
          const qid = IdFactory.desktopExecution();
          unexpiredIds.push(qid);
          const res = await desktopRepository.enqueueOfflineExecution(tx, tenantA, {
            id: qid,
            deviceId: deviceA,
            idempotencyKey: `q:${qid}`,
            maxQueuePerDevice: 20,
            queuedExpiresAt: future,
            payload: {
              id: qid,
              deviceId: deviceA,
              slotId: slotA,
              idempotencyKey: `q:${qid}`,
              actionCode: 'web.probe',
              dispatchMode: 'OFFLINE_DEFERRED',
              status: 'QUEUED_OFFLINE',
              taskTitle: `未过期-${i}`,
              argsJson: {},
            },
          });
          expect(res).toEqual({ accepted: true, rowId: qid });
        }

        // 第 21 条必须触发 QUEUE_FULL
        const qOverflow = IdFactory.desktopExecution();
        const rOverflow = await desktopRepository.enqueueOfflineExecution(tx, tenantA, {
          id: qOverflow,
          deviceId: deviceA,
          idempotencyKey: `q:${qOverflow}`,
          maxQueuePerDevice: 20,
          queuedExpiresAt: future,
          payload: {
            id: qOverflow,
            deviceId: deviceA,
            slotId: slotA,
            idempotencyKey: `q:${qOverflow}`,
            actionCode: 'web.probe',
            dispatchMode: 'OFFLINE_DEFERRED',
            status: 'QUEUED_OFFLINE',
            taskTitle: '超限溢出',
            argsJson: {},
          },
        });
        expect(rOverflow).toEqual({ accepted: false, reason: 'QUEUE_FULL' });

        // listUnexpiredQueuedForDevice 仅返回未过期的 19 条
        const list = await desktopRepository.listUnexpiredQueuedForDevice(tx, tenantA, deviceA, now, 30);
        expect(list.length).toBe(19);
        expect(list.map((r) => r.id)).toEqual(unexpiredIds);
      });
    } finally {
      await withPlatformAdminTransaction(handle.db, async (tx) => {
        await tx.execute(sql`DELETE FROM desktop_executions WHERE tenant_id IN (${tenantA}, ${tenantB})`);
        await tx.execute(sql`DELETE FROM desktop_slots WHERE tenant_id IN (${tenantA}, ${tenantB})`);
        await tx.execute(sql`DELETE FROM desktop_devices WHERE tenant_id IN (${tenantA}, ${tenantB})`);
      });
      await handle.close();
    }
  });
});
