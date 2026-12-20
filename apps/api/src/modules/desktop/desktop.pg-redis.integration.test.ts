import { describe, expect, it } from 'vitest';
import {
  createDbPool,
  desktopRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createPgDesktopHandsGatewayStore } from '@lingshu/core-domains/agent-ops';
import { createRedisDesktopHandsGateway } from '@lingshu/agent-runtime';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createDesktopService } from './desktop.service.js';
import { registerDesktopWssGateway } from './desktop-wss.gateway.js';

const logger = createLogger('desktop-integration-test');

describe('Desktop control plane + WSS gateway + Redis hands gateway (PG + Redis 真机集成测试)', () => {
  it('覆盖配对 GETDEL 并发防重放、单码错 5 次作废、租户行锁配额、多店越权、改名落库、跨实例派发/接管/终态释放槽位与解绑强踢', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 6 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    const wssSub = redisHandle.client.duplicate();
    const rpcSub = redisHandle.client.duplicate();

    const tenantId = IdFactory.tenant();
    const otherTenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const foreignStore = IdFactory.store();
    const ownerId = IdFactory.user();
    const managerAId = IdFactory.user();
    const testIp = `10.99.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;
    const trackedRedisKeys: string[] = [RedisKeys.desktopPairFailIp(testIp)];

    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: storeA,
      userId: ownerId,
      role: 'tenant_owner',
    };
    const managerACtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: storeA,
      userId: managerAId,
      role: 'store_manager',
    };

    let wssGateway: Awaited<ReturnType<typeof registerDesktopWssGateway>> | undefined;
    let handsGateway: Awaited<ReturnType<typeof createRedisDesktopHandsGateway>> | undefined;

    try {
      // 1. 准备租户（TRIAL 套餐：1 设备 / 3 槽位）与多门店
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.create(tx, {
          id: tenantId,
          name: '桌面集成测试租户',
          industry: 'general',
          entitlementsSnapshot: { planCode: 'TRIAL' },
        });
        await storeRepository.create(tx, { id: storeA, tenantId, name: '总店A' });
        await storeRepository.create(tx, { id: storeB, tenantId, name: '分店B' });
      });
      await withTenantTransaction(dbHandle.db, otherTenantId, async (tx) => {
        await tenantRepository.create(tx, {
          id: otherTenantId,
          name: '其他租户',
          industry: 'general',
          entitlementsSnapshot: { planCode: 'TRIAL' },
        });
        await storeRepository.create(tx, { id: foreignStore, tenantId: otherTenantId, name: '外租户门店' });
      });

      const service = createDesktopService({
        db: dbHandle.db,
        redis: redisHandle.client,
        logger,
        instanceId: 'api-inst-a',
      });

      // 1b. 未开通有效订阅（INACTIVE / canExecuteActiveAiTasks=false）严禁生成配对码，且总览额度为 0
      const inactiveTenantId = IdFactory.tenant();
      const inactiveStoreId = IdFactory.store();
      try {
        await withTenantTransaction(dbHandle.db, inactiveTenantId, async (tx) => {
          await tenantRepository.create(tx, {
            id: inactiveTenantId,
            name: '未订阅新租户',
            industry: 'general',
            entitlementsSnapshot: {
              planCode: 'TRIAL',
              subscriptionStatus: 'INACTIVE',
              canExecuteActiveAiTasks: false,
              maxDesktopNodes: 1,
              maxSocialAccounts: 3,
            },
          });
          await storeRepository.create(tx, { id: inactiveStoreId, tenantId: inactiveTenantId, name: '新店' });
        });
        const inactiveCtx: TenantContext = {
          traceId: IdFactory.trace(),
          tenantId: inactiveTenantId,
          storeId: inactiveStoreId,
          userId: IdFactory.user(),
          role: 'tenant_owner',
        };
        const inactiveOv = await service.getOverview(inactiveCtx);
        expect(inactiveOv.subscriptionActive).toBe(false);
        expect(inactiveOv.quota.maxDesktopNodes).toBe(0);
        expect(inactiveOv.quota.maxSocialAccounts).toBe(0);
        await expect(service.createPairCode(inactiveCtx, { storeId: inactiveStoreId })).rejects.toThrow(/尚未开通有效订阅/);
      } finally {
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          await tx.execute(`DELETE FROM stores WHERE tenant_id = '${inactiveTenantId}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${inactiveTenantId}'`);
        });
      }

      // 2. 配对防爆破：跨 IP 单码错 5 次立即作废 + 单 IP 错 5 次锁定 15 分钟
      const badCode = '999888';
      trackedRedisKeys.push(RedisKeys.desktopPairCodeFail(badCode));
      for (let i = 0; i < 5; i++) {
        const distinctIp = `10.97.${i}.${Math.floor(Math.random() * 200)}`;
        trackedRedisKeys.push(RedisKeys.desktopPairFailIp(distinctIp));
        await expect(
          service.claimPairCode(distinctIp, {
            code: badCode,
            deviceName: 'bad',
            platform: 'macos',
            osVersion: '15.2',
            appVersion: '0.1.0',
          }),
        ).rejects.toThrow();
      }
      // 第 6 次即使换新 IP，单码已作废直接拒单
      const freshIp = `10.97.99.${Math.floor(Math.random() * 200)}`;
      trackedRedisKeys.push(RedisKeys.desktopPairFailIp(freshIp));
      await expect(
        service.claimPairCode(freshIp, {
          code: badCode,
          deviceName: 'bad',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
        }),
      ).rejects.toThrow(/配对码已失效/);

      for (let i = 0; i < 5; i++) {
        await expect(
          service.claimPairCode(testIp, {
            code: `88880${i}`,
            deviceName: 'bad',
            platform: 'macos',
            osVersion: '15.2',
            appVersion: '0.1.0',
          }),
        ).rejects.toThrow();
      }
      await expect(
        service.claimPairCode(testIp, {
          code: '111222',
          deviceName: 'bad',
          platform: 'macos',
          osVersion: '15.2',
          appVersion: '0.1.0',
        }),
      ).rejects.toThrow(/配对失败次数过多/);

      // 3. 完整配对闭环 + 跨租户 storeId 校验 + pollPairTicket 并发 GETDEL 原子单次消费
      await expect(service.createPairCode(ownerCtx, { storeId: foreignStore })).rejects.toThrow(/目标门店/);
      await expect(service.createPairCode(managerACtx, { storeId: storeB })).rejects.toThrow(/授权门店/);

      const { code } = await service.createPairCode(ownerCtx, { storeId: storeA });
      trackedRedisKeys.push(RedisKeys.desktopPair(tenantId, code), RedisKeys.desktopPairLookup(code));

      const cleanIp = `10.98.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;
      trackedRedisKeys.push(RedisKeys.desktopPairFailIp(cleanIp));
      const claimed = await service.claimPairCode(cleanIp, {
        code,
        deviceName: '前台 Mac',
        platform: 'macos',
        osVersion: '15.2',
        appVersion: '0.1.0',
      });
      trackedRedisKeys.push(RedisKeys.desktopPairTicket(claimed.claimTicket));

      // getPairCodeStatus 不暴露 claimTicket
      const statusRes = await service.getPairCodeStatus(ownerCtx, code);
      expect(statusRes.status).toBe('CLAIMED');
      expect(statusRes.claimFingerprint).toBe(claimed.claimFingerprint);
      expect((statusRes as Record<string, unknown>).claimTicket).toBeUndefined();

      // confirmPairCode 并发双击防重入：CAS 保证只有 1 次成功，不产生孤儿设备
      const [confA, confB] = await Promise.allSettled([
        service.confirmPairCode(ownerCtx, code, {
          claimFingerprint: claimed.claimFingerprint,
          deviceName: '总店前台 Mac',
        }),
        service.confirmPairCode(ownerCtx, code, {
          claimFingerprint: claimed.claimFingerprint,
          deviceName: '总店前台 Mac 重复',
        }),
      ]);
      const confWins = [confA, confB].filter((r) => r.status === 'fulfilled');
      expect(confWins).toHaveLength(1);
      const confirmed = (confWins[0] as PromiseFulfilledResult<{ deviceId: string; deviceName: string }>).value;
      const deviceId = confirmed.deviceId as DesktopDeviceId;
      trackedRedisKeys.push(
        RedisKeys.desktopOnline(tenantId, deviceId),
        RedisKeys.desktopRevoked(tenantId, deviceId),
      );

      // 并发双次 pollPairTicket：原子 Lua GETDEL 保证只有 1 次拿到明文 deviceSecret
      const [poll1, poll2] = await Promise.all([
        service.pollPairTicket(claimed.claimTicket),
        service.pollPairTicket(claimed.claimTicket),
      ]);
      const wins = [poll1, poll2].filter((r) => r.status === 'CONFIRMED');
      expect(wins).toHaveLength(1);
      const deviceSecret = (wins[0] as { deviceSecret: string }).deviceSecret;
      expect(deviceSecret.length).toBeGreaterThanOrEqual(32);

      // 4. 配额软上限：TRIAL 仅 1 台设备，再生成配对码返回 422 DESKTOP_QUOTA_EXCEEDED
      await expect(service.createPairCode(ownerCtx, { storeId: storeA })).rejects.toThrow(/最多支持绑定 1 台/);

      // 5. 设备改名/改门店持久化 + 多店 store_manager 越权负测
      const renamed = await service.updateDeviceMeta(ownerCtx, deviceId, { deviceName: '总店新名字 Mac', storeId: storeB });
      expect(renamed.deviceName).toBe('总店新名字 Mac');
      expect(renamed.storeId).toBe(storeB);

      // 店长 A 无权查看/修改/解绑属于分店 B 的设备
      const mgrOverview = await service.getOverview(managerACtx);
      expect(mgrOverview.devices).toHaveLength(0);
      await expect(service.updateDeviceMeta(managerACtx, deviceId, { deviceName: '越权改名' })).rejects.toThrow(/授权门店/);
      await expect(service.unbindDevice(managerACtx, deviceId)).rejects.toThrow(/授权门店/);

      // 切回门店 A 以便后续测试
      await service.updateDeviceMeta(ownerCtx, deviceId, { storeId: storeA });

      // 6. 设备签名鉴权 + 端侧建槽位（含外租户 storeId 拦截与 3 槽位并发配额行锁）
      const authHeader = `Device ${deviceId}:${deviceSecret}`;
      const authedDevice = await service.authenticateDeviceHeader(authHeader);
      expect(authedDevice.deviceId).toBe(deviceId);

      await expect(
        service.createSlotFromDevice(authedDevice, {
          platform: 'zhihu',
          accountLabel: '非法门店槽位',
          storeId: foreignStore,
        }),
      ).rejects.toThrow(/目标门店/);

      const slotResults = await Promise.allSettled([
        service.createSlotFromDevice(authedDevice, { platform: 'zhihu', accountLabel: '知乎主号', purpose: 'CONTENT_PUBLISH', storeId: storeA }),
        service.createSlotFromDevice(authedDevice, { platform: 'zhihu', accountLabel: '知乎副号', purpose: 'GEO_PROBE', storeId: storeA }),
        service.createSlotFromDevice(authedDevice, { platform: 'generic', accountLabel: '探测号', purpose: 'GEO_PROBE', storeId: storeA }),
        service.createSlotFromDevice(authedDevice, { platform: 'generic', accountLabel: '超限第4号', purpose: 'GENERAL', storeId: storeA }),
      ]);
      const createdSlots = slotResults.filter((r) => r.status === 'fulfilled');
      const rejectedSlots = slotResults.filter((r) => r.status === 'rejected');
      expect(createdSlots).toHaveLength(3);
      expect(rejectedSlots).toHaveLength(1);
      const slotId = (createdSlots[0] as PromiseFulfilledResult<{ id: string }>).value.id as DesktopSlotId;

      // 7. 跨实例 WSS 网关 + RedisDesktopHandsGateway 闭环测试
      // 用轻量 mock Fastify 挂载 registerDesktopWssGateway，验证真实 Redis Pub/Sub + PG 事务闭环
      let wsRouteHandler: ((socket: unknown, req: { headers: Record<string, string | undefined> }) => Promise<void>) | undefined;
      const fakeApp = {
        get(path: string, _opts: unknown, handler: typeof wsRouteHandler) {
          if (path === '/ws/v1/desktop') wsRouteHandler = handler;
        },
      };
      wssGateway = await registerDesktopWssGateway(fakeApp as never, {
        instanceId: 'api-inst-a',
        db: dbHandle.db,
        redis: redisHandle.client,
        pubSubSubscriber: wssSub,
        desktopService: service,
        logger,
      });

      handsGateway = await createRedisDesktopHandsGateway({
        callerInstanceId: 'worker-inst-b',
        redis: redisHandle.client,
        pubSubSubscriber: rpcSub,
        store: createPgDesktopHandsGatewayStore(dbHandle.db),
        logger,
      });

      const sentFrames: Array<{ type: string; payload?: Record<string, unknown> }> = [];
      let closedCode: number | undefined;
      const wsListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const fakeSocket = {
        send(raw: string) {
          const parsed = JSON.parse(raw) as { type: string; payload?: Record<string, unknown> };
          sentFrames.push(parsed);
          if (parsed.type === 'hands.dispatch' && parsed.payload?.executionId) {
            // 模拟桌面端立即回传 hands.ack(accepted=true)
            setTimeout(() => {
              for (const fn of wsListeners.get('message') ?? []) {
                fn(JSON.stringify({ type: 'hands.ack', payload: { executionId: parsed.payload!.executionId, accepted: true } }));
              }
            }, 10);
          }
        },
        close(code?: number) {
          closedCode = code;
          for (const fn of wsListeners.get('close') ?? []) fn();
        },
        on(event: string, listener: (...args: unknown[]) => void) {
          const list = wsListeners.get(event) ?? [];
          list.push(listener);
          wsListeners.set(event, list);
        },
      };

      // 建立 WSS 连接并上报槽位就绪
      await wsRouteHandler!(fakeSocket, { headers: { authorization: authHeader, 'x-app-version': '0.1.0' } });
      for (const fn of wsListeners.get('message') ?? []) {
        await fn(JSON.stringify({ type: 'slot.report', payload: { slots: [{ slotId, health: 'READY' }] } }));
      }

      // 跨实例派发 -> ack -> RUNNING -> NEED_HUMAN -> 恢复 RUNNING -> hands.result(COMPLETED) 自动释放槽位
      const ledgerId = IdFactory.agentLedgerEntry();
      const turnId = IdFactory.agentTurn();
      const ack = await handsGateway.sendDispatch(ownerCtx, {
        executionId: ledgerId,
        turnId,
        idempotencyKey: `idem:${ledgerId}`,
        toolName: 'web.probe',
        args: { deviceId, slotId, actionCode: 'web.probe', url: 'https://example.com', taskTitle: '测试探测' },
        timeoutMs: 15 * 60_000,
      });
      expect(ack.accepted).toBe(true);

      // 触发 NEED_HUMAN 与恢复 RUNNING
      for (const fn of wsListeners.get('message') ?? []) {
        await fn(
          JSON.stringify({
            type: 'hands.progress',
            payload: { executionId: ledgerId, stage: 'NEED_HUMAN', stepLabel: '需滑块验证', humanReason: 'CAPTCHA', slotId },
          }),
        );
      }
      const duringHuman = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, ledgerId),
      );
      expect(duringHuman?.status).toBe('NEED_HUMAN');
      expect(duringHuman?.runningDeadlineAt).toBeNull();
      expect(duringHuman?.humanDeadlineAt).not.toBeNull();

      for (const fn of wsListeners.get('message') ?? []) {
        await fn(
          JSON.stringify({
            type: 'hands.progress',
            payload: { executionId: ledgerId, stage: 'RUNNING', stepLabel: '恢复执行', slotId },
          }),
        );
      }
      for (const fn of wsListeners.get('message') ?? []) {
        await fn(
          JSON.stringify({
            type: 'hands.result',
            payload: { executionId: ledgerId, status: 'COMPLETED', output: 'probe_done' },
          }),
        );
      }
      const afterDone = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, ledgerId),
      );
      expect(afterDone?.status).toBe('COMPLETED');

      // 槽位已释放，立刻派发第二条任务可再次成功占槽
      const ledgerId2 = IdFactory.agentLedgerEntry();
      const ack2 = await handsGateway.sendDispatch(ownerCtx, {
        executionId: ledgerId2,
        turnId,
        idempotencyKey: `idem:${ledgerId2}`,
        toolName: 'web.probe',
        args: { deviceId, slotId, actionCode: 'web.probe', url: 'https://example.com/2', taskTitle: '测试探测2' },
        timeoutMs: 15 * 60_000,
      });
      expect(ack2.accepted).toBe(true);

      // 多门店越权中止负测：分店 B 店长严禁中止总店 A 的执行任务
      const managerBCtx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId,
        storeId: storeB,
        userId: IdFactory.user(),
        role: 'store_manager',
      };
      await expect(
        handsGateway.sendCancel(managerBCtx, { executionId: ledgerId2, reason: '越权中止' }),
      ).rejects.toThrow(/无权中止非授权门店/);

      // 8. 解绑强踢：<1s 收到 device.revoked + close(4001)，在途任务转 RECONCILE_REQUIRED
      const unbindRes = await service.unbindDevice(ownerCtx, deviceId);
      expect(unbindRes.reconcileCount).toBe(1);
      await new Promise((r) => setTimeout(r, 150));
      expect(closedCode).toBe(4001);
      expect(sentFrames.some((f) => f.type === 'device.revoked')).toBe(true);
    } finally {
      if (handsGateway) await handsGateway.close().catch(() => {});
      if (wssGateway) await wssGateway.close().catch(() => {});
      await wssSub.quit().catch(() => wssSub.disconnect());
      await rpcSub.quit().catch(() => rpcSub.disconnect());
      if (trackedRedisKeys.length > 0) {
        await redisHandle.client.del(...trackedRedisKeys).catch(() => {});
      }
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM desktop_executions WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`);
        await tx.execute(`DELETE FROM desktop_slots WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`);
        await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`);
        await tx.execute(`DELETE FROM stores WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`);
        await tx.execute(`DELETE FROM tenants WHERE id IN ('${tenantId}', '${otherTenantId}')`);
      });
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
