import {
  AppError,
  ASYNC_WORKLOAD_JOB_NAMES,
  buildFreshDeliveryId,
  COMPLIANCE_LIMITS,
  IdFactory,
  JOB_QUEUES,
  RedisKeys,
  TENANT_INDUSTRY_LABELS,
  type ComplianceChannel,
  type ComplianceWordId,
  type DesktopDeviceId,
  type DesktopPlatform,
  type DesktopProbeEngine,
  type DesktopSlotId,
  type GeoSyndicateChannel,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
  type TenantSubIndustry,
  type UserId,
} from '@lingshu/shared';
import {
  complianceEvolutionRepository,
  complianceRepository,
  desktopRepository,
  geoRepository,
  storeRepository,
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type ComplianceGuardService,
  type DfaRuleEntry,
} from '@lingshu/compliance';
import type { RedisHandle } from '@lingshu/redis';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { PricingService } from '../catalog-pricing/pricing.service.js';
import type { MeteringService } from '../catalog-pricing/metering.service.js';
import { toPricingMeterRuleSnapshot } from '../catalog-pricing/domain/catalog-pricing.types.js';
import { calculateUsageMetering } from '@lingshu/billing';
import type {
  GeoBusinessProfileReaderPort,
  GeoComplianceCheckPort,
  GeoCreditDeductPort,
  GeoCreditPrecheckPort,
  GeoDesktopDispatchPort,
  GeoJobEnqueuePort,
} from './ports.js';

const PROBE_ENGINE_ACTION_MAP: Readonly<Record<DesktopProbeEngine, string>> = {
  DOUBAO: 'geo.probe.doubao',
  DEEPSEEK: 'geo.probe.deepseek',
  YUANBAO: 'geo.probe.yuanbao',
};

const SYNDICATE_CHANNEL_ACTION_MAP: Readonly<Record<Exclude<GeoSyndicateChannel, 'MANUAL_PACK'>, string>> = {
  ZHIHU: 'zhihu.article',
  BAIJIAHAO: 'baijiahao.article',
  WECHAT_MP: 'wechat_mp.article',
  TOUTIAO: 'toutiao.article',
  XIAOHONGSHU: 'xiaohongshu.note',
  SOHU: 'sohu.article',
  DOUYIN_IMAGETEXT: 'douyin.imagetext',
};

const SYNDICATE_CHANNEL_PLATFORM_MAP: Readonly<Record<Exclude<GeoSyndicateChannel, 'MANUAL_PACK'>, DesktopPlatform>> = {
  ZHIHU: 'zhihu',
  BAIJIAHAO: 'baijiahao',
  WECHAT_MP: 'wechat_mp',
  TOUTIAO: 'toutiao',
  XIAOHONGSHU: 'xiaohongshu',
  SOHU: 'sohu',
  DOUYIN_IMAGETEXT: 'douyin',
};

const BACKFILL_CHANNEL_ACTION_MAP: Readonly<Record<'XIAOHONGSHU' | 'DOUYIN_IMAGETEXT', string>> = {
  XIAOHONGSHU: 'xiaohongshu.backfill_url',
  DOUYIN_IMAGETEXT: 'douyin.backfill_url',
};

function mapGeoChannelToComplianceChannel(channel?: GeoSyndicateChannel): ComplianceChannel {
  if (channel === 'XIAOHONGSHU') return 'XIAOHONGSHU';
  if (channel === 'DOUYIN_IMAGETEXT') return 'DOUYIN';
  return 'GENERAL';
}

/** 将 980 ComplianceGuardService 适配为 GEO 合规检查端口（933 透传 industry 与 channel 激活反导流硬闸门） */
export function createGeoComplianceAdapter(guardService: ComplianceGuardService): GeoComplianceCheckPort {
  return {
    async checkFields(ctx, fields, options) {
      const nonEmptyFields: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === 'string' && v.trim().length > 0) nonEmptyFields[k] = v;
      }
      if (Object.keys(nonEmptyFields).length === 0) {
        return { passed: true, blockCount: 0, reasons: [] };
      }
      const res = await guardService.checkFields(ctx, {
        channel: mapGeoChannelToComplianceChannel(options?.channel),
        industry: options?.industry,
        scene: 'public_publish',
        fields: nonEmptyFields,
      });
      const reasons: string[] = [];
      if (res.aiDisclosureCheck?.reason) reasons.push(res.aiDisclosureCheck.reason);
      for (const f of res.fields) {
        for (const h of f.hits) {
          if (h.severity === 'BLOCK') {
            reasons.push(
              h.category === 'ANTI_DIVERSION'
                ? `字段 ${f.fieldPath} 触发平台反导流拦截「${h.matchedText}」`
                : `字段 ${f.fieldPath} 命中违禁词「${h.word}」`,
            );
          }
        }
      }
      return {
        passed: res.decision !== 'BLOCK',
        blockCount: res.blockCount,
        reasons,
      };
    },
  };
}

/** 基于 PG 980 词库与 Redis 版本化快照构建真实合规检查端口（供 job-worker 与兜底场景复用） */
export function createPgGeoComplianceCheckPort(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly logger: Logger;
}): GeoComplianceCheckPort {
  return createGeoComplianceAdapter(createPgFieldGuard(deps));
}

export function createPgFieldGuard(deps:{db:LingShuDb;redis:RedisHandle['client'];logger:Logger}) {
  const snapshotCache = createVersionedSnapshotCache({
    redis: deps.redis,
    logger: deps.logger,
    loader: {
      async load(input) {
        return withTenantTransaction(deps.db, input.tenantId, async (tx) => {
          const [entries, evolvedReplacements, policy] = await Promise.all([
            complianceRepository.loadEffectiveWordEntries(tx, input.tenantId, input.industry, input.channel),
            complianceEvolutionRepository.loadActiveEvolvedReplacements(tx, input.tenantId),
            complianceRepository.getTenantPolicy(tx, input.tenantId),
          ]);
          const nowMs = Date.now();
          const rules: DfaRuleEntry[] = [];
          const activeWhitelist = new Set<string>();
          for (const row of entries) {
            if (row.layer === 'TENANT_WHITELIST') {
              if (!row.expiresAt || row.expiresAt.getTime() > nowMs) activeWhitelist.add(row.normalizedWord);
              continue;
            }
            rules.push({
              wordId: row.id as ComplianceWordId,
              word: row.word,
              normalizedWord: row.normalizedWord,
              matchMode: row.matchMode,
              safePhrases: Array.isArray(row.safePhrases) ? row.safePhrases : [],
              severity: row.severity,
              allowTenantWhitelist: row.allowTenantWhitelist,
              layer: row.layer,
              category: row.category,
              legalBasis: row.legalBasis,
              suggestedReplacement: row.suggestedReplacement,
            });
          }
          return {
            rules,
            activeWhitelist,
            evolvedReplacements,
            reachStartMinute: policy?.reachStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
            reachEndMinute: policy?.reachEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE,
          };
        });
      },
    },
  });
  const guardService = createComplianceGuardService({ snapshotCache, logger: deps.logger });
  return guardService;
}

/** 云端快检动态计量适配器（真实读取 pricing_meters.geo.probe，支持改价、套餐折扣、执行前 Hold 与 PLATFORM_ABSORBED） */
export function createGeoMeteringCreditAdapter(deps: {
  readonly pricingService: Pick<PricingService, 'getActiveMeterByKey'>;
  readonly meteringService: Pick<MeteringService, 'meterAndConsume'> &
    Partial<Pick<MeteringService, 'estimateAndHold' | 'settleCommit' | 'releaseHold'>>;
}): GeoCreditDeductPort {
  const hasHoldCapability = Boolean(
    deps.meteringService.estimateAndHold && deps.meteringService.settleCommit && deps.meteringService.releaseHold,
  );
  return {
    async estimateCloudProbePoints(ctx, keywordCount) {
      if (keywordCount <= 0) return 0;
      const rule = await deps.pricingService.getActiveMeterByKey('geo.probe');
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') return 0;
      const calc = calculateUsageMetering({
        rule: toPricingMeterRuleSnapshot(rule),
        usage: { mode: 'FLAT_UNIT', quantity: keywordCount },
        occurredAt: new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      return calc.points;
    },
    ...(hasHoldCapability
      ? {
          async reserveCloudProbeHold(ctx: TenantContext, input: { readonly keywordCount: number; readonly idempotencyKey: string }) {
            if (input.keywordCount <= 0) return { holdId: null, estimatedPoints: 0 };
            const rule = await deps.pricingService.getActiveMeterByKey('geo.probe');
            if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
              return { holdId: null, estimatedPoints: 0 };
            }
            const held = await deps.meteringService.estimateAndHold!(ctx, {
              meterKey: 'geo.probe',
              estimatedUsage: { mode: 'FLAT_UNIT', quantity: input.keywordCount },
              idempotencyKey: input.idempotencyKey,
              bizRefId: input.idempotencyKey,
            });
            return { holdId: held.holdId, estimatedPoints: held.estimatedPoints };
          },
          async settleCloudProbeHold(ctx: TenantContext, input: { readonly holdId: string; readonly keywordCount: number }) {
            await deps.meteringService.settleCommit!(ctx, {
              holdId: input.holdId as import('@lingshu/shared').HoldId,
              actualUsage: { mode: 'FLAT_UNIT', quantity: input.keywordCount },
            });
          },
          async releaseCloudProbeHold(ctx: TenantContext, input: { readonly holdId: string; readonly reason: string }) {
            await deps.meteringService.releaseHold!(ctx, {
              holdId: input.holdId as import('@lingshu/shared').HoldId,
              failureReason: input.reason,
              forceCancel: true,
            });
          },
        }
      : {}),
    async chargeCloudProbePoints(ctx, input) {
      if (input.keywordCount <= 0) return;
      const rule = await deps.pricingService.getActiveMeterByKey('geo.probe');
      // 平台承担策略：不写入 0 分流水，直接放行
      if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') return;
      await deps.meteringService.meterAndConsume(ctx, {
        meterKey: 'geo.probe',
        actualUsage: { mode: 'FLAT_UNIT', quantity: input.keywordCount },
        idempotencyKey: input.idempotencyKey,
        meta: { keywordCount: input.keywordCount },
      });
    },
  };
}

/** 云端快检真实扣费适配器（仅作未装配 catalogPricingCenter 时的兜底） */
export function createGeoCreditDeductAdapter(
  service: Pick<import('../credit/credit.service.js').CreditService, 'consumeDirect'>,
): GeoCreditDeductPort {
  return {
    async chargeCloudProbePoints(ctx, input) {
      const points = input.points ?? 5 * input.keywordCount;
      if (points <= 0) return;
      await service.consumeDirect(ctx, {
        points,
        meterKey: 'geo.probe',
        idempotencyKey: input.idempotencyKey,
        costCnyMicros: 15000 * input.keywordCount,
        storeId: ctx.storeId,
        actorId: ctx.userId,
        meta: { keywordCount: input.keywordCount },
      });
    },
  };
}

/** 将 CreditQueryPort 适配为 GEO 最前置只读积分预检端口（同时校验账户 FROZEN 与退款暂停桶） */
export function createGeoCreditPrecheckAdapter(creditQueryPort: CreditQueryPort): GeoCreditPrecheckPort {
  return {
    async assertSufficientPoints(tenantIdOrCtx, requiredPoints) {
      if (requiredPoints <= 0) return;
      if (typeof tenantIdOrCtx !== 'string') {
        const spendable = await creditQueryPort.getSpendableSummary(tenantIdOrCtx);
        if (spendable.status === 'FROZEN') {
          throw AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '当前积分账户已冻结，暂不可消耗积分',
          });
        }
        if (spendable.spendableNetAvailablePoints < requiredPoints) {
          throw new AppError({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            action: 'TOPUP_CREDITS',
            message: `可用能量点不足（本次预计需 ${requiredPoints} 点，当前可用 ${spendable.spendableNetAvailablePoints} 点）`,
            meta: { requiredPoints, availablePoints: spendable.spendableNetAvailablePoints },
          });
        }
        return;
      }
      const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantIdOrCtx);
      if (summary.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '当前积分账户已冻结，暂不可消耗积分',
        });
      }
      if (summary.signedNetAvailablePoints < requiredPoints) {
        throw new AppError({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          action: 'TOPUP_CREDITS',
          message: `可用能量点不足（需要 ${requiredPoints} 点，当前可用 ${summary.signedNetAvailablePoints} 点）`,
          meta: { requiredPoints, availablePoints: summary.signedNetAvailablePoints },
        });
      }
    },
  };
}

/** 将 BullMQ JobQueuePort 适配为 GEO 异步结算、错峰排队与二次回查入队端口 */
export function createGeoJobEnqueueAdapter(
  queuePort: import('@lingshu/shared').JobQueuePort,
): GeoJobEnqueuePort {
  return {
    async enqueueDesktopExecSettled(payload) {
      const dedupSuffix = payload.probeResultId ?? payload.desktopExecutionId ?? Date.now();
      const idempotencyKey = `geo_settled_${payload.tenantId}_${dedupSuffix}_${payload.terminalClass}`;
      await queuePort.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.GEO_DESKTOP_EXEC_SETTLED,
        {
          tenantId: payload.tenantId,
          traceId: IdFactory.trace(),
          idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: payload as unknown as Record<string, unknown>,
        },
      );
    },

    async enqueueDelayedSyndicateDispatch(payload) {
      await queuePort.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_DELAYED_DISPATCH,
        {
          tenantId: payload.tenantId,
          traceId: IdFactory.trace(),
          idempotencyKey: payload.idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: {
            tenantId: payload.tenantId,
            contentId: payload.contentId,
            scheduleNonce: payload.scheduleNonce,
            actorUserId: payload.actorUserId,
            actorRole: payload.actorRole,
            actorStoreId: payload.actorStoreId ?? null,
          },
        },
        { delayMs: Math.max(0, payload.delayMs) },
      );
    },

    async enqueueBackfillUrl(payload) {
      await queuePort.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.GEO_SYNDICATE_BACKFILL_URL,
        {
          tenantId: payload.tenantId,
          traceId: IdFactory.trace(),
          idempotencyKey: payload.idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: {
            tenantId: payload.tenantId,
            contentId: payload.contentId,
            attempt: payload.attempt,
          },
        },
        { delayMs: Math.max(0, payload.delayMs) },
      );
    },
  };
}

export interface GeoDesktopHandsGatewayLike {
  sendDispatch(
    ctx: TenantContext,
    payload: {
      readonly executionId: string;
      readonly turnId: string;
      readonly idempotencyKey: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly timeoutMs: number;
    },
  ): Promise<{ readonly accepted: boolean; readonly errorCode?: string; readonly errorMessage?: string }>;
}

/** 将 935 DesktopHandsGateway 适配为 GEO 桌面端真探针、7 渠道寄生发布与二次回查派发端口 */
export function createGeoDesktopDispatchAdapter(deps: {
  readonly db: LingShuDb;
  readonly redis: { get(key: string): Promise<string | null> };
  readonly handsGateway: GeoDesktopHandsGatewayLike;
}): GeoDesktopDispatchPort {
  async function findDeviceAndSlot(
    tenantId: TenantId,
    platform?: DesktopPlatform,
    preferredSlotId?: DesktopSlotId | null,
  ): Promise<{
    readonly deviceId: DesktopDeviceId;
    readonly slotId?: DesktopSlotId;
    readonly online: boolean;
    readonly ownerUserId: UserId;
  } | null> {
    const { devices, slots } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const [d, s] = await Promise.all([
        desktopRepository.listDevices(tx, tenantId, { includeRevoked: false }),
        platform ? desktopRepository.listSlots(tx, tenantId, { platform }) : Promise.resolve([]),
      ]);
      return { devices: d, slots: s };
    });

    if (platform) {
      const matchedSlots = preferredSlotId
        ? slots.filter((s) => s.id === preferredSlotId)
        : slots.filter((s) => s.health === 'READY');
      for (const slot of matchedSlots) {
        const dev = devices.find((d) => d.id === slot.deviceId && !d.paused);
        if (!dev) continue;
        const online = Boolean(await deps.redis.get(RedisKeys.desktopOnline(tenantId, slot.deviceId)));
        if (online) {
          return {
            deviceId: slot.deviceId as DesktopDeviceId,
            slotId: slot.id as DesktopSlotId,
            online: true,
            ownerUserId: dev.boundByUserId as UserId,
          };
        }
      }
      // 离线候选（用于 allowOfflineQueue=true 时落盘 24h 待领队列）
      const fallbackSlot = matchedSlots[0];
      if (fallbackSlot) {
        const dev = devices.find((d) => d.id === fallbackSlot.deviceId);
        if (dev) {
          return {
            deviceId: fallbackSlot.deviceId as DesktopDeviceId,
            slotId: fallbackSlot.id as DesktopSlotId,
            online: false,
            ownerUserId: dev.boundByUserId as UserId,
          };
        }
      }
      return null;
    }

    for (const dev of devices) {
      if (dev.paused) continue;
      const raw = await deps.redis.get(RedisKeys.desktopOnline(tenantId, dev.id));
      if (raw) {
        return {
          deviceId: dev.id as DesktopDeviceId,
          online: true,
          ownerUserId: dev.boundByUserId as UserId,
        };
      }
    }
    return null;
  }

  function resolveDispatchCtx(tenantIdOrCtx: TenantId | TenantContext, fallbackUserId: UserId): TenantContext {
    if (typeof tenantIdOrCtx !== 'string') return tenantIdOrCtx;
    return {
      tenantId: tenantIdOrCtx,
      userId: fallbackUserId,
      role: 'store_manager',
      traceId: IdFactory.trace(),
    };
  }

  return {
    async dispatchProbeExecution(tenantId, input) {
      const target = await findDeviceAndSlot(tenantId);
      if (!target || !target.online) {
        throw AppError.desktopOffline('当前无在线桌面端设备，请先打开畅营家桌面端客户端');
      }
      const executionId = IdFactory.agentLedgerEntry();
      const actionCode = PROBE_ENGINE_ACTION_MAP[input.engine];
      const ack = await deps.handsGateway.sendDispatch(resolveDispatchCtx(tenantId, target.ownerUserId), {
        executionId,
        turnId: '',
        idempotencyKey: input.idempotencyKey,
        toolName: actionCode,
        args: {
          deviceId: target.deviceId,
          actionCode,
          taskTitle: `GEO 真探针 · ${input.engine} · ${input.keyword.slice(0, 24)}`,
          keyword: input.keyword,
          engine: input.engine,
          probeResultId: input.probeResultId,
        },
        timeoutMs: 15 * 60_000,
      });
      if (!ack.accepted) {
        throw AppError.of({
          code: 'DESKTOP_RPC_FAILED',
          httpStatus: 503,
          message: ack.errorMessage ?? '桌面端暂未受理探针任务',
          retryable: true,
        });
      }
      return { executionId, queuedOffline: false };
    },

    async dispatchSyndicatePublish(tenantIdOrCtx, input) {
      const tenantId = typeof tenantIdOrCtx === 'string' ? tenantIdOrCtx : tenantIdOrCtx.tenantId;
      const platform = SYNDICATE_CHANNEL_PLATFORM_MAP[input.channel];
      const target = await findDeviceAndSlot(tenantId, platform, input.targetSlotId);
      if (!target) {
        throw AppError.desktopOffline(`未找到已绑定的 ${platform} 桌面端账号槽位`);
      }

      const executionId = input.executionId;
      const actionCode = SYNDICATE_CHANNEL_ACTION_MAP[input.channel];
      const mode: 'PUBLISH' | 'DRAFT' =
        input.publishMode === 'AUTO_DRAFT' || input.publishMode === 'WECHAT_DRAFT_ONLY'
          ? 'DRAFT'
          : 'PUBLISH';
      const args: Record<string, unknown> = {
        deviceId: target.deviceId,
        slotId: target.slotId,
        actionCode,
        taskTitle: `GEO 分发 · ${input.channel} · ${input.title.slice(0, 24)}`,
        contentId: input.contentId,
        publishMode: input.publishMode,
        mode,
        title: input.title,
        bodyMarkdown: input.bodyMarkdown,
        ...(input.tags ? { tags: [...input.tags] } : {}),
        ...(input.mediaFileIds ? { mediaFileIds: [...input.mediaFileIds] } : {}),
      };

      if (!target.online) {
        if (!input.allowOfflineQueue) {
          throw AppError.desktopOffline(`目标 ${platform} 桌面端设备当前离线，可勾选离线待领队列自动执行`);
        }
        const ctx = resolveDispatchCtx(tenantIdOrCtx, target.ownerUserId);
        const execId = IdFactory.desktopExecution();
        const expiresAt = new Date(Date.now() + 24 * 3600_000);
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          desktopRepository.enqueueOfflineExecution(tx, tenantId, {
            id: execId,
            deviceId: target.deviceId,
            idempotencyKey: input.idempotencyKey,
            maxQueuePerDevice: 50,
            queuedExpiresAt: expiresAt,
            payload: {
              id: execId,
              ledgerEntryId: executionId,
              deviceId: target.deviceId,
              slotId: target.slotId ?? null,
              storeId: ctx.storeId ?? null,
              actionCode,
              dispatchMode: 'OFFLINE_QUEUE',
              taskTitle: `GEO 分发 · ${input.channel} · ${input.title.slice(0, 24)}`,
              argsJson: args,
              status: 'QUEUED_OFFLINE',
              idempotencyKey: input.idempotencyKey,
              queuedExpiresAt: expiresAt,
            },
          }),
        );
        return { executionId, queuedOffline: true, slotId: target.slotId };
      }

      const ctx = resolveDispatchCtx(tenantIdOrCtx, target.ownerUserId);
      const ack = await deps.handsGateway.sendDispatch(ctx, {
        executionId,
        turnId: '',
        idempotencyKey: input.idempotencyKey,
        toolName: actionCode,
        args,
        timeoutMs: 15 * 60_000,
      });
      if (!ack.accepted) {
        throw AppError.of({
          code: 'DESKTOP_RPC_FAILED',
          httpStatus: 503,
          message: ack.errorMessage ?? '桌面端暂未受理发布任务',
          retryable: true,
        });
      }
      return { executionId, queuedOffline: false, slotId: target.slotId };
    },

    async dispatchBackfillUrl(ctx, input) {
      const platform = SYNDICATE_CHANNEL_PLATFORM_MAP[input.channel];
      const target = await findDeviceAndSlot(ctx.tenantId, platform, input.targetSlotId);
      // 二次回查严格禁用离线队列：离线直接静默返回，由调用方推进下一档重试
      if (!target || !target.online) {
        return { executionId: input.executionId, dispatched: false, reason: 'DESKTOP_OFFLINE' };
      }
      const actionCode = BACKFILL_CHANNEL_ACTION_MAP[input.channel];
      const ack = await deps.handsGateway.sendDispatch(ctx, {
        executionId: input.executionId,
        turnId: '',
        idempotencyKey: input.idempotencyKey,
        toolName: actionCode,
        args: {
          deviceId: target.deviceId,
          slotId: target.slotId,
          actionCode,
          taskTitle: `GEO 直链回查 · ${input.channel} · 第 ${input.backfillAttempt} 轮`,
          contentId: input.contentId,
          expectedTitle: input.expectedTitle,
          backfillAttempt: input.backfillAttempt,
        },
        timeoutMs: 5 * 60_000,
      });
      return {
        executionId: input.executionId,
        dispatched: ack.accepted,
        reason: ack.accepted ? undefined : (ack.errorCode ?? 'DESKTOP_REJECTED'),
      };
    },
  };
}

/** 读取 947 租户与门店档案作为 GEO 首诊、一稿多态与 POI 体检的真实事实源 */
export function createGeoBusinessProfileReader(db: LingShuDb): GeoBusinessProfileReaderPort {
  return {
    async readStoreProfile(tenantId: TenantId, storeId?: StoreId | null) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [tenant, stores, pages] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listByTenant(tx, tenantId),
          geoRepository.listAnchorPages(tx, tenantId),
        ]);
        const targetStore = storeId
          ? stores.find((s) => s.id === storeId && !s.deletedAt)
          : stores.find((s) => !s.deletedAt);
        if (!tenant && !targetStore) return null;
        const industry = (tenant?.industry ?? 'general') as TenantIndustry;
        const page = pages.find((item) => item.storeId === (targetStore?.id ?? null)) ?? pages[0];
        const snap = page?.draftSnapshotJson ?? page?.publishedSnapshotJson ?? {};
        const phone = typeof snap.contactPhone === 'string' ? snap.contactPhone : undefined;
        const hours = typeof snap.businessHours === 'string' ? snap.businessHours : undefined;
        return {
          storeId: (targetStore?.id as StoreId | undefined) ?? null,
          brandName: tenant?.name ?? targetStore?.name ?? undefined,
          storeName: targetStore?.name ?? tenant?.name ?? undefined,
          mainBusiness: TENANT_INDUSTRY_LABELS[industry] ?? industry,
          city: targetStore?.city || undefined,
          address: targetStore?.address || (typeof snap.address === 'string' ? snap.address : undefined),
          contactPhone: phone,
          businessHours: hours,
          industryCode: industry,
          subIndustryCode: (tenant?.subIndustry as TenantSubIndustry | null | undefined) ?? null,
        };
      });
    },
  };
}
