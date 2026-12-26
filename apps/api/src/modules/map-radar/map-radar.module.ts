import {
  AppError,
  IdFactory,
  RedisKeys,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  storeRepository,
  subscriptionRepository,
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import type { DesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import type { LeadDedupePort, LeadIngestPort } from '@lingshu/core-domains/lead';
import {
  createMapLeadProspectService,
  createMapPoiRadarService,
  createMapProviderFromEnv,
  createModelMapAiGeneratorAdapter,
  createRedisMapGridCacheAdapter,
  type MapBusinessProfilePort,
  type MapCardStateSyncPort,
  type MapCompliancePort,
  type MapCreditPrecheckPort,
  type MapDesktopPoiScanPort,
  type MapEntitlementPort,
  type MapModelChatLike,
  type MapProviderPort,
} from '@lingshu/core-domains/map-radar';

type RedisLike = RedisHandle['client'];

export interface MapRadarModuleDeps {
  readonly db: LingShuDb;
  readonly redis: RedisLike;
  readonly logger: Logger;
  readonly leadDedupePort: LeadDedupePort;
  readonly leadIngestPort: LeadIngestPort;
  readonly compliancePort: MapCompliancePort;
  readonly creditQueryPort: {
    getAccountSummaryByTenantId(tenantId: TenantId): Promise<{ readonly availablePoints: number }>;
  };
  readonly slotSelector?: DesktopSlotSelector;
  readonly handsGateway?: {
    sendDispatch(
      ctx: TenantContext,
      input: {
        readonly executionId: AgentLedgerEntryId;
        readonly turnId: AgentTurnId;
        readonly toolName: string;
        readonly timeoutMs: number;
        readonly idempotencyKey: string;
        readonly args: Record<string, unknown>;
      },
    ): Promise<unknown>;
  };
  readonly mapProvider?: MapProviderPort;
  readonly modelRuntime?: { readonly chat: MapModelChatLike } | null;
}

/** 构造 923 地图拓客与门店 POI 竞品雷达完整运行时模块（供 API 与 Job Worker 复用） */
export function createMapRadarModule(deps: MapRadarModuleDeps) {
  const mapProvider = deps.mapProvider ?? createMapProviderFromEnv(process.env);
  const gridCache = createRedisMapGridCacheAdapter(deps.redis);
  const ttlRaw = Number(process.env.MAP_GRID_CACHE_TTL_SECONDS);
  const gridCacheTtlSeconds = Number.isFinite(ttlRaw) && ttlRaw >= 60 ? ttlRaw : 86_400;

  const entitlementPort: MapEntitlementPort = {
    async getActivePlanCode(tenantId) {
      const sub = await withTenantTransaction(deps.db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      return sub?.planCode ?? 'TRIAL';
    },
  };

  const creditPrecheck: MapCreditPrecheckPort = {
    async assertSufficientPoints(tenantId, minRequiredPoints) {
      const summary = await deps.creditQueryPort.getAccountSummaryByTenantId(tenantId);
      if (summary.availablePoints < minRequiredPoints) {
        throw AppError.of({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: `可用能量点不足（当前剩余 ${summary.availablePoints} 点），请先充值后再发起地图拓客`,
        });
      }
    },
  };

  const businessProfilePort: MapBusinessProfilePort = {
    async getTenantProfileSummary(tenantId) {
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const [tenant, storeList] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listByTenant(tx, tenantId),
        ]);
        const primaryStore = storeList.find((s) => s.status === 'ACTIVE') ?? storeList[0];
        return {
          industry: tenant?.industry || '实体门店',
          defaultCity: primaryStore?.city || '北京',
          defaultDistrict: primaryStore?.address?.slice(0, 20) || primaryStore?.name || '核心商圈',
          businessSummary: `${tenant?.name ?? '本店'}（行业：${tenant?.industry ?? '本地服务'}）`,
        };
      });
    },
    async getStoreInfo(tenantId, storeId) {
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        if (storeId) {
          const found = await storeRepository.findById(tx, tenantId, storeId);
          if (!found) return null;
          return {
            id: found.id as StoreId,
            name: found.name,
            city: found.city,
            address: found.address,
            latitude: found.latitude ?? null,
            longitude: found.longitude ?? null,
          };
        }
        const list = await storeRepository.listByTenant(tx, tenantId);
        const primary = list.find((s) => s.status === 'ACTIVE') ?? list[0];
        if (!primary) return null;
        return {
          id: primary.id as StoreId,
          name: primary.name,
          city: primary.city,
          address: primary.address,
          latitude: primary.latitude ?? null,
          longitude: primary.longitude ?? null,
        };
      });
    },
  };

  const cardStateSyncPort: MapCardStateSyncPort = {
    async publishLeadRadarImported(ctx, input) {
      const committed = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, input.sessionId);
        if (!session) return null;
        const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, input.sessionId);
        if (!thread) return null;
        const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId: input.sessionId,
          threadId: thread.id as AgentThreadId,
          turnId: null,
          runId: null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'map_lead_radar',
                refId: input.batchId,
                status: 'IMPORTED',
                mapLeadRadarPatch: {
                  importedPoiKeys: [...input.importedPoiKeys],
                },
              },
              ignorable: true,
            },
          ],
        });
        return seqs.length > 0 ? { sessionId: input.sessionId, lastSeq: seqs[seqs.length - 1]! } : null;
      });
      if (committed) {
        await deps.redis
          .publish(
            RedisKeys.agentSessionCommittedChannel(ctx.tenantId, committed.sessionId),
            String(committed.lastSeq),
          )
          .catch(() => {});
      }
    },

    async publishPoiRadarUpdated(ctx, input) {
      const committed = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, input.sessionId);
        if (!session) return null;
        const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, input.sessionId);
        if (!thread) return null;
        const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId: input.sessionId,
          threadId: thread.id as AgentThreadId,
          turnId: null,
          runId: null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'map_poi_competitor_radar',
                refId: input.snapshotId,
                status: input.patch.enhancementStatus,
                mapPoiRadarPatch: input.patch,
              },
              ignorable: true,
            },
          ],
        });
        return seqs.length > 0 ? { sessionId: input.sessionId, lastSeq: seqs[seqs.length - 1]! } : null;
      });
      if (committed) {
        await deps.redis
          .publish(
            RedisKeys.agentSessionCommittedChannel(ctx.tenantId, committed.sessionId),
            String(committed.lastSeq),
          )
          .catch(() => {});
      }
    },
  };

  // R2-P1-1：桌面端异步增强派发，直接复用既有 RedisKeys.desktopSlotCooldown(tenantId, slotId)
  const desktopPoiScanPort: MapDesktopPoiScanPort | undefined =
    deps.slotSelector && deps.handsGateway
      ? {
          async dispatchReviewsScanIfEligible(ctx, input) {
            const snap = await deps.slotSelector!.listEnrichedSlots(ctx);
            const targetSlot = snap.slots.find(
              (s) =>
                (s.platform === input.args.platform || s.platform === 'douyin') &&
                s.online &&
                !s.paused &&
                s.health !== 'NEED_LOGIN',
            );
            if (!targetSlot) {
              return { dispatched: false, reason: 'NO_ONLINE_LOGGED_IN_SLOT' };
            }
            const cooldownRaw = await deps.redis.get(
              RedisKeys.desktopSlotCooldown(ctx.tenantId, targetSlot.slotId),
            );
            if (cooldownRaw) {
              return { dispatched: false, reason: 'SLOT_IN_COOLDOWN' };
            }
            const executionId = IdFactory.desktopExecution();
            await deps.handsGateway!.sendDispatch(ctx, {
              executionId: executionId as unknown as AgentLedgerEntryId,
              turnId: IdFactory.agentTurn() as AgentTurnId,
              toolName: 'poi.reviews.scan',
              timeoutMs: 90_000,
              idempotencyKey: `map_poi_scan:${ctx.tenantId}:${executionId}`,
              args: {
                ...input.args,
                platform: targetSlot.platform === 'dianping' ? 'dianping' : 'douyin',
                deviceId: targetSlot.deviceId,
                slotId: targetSlot.slotId,
                actionCode: 'poi.reviews.scan',
              },
            });
            return { dispatched: true, executionId };
          },
        }
      : undefined;

  const aiGenerator = createModelMapAiGeneratorAdapter({
    modelRuntime: deps.modelRuntime,
  });

  const prospectService = createMapLeadProspectService({
    db: deps.db,
    redis: deps.redis,
    mapProvider,
    gridCache,
    entitlementPort,
    creditPrecheck,
    leadDedupePort: deps.leadDedupePort,
    leadIngestPort: deps.leadIngestPort,
    compliancePort: deps.compliancePort,
    aiGenerator,
    businessProfilePort,
    cardStateSyncPort,
    gridCacheTtlSeconds,
    logger: deps.logger,
  });

  const poiRadarService = createMapPoiRadarService({
    db: deps.db,
    mapProvider,
    entitlementPort,
    creditPrecheck,
    compliancePort: deps.compliancePort,
    aiGenerator,
    businessProfilePort,
    desktopPoiScanPort,
    cardStateSyncPort,
    logger: deps.logger,
  });

  return {
    prospectService,
    poiRadarService,
  };
}
