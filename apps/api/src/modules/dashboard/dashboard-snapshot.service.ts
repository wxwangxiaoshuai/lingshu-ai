import { createHash } from 'node:crypto';
import {
  AI_ROI_MINUTES_PER_ACTION,
  DASHBOARD_AGENT_DOMAINS,
  RedisKeys,
  hasPermission,
  type DashboardAgentDomain,
  type DashboardAgentRankItemDto,
  type DashboardChannelRankItemDto,
  type DashboardFunnelStageDto,
  type DashboardLatestBriefDto,
  type DashboardOnboardingStepDto,
  type DashboardPinWithDataDto,
  type DashboardPublicVoiceDto,
  type DashboardSnapshotDto,
  type DashboardSnapshotQuery,
  type DashboardStoreRankItemDto,
  type DashboardViewMode,
  type Logger,
  type PlanCode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  dashboardAlertsRepository,
  dashboardMetricsRepository,
  dashboardPinRepository,
  withTenantTransaction,
  type CreditAccountSnapshotRaw,
  type DashboardAiRoiActionsRaw,
  type DashboardAlertProbeRaw,
  type DashboardPinnedViewRow,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_DOMAIN_LABELS,
  DASHBOARD_SNAPSHOT_CACHE_TTL_SECONDS,
  buildAlertItems,
  buildSanitizedKpiAndRoi,
  formatChannelLabel,
  formatDeterministicSummary,
  mapSourceDomainToAgentDomain,
  resolveDashboardTimeWindow,
} from './dashboard.constants.js';
import { executeControlledMetricTool } from './dashboard-metric-tools.js';

export interface DashboardSnapshotServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly logger: Logger;
  readonly now?: () => Date;
}

interface CachedCoreAggregate {
  readonly onboardingSteps: DashboardOnboardingStepDto[];
  readonly isColdStart: boolean;
  readonly latestBrief: DashboardLatestBriefDto | null;
  readonly probe: DashboardAlertProbeRaw;
  readonly rawKpi: Parameters<typeof buildSanitizedKpiAndRoi>[1];
  readonly publicVoice: DashboardPublicVoiceDto;
  readonly funnel: DashboardFunnelStageDto[];
  readonly rankings: DashboardSnapshotDto['rankings'];
}

function toPct(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

function resolveAuthorizedStores(
  ctx: TenantContext,
  allStores: readonly { id: StoreId; name: string }[],
  requestedStoreId?: StoreId | 'ALL',
): {
  readonly visibleStores: readonly { id: StoreId; name: string }[];
  readonly selectedStoreId: StoreId | 'ALL';
  readonly effectiveStoreIds: readonly StoreId[];
  readonly canSwitchStore: boolean;
} {
  const isOwner = ctx.role === 'tenant_owner';
  const visibleStores = isOwner
    ? allStores
    : allStores.filter((s) => (ctx.storeId ? s.id === ctx.storeId : false));
  const canSwitchStore = isOwner && visibleStores.length > 1;

  if (!canSwitchStore) {
    const only = visibleStores[0];
    return {
      visibleStores,
      selectedStoreId: only ? only.id : 'ALL',
      effectiveStoreIds: only ? [only.id] : [],
      canSwitchStore: false,
    };
  }

  if (requestedStoreId && requestedStoreId !== 'ALL') {
    const matched = visibleStores.find((s) => s.id === requestedStoreId);
    if (matched) {
      return {
        visibleStores,
        selectedStoreId: matched.id,
        effectiveStoreIds: [matched.id],
        canSwitchStore: true,
      };
    }
  }

  return {
    visibleStores,
    selectedStoreId: 'ALL',
    effectiveStoreIds: visibleStores.map((s) => s.id),
    canSwitchStore: true,
  };
}

function buildAgentRankings(
  actions: DashboardAiRoiActionsRaw,
  creditRows: readonly { sourceDomain: string; consumedPoints: number }[],
  canViewFinancial: boolean,
): DashboardAgentRankItemDto[] {
  const pointsByDomain: Record<DashboardAgentDomain, number> = {
    wecom: 0,
    viral: 0,
    geo: 0,
    public_lead: 0,
    workbench: 0,
  };
  for (const row of creditRows) {
    const domain = mapSourceDomainToAgentDomain(row.sourceDomain);
    pointsByDomain[domain] += row.consumedPoints;
  }

  const actionByDomain: Record<DashboardAgentDomain, { count: number; minutes: number }> = {
    wecom: {
      count: actions.wecomAutoReply + actions.nurtureTriggered,
      minutes:
        actions.wecomAutoReply * AI_ROI_MINUTES_PER_ACTION.wecomAutoReply +
        actions.nurtureTriggered * AI_ROI_MINUTES_PER_ACTION.nurtureTriggered,
    },
    viral: {
      count: actions.viralContentGenerated + actions.matrixPublished,
      minutes:
        actions.viralContentGenerated * AI_ROI_MINUTES_PER_ACTION.contentGenerated +
        actions.matrixPublished * AI_ROI_MINUTES_PER_ACTION.matrixPublished,
    },
    geo: {
      count: actions.geoContentGenerated,
      minutes: actions.geoContentGenerated * AI_ROI_MINUTES_PER_ACTION.contentGenerated,
    },
    public_lead: {
      count: actions.publicLeadMined,
      minutes: actions.publicLeadMined * AI_ROI_MINUTES_PER_ACTION.publicLeadMined,
    },
    workbench: { count: 0, minutes: 0 },
  };

  return DASHBOARD_AGENT_DOMAINS.map((domain) => ({
    domain,
    label: AGENT_DOMAIN_LABELS[domain],
    completedActions: actionByDomain[domain].count,
    savedHours: Math.round(actionByDomain[domain].minutes / 6) / 10,
    ...(canViewFinancial ? { consumedPoints: pointsByDomain[domain] } : {}),
  })).sort((a, b) => b.savedHours - a.savedHours || b.completedActions - a.completedActions);
}

/** 裁剪内部拆解字段，仅保留对外 DTO 约定的 5 类动作计数 */
function toPublicAiRoiActions(raw: DashboardAiRoiActionsRaw) {
  return {
    wecomAutoReply: raw.wecomAutoReply,
    contentGenerated: raw.contentGenerated,
    matrixPublished: raw.matrixPublished,
    publicLeadMined: raw.publicLeadMined,
    nurtureTriggered: raw.nurtureTriggered,
  };
}

/** 创建驾驶舱首屏聚合快照服务（分组独立短事务并行 + 60s 租户短缓存 + 0 积分 Pin 刷新） */
export function createDashboardSnapshotService(deps: DashboardSnapshotServiceDeps) {
  const getNow = deps.now ?? (() => new Date());

  async function computeCoreAggregate(
    ctx: TenantContext,
    planCode: PlanCode,
    range: DashboardSnapshotQuery['range'],
    effectiveStoreIds: readonly StoreId[],
    isMultiStoreTenant: boolean,
    isPartialStoreScope: boolean,
    now: Date,
  ): Promise<CachedCoreAggregate> {
    const canViewFinancial = hasPermission(ctx.role, 'billing.view');
    const canCompareStores = planCode === 'ENTERPRISE' && ctx.role === 'tenant_owner' && isMultiStoreTenant;
    const window = resolveDashboardTimeWindow(range, now);
    const creditStoreFilter = isPartialStoreScope ? effectiveStoreIds : undefined;

    // 拆分为 4 组独立短事务真正并行执行，每组事务内顺序 await 避免单 PoolClient 重叠查询
    const [leadGroup, roiGroup, publicVoiceRaw, alertGroup] = await Promise.all([
      withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const funnelPair = await dashboardMetricsRepository.queryMonotonicLeadFunnelPair(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
          window.prevStartAt,
          window.prevEndAt,
        );
        const channelRows = await dashboardMetricsRepository.queryChannelRanking(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
          8,
        );
        const storeRows = canCompareStores
          ? await dashboardMetricsRepository.queryStoreComparison(
              tx,
              ctx.tenantId,
              effectiveStoreIds,
              window.startAt,
              window.endAt,
              10,
            )
          : [];
        return { currFunnel: funnelPair.current, prevFunnel: funnelPair.previous, channelRows, storeRows };
      }),
      withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const currScrm = await dashboardMetricsRepository.countScrmAcceptedSessions(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
        );
        const prevScrm = await dashboardMetricsRepository.countScrmAcceptedSessions(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.prevStartAt,
          window.prevEndAt,
        );
        const currActions = await dashboardMetricsRepository.queryAiRoiActions(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
        );
        const prevActions = await dashboardMetricsRepository.queryAiRoiActions(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.prevStartAt,
          window.prevEndAt,
        );
        const creditRows = canViewFinancial
          ? await dashboardMetricsRepository.queryCreditConsumptionByDomain(
              tx,
              ctx.tenantId,
              window.startAt,
              window.endAt,
              creditStoreFilter,
            )
          : [];
        return { currScrm, prevScrm, currActions, prevActions, creditRows };
      }),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        dashboardMetricsRepository.queryPublicVoice(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
        ),
      ),
      withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const probe = await dashboardAlertsRepository.probeAlerts(tx, ctx.tenantId, effectiveStoreIds, now, {
          includeLegalProbes: ctx.role !== 'store_operator',
          isOwner: ctx.role === 'tenant_owner',
          isPartialStoreScope,
        });
        const onboarding = await dashboardAlertsRepository.probeOnboardingState(tx, ctx.tenantId, effectiveStoreIds);
        const latestBriefRaw = await dashboardAlertsRepository.getLatestBriefForUser(tx, ctx.tenantId, ctx.userId);
        return { probe, onboarding, latestBriefRaw };
      }),
    ]);

    const { currFunnel, prevFunnel, channelRows, storeRows } = leadGroup;
    const { currScrm, prevScrm, currActions, prevActions, creditRows } = roiGroup;
    const { probe, onboarding, latestBriefRaw } = alertGroup;

    const totalChannelLeads = channelRows.reduce((s, r) => s + r.leadsCount, 0);
    const channels: DashboardChannelRankItemDto[] = channelRows.map((r) => ({
      channel: r.channel,
      label: formatChannelLabel(r.channel),
      leadsCount: r.leadsCount,
      highIntentCount: r.highIntentCount,
      wonCount: r.wonCount,
      sharePct: toPct(r.leadsCount, totalChannelLeads) ?? 0,
      ...(canViewFinancial ? { dealAmountCents: r.dealAmountCents } : {}),
    }));

    const storesRank: DashboardStoreRankItemDto[] = storeRows.map((r) => ({
      storeId: r.storeId,
      storeName: r.storeName,
      leadsCount: r.leadsCount,
      wonCount: r.wonCount,
      conversionPct: toPct(r.wonCount, r.leadsCount) ?? 0,
      ...(canViewFinancial ? { dealAmountCents: r.dealAmountCents } : {}),
    }));

    const funnel: DashboardFunnelStageDto[] = [
      { key: 'NEW', label: '新增线索', count: currFunnel.newLeads, conversionPct: null },
      { key: 'CONTACTED', label: '已触达', count: currFunnel.contacted, conversionPct: toPct(currFunnel.contacted, currFunnel.newLeads) },
      { key: 'HIGH_INTENT', label: '高意向', count: currFunnel.highIntent, conversionPct: toPct(currFunnel.highIntent, currFunnel.contacted) },
      { key: 'WON', label: '已成交', count: currFunnel.won, conversionPct: toPct(currFunnel.won, currFunnel.highIntent) },
    ];

    const publicVoice: DashboardPublicVoiceDto = {
      viralImpressions: { value: publicVoiceRaw.viralImpressions, available: publicVoiceRaw.viralSnapshotCount > 0 },
      geoMentionRatePct: {
        value: toPct(publicVoiceRaw.geoMentionedProbes, publicVoiceRaw.geoTotalProbes) ?? 0,
        sampleCount: publicVoiceRaw.geoTotalProbes,
        available: publicVoiceRaw.geoTotalProbes > 0,
      },
      publishedContents: { value: publicVoiceRaw.publishedContents, available: publicVoiceRaw.publishedContents > 0 },
    };

    const onboardingSteps: DashboardOnboardingStepDto[] = [
      {
        key: 'CONNECT_CHANNEL',
        title: '连接企微或电脑助手',
        description: '绑定私域承接通道或桌面执行端，让数字员工自动干活',
        completed: onboarding.hasConnectedChannel,
        actionType: 'INSPECT_NAV',
        targetPath: '/settings/desktop',
        ctaLabel: '去连接',
      },
      {
        key: 'FIRST_LEAD_OR_CONTENT',
        title: '生成首条获客内容或线索',
        description: '让 AI 总管家帮你产出首条爆款内容或启动公域寻客',
        completed: onboarding.hasLeadOrContent,
        actionType: 'AGENT_CONTINUE',
        prefillPrompt: '帮我规划今天的第一条获客内容并启动线索挖掘',
        ctaLabel: '交给总管家',
      },
      {
        key: 'ENABLE_BRIEF',
        title: '开启每日经营早报',
        description: '每天定时自动汇总线索、异常与 AI 战绩到驾驶舱',
        completed: onboarding.hasActiveBriefRoutine,
        actionType: 'INSPECT_NAV',
        targetPath: '/dashboard?openBriefConfig=true',
        ctaLabel: '开启早报',
      },
    ];

    const latestBrief: DashboardLatestBriefDto | null = latestBriefRaw
      ? {
          id: latestBriefRaw.id,
          title: latestBriefRaw.title,
          summary: latestBriefRaw.cardPayloadJson.summaryText ?? latestBriefRaw.title,
          broadcastKind: latestBriefRaw.broadcastKind,
          createdAt: latestBriefRaw.createdAt.toISOString(),
          isToday: latestBriefRaw.createdAt >= window.todayStartAt,
          unreadCount: latestBriefRaw.unreadCount,
        }
      : null;

    const creditConsumedPoints = creditRows.reduce((s, r) => s + r.consumedPoints, 0);
    const hasBusinessData =
      onboarding.hasLeadOrContent ||
      currFunnel.newLeads > 0 ||
      currScrm > 0 ||
      publicVoiceRaw.publishedContents > 0 ||
      currActions.wecomAutoReply > 0 ||
      currActions.contentGenerated > 0 ||
      currActions.matrixPublished > 0 ||
      currActions.publicLeadMined > 0 ||
      currActions.nurtureTriggered > 0;

    return {
      onboardingSteps,
      isColdStart: !hasBusinessData,
      latestBrief,
      probe,
      rawKpi: {
        newLeads: currFunnel.newLeads,
        prevNewLeads: prevFunnel.newLeads,
        contactedLeads: currFunnel.contacted,
        prevContactedLeads: prevFunnel.contacted,
        dealAmountCents: currFunnel.dealAmountCents,
        prevDealAmountCents: prevFunnel.dealAmountCents,
        scrmAccepted: currScrm,
        prevScrmAccepted: prevScrm,
        actions: toPublicAiRoiActions(currActions),
        prevActions: toPublicAiRoiActions(prevActions),
        creditConsumedPoints,
        creditAvailablePoints: 0,
      },
      publicVoice,
      funnel,
      rankings: {
        channels,
        agents: buildAgentRankings(currActions, creditRows, canViewFinancial),
        stores: storesRank,
      },
    };
  }

  return {
    /** 获取驾驶舱完整首屏快照 */
    async getSnapshot(
      ctx: TenantContext,
      query: DashboardSnapshotQuery,
    ): Promise<DashboardSnapshotDto> {
      const now = getNow();
      const planCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const canViewFinancial = hasPermission(ctx.role, 'billing.view');

      // 1. 实时直读门店列表、积分账户与用户 Pin 列表（积分账户与权限严禁缓存，单事务顺序执行）
      const { allStores, credit, pinRows } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const storesList = await dashboardAlertsRepository.listActiveStores(tx, ctx.tenantId);
          const creditSnap = await dashboardMetricsRepository.getCreditAccountSnapshot(tx, ctx.tenantId);
          const pins = await dashboardPinRepository.listByUser(tx, ctx.tenantId, ctx.userId);
          return { allStores: storesList, credit: creditSnap, pinRows: pins };
        },
      );

      const resolved = resolveAuthorizedStores(ctx, allStores, query.storeId);
      const isMultiStoreTenant = allStores.length > 1;
      const isPartialStoreScope =
        isMultiStoreTenant && (ctx.role === 'store_manager' || resolved.selectedStoreId !== 'ALL');
      const canCompareStores = planCode === 'ENTERPRISE' && ctx.role === 'tenant_owner' && isMultiStoreTenant;

      // 2. 读取或回填 60s 租户短缓存（按门店范围哈希 + 周期 + 角色桶隔离）
      const scopeHash = createHash('sha256')
        .update(`${ctx.userId}:${resolved.effectiveStoreIds.join(',')}:${planCode}`)
        .digest('hex')
        .slice(0, 12);
      const roleBucket = `${ctx.role}:${canViewFinancial ? 'fin' : 'nofin'}`;
      const cacheKey = RedisKeys.dashboardSnapshot(ctx.tenantId, scopeHash, query.range, roleBucket);

      let core: CachedCoreAggregate | null = null;
      if (!query.forceRefresh) {
        try {
          const cached = await deps.redis.get(cacheKey);
          if (cached) core = JSON.parse(cached) as CachedCoreAggregate;
        } catch (err) {
          deps.logger.warn({ err, traceId: ctx.traceId, tenantId: ctx.tenantId }, '驾驶舱快照缓存读取失败，降级直查 PG');
        }
      }

      if (!core) {
        core = await computeCoreAggregate(
          ctx,
          planCode,
          query.range,
          resolved.effectiveStoreIds,
          isMultiStoreTenant,
          isPartialStoreScope,
          now,
        );
        await deps.redis
          .set(cacheKey, JSON.stringify(core), 'EX', DASHBOARD_SNAPSHOT_CACHE_TTL_SECONDS)
          .catch((err) => {
            deps.logger.warn({ err, traceId: ctx.traceId, tenantId: ctx.tenantId }, '驾驶舱快照缓存写入失败');
          });
      }

      // 3. 合并实时积分余额、生成告警与脱敏 KPI/ROI
      const creditAvailablePoints = credit?.availablePoints ?? 0;
      const { kpis, aiRoi } = buildSanitizedKpiAndRoi(
        ctx,
        { ...core.rawKpi, creditAvailablePoints },
        isPartialStoreScope,
      );
      const alerts = buildAlertItems(core.probe, credit as CreditAccountSnapshotRaw | null, canViewFinancial);

      // 4. 0 积分实时并行刷新个人 Pin 视角（门店跟随顶栏，时间窗默认保持卡片自身 defaultRange）
      const pins: DashboardPinWithDataDto[] = await Promise.all(
        pinRows.map(async (row: DashboardPinnedViewRow) => {
          const effectiveSpec = { ...row.querySpecJson, range: row.defaultRange };
          const exec = await executeControlledMetricTool(
            deps.db,
            ctx,
            {
              planCode,
              authorizedStoreIds: resolved.visibleStores.map((s) => s.id),
              selectedStoreId: resolved.selectedStoreId,
            },
            effectiveSpec,
            now,
          );
          const base = {
            id: row.id,
            title: row.title,
            toolId: row.toolId,
            chartType: row.chartType,
            defaultRange: row.defaultRange,
            specVersion: row.specVersion,
            querySpec: row.querySpecJson,
            sortOrder: row.sortOrder,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
            effectiveRange: row.defaultRange,
          };
          if (exec.status === 'DEGRADED') {
            return { ...base, status: 'DEGRADED' as const, degradedReason: exec.degradedReason };
          }
          return {
            ...base,
            status: 'OK' as const,
            summary: formatDeterministicSummary(effectiveSpec, exec.payload),
            payload: exec.payload,
          };
        }),
      );

      // 5. 经营态自适应判定：LEGAL_CONTRACT_EXPIRING 不强制整屏切入救火态（PRD FR-C02）
      const hasCriticalAlert = alerts.some(
        (a) => a.severity === 'CRITICAL' && a.code !== 'LEGAL_CONTRACT_EXPIRING',
      );
      const isColdStart = core.isColdStart && alerts.length === 0;
      const viewMode: DashboardViewMode = hasCriticalAlert
        ? 'FIREFIGHT'
        : isColdStart
          ? 'COLD_START'
          : 'NORMAL';

      return {
        viewMode,
        updatedAt: now.toISOString(),
        scope: {
          range: query.range,
          selectedStoreId: resolved.selectedStoreId,
          stores: resolved.visibleStores,
          isMultiStore: isMultiStoreTenant,
          canSwitchStore: resolved.canSwitchStore,
          canCompareStores,
          canViewFinancial,
          canManageRoutines: ctx.role === 'tenant_owner' || ctx.role === 'store_manager',
        },
        onboardingSteps: core.onboardingSteps,
        latestBrief: core.latestBrief,
        alerts,
        kpis,
        aiRoi,
        publicVoice: core.publicVoice,
        funnel: core.funnel,
        rankings: core.rankings,
        pins,
      };
    },
  };
}

export type DashboardSnapshotService = ReturnType<typeof createDashboardSnapshotService>;
