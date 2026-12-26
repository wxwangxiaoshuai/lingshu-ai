import type { DesktopHandsGatewayPort } from '@lingshu/agent-runtime';
import {
  createDesktopSlotSelector,
  type DesktopSlotSelector,
} from '@lingshu/core-domains/agent-ops';
import {
  desktopRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  createLogger,
  IdFactory,
  RedisKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type DesktopSlotId,
  type ErrorCode,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';
import type { DesktopDispatchResult, DesktopPackDispatcherPort } from '../system-packs/open-desktop.pack.js';

const logger = createLogger('desktop-pack-dispatcher');
const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
const OFFLINE_QUEUE_MAX_PER_DEVICE = 20;
const RUNNING_TIMEOUT_MS = 15 * 60 * 1000;

const GEO_PROBE_QUOTA_BY_PLAN: Readonly<
  Record<PlanCode, { readonly mode: 'TRIAL_TOTAL' | 'DAILY'; readonly limit: number }>
> = {
  TRIAL: { mode: 'TRIAL_TOTAL', limit: 3 },
  LITE: { mode: 'DAILY', limit: 10 },
  PRO: { mode: 'DAILY', limit: 30 },
  ENTERPRISE: { mode: 'DAILY', limit: 100 },
};

/** 北京时间自然日 YYYY-MM-DD（避免 UTC 00:00 导致北京时间 08:00 才重置） */
export function formatShanghaiYmd(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export async function reserveRealtimeGeoProbeQuota(
  redis: Pick<RedisHandle['client'], 'incr' | 'expire' | 'decr'>,
  tenantId: TenantId,
  rawPlanCode?: PlanCode,
  now: Date = new Date(),
): Promise<
  | { readonly allowed: true; readonly key: string }
  | { readonly allowed: false; readonly limit: number; readonly isTrial: boolean }
> {
  const planCode: PlanCode = rawPlanCode ?? 'TRIAL';
  const rule = GEO_PROBE_QUOTA_BY_PLAN[planCode] ?? GEO_PROBE_QUOTA_BY_PLAN.TRIAL;
  const key =
    rule.mode === 'TRIAL_TOTAL'
      ? RedisKeys.desktopGeoProbeTrialQuota(tenantId)
      : RedisKeys.desktopGeoProbeDailyQuota(tenantId, formatShanghaiYmd(now));
  const ttlSec = rule.mode === 'TRIAL_TOTAL' ? 90 * 86_400 : 48 * 3_600;

  const used = await redis.incr(key);
  if (used === 1) {
    await redis.expire(key, ttlSec);
  }
  if (used > rule.limit) {
    await redis.decr(key);
    return { allowed: false, limit: rule.limit, isTrial: rule.mode === 'TRIAL_TOTAL' };
  }
  return { allowed: true, key };
}

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

export interface DesktopPackDispatcherDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly handsGateway: DesktopHandsGatewayPort;
  readonly slotSelector?: DesktopSlotSelector;
}

/**
 * AI 总管家 open_desktop 能力包派发适配器：
 * - 在线且未暂停：经跨实例 RedisDesktopHandsGateway 同步派发并等待 5s hands.ack；
 * - 离线且允许离线队列（后台定时托管/L2 已审批任务）：落库 24h 有界 QUEUED_OFFLINE（单设备上限 20 条）；
 * - 离线且实时对话探测：直接抛 DESKTOP_OFFLINE 原位拦截。
 */
export function createDesktopPackDispatcherAdapter(deps: DesktopPackDispatcherDeps): DesktopPackDispatcherPort {
  const slotSelector = deps.slotSelector ?? createDesktopSlotSelector({ db: deps.db, redis: deps.redis });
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
      readonly actionCode: 'web.probe' | 'zhihu.article' | 'content.search' | 'content.inspect' | 'geo.probe.batch';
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

    async dispatchIntelAction(ctx, input) {
      return dispatchOrQueue(ctx, {
        executionId: input.executionId,
        turnId: input.turnId,
        slotId: input.slotId,
        actionCode: input.actionCode,
        taskTitle: input.taskTitle,
        args: input.args,
        allowOfflineQueue: false,
      });
    },

    selectSlot(ctx, input) {
      return slotSelector.selectSlot(ctx, input);
    },

    checkAndReserveGeoProbeQuota(ctx) {
      return reserveRealtimeGeoProbeQuota(deps.redis, ctx.tenantId, ctx.entitlements?.planCode);
    },

    async refundGeoProbeQuota(key) {
      await deps.redis.decr(key).catch((err) => {
        logger.warn({ key, err }, '回补 AI 搜店真机实测日频控计数失败');
      });
    },

    async findExecutionResultData(ctx, executionId) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const byLedger = await desktopRepository.findLatestExecutionByLedgerId(tx, ctx.tenantId, executionId);
        if (byLedger) return byLedger;
        return desktopRepository.findExecutionById(tx, ctx.tenantId, executionId as never);
      });
      if (!row) return null;
      return {
        argsJson: row.argsJson ?? null,
        resultJson: row.resultJson ?? null,
      };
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
