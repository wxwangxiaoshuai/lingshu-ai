import {geoApprovals} from './geo-approvals.js';
import { z } from 'zod';
import {
  assertPermission,
  GeoKeywordIdSchema,
  GeoPoiPlatformSchema,
  GeoProbeModeSchema,
  GeoSyndicateChannelSchema,
  GeoSyndicatePublishModeSchema,
  IdFactory,
  StoreIdSchema,
  UpsertGeoAnchorPageBodySchema,
  type A2UIV1Message,
  type GeoDiagnosisCardProps,
  type StoreId,
  type SystemCapabilityPackCode,
} from '@lingshu/shared';
import type {
  createGeoAnchorService,
  createGeoProbeService,
  createGeoSyndicateService,
} from '@lingshu/core-domains/geo';
import type { SystemCapabilityPack, ToolSpec } from '@lingshu/agent-runtime';

export interface SysGeoPackDeps {
  readonly publicBaseUrl?:string;
  readonly probeService?: ReturnType<typeof createGeoProbeService>;
  readonly anchorService?: ReturnType<typeof createGeoAnchorService>;
  readonly syndicateService?: ReturnType<typeof createGeoSyndicateService>;
}

export function buildGeoDiagnosisCardSurface(props: GeoDiagnosisCardProps): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `geo_diag_${props.diagnosisId}`,
          component: 'geo_diagnosis_card',
          props,
        },
      ],
    },
  };
}

const COLD_START_PARAMS = z.object({
  storeId: StoreIdSchema.optional(),
  storeName: z.string().trim().max(120).optional(),
  mainBusiness: z.string().trim().max(240).optional(),
  city: z.string().trim().max(64).optional(),
  address: z.string().trim().max(240).optional(),
  contactPhone: z.string().trim().max(32).optional(),
});

const TRIGGER_PROBE_PARAMS = z.object({
  probeMode: GeoProbeModeSchema,
  keywordIds: z.array(GeoKeywordIdSchema).min(1).max(60),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const DRAFT_SYNDICATE_PARAMS = z.object({
  keywordId: GeoKeywordIdSchema,
  channel: GeoSyndicateChannelSchema,
  publishMode: GeoSyndicatePublishModeSchema.optional(),
  softAttributionCode: z.string().trim().max(120).optional(),
});

const RUN_POI_AUDIT_PARAMS = z.object({
  storeId: StoreIdSchema.optional(),
  storeName: z.string().trim().min(1).max(120),
  address: z.string().trim().max(240).optional(),
  platforms: z.array(GeoPoiPlatformSchema).min(1).max(4).optional(),
});

/**
 * sys_geo 系统能力包（Feature 934）：提供 9 个面向 AI 搜索获客闭环的原子工具
 */
export function createSysGeoPack(deps: SysGeoPackDeps): SystemCapabilityPack {
  const coldStartTool: ToolSpec<typeof COLD_START_PARAMS> = {
    name: 'geo_cold_start_diagnose',
    description: '执行 AI 搜店首诊（TRIAL 免费 1 次且一体生成未收录预览名片页，支持极空态 3 字段补填）',
    parameters: COLD_START_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    requiredPermission: 'content.generate',
    async execute(ctx, args) {
      if (!deps.probeService) return { ok: false, error: 'GEO 服务未装配' };
      const data = await deps.probeService.coldStartDiagnose(ctx, args);
      const terms=await deps.probeService.listKeywords(ctx);
      const names=new Map(terms.map(t=>[t.id,t.keyword]));
      const lostKeywords=data.lostKeywords.map(item=>({probeResultId:item.probeResultId,keyword:names.get(item.keywordId)??'已归档搜索词'}));
      return {
        data: {
          ...data,
          summary:data.validCount?`首诊完成，当前品牌提及率 ${data.mentionRatePct}%`:'名片草稿已准备好，云端未取得有效结果，请稍后重试。',
        },
        __a2uiSurfaces:[buildGeoDiagnosisCardSurface({diagnosisId:data.diagnosisId,probeMode:data.probeMode,mentionRatePct:data.mentionRatePct,validCount:data.validCount,lostKeywords,previewAnchorPageId:data.previewAnchorPageId,upgradeHint:data.upgradeHint})],
      };
    },
  };

  const overviewTool: ToolSpec = {
    name: 'geo_overview_query',
    description: '只读查询商家 GEO 战报概览（提及率、月度词次用量、收录名片页数、30 天爬虫抓取与 944 归因线索）',
    parameters: z.object({}),
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    isReadOnly: true,
    requiredPermission: 'lead.view',
    async execute(ctx) {
      if (!deps.syndicateService) return { ok: false, error: 'GEO 服务未装配' };
      return deps.syndicateService.getOverview(ctx);
    },
  };

  const triggerProbeTool: ToolSpec<typeof TRIGGER_PROBE_PARAMS> = {
    name: 'geo_trigger_probe',
    description: '对指定意图词发起云端快检或桌面端三引擎（豆包/DeepSeek/元宝）真探针',
    parameters: TRIGGER_PROBE_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'LITE',
    requiredPermission: 'content.generate',
    meterKey: null,
    billingOwnership: 'DOWNSTREAM_SERVICE',
    async execute(ctx, args) {
      if (!deps.probeService) return { ok: false, error: 'GEO 服务未装配' };
      if (args.probeMode === 'DESKTOP_REAL') {
        assertPermission(ctx, 'desktop.operate');
      }
      return deps.probeService.triggerProbe(ctx, {
        probeMode: args.probeMode,
        keywordIds: args.keywordIds,
        idempotencyKey: args.idempotencyKey ?? `tool_probe:${ctx.tenantId}:${Date.now()}`,
      });
    },
  };

  const draftAnchorTool: ToolSpec<typeof UpsertGeoAnchorPageBodySchema> = {
    name: 'geo_draft_anchor_page',
    description: '起草或更新平台托管品牌名片页（SSR+JSON-LD+llms.txt）草稿并进行合规预检（仅存草稿，不直接公开；正式上线请调用 geo_publish_anchor 走 L2 审批确认）',
    parameters: UpsertGeoAnchorPageBodySchema,
    hitlLevel: 'L1_AUTO',
    actionType: 'geo.draft',
    minPlanCode: 'LITE',
    requiredPermission: 'content.generate',
    async execute(ctx, args) {
      if (!deps.anchorService) return { ok: false, error: 'GEO 服务未装配' };
      const page = await deps.anchorService.upsertAnchorPage(ctx, args);
      return {
        anchorPageId: page.id,expectedSnapshotVersion:page.snapshotVersion,
        indexState: page.indexState,
        complianceState: page.complianceState,
        factsComplete: page.factsComplete,
      };
    },
  };

  const draftSyndicateTool: ToolSpec<typeof DRAFT_SYNDICATE_PARAMS> = {
    name: 'geo_draft_syndicate_content',
    description: '围绕失分意图词起草合规寄生分发稿件（知乎/百家号/公众号/人工包）并强制过 980 合规检查',
    parameters: DRAFT_SYNDICATE_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    requiredPermission: 'content.generate',
    meterKey: null,
    billingOwnership: 'DOWNSTREAM_SERVICE',
    async execute(ctx, args) {
      if (!deps.syndicateService) return { ok: false, error: 'GEO 服务未装配' };
      const res = await deps.syndicateService.generateDraft(ctx, args);
      return {
        contentId: res.content.id,expectedUpdatedAt:res.content.updatedAt.toISOString(),
        title: res.content.title,
        compliancePassed: res.compliancePassed,
        complianceReasons: res.complianceReasons,
        publishStatus: res.content.publishStatus,
      };
    },
  };

  const runPoiAuditTool: ToolSpec<typeof RUN_POI_AUDIT_PARAMS> = {
    name: 'geo_run_poi_audit',
    description: '对门店在高德、百度地图、大众点评、抖音门店 4 平台的 POI 信息一致性进行体检并产出标准修改文案包',
    parameters: RUN_POI_AUDIT_PARAMS,
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'LITE',
    requiredPermission: 'content.generate',
    async execute(ctx, args) {
      if (!deps.syndicateService) return { ok: false, error: 'GEO 服务未装配' };
      const targetStoreId = (args.storeId ?? ctx.storeId) as StoreId | undefined;
      if (!targetStoreId) {
        return { ok: false, error: '请先选择或指定需要体检的门店' };
      }
      const rows = await deps.syndicateService.runPoiAudits(ctx, {
        storeId: targetStoreId,
        storeName: args.storeName,
        address: args.address,
        platforms: args.platforms,
      });
      return { count: rows.length, items: rows };
    },
  };

  const roiFunnelTool: ToolSpec = {
    name: 'geo_roi_funnel_query',
    description: '查询 GEO 渠道（名片页与寄生内容）在 944 线索池的归因线索与成交额漏斗（按套餐裁剪词级明细）',
    parameters: z.object({}),
    hitlLevel: 'L1_AUTO',
    minPlanCode: 'TRIAL',
    isReadOnly: true,
    requiredPermission: 'lead.view',
    async execute(ctx) {
      if (!deps.syndicateService) return { ok: false, error: 'GEO 服务未装配' };
      const overview = await deps.syndicateService.getOverview(ctx);
      return {
        geoLeadsCount: overview.geoLeadsCount,
        geoWonDealAmountCents: overview.geoWonDealAmountCents,
        allowFullRoiFunnel: overview.allowFullRoiFunnel,
        keywordRoiRows: overview.keywordRoiRows,
      };
    },
  };

  return {
    packCode: 'sys_geo' satisfies SystemCapabilityPackCode,
    displayName: 'AI 搜索获客（GEO 三明治系统）',
    description: '面向无官网中小企业的 AI 搜店首诊、托管名片页、高权重信源寄生分发、POI 体检与线索 ROI 归因',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['lead.view'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '1. 新客首诊必须实际调用 geo_cold_start_diagnose（TRIAL 免费 1 次并一体生成预览页），缺城市时先向老板补全，禁止未调用工具就把步骤标失败；\n' +
      '2. 查询战报与词级 ROI 调用 geo_overview_query / geo_roi_funnel_query；探测调用 geo_trigger_probe；\n' +
      '3. 起草名片页或合规寄生稿必须调用 geo_draft_anchor_page / geo_draft_syndicate_content（使用 geo_publish_anchor 或 geo_publish_content 提交版本审批，确认后执行）；\n' +
      '4. 历史探测失败记录不能当作本次云端故障；只有对应 GEO 工具返回真实错误时，才能用 plan_step_update 把步骤标为 failed。',
    tools: [
      coldStartTool as ToolSpec,
      overviewTool,
      triggerProbeTool as ToolSpec,
      draftAnchorTool as ToolSpec,
      draftSyndicateTool as ToolSpec,
      runPoiAuditTool as ToolSpec,
      roiFunnelTool,...geoApprovals(deps),
    ],
  };
}
