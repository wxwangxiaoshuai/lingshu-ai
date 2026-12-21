import {
  AppError,
  GEO_INDUSTRY_LABELS,
  ASYNC_WORKLOAD_JOB_NAMES,
  buildFreshDeliveryId,
  COMPLIANCE_LIMITS,
  IdFactory,
  JOB_QUEUES,
  RedisKeys,
  type ComplianceWordId,
  type DesktopDeviceId,
  type DesktopProbeEngine,
  type DesktopSlotId,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  complianceEvolutionRepository,
  complianceRepository,
  desktopRepository,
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
import type {
  GeoBusinessProfileReaderPort,
  GeoComplianceCheckPort,
  GeoCreditPrecheckPort, GeoCreditDeductPort,
  GeoDesktopDispatchPort,
  GeoJobEnqueuePort,
} from './ports.js';

const PROBE_ENGINE_ACTION_MAP: Readonly<Record<DesktopProbeEngine, string>> = {
  DOUBAO: 'geo.probe.doubao',
  DEEPSEEK: 'geo.probe.deepseek',
  YUANBAO: 'geo.probe.yuanbao',
};

const SYNDICATE_CHANNEL_ACTION_MAP: Readonly<Record<'ZHIHU' | 'BAIJIAHAO' | 'WECHAT_MP', string>> = {
  ZHIHU: 'zhihu.article',
  BAIJIAHAO: 'baijiahao.article',
  WECHAT_MP: 'wechat_mp.article',
};

const SYNDICATE_CHANNEL_PLATFORM_MAP: Readonly<Record<'ZHIHU' | 'BAIJIAHAO' | 'WECHAT_MP', string>> = {
  ZHIHU: 'ZHIHU',
  BAIJIAHAO: 'BAIJIAHAO',
  WECHAT_MP: 'WECHAT_MP',
};

/** 将 980 ComplianceGuardService 适配为 GEO 合规检查端口 */
export function createGeoComplianceAdapter(guardService: ComplianceGuardService): GeoComplianceCheckPort {
  return {
    async checkFields(ctx, fields) {
      const nonEmptyFields: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === 'string' && v.trim().length > 0) nonEmptyFields[k] = v;
      }
      if (Object.keys(nonEmptyFields).length === 0) {
        return { passed: true, blockCount: 0, reasons: [] };
      }
      const res = await guardService.checkFields(ctx, {
        channel: 'GENERAL',
        scene: 'public_publish',
        fields: nonEmptyFields,
      });
      const reasons: string[] = [];
      if(res.aiDisclosureCheck?.reason) reasons.push(res.aiDisclosureCheck.reason);
      for (const f of res.fields) {
        for (const h of f.hits) {
          if (h.severity === 'BLOCK') {
            reasons.push(`字段 ${f.fieldPath} 命中违禁词「${h.word}」`);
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
  return createGeoComplianceAdapter(guardService);
}

/** 将 CreditQueryPort 适配为 GEO 最前置只读积分预检端口 */
export function createGeoCreditDeductAdapter(service:Pick<import('../credit/credit.service.js').CreditService,'consumeDirect'>):GeoCreditDeductPort{
 return {async chargeCloudProbePoints(ctx,input){
 await service.consumeDirect(ctx,{points:input.points,meterKey:'geo.probe',idempotencyKey:input.idempotencyKey,
 costCnyMicros:15000*input.keywordCount,storeId:ctx.storeId,actorId:ctx.userId,meta:{keywordCount:input.keywordCount}})
 }}
}
export function createGeoCreditPrecheckAdapter(creditQueryPort: CreditQueryPort): GeoCreditPrecheckPort {
  return {
    async assertSufficientPoints(tenantId, requiredPoints) {
      if (requiredPoints <= 0) return;
      const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
      if (summary.signedNetAvailablePoints < requiredPoints) {
        throw new AppError({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: `可用能量点不足（需要 ${requiredPoints} 点，当前可用 ${summary.signedNetAvailablePoints} 点）`,
          meta: { requiredPoints, availablePoints: summary.signedNetAvailablePoints },
        });
      }
    },
  };
}

/** 将 BullMQ JobQueuePort 适配为 GEO 异步结算入队端口 */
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

/** 将 935 DesktopHandsGateway 适配为 GEO 桌面端真探针与寄生发布派发端口 */
export function createGeoDesktopDispatchAdapter(deps: {
  readonly db: LingShuDb;
  readonly redis: { get(key: string): Promise<string | null> };
  readonly handsGateway: GeoDesktopHandsGatewayLike;
}): GeoDesktopDispatchPort {
  async function pickOnlineDeviceAndSlot(
    tenantId: TenantId,
    platform?: string,
  ): Promise<{ readonly deviceId: DesktopDeviceId; readonly slotId?: DesktopSlotId; readonly ownerUserId: UserId }> {
    const { devices, slots } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const [d, s] = await Promise.all([
        desktopRepository.listDevices(tx, tenantId, { includeRevoked: false }),
        platform ? desktopRepository.listSlots(tx, tenantId, { platform }) : Promise.resolve([]),
      ]);
      return { devices: d, slots: s };
    });

    if (platform) {
      const readySlots = slots.filter((s) => s.health === 'READY');
      for (const slot of readySlots) {
        const raw = await deps.redis.get(RedisKeys.desktopOnline(tenantId, slot.deviceId));
        if (raw) {
          const dev = devices.find((d) => d.id === slot.deviceId);
          return {
            deviceId: slot.deviceId as DesktopDeviceId,
            slotId: slot.id as DesktopSlotId,
            ownerUserId: (dev?.boundByUserId ?? 'usr_system') as UserId,
          };
        }
      }
      throw AppError.desktopOffline(`未找到在线且登录就绪的 ${platform} 桌面端账号槽位`);
    }

    for (const dev of devices) {
      if (dev.paused) continue;
      const raw = await deps.redis.get(RedisKeys.desktopOnline(tenantId, dev.id));
      if (raw) {
        return {
          deviceId: dev.id as DesktopDeviceId,
          ownerUserId: dev.boundByUserId as UserId,
        };
      }
    }
    throw AppError.desktopOffline('当前无在线桌面端设备，请先打开灵枢桌面端客户端');
  }

  function buildSystemTenantCtx(tenantId: TenantId, userId: UserId): TenantContext {
    return {
      tenantId,
      userId,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
  }

  return {
    async dispatchProbeExecution(tenantId, input) {
      const target = await pickOnlineDeviceAndSlot(tenantId);
      const executionId = IdFactory.agentLedgerEntry();
      const actionCode = PROBE_ENGINE_ACTION_MAP[input.engine];
      const ack = await deps.handsGateway.sendDispatch(buildSystemTenantCtx(tenantId, target.ownerUserId), {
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

    async dispatchSyndicatePublish(tenantId, input) {
      const platform = SYNDICATE_CHANNEL_PLATFORM_MAP[input.channel];
      const target = await pickOnlineDeviceAndSlot(tenantId, platform);
      const executionId = input.executionId;
      const actionCode = SYNDICATE_CHANNEL_ACTION_MAP[input.channel];
      const ack = await deps.handsGateway.sendDispatch(buildSystemTenantCtx(tenantId, target.ownerUserId), {
        executionId,
        turnId: '',
        idempotencyKey: input.idempotencyKey,
        toolName: actionCode,
        args: {
          deviceId: target.deviceId,
          slotId: target.slotId,
          actionCode,
          taskTitle: `GEO 分发 · ${input.channel} · ${input.title.slice(0, 24)}`,
          contentId: input.contentId,
          publishMode: input.publishMode,
          mode:input.channel==='ZHIHU'?'PUBLISH':undefined,
          title: input.title,
          bodyMarkdown: input.bodyMarkdown,
        },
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
      return { executionId, queuedOffline: false };
    },
  };
}

/** 读取 947 租户与门店档案作为 GEO 首诊与 POI 体检的真实事实源 */
export function createGeoBusinessProfileReader(db: LingShuDb): GeoBusinessProfileReaderPort {
  return {
    async readStoreProfile(tenantId: TenantId, storeId?: StoreId | null) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [tenant, stores] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listByTenant(tx, tenantId),
        ]);
        const targetStore = storeId
          ? stores.find((s) => s.id === storeId && !s.deletedAt)
          : stores.find((s) => !s.deletedAt);
        if (!tenant && !targetStore) return null;
        return {
          storeId: (targetStore?.id as StoreId | undefined) ?? null,
          storeName: targetStore?.name ?? tenant?.name ?? undefined,
          mainBusiness: tenant?.industry ? GEO_INDUSTRY_LABELS[tenant.industry] ?? tenant.industry : undefined,
          city: targetStore?.city || undefined,
          address: targetStore?.address || undefined,
          industryCode: tenant?.industry ?? 'general',
        };
      });
    },
  };
}
