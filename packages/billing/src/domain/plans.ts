import {
  ACTIVE_OFFICIAL_AI_AGENT_CODES,
  DEFAULT_KB_INGEST_PLAN_CONCURRENCY,
  DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY,
  type BillingCycle,
  type CatalogPurchaseChannel,
  type DesktopAssetSyncPlanEntitlements,
  type GeoPlanEntitlements,
  type MapRadarPlanEntitlements,
  type PlanCode,
  type ViralPlanEntitlements,
  type WecomPlanEntitlements,
} from '@lingshu/shared';

export type {
  BillingCycle,
  DesktopAssetSyncPlanEntitlements,
  GeoPlanEntitlements,
  MapRadarPlanEntitlements,
  PlanCode,
  ViralPlanEntitlements,
  WecomPlanEntitlements,
};

/**
 * 四档订阅套餐目录与纯函数算价引擎（商业模式 v2：雇佣 AI 增长小队，零 I/O 依赖）
 * 所有金额一律采用整数微元（1 元 = 1,000,000 微元），严禁浮点数精度漂移
 */

export interface PlanSpec {
  readonly code: PlanCode;
  readonly name: string;
  readonly rank: number;
  readonly purchaseChannel: CatalogPurchaseChannel;
  /** 月付标价（微元）；ENTERPRISE 为仅管理端可见的内部默认指导价 */
  readonly monthlyPriceMicros: number;
  /** 以下两项为防滥用软上限，降级绝不冻结门店或禁用子账号 */
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  /** 免费素材空间额度（GB；超额时提示清理回收站或升级扩容） */
  readonly freeStorageGb: number;
  /** 云端 AI 任务并发上限 */
  readonly cloudConcurrencyLimit: number;
  /** 租户知识库数量上限 */
  readonly kbLimitPerTenant: number;
  /** 知识库文档解析并发上限 */
  readonly kbIngestConcurrency: number;
  /** 异步媒体生成/处理并发上限 */
  readonly mediaAsyncConcurrency: number;
  /** 算力加油包档位折扣基点（10000=原价，8500=85折） */
  readonly creditPackDiscountBps: number;
  /** 原始月赠能量点单周期结转比例基点（5000=50%，0=不结转） */
  readonly carryoverRateBps: number;
  /** 是否允许跨档按次临时雇佣高阶 AI 员工 */
  readonly allowTempHire: boolean;
  /** 月度赠送能量点 */
  readonly monthlyGrantPoints: number;
  readonly enabledAgents: readonly string[];
  /** GEO 三明治获客系统四档权益规格（SSOT） */
  readonly geo: GeoPlanEntitlements;
  /** 追爆内容工厂四档权益规格（SSOT） */
  readonly viral: ViralPlanEntitlements;
  /** 企微私域中心四档权益规格（SSOT） */
  readonly wecom: WecomPlanEntitlements;
  /** 地图拓客与 POI 雷达四档权益规格（SSOT） */
  readonly mapRadar: MapRadarPlanEntitlements;
  /** 桌面端本机授权目录素材同步四档权益规格（SSOT · 922） */
  readonly desktopAssetSync: DesktopAssetSyncPlanEntitlements;
}

const FULL_SQUAD_AGENTS = [...ACTIVE_OFFICIAL_AI_AGENT_CODES] as const;

export const PLAN_CATALOG: Record<PlanCode, PlanSpec> = {
  TRIAL: {
    code: 'TRIAL',
    name: '面试体验版',
    rank: 0,
    purchaseChannel: 'SELF_SERVE',
    monthlyPriceMicros: 9_900_000,
    maxDesktopNodes: 1,
    maxSocialAccounts: 3,
    freeStorageGb: 2,
    cloudConcurrencyLimit: 1,
    kbLimitPerTenant: 5,
    kbIngestConcurrency: DEFAULT_KB_INGEST_PLAN_CONCURRENCY.TRIAL,
    mediaAsyncConcurrency: DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY.TRIAL,
    creditPackDiscountBps: 10_000,
    carryoverRateBps: 0,
    allowTempHire: false,
    monthlyGrantPoints: 5_000,
    enabledAgents: [...FULL_SQUAD_AGENTS],
    geo: {
      maxIndexedStores: 0,
      maxIntentKeywords: 5,
      monthlyDesktopProbeWords: 0,
      impromptuDesktopProbeLimit: 3,
      impromptuDesktopProbeWindow: 'TRIAL_LIFETIME',
      trialDiagnosisLimit: 1,
      trialDraftLimit: 1,
      poiAuditScope: 'NONE',
      allowAutoRoutine: false,
      allowFullRoiFunnel: false,
      allowAutoPublish: false,
    },
    viral: {
      maxKeywords: 2,
      maxBenchmarkAccounts: 2,
      sweepCadence: 'WEEKLY_2',
      allowAutoMatrixSchedule: false,
      trialManualPublishLimit: 3,
    },
    wecom: {
      allowRealBinding: false,
      maxKfAccounts: 0,
      maxChannelCodes: 0,
      allowMultiStoreRouting: false,
      maxCustomHandoffKeywords: 0,
      allowEmergencyOverdraft: false,
      emergencyOverdraftLimitPoints: 0,
      allowExternalContactSync: false,
      monthlyWakeupCampaignLimit: 0,
      allowAutoWakeupRoutine: false,
      monthlyMomentsTaskLimit: 0,
      allowAutoMomentsSchedule: false,
      allowStaffNudge: false,
      allowDynamicMemoryWelcome: false,
      feedbackInsightScope: 'SANDBOX',
      allowSidebarRealUse: false,
      monthlySidebarAiAssistLimit: 0,
      allowSidebarKbCandidate: false,
      maxGroupChannelCodes: 0,
      groupWelcomeScope: 'NONE',
      monthlyGroupBroadcastLimit: 0,
      allowGroupHealthRoutine: false,
      allowCrossStoreSidebarRanking: false,
    },
    mapRadar: {
      monthlySearchLimit: 2,
      maxB2bResultCount: 10,
      maxB2bUnlockedCount: 3,
      allowBatchImportLeads: false,
      allowStoreInspect: false,
      maxCompetitorCount: 3,
      maxUnlockedCompetitorCount: 1,
      allowDistrictPatrolRoutine: false,
    },
    desktopAssetSync: {
      maxFoldersPerDevice: 1,
      allowAutoWatch: false,
      broadcastMode: 'NONE',
    },
  },
  LITE: {
    code: 'LITE',
    name: '轻量获客组',
    rank: 1,
    purchaseChannel: 'SELF_SERVE',
    monthlyPriceMicros: 199_000_000,
    maxDesktopNodes: 3,
    maxSocialAccounts: 15,
    freeStorageGb: 20,
    cloudConcurrencyLimit: 3,
    kbLimitPerTenant: 15,
    kbIngestConcurrency: DEFAULT_KB_INGEST_PLAN_CONCURRENCY.LITE,
    mediaAsyncConcurrency: DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY.LITE,
    creditPackDiscountBps: 10_000,
    carryoverRateBps: 5_000,
    allowTempHire: false,
    monthlyGrantPoints: 15_000,
    enabledAgents: [...FULL_SQUAD_AGENTS],
    geo: {
      maxIndexedStores: 1,
      maxIntentKeywords: 15,
      monthlyDesktopProbeWords: 30,
      impromptuDesktopProbeLimit: 10,
      impromptuDesktopProbeWindow: 'DAILY_CST',
      trialDiagnosisLimit: 0,
      trialDraftLimit: 0,
      poiAuditScope: 'PRIMARY_STORE',
      allowAutoRoutine: false,
      allowFullRoiFunnel: false,
      allowAutoPublish: true,
    },
    viral: {
      maxKeywords: 5,
      maxBenchmarkAccounts: 5,
      sweepCadence: 'DAILY_1',
      allowAutoMatrixSchedule: true,
      trialManualPublishLimit: null,
    },
    wecom: {
      allowRealBinding: true,
      maxKfAccounts: 1,
      maxChannelCodes: 5,
      allowMultiStoreRouting: false,
      maxCustomHandoffKeywords: 10,
      allowEmergencyOverdraft: true,
      emergencyOverdraftLimitPoints: 50,
      allowExternalContactSync: true,
      monthlyWakeupCampaignLimit: 4,
      allowAutoWakeupRoutine: false,
      monthlyMomentsTaskLimit: 4,
      allowAutoMomentsSchedule: false,
      allowStaffNudge: false,
      allowDynamicMemoryWelcome: false,
      feedbackInsightScope: 'TOP3_READONLY',
      allowSidebarRealUse: true,
      monthlySidebarAiAssistLimit: 20,
      allowSidebarKbCandidate: false,
      maxGroupChannelCodes: 2,
      groupWelcomeScope: 'TEMPLATE_1',
      monthlyGroupBroadcastLimit: 0,
      allowGroupHealthRoutine: false,
      allowCrossStoreSidebarRanking: false,
    },
    mapRadar: {
      monthlySearchLimit: 30,
      maxB2bResultCount: 20,
      maxB2bUnlockedCount: 20,
      allowBatchImportLeads: true,
      allowStoreInspect: true,
      maxCompetitorCount: 3,
      maxUnlockedCompetitorCount: 3,
      allowDistrictPatrolRoutine: false,
    },
    desktopAssetSync: {
      maxFoldersPerDevice: 2,
      allowAutoWatch: true,
      broadcastMode: 'BASIC',
    },
  },
  PRO: {
    code: 'PRO',
    name: '全能增长小队',
    rank: 2,
    purchaseChannel: 'SELF_SERVE',
    monthlyPriceMicros: 599_000_000,
    maxDesktopNodes: 15,
    maxSocialAccounts: 60,
    freeStorageGb: 100,
    cloudConcurrencyLimit: 10,
    kbLimitPerTenant: 50,
    kbIngestConcurrency: DEFAULT_KB_INGEST_PLAN_CONCURRENCY.PRO,
    mediaAsyncConcurrency: DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY.PRO,
    creditPackDiscountBps: 8_500,
    carryoverRateBps: 5_000,
    allowTempHire: false,
    monthlyGrantPoints: 55_000,
    enabledAgents: [...FULL_SQUAD_AGENTS],
    geo: {
      maxIndexedStores: 10,
      maxIntentKeywords: 60,
      monthlyDesktopProbeWords: 300,
      impromptuDesktopProbeLimit: 30,
      impromptuDesktopProbeWindow: 'DAILY_CST',
      trialDiagnosisLimit: 0,
      trialDraftLimit: 0,
      poiAuditScope: 'ALL_STORES',
      allowAutoRoutine: true,
      allowFullRoiFunnel: true,
      allowAutoPublish: true,
    },
    viral: {
      maxKeywords: 15,
      maxBenchmarkAccounts: 15,
      sweepCadence: 'DAILY_1',
      allowAutoMatrixSchedule: true,
      trialManualPublishLimit: null,
    },
    wecom: {
      allowRealBinding: true,
      maxKfAccounts: 10,
      maxChannelCodes: 50,
      allowMultiStoreRouting: true,
      maxCustomHandoffKeywords: 50,
      allowEmergencyOverdraft: true,
      emergencyOverdraftLimitPoints: 50,
      allowExternalContactSync: true,
      monthlyWakeupCampaignLimit: 30,
      allowAutoWakeupRoutine: true,
      monthlyMomentsTaskLimit: 30,
      allowAutoMomentsSchedule: true,
      allowStaffNudge: true,
      allowDynamicMemoryWelcome: true,
      feedbackInsightScope: 'FULL_WITH_FEEDBACK',
      allowSidebarRealUse: true,
      monthlySidebarAiAssistLimit: null,
      allowSidebarKbCandidate: true,
      maxGroupChannelCodes: 20,
      groupWelcomeScope: 'AI_UNLIMITED',
      monthlyGroupBroadcastLimit: 15,
      allowGroupHealthRoutine: true,
      allowCrossStoreSidebarRanking: false,
    },
    mapRadar: {
      monthlySearchLimit: 150,
      maxB2bResultCount: 50,
      maxB2bUnlockedCount: 50,
      allowBatchImportLeads: true,
      allowStoreInspect: true,
      maxCompetitorCount: 5,
      maxUnlockedCompetitorCount: 5,
      allowDistrictPatrolRoutine: true,
    },
    desktopAssetSync: {
      maxFoldersPerDevice: 5,
      allowAutoWatch: true,
      broadcastMode: 'OPPORTUNITY',
    },
  },
  ENTERPRISE: {
    code: 'ENTERPRISE',
    name: '企业定制版',
    rank: 3,
    purchaseChannel: 'CONTACT_SALES',
    monthlyPriceMicros: 1_999_000_000,
    maxDesktopNodes: 50,
    maxSocialAccounts: 300,
    freeStorageGb: 500,
    cloudConcurrencyLimit: 30,
    kbLimitPerTenant: 200,
    kbIngestConcurrency: DEFAULT_KB_INGEST_PLAN_CONCURRENCY.ENTERPRISE,
    mediaAsyncConcurrency: DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY.ENTERPRISE,
    creditPackDiscountBps: 8_500,
    carryoverRateBps: 5_000,
    allowTempHire: false,
    monthlyGrantPoints: 200_000,
    enabledAgents: [...FULL_SQUAD_AGENTS],
    geo: {
      maxIndexedStores: 1000,
      maxIntentKeywords: 300,
      monthlyDesktopProbeWords: 2000,
      impromptuDesktopProbeLimit: 100,
      impromptuDesktopProbeWindow: 'DAILY_CST',
      trialDiagnosisLimit: 0,
      trialDraftLimit: 0,
      poiAuditScope: 'ALL_STORES',
      allowAutoRoutine: true,
      allowFullRoiFunnel: true,
      allowAutoPublish: true,
    },
    viral: {
      maxKeywords: 50,
      maxBenchmarkAccounts: 50,
      sweepCadence: 'DAILY_2',
      allowAutoMatrixSchedule: true,
      trialManualPublishLimit: null,
    },
    wecom: {
      allowRealBinding: true,
      maxKfAccounts: 100,
      maxChannelCodes: 500,
      allowMultiStoreRouting: true,
      maxCustomHandoffKeywords: 200,
      allowEmergencyOverdraft: true,
      emergencyOverdraftLimitPoints: 50,
      allowExternalContactSync: true,
      monthlyWakeupCampaignLimit: 200,
      allowAutoWakeupRoutine: true,
      monthlyMomentsTaskLimit: 200,
      allowAutoMomentsSchedule: true,
      allowStaffNudge: true,
      allowDynamicMemoryWelcome: true,
      feedbackInsightScope: 'FULL_WITH_FEEDBACK',
      allowSidebarRealUse: true,
      monthlySidebarAiAssistLimit: null,
      allowSidebarKbCandidate: true,
      maxGroupChannelCodes: 200,
      groupWelcomeScope: 'AI_UNLIMITED',
      monthlyGroupBroadcastLimit: 100,
      allowGroupHealthRoutine: true,
      allowCrossStoreSidebarRanking: true,
    },
    mapRadar: {
      monthlySearchLimit: 500,
      maxB2bResultCount: 50,
      maxB2bUnlockedCount: 50,
      allowBatchImportLeads: true,
      allowStoreInspect: true,
      maxCompetitorCount: 5,
      maxUnlockedCompetitorCount: 5,
      allowDistrictPatrolRoutine: true,
    },
    desktopAssetSync: {
      maxFoldersPerDevice: 10,
      allowAutoWatch: true,
      broadcastMode: 'OPPORTUNITY',
    },
  },
};

/** 读取指定套餐的 GEO 权益规格（SSOT） */
export function getGeoPlanEntitlements(planCode: PlanCode): GeoPlanEntitlements {
  return PLAN_CATALOG[planCode].geo;
}

/** 读取指定套餐的追爆内容工厂权益规格（SSOT） */
export function getViralPlanEntitlements(planCode: PlanCode): ViralPlanEntitlements {
  return PLAN_CATALOG[planCode].viral;
}

/** 读取指定套餐的企微私域权益规格（SSOT） */
export function getWecomPlanEntitlements(planCode: PlanCode): WecomPlanEntitlements {
  return PLAN_CATALOG[planCode].wecom;
}

/** 读取指定套餐的地图拓客与 POI 雷达权益规格（SSOT） */
export function getMapRadarPlanEntitlements(planCode: PlanCode): MapRadarPlanEntitlements {
  return PLAN_CATALOG[planCode].mapRadar;
}

/** 读取指定套餐的桌面素材同步权益规格（SSOT · 922） */
export function getDesktopAssetSyncPlanEntitlements(planCode: PlanCode): DesktopAssetSyncPlanEntitlements {
  return PLAN_CATALOG[planCode].desktopAssetSync;
}

/** 按周期计算实付价格（月付 100%、季付 9 折、年付 8 折） */
export function calculateCyclePriceMicros(planCode: PlanCode, cycle: BillingCycle): number {
  const base = PLAN_CATALOG[planCode].monthlyPriceMicros;
  if (planCode === 'TRIAL') return base;
  if (cycle === 'MONTHLY') return base;
  if (cycle === 'QUARTERLY') return Math.trunc((base * 3 * 90) / 100);
  // 年付 8 折
  return Math.trunc((base * 12 * 80) / 100);
}

/**
 * 途中升级补差计算（Proration）：
 * 新套餐周期价 × (剩余天数 / 总天数) - 旧套餐未用残值，并按比例补发当月积分差额
 */
export function calculateUpgradeProration(params: {
  fromPlan: PlanCode;
  toPlan: PlanCode;
  cycle: BillingCycle;
  remainingDays: number;
  totalDays: number;
}): { payDeltaMicros: number; bonusGrantPoints: number } {
  const safeTotal = Math.max(1, params.totalDays);
  const safeRemain = Math.max(0, Math.min(params.remainingDays, safeTotal));
  const oldPrice = calculateCyclePriceMicros(params.fromPlan, params.cycle);
  const newPrice = calculateCyclePriceMicros(params.toPlan, params.cycle);

  const oldResidual = Math.trunc((oldPrice * safeRemain) / safeTotal);
  const newProrated = Math.trunc((newPrice * safeRemain) / safeTotal);
  const payDeltaMicros = Math.max(0, newProrated - oldResidual);

  const pointsDiff = Math.max(
    0,
    PLAN_CATALOG[params.toPlan].monthlyGrantPoints - PLAN_CATALOG[params.fromPlan].monthlyGrantPoints,
  );
  const bonusGrantPoints = Math.trunc((pointsDiff * safeRemain) / safeTotal);

  return { payDeltaMicros, bonusGrantPoints };
}
