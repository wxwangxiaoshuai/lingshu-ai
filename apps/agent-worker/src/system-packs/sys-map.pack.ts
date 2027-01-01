import { z } from 'zod';
import {
  IdFactory,
  MapSearchBatchIdSchema,
  StoreIdSchema,
  type A2UIV1Message,
  type MapLeadRadarCardProps,
  type MapPoiCompetitorRadarCardProps,
  type SessionId,
  type StoreId,
  type SystemCapabilityPackCode,
} from '@lingshu/shared';
import type {
  createMapLeadProspectService,
  createMapPoiRadarService,
} from '@lingshu/core-domains/map-radar';
import { agentTurnRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { SystemCapabilityPack, ToolA2uiResultMarker, ToolSpec } from '@lingshu/agent-runtime';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';

export interface SysMapPackDeps {
  readonly db?: LingShuDb;
  readonly prospectService?: ReturnType<typeof createMapLeadProspectService>;
  readonly poiRadarService?: ReturnType<typeof createMapPoiRadarService>;
  readonly webSearchProvider?: WebSearchProviderPort | null;
}

export function buildMapLeadRadarCardSurface(props: MapLeadRadarCardProps): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `map_lead_${props.batchId}`,
          component: 'map_lead_radar',
          props,
        },
      ],
    },
  };
}

export function buildMapPoiCompetitorRadarCardSurface(
  props: MapPoiCompetitorRadarCardProps,
): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `map_poi_${props.snapshotId}`,
          component: 'map_poi_competitor_radar',
          props,
        },
      ],
    },
  };
}

const PROSPECT_SEARCH_PARAMS = z.object({
  city: z.string().trim().max(64).optional(),
  district: z.string().trim().max(120).optional(),
  industryKeyword: z.string().trim().max(80).optional(),
  radiusMeters: z.number().int().min(500).max(5000).optional(),
  includeChains: z.boolean().optional(),
  includeNoPhone: z.boolean().optional(),
  storeId: StoreIdSchema.optional(),
});

/** 强约束单店按需摸底，严禁接受数组批量全扫社媒 */
const INSPECT_STORE_PARAMS = z
  .object({
    batchId: MapSearchBatchIdSchema,
    poiFingerprint: z.string().trim().min(1).max(200),
  })
  .strict();

const POI_COMPETITOR_RADAR_PARAMS = z.object({
  storeId: StoreIdSchema.optional(),
  storeName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(240).optional(),
  radiusMeters: z.union([z.literal(3000), z.literal(5000)]).optional(),
});

/**
 * sys_map 系统能力包（Feature 923）：
 * 提供 B2B 官方地图找客、单店公域摸底（强单店）与 C 端门店 POI 体检/竞品雷达 3 个原子工具
 */
export function createSysMapPack(deps: SysMapPackDeps): SystemCapabilityPack {
  const prospectSearchTool: ToolSpec<typeof PROSPECT_SEARCH_PARAMS> = {
    name: 'map_prospect_search',
    description:
      '按城市/商圈/半径/行业通过官方地图 API 检索实体商户，自动清洗强连锁与 944 线索池老客，生成双场景破冰话术并输出《地图找客与扫街路线卡》',
    parameters: PROSPECT_SEARCH_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    requiredPermission: 'content.generate',
    async execute(ctx, args) {
      if (!deps.prospectService) {
        return { ok: false, error: '地图找客服务未装配' };
      }
      const res = await deps.prospectService.searchProspects(ctx, {
        city: args.city,
        district: args.district,
        industryKeyword: args.industryKeyword,
        radiusMeters: args.radiusMeters,
        includeChains: args.includeChains,
        includeNoPhone: args.includeNoPhone,
        storeId: args.storeId as StoreId | undefined,
      });
      if (res.kind === 'EMPTY') {
        return {
          ok: true,
          quotaConsumed: false,
          summary: res.message,
          stats: res.stats,
        };
      }
      return {
        data: {
          ok: true,
          batchId: res.batchId,
          summary: `已在「${res.cardProps.districtLabel}」周边找到 ${res.cardProps.totalCount} 家潜在客户（已过滤强连锁 ${res.cardProps.stats.chainFiltered} 家、线索池老客 ${res.cardProps.stats.existingFiltered} 家）。`,
        },
        __a2uiSurfaces: [buildMapLeadRadarCardSurface(res.cardProps)],
      } satisfies ToolA2uiResultMarker;
    },
  };

  const inspectStoreTool: ToolSpec<typeof INSPECT_STORE_PARAMS> = {
    name: 'map_prospect_inspect_store',
    description:
      '针对地图找客批次中的单家潜在客户执行公域口碑与经营动态摸底（强单店约束，禁止批量），返回精简情报补丁与升级版破冰切入点',
    parameters: INSPECT_STORE_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'LITE',
    requiredPermission: 'content.generate',
    // 底层触发付费博查联网搜索：纳入 ToolPlane 逾额预检、计费结算与单轮频控
    meterKey: 'tool.web_search.bocha',
    maxCallsPerTurn: 3,
    async execute(ctx, args) {
      if (!deps.prospectService) {
        return { ok: false, error: '地图找客服务未装配' };
      }
      const batch = await deps.prospectService.getBatchDetail(ctx, args.batchId);
      const target = batch.items.find((it) => it.poiFingerprint === args.poiFingerprint);
      if (!target) {
        return { ok: false, error: '未在该批次中找到指定目标商户' };
      }
      if (target.locked) {
        return { ok: false, error: '该商户处于体验版锁定态，升级套餐后即可深度摸底' };
      }
      const webHits = deps.webSearchProvider
        ? await deps.webSearchProvider
            .search({ query: `${batch.city} ${target.name} 评价 口碑 活动`, limit: 4 })
            .then((r) => r.items.map((h) => `${h.title}：${h.snippet}`).slice(0, 3))
            .catch(() => [])
        : [];
      return {
        ok: true,
        storeName: target.name,
        district: target.district,
        rating: target.rating,
        noPublicPhone: target.noPublicPhone,
        publicSnippets: webHits,
        upgradedCallScript: target.callScript,
        upgradedVisitScript: target.visitScript,
        summary:
          webHits.length > 0
            ? `已完成「${target.name}」公域口碑摸底（采集 ${webHits.length} 条公开动态），可结合下方破冰切入点精准沟通。`
            : `已完成「${target.name}」基础信息核验（公网暂未检出近期动态，建议直接参考破冰话术切入）。`,
      };
    },
  };

  const poiRadarTool: ToolSpec<typeof POI_COMPETITOR_RADAR_PARAMS> = {
    name: 'map_poi_competitor_radar',
    description:
      '对商家自家门店执行四平台官方 POI 一致性体检与周边 3km/5km 商圈竞品口碑痛点诊断，首版同步快返并支持桌面端异步增强',
    parameters: POI_COMPETITOR_RADAR_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    requiredPermission: 'content.generate',
    async execute(ctx, args, _signal, execCtx) {
      if (!deps.poiRadarService) {
        return { ok: false, error: '门店 POI 竞品雷达服务未装配' };
      }
      // 复用 sys_lead 范式：优先从 execCtx.turnId 查 agent_turns 解析真实 sourceSessionId，打通方案 A+B 桌面增强回推
      const turnMeta =
        execCtx?.turnId && deps.db
          ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              agentTurnRepository.findById(tx, ctx.tenantId, execCtx.turnId!),
            )
          : null;
      const sourceSessionId =
        (turnMeta?.sessionId as SessionId | undefined) ??
        (ctx as unknown as { sessionId?: SessionId }).sessionId ??
        null;
      const res = await deps.poiRadarService.runStorePoiAuditAndRadar(ctx, {
        storeId: args.storeId as StoreId | undefined,
        storeName: args.storeName,
        address: args.address,
        radiusMeters: args.radiusMeters,
        triggerSource: 'CHAT',
        sourceSessionId,
      });
      if (res.kind === 'NEEDS_STORE_ADDRESS') {
        return {
          ok: true,
          needsStoreAddress: true,
          quotaConsumed: false,
          summary: res.message,
        };
      }
      return {
        data: {
          ok: true,
          snapshotId: res.snapshot.id,
          healthScore: res.snapshot.healthScore,
          expandedTo5km: res.snapshot.expandedTo5km,
          enhancementStatus: res.snapshot.enhancementStatus,
          summary: `已完成「${res.cardProps.storeName}」POI 体检（健康分 ${res.snapshot.healthScore} 分）与周边 ${res.snapshot.actualRadiusMeters / 1000}km 竞品雷达诊断。`,
        },
        __a2uiSurfaces: [buildMapPoiCompetitorRadarCardSurface(res.cardProps)],
      } satisfies ToolA2uiResultMarker;
    },
  };

  return {
    packCode: 'sys_map' satisfies SystemCapabilityPackCode,
    displayName: '地图拓客与商圈竞品雷达',
    description: '合规官方地图找客、扫街路线规划、单店摸底与自家门店 POI/商圈竞品雷达',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['content.generate'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '当用户要找某商圈/城市/行业的潜在实体客户时调用 map_prospect_search；对单家目标客户深挖调用 map_prospect_inspect_store（强单店）；对自家门店做地图 POI 体检与 3km/5km 竞品雷达诊断调用 map_poi_competitor_radar。',
    tools: [prospectSearchTool, inspectStoreTool, poiRadarTool],
  };
}
