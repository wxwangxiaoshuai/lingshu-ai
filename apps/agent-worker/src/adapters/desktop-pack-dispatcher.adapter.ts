import type { DesktopHandsGatewayPort } from '@lingshu/agent-runtime';
import {
  desktopRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  RedisKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type DesktopSlotId,
  type ErrorCode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';
import type { DesktopDispatchResult, DesktopPackDispatcherPort } from '../system-packs/open-desktop.pack.js';

const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
const OFFLINE_QUEUE_MAX_PER_DEVICE = 20;
const RUNNING_TIMEOUT_MS = 15 * 60 * 1000;

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

export interface DesktopPackDispatcherDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly handsGateway: DesktopHandsGatewayPort;
}

/**
 * AI 总管家 open_desktop 能力包派发适配器：
 * - 在线且未暂停：经跨实例 RedisDesktopHandsGateway 同步派发并等待 5s hands.ack；
 * - 离线且允许离线队列（后台定时托管/L2 已审批任务）：落库 24h 有界 QUEUED_OFFLINE（单设备上限 20 条）；
 * - 离线且实时对话探测：直接抛 DESKTOP_OFFLINE 原位拦截。
 */
export function createDesktopPackDispatcherAdapter(deps: DesktopPackDispatcherDeps): DesktopPackDispatcherPort {
  async function loadAccessibleSlotAndDevice(ctx: TenantContext, slotId: string) {
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const slot = await desktopRepository.findSlotById(tx, ctx.tenantId, slotId as DesktopSlotId);
      if (!slot) {
        throw AppError.notFound('目标账号槽位不存在，请先在桌面端配置账号槽位');
      }
      const device = await desktopRepository.findDeviceById(tx, ctx.tenantId, slot.deviceId as DesktopDeviceId);
      if (!device || device.status !== 'ACTIVE') {
        throw AppError.desktopOffline('该槽位所属桌面电脑不存在或已解绑');
      }
      const effectiveStoreId = (slot.storeId ?? device.storeId ?? null) as StoreId | null;
      if (!isTenantWideRole(ctx.role) && effectiveStoreId && ctx.storeId !== effectiveStoreId) {
        throw AppError.forbidden('当前账号无权操作该门店的桌面账号槽位');
      }
      let storeName: string | undefined;
      if (effectiveStoreId) {
        const store = await storeRepository.findById(tx, ctx.tenantId, effectiveStoreId);
        if (!store || store.deletedAt || store.status !== 'ACTIVE') {
          throw AppError.of({
            code: 'STORE_FROZEN',
            httpStatus: 403,
            message: '目标门店已停用，无法执行桌面端任务',
          });
        }
        storeName = store.name;
      }
      return { slot, device, effectiveStoreId, storeName };
    });
  }

  async function dispatchOrQueue(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly slotId: string;
      readonly actionCode: 'web.probe' | 'zhihu.article';
      readonly taskTitle: string;
      readonly args: Record<string, unknown>;
      readonly allowOfflineQueue: boolean;
    },
  ): Promise<DesktopDispatchResult> {
    const { slot, device, effectiveStoreId, storeName } = await loadAccessibleSlotAndDevice(ctx, input.slotId);
    const onlineRaw = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, device.id));

    if (!onlineRaw) {
      if (!input.allowOfflineQueue) {
        throw AppError.desktopOffline(`电脑「${device.deviceName}」当前离线，请开机并确保桌面执行端在线后重试`);
      }
      const now = new Date();
      const desktopExecutionId = IdFactory.desktopExecution();
      const enqueued = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        desktopRepository.enqueueOfflineExecution(tx, ctx.tenantId, {
          id: desktopExecutionId,
          deviceId: device.id as DesktopDeviceId,
          idempotencyKey: `dexec:${input.executionId}`,
          maxQueuePerDevice: OFFLINE_QUEUE_MAX_PER_DEVICE,
          queuedExpiresAt: new Date(now.getTime() + OFFLINE_QUEUE_TTL_MS),
          payload: {
            id: desktopExecutionId,
            deviceId: device.id,
            slotId: slot.id,
            storeId: effectiveStoreId,
            turnId: input.turnId,
            ledgerEntryId: input.executionId,
            idempotencyKey: `dexec:${input.executionId}`,
            actionScope: 'BROWSER_SLOT',
            actionCode: input.actionCode,
            dispatchMode: 'OFFLINE_DEFERRED',
            status: 'QUEUED_OFFLINE',
            taskTitle: input.taskTitle,
            argsJson: input.args,
            createdByUserId: ctx.userId,
          },
        }),
      );
      if (!enqueued.accepted) {
        throw AppError.of({
          code: (enqueued.reason === 'QUEUE_FULL' ? 'DESKTOP_QUEUE_FULL' : 'DESKTOP_OFFLINE') as ErrorCode,
          httpStatus: enqueued.reason === 'QUEUE_FULL' ? 429 : 503,
          message:
            enqueued.reason === 'QUEUE_FULL'
              ? `电脑「${device.deviceName}」的离线待领队列已满（上限 ${OFFLINE_QUEUE_MAX_PER_DEVICE} 条），请先上线消化后再提交`
              : '目标桌面设备已解绑',
        });
      }
      return {
        desktopExecutionId: enqueued.rowId,
        queuedOffline: true,
        deviceName: device.deviceName,
        slotLabel: slot.accountLabel,
        storeName,
      };
    }

    const ack = await deps.handsGateway.sendDispatch(ctx, {
      executionId: input.executionId as AgentLedgerEntryId,
      turnId: input.turnId as AgentTurnId,
      idempotencyKey: `dexec:${input.executionId}`,
      toolName: input.actionCode,
      args: {
        ...input.args,
        deviceId: device.id,
        slotId: slot.id,
        actionCode: input.actionCode,
        taskTitle: input.taskTitle,
      },
      timeoutMs: RUNNING_TIMEOUT_MS,
    });
    if (!ack.accepted) {
      throw AppError.of({
        code: (ack.errorCode as never) ?? 'DESKTOP_REJECTED',
        httpStatus: ack.errorCode === 'DESKTOP_SLOT_BUSY' ? 409 : 503,
        message: ack.errorMessage ?? '桌面端暂无法受理该任务，请稍后重试',
        retryable: true,
      });
    }
    return {
      desktopExecutionId: input.executionId,
      queuedOffline: false,
      deviceName: device.deviceName,
      slotLabel: slot.accountLabel,
      storeName,
    };
  }

  return {
    async dispatchOrQueueProbe(ctx, input) {
      return dispatchOrQueue(ctx, {
        executionId: input.executionId,
        turnId: input.turnId,
        slotId: input.slotId,
        actionCode: 'web.probe',
        taskTitle: `网页探测：${input.url.slice(0, 80)}`,
        args: { url: input.url },
        allowOfflineQueue: input.allowOfflineQueue,
      });
    },

    async dispatchOrQueueApproved(ctx, input) {
      return dispatchOrQueue(ctx, {
        executionId: input.executionId,
        turnId: input.turnId,
        slotId: input.slotId,
        actionCode: input.actionCode,
        taskTitle: String(input.args['title'] ?? '知乎图文执行'),
        args: input.args,
        allowOfflineQueue: true,
      });
    },

    async assertSlotAccessible(ctx, slotId) {
      await loadAccessibleSlotAndDevice(ctx, slotId);
    },

    async getSlotDisplayMeta(ctx, slotId) {
      try {
        const { device, slot, storeName } = await loadAccessibleSlotAndDevice(ctx, slotId);
        return { deviceName: device.deviceName, accountLabel: slot.accountLabel, storeName };
      } catch {
        return null;
      }
    },
  };
}
