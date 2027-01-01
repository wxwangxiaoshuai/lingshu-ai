import crypto from 'node:crypto';
import {
  AppError,
  IdFactory,
  RedisKeys,
  VIRAL_DESKTOP_TIMEOUTS_MS,
  type DesktopDeviceId,
  type DesktopPlatform,
  type DesktopSlotId,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type ViralPlatform,
  type ViralPublishItemId,
  type ViralRadarItemId,
} from '@lingshu/shared';
import { desktopRepository, viralRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import {
  createDesktopSlotSelector,
  type DesktopSlotSelector,
} from '../agent-ops/desktop-slot-selector.js';
import { evaluateKeywordHighPotential } from './domain/radar-scoring.js';
import { calculateUsageMetering } from '@lingshu/billing';
import type { PricingService } from '../catalog-pricing/pricing.service.js';
import type { MeteringService } from '../catalog-pricing/metering.service.js';
import { toPricingMeterRuleSnapshot } from '../catalog-pricing/domain/catalog-pricing.types.js';
import type { ViralCreditSettlementPort, ViralHandsPort } from './ports.js';

export interface ViralDesktopHandsGatewayLike {
  sendDispatch(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly idempotencyKey: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly timeoutMs?: number;
    },
  ): Promise<{ readonly accepted: boolean; readonly errorMessage?: string }>;
}

export interface ViralWebSearchLike {
  search(input: { readonly query: string; readonly limit?: number }): Promise<{
    readonly items: ReadonlyArray<{ readonly title: string; readonly url: string; readonly snippet: string }>;
  }>;
}

const PUBLISH_ACTION_BY_PLATFORM: Record<ViralPlatform, string> = {
  douyin: 'douyin.video',
  wechat_channels: 'wechat_channels.video',
  xiaohongshu: 'xhs.publish_note',
  wechat_mp: 'wechat_mp.article',
  toutiao: 'toutiao.article',
};

/**
 * 将 935 DesktopHandsGateway 适配为 931 追爆桌面端发布、互动回采与对标账号巡检派发器（R2-P0-3）
 */
export function createViralDesktopDispatchAdapter(deps: {
  readonly db: LingShuDb;
  readonly redis: {
    get(key: string): Promise<string | null>;
    mget?(...keys: string[]): Promise<Array<string | null>>;
  };
  readonly handsGateway: ViralDesktopHandsGatewayLike;
  readonly slotSelector?: DesktopSlotSelector;
  readonly logger?: Logger;
}) {
  const slotSelector =
    deps.slotSelector ??
    createDesktopSlotSelector({
      db: deps.db,
      redis: {
        mget: (...keys: string[]) =>
          deps.redis.mget
            ? deps.redis.mget(...keys)
            : Promise.all(keys.map((k) => deps.redis.get(k))),
      },
    });
  async function resolveSlotDevice(
    tenantId: TenantId,
    slotId: DesktopSlotId,
  ): Promise<{
    readonly deviceId: DesktopDeviceId;
    readonly slotId: DesktopSlotId;
    readonly online: boolean;
    readonly ownerUserId: UserId;
  } | null> {
    const info = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const slot = await desktopRepository.findSlotById(tx, tenantId, slotId);
      if (!slot) return null;
      const dev = await desktopRepository.findDeviceById(tx, tenantId, slot.deviceId as DesktopDeviceId);
      if (!dev || dev.status !== 'ACTIVE' || dev.paused) return null;
      return { slot, dev };
    });
    if (!info) return null;
    const online = Boolean(await deps.redis.get(RedisKeys.desktopOnline(tenantId, info.dev.id)));
    return {
      deviceId: info.dev.id as DesktopDeviceId,
      slotId: info.slot.id as DesktopSlotId,
      online,
      ownerUserId: info.dev.boundByUserId as UserId,
    };
  }

  const dispatchPublishExecution: NonNullable<ViralHandsPort['dispatchPublishExecution']> = async (
    tenantId,
    input,
  ) => {
    const target = await resolveSlotDevice(tenantId, input.accountSlotId);
    if (!target) {
      throw AppError.desktopOffline('目标桌面账号槽位所属设备不可用或已暂停');
    }
    const executionId = IdFactory.agentLedgerEntry();
    const actionCode = PUBLISH_ACTION_BY_PLATFORM[input.platform] ?? 'douyin.video';
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: input.storeId,
      userId: input.authorizerUserId,
      role: 'store_manager',
    };
    const ack = await deps.handsGateway.sendDispatch(ctx, {
      executionId,
      turnId: '',
      idempotencyKey: `viral_pub_exec:${input.publishItemId}`,
      toolName: actionCode,
      args: {
        deviceId: target.deviceId,
        slotId: target.slotId,
        storeId: input.storeId,
        actionCode,
        publishItemId: input.publishItemId,
        taskTitle: `追爆发布 · ${input.platform} · ${input.title.slice(0, 24)}`,
        title: input.title,
        bodyText: input.bodyText,
        hashtags: [...input.hashtags],
        contentFormat: input.contentFormat,
        videoFileId: input.videoFileId,
        coverFileId: input.coverFileId,
        allowOfflineQueue: true,
      },
      timeoutMs: VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD,
    });
    return { desktopExecutionId: executionId, dispatched: ack.accepted && target.online };
  };

  async function dispatchMetricsCollect(
    tenantId: TenantId,
    input: {
      readonly publishItemId: ViralPublishItemId;
      readonly storeId: StoreId;
      readonly accountSlotId: DesktopSlotId;
      readonly platform: ViralPlatform;
      readonly windowType: '24H' | '72H' | '168H' | 'MANUAL';
      readonly platformWorkId?: string | null;
      readonly publishedUrl?: string | null;
    },
  ): Promise<{ readonly dispatched: boolean; readonly executionId: string | null }> {
    const target = await resolveSlotDevice(tenantId, input.accountSlotId);
    if (!target) return { dispatched: false, executionId: null };
    const executionId = IdFactory.agentLedgerEntry();
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: input.storeId,
      userId: target.ownerUserId,
      role: 'store_manager',
    };
    const ack = await deps.handsGateway.sendDispatch(ctx, {
      executionId,
      turnId: '',
      idempotencyKey: `viral_metrics:${input.publishItemId}:${input.windowType}:${Math.floor(Date.now() / 60_000)}`,
      toolName: 'viral.metrics_collect',
      args: {
        deviceId: target.deviceId,
        slotId: target.slotId,
        storeId: input.storeId,
        actionCode: 'viral.metrics_collect',
        publishItemId: input.publishItemId,
        platform: input.platform,
        windowType: input.windowType,
        platformWorkId: input.platformWorkId ?? null,
        publishedUrl: input.publishedUrl ?? null,
        taskTitle: `追爆互动回采 · ${input.platform} · ${input.windowType}`,
        allowOfflineQueue: true,
      },
      timeoutMs: VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD,
    });
    return { dispatched: ack.accepted, executionId };
  }

  async function dispatchBenchmarkSweep(
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly platform: ViralPlatform;
      readonly targetValue: string;
      readonly monitorId: string;
    },
  ): Promise<{ readonly dispatched: boolean; readonly executionId: string | null }> {
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: input.storeId,
      userId: 'usr_system_viral' as UserId,
      role: 'store_manager',
    };
    // 925 D-02：统一复用 DesktopSlotSelector，传入 allowOffline=true 支撑离线入 24h 队列
    const selected = await slotSelector.selectSlot(ctx, {
      purpose: 'viral_sweep',
      preferredPlatform: input.platform as DesktopPlatform,
      allowOffline: true,
    });
    if (!selected.matched) return { dispatched: false, executionId: null };
    const executionId = IdFactory.agentLedgerEntry();
    const ack = await deps.handsGateway.sendDispatch(ctx, {
      executionId,
      turnId: '',
      idempotencyKey: `viral_sweep:${input.monitorId}:${Math.floor(Date.now() / 3_600_000)}`,
      toolName: 'viral.benchmark_sweep',
      args: {
        deviceId: selected.deviceId,
        slotId: selected.slotId,
        storeId: input.storeId,
        actionCode: 'viral.benchmark_sweep',
        monitorId: input.monitorId,
        platform: input.platform,
        targetValue: input.targetValue,
        taskTitle: `对标账号巡检 · ${input.targetValue.slice(0, 20)}`,
        allowOfflineQueue: true,
      },
      timeoutMs: VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD,
    });
    return { dispatched: ack.accepted, executionId };
  }

  return { dispatchPublishExecution, dispatchMetricsCollect, dispatchBenchmarkSweep };
}

/**
 * 946 追爆行业关键词与对标账号真实巡检执行器（R2-P0-5）：
 * - 关键词走 open_web (webSearchProvider) 检索并落库去重；
 * - 对标账号走桌面端低频巡检；
 * - 通过 claimRadarBroadcast 原子抢占首次高潜播报权，仅统计本次新发现高潜条数，绝不重复播报历史记录。
 */
export function createViralBenchmarkSweepExecutor(deps: {
  readonly db: LingShuDb;
  readonly webSearchProvider?: ViralWebSearchLike;
  readonly dispatchBenchmarkSweep?: ReturnType<typeof createViralDesktopDispatchAdapter>['dispatchBenchmarkSweep'];
  readonly logger?: Logger;
}) {
  return async function runViralBenchmarkSweep(input: {
    readonly ctx: TenantContext;
    readonly storeId?: StoreId | null;
  }): Promise<{
    readonly newHighPotentialCount: number;
    readonly summaryText: string;
    readonly bullets: readonly string[];
  }> {
    const { ctx } = input;
    const scopedStoreId =
      ctx.role === 'tenant_owner' ? (input.storeId ?? ctx.storeId ?? null) : (ctx.storeId ?? null);

    const monitors = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      viralRepository.listMonitors(tx, ctx.tenantId, scopedStoreId),
    );
    const activeMonitors = monitors.filter((m) => m.status === 'ACTIVE');
    if (activeMonitors.length === 0) {
      return {
        newHighPotentialCount: 0,
        summaryText: '当前暂无启用中的行业关键词或对标账号，已跳过巡检',
        bullets: [],
      };
    }

    const keywordMonitors = activeMonitors.filter((m) => m.monitorType === 'KEYWORD');
    const accountMonitors = activeMonitors.filter((m) => m.monitorType === 'BENCHMARK_ACCOUNT');
    const touchedHighPotential: Array<{ readonly id: ViralRadarItemId; readonly title: string }> = [];
    let desktopDispatched = 0;

    // 1. 行业关键词：云端 open_web 检索并评估高潜后写入 viral_radar_items
    if (deps.webSearchProvider && keywordMonitors.length > 0) {
      for (const mon of keywordMonitors.slice(0, 10)) {
        try {
          const searchRes = await deps.webSearchProvider.search({
            query: `${mon.targetValue} 爆款 短视频 笔记`,
            limit: 3,
          });
          if (searchRes.items.length === 0) continue;
          const distinctOrigins = new Set(
            searchRes.items.map((h) => {
              try {
                return new URL(h.url).hostname;
              } catch {
                return h.url.slice(0, 32);
              }
            }),
          ).size;
          const resolvedPlatform: ViralPlatform = mon.platform ?? 'douyin';
          const upserted = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const list: Array<{ id: ViralRadarItemId; title: string; isHighPotential: boolean }> = [];
            for (const hit of searchRes.items) {
              const dedupKey = `${resolvedPlatform}:${crypto.createHash('sha256').update(hit.url).digest('hex').slice(0, 24)}`;
              const evalRes = evaluateKeywordHighPotential({
                hasVerifiableUrlAndTime: Boolean(hit.url),
                publishedWithin7d: true,
                industryMatched: true,
                keywordMatched:
                  hit.title.includes(mon.targetValue) || hit.snippet.includes(mon.targetValue),
                onPublicHotList: false,
                distinctIndependentOrigins: distinctOrigins,
              });
              const row = await viralRepository.upsertRadarItem(tx, ctx.tenantId, {
                id: IdFactory.viralRadarItem(),
                tenantId: ctx.tenantId,
                storeId: mon.storeId,
                monitorId: mon.id,
                sourceType: 'RADAR_KEYWORD',
                platform: resolvedPlatform,
                canonicalDedupKey: dedupKey,
                title: hit.title.slice(0, 120),
                authorName: '公开热点',
                sourceUrl: hit.url,
                metricsJson: { snippet: hit.snippet.slice(0, 200), distinctOrigins },
                isHighPotential: evalRes.isHighPotential,
                highPotentialReason: evalRes.reason,
                status: 'NEW',
              });
              list.push({ id: row.id as ViralRadarItemId, title: row.title, isHighPotential: row.isHighPotential });
            }
            return list;
          });
          for (const item of upserted) {
            if (item.isHighPotential) touchedHighPotential.push({ id: item.id, title: item.title });
          }
        } catch (err) {
          deps.logger?.warn({ err, tenantId: ctx.tenantId, monitorId: mon.id }, '追爆关键词巡检单项失败，已继续');
        }
      }
    }

    // 2. 对标账号：桌面端低频拟人巡检派发
    if (deps.dispatchBenchmarkSweep && accountMonitors.length > 0) {
      for (const mon of accountMonitors.slice(0, 10)) {
        try {
          const res = await deps.dispatchBenchmarkSweep(ctx.tenantId, {
            storeId: mon.storeId as StoreId,
            platform: mon.platform ?? 'douyin',
            targetValue: mon.targetValue,
            monitorId: mon.id,
          });
          if (res.dispatched) desktopDispatched += 1;
        } catch (err) {
          deps.logger?.warn({ err, tenantId: ctx.tenantId, monitorId: mon.id }, '对标账号桌面巡检派发失败，已跳过');
        }
      }
    }

    // 3. 原子抢占未播报高潜条目的首次播报权，严禁把历史已播报条目重复计入 newHighPotentialCount
    const candidateIds = touchedHighPotential.map((i) => i.id);
    const newlyClaimedCount =
      candidateIds.length > 0
        ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            viralRepository.claimRadarBroadcast(tx, ctx.tenantId, candidateIds),
          )
        : 0;

    return {
      newHighPotentialCount: newlyClaimedCount,
      summaryText: `已完成 ${keywordMonitors.length} 个行业词与 ${accountMonitors.length} 个对标账号巡检（桌面派发 ${desktopDispatched} 项），新发现 ${newlyClaimedCount} 条高潜爆款`,
      bullets: newlyClaimedCount > 0 ? touchedHighPotential.slice(0, 3).map((i) => i.title) : [],
    };
  };
}

/**
 * 追爆中心统一只读积分余额门禁适配器（apps/api 与 apps/agent-worker 共享）：
 * 强制走 getSpendableSummary，同时校验账户 FROZEN 状态与退款暂停桶净额。
 */
export function createViralCreditGateAdapter(
  creditQueryPort: Pick<import('../credit/credit-query.port.js').CreditQueryPort, 'getSpendableSummary'>,
): import('./ports.js').ViralCreditGatePort {
  return {
    async getSpendablePoints(ctx) {
      const spendable = await creditQueryPort.getSpendableSummary(ctx);
      if (spendable.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '当前积分账户已冻结，暂不可消耗积分',
        });
      }
      return spendable.spendableNetAvailablePoints;
    },
  };
}

/**
 * 931/900 追爆中心统一计量结算适配器（apps/api 与 apps/agent-worker 共享，消除重复手写）：
 * 实时读取 pricing_meters，支持改价、套餐折扣、真实 COGS 记录与 PLATFORM_ABSORBED 0 分跳过 Hold。
 */
export function createViralMeteringSettlementAdapter(deps: {
  readonly pricingService: Pick<PricingService, 'getActiveMeterByKey'>;
  readonly meteringService: Pick<MeteringService, 'estimateAndHold' | 'settleCommit' | 'releaseHold'>;
}): ViralCreditSettlementPort {
  return {
    async estimatePoints(ctx, input) {
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') return 0;
      const calc = calculateUsageMetering({
        rule: toPricingMeterRuleSnapshot(rule),
        usage: { mode: 'FLAT_UNIT', quantity: input.quantity ?? 1 },
        occurredAt: new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      return calc.points;
    },
    async reserveHold(ctx, input) {
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
        return { holdId: null };
      }
      const quantity = input.quantity ?? 1;
      const held = await deps.meteringService.estimateAndHold(ctx, {
        meterKey: input.meterKey,
        estimatedUsage: { mode: 'FLAT_UNIT', quantity },
        idempotencyKey: input.idempotencyKey,
        bizRefId: input.idempotencyKey,
      });
      return { holdId: held.holdId };
    },
    async settleHold(ctx, input) {
      await deps.meteringService.settleCommit(ctx, {
        holdId: input.holdId as import('@lingshu/shared').HoldId,
        actualUsage: { mode: 'FLAT_UNIT', quantity: input.quantity ?? 1 },
      });
    },
    async releaseHold(ctx, input) {
      await deps.meteringService.releaseHold(ctx, {
        holdId: input.holdId as import('@lingshu/shared').HoldId,
        failureReason: input.reason,
        forceCancel: true,
      });
    },
  };
}
