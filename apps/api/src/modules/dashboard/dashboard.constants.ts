import {
  AI_ROI_MINUTES_PER_ACTION,
  hasPermission,
  type DashboardAgentDomain,
  type DashboardAiRoiActionsDto,
  type DashboardAiRoiDto,
  type DashboardAlertItemDto,
  type DashboardKpiItemDto,
  type DashboardQuerySpec,
  type DashboardRange,
  type DashboardToolPayloadDto,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import type { CreditAccountSnapshotRaw, DashboardAlertProbeRaw } from '@lingshu/db';

/** 驾驶舱快照 Redis 短缓存 TTL（秒） */
export const DASHBOARD_SNAPSHOT_CACHE_TTL_SECONDS = 60;

/** 问数最前置只读积分预检估算失败时的保守兜底点数 */
export const ASK_ESTIMATED_POINTS_FALLBACK = 5;

const CST_OFFSET_MS = 8 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export interface DashboardTimeWindow {
  readonly startAt: Date;
  readonly endAt: Date;
  readonly prevStartAt: Date;
  readonly prevEndAt: Date;
  readonly todayStartAt: Date;
}

/**
 * 按东八区（Asia/Shanghai）解析驾驶舱统计窗口与等长环比基准窗口
 * - TODAY：今日 00:00 至 now，环比昨日同时段
 * - 7D / 30D：含今日在内近 7 天 / 近 30 天，环比紧邻前一个等长周期
 */
export function resolveDashboardTimeWindow(
  range: DashboardRange,
  now: Date = new Date(),
): DashboardTimeWindow {
  const cstNow = new Date(now.getTime() + CST_OFFSET_MS);
  const todayCstMidnightUtcMs =
    Date.UTC(cstNow.getUTCFullYear(), cstNow.getUTCMonth(), cstNow.getUTCDate()) - CST_OFFSET_MS;
  const todayStartAt = new Date(todayCstMidnightUtcMs);

  if (range === 'TODAY') {
    const elapsedMs = Math.max(1000, now.getTime() - todayCstMidnightUtcMs);
    const prevStartMs = todayCstMidnightUtcMs - DAY_MS;
    return {
      startAt: todayStartAt,
      endAt: now,
      prevStartAt: new Date(prevStartMs),
      prevEndAt: new Date(prevStartMs + elapsedMs),
      todayStartAt,
    };
  }

  const days = range === '30D' ? 30 : 7;
  const startMs = todayCstMidnightUtcMs - (days - 1) * DAY_MS;
  const spanMs = Math.max(DAY_MS, now.getTime() - startMs);
  return {
    startAt: new Date(startMs),
    endAt: now,
    prevStartAt: new Date(startMs - spanMs),
    prevEndAt: new Date(startMs),
    todayStartAt,
  };
}

/** 计算整数环比变化百分比（保留 1 位小数，基期为 0 时返回 null） */
export function computeDeltaPct(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

const CHANNEL_LABELS: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  wechat: '微信/企微',
  wecom: '企微私域',
  wecom_kf: '微信客服',
  geo: 'GEO 搜店',
  geo_card: 'GEO 名片页',
  comment: '评论区获客',
  comment_mining: '评论区获客',
  map: '地图拓客',
  map_radar: '地图拓客',
  manual: '手动录入',
  csv: '批量导入',
};

export function formatChannelLabel(channel: string): string {
  const key = channel.trim().toLowerCase();
  return CHANNEL_LABELS[key] ?? (channel || '其他渠道');
}

export const AGENT_DOMAIN_LABELS: Record<DashboardAgentDomain, string> = {
  wecom: '私域企微助手',
  viral: '追爆内容工厂',
  geo: 'GEO 搜店引擎',
  public_lead: '公域线索捕手',
  workbench: 'AI 总管家',
};

/** 将 credit_ledger.source_domain 归口映射到 5 大数字员工能力域 */
export function mapSourceDomainToAgentDomain(sourceDomain: string): DashboardAgentDomain {
  const key = sourceDomain.trim().toLowerCase();
  if (key.includes('wecom') || key.includes('scrm')) return 'wecom';
  if (key.includes('viral') || key.includes('asset')) return 'viral';
  if (key.includes('geo')) return 'geo';
  if (key.includes('comment') || key.includes('map') || key.includes('lead')) return 'public_lead';
  return 'workbench';
}

/** 按 BR-01 计算 AI 省人总分钟与 1 位小数小时数 */
export function computeSavedHours(actions: DashboardAiRoiActionsDto): {
  readonly totalMinutes: number;
  readonly savedHours: number;
} {
  const totalMinutes =
    actions.wecomAutoReply * AI_ROI_MINUTES_PER_ACTION.wecomAutoReply +
    actions.contentGenerated * AI_ROI_MINUTES_PER_ACTION.contentGenerated +
    actions.matrixPublished * AI_ROI_MINUTES_PER_ACTION.matrixPublished +
    actions.publicLeadMined * AI_ROI_MINUTES_PER_ACTION.publicLeadMined +
    actions.nurtureTriggered * AI_ROI_MINUTES_PER_ACTION.nurtureTriggered;
  return { totalMinutes, savedHours: Math.round(totalMinutes / 6) / 10 };
}

export interface RawKpiAndRoiInput {
  readonly newLeads: number;
  readonly prevNewLeads: number;
  readonly contactedLeads: number;
  readonly prevContactedLeads: number;
  readonly dealAmountCents: number;
  readonly prevDealAmountCents: number;
  readonly scrmAccepted: number;
  readonly prevScrmAccepted: number;
  readonly actions: DashboardAiRoiActionsDto;
  readonly prevActions: DashboardAiRoiActionsDto;
  readonly creditConsumedPoints: number;
  readonly creditAvailablePoints: number;
}

/**
 * 角色权限裁决与运营专员财务字段服务端物理裁剪（BR-02）
 * 无 billing.view 权限时绝不返回成交额、积分消耗与积分余额
 */
export function buildSanitizedKpiAndRoi(
  ctx: TenantContext,
  raw: RawKpiAndRoiInput,
  isPartialStoreCost: boolean,
): { readonly kpis: DashboardKpiItemDto[]; readonly aiRoi: DashboardAiRoiDto } {
  const canViewFinancial = hasPermission(ctx.role, 'billing.view');
  const currentRoi = computeSavedHours(raw.actions);
  const prevRoi = computeSavedHours(raw.prevActions);

  const secondKpi: DashboardKpiItemDto = canViewFinancial
    ? {
        key: 'DEAL_AMOUNT',
        label: '已成交金额',
        value: raw.dealAmountCents,
        unit: 'CNY_CENTS',
        deltaPct: computeDeltaPct(raw.dealAmountCents, raw.prevDealAmountCents),
      }
    : {
        key: 'FOLLOWED_LEADS',
        label: '已推进线索',
        value: raw.contactedLeads,
        unit: 'COUNT',
        deltaPct: computeDeltaPct(raw.contactedLeads, raw.prevContactedLeads),
      };

  const kpis: DashboardKpiItemDto[] = [
    {
      key: 'NEW_LEADS',
      label: '新增线索',
      value: raw.newLeads,
      unit: 'COUNT',
      deltaPct: computeDeltaPct(raw.newLeads, raw.prevNewLeads),
    },
    secondKpi,
    {
      key: 'SCRM_ACCEPTED',
      label: '私域承接会话',
      value: raw.scrmAccepted,
      unit: 'COUNT',
      deltaPct: computeDeltaPct(raw.scrmAccepted, raw.prevScrmAccepted),
    },
    {
      key: 'AI_SAVED_HOURS',
      label: 'AI 帮省人工',
      value: currentRoi.savedHours,
      unit: 'HOURS',
      deltaPct: computeDeltaPct(currentRoi.savedHours, prevRoi.savedHours),
    },
  ];

  const aiRoi: DashboardAiRoiDto = {
    savedHours: currentRoi.savedHours,
    totalMinutes: currentRoi.totalMinutes,
    actions: raw.actions,
    ...(canViewFinancial
      ? {
          creditConsumedPoints: raw.creditConsumedPoints,
          creditAvailablePoints: raw.creditAvailablePoints,
          isPartialStoreCost,
        }
      : {}),
  };

  return { kpis, aiRoi };
}

/** 将 6 类异常探针读数转为红灯优先排序的告警项（文案严禁裸 ID） */
export function buildAlertItems(
  probe: DashboardAlertProbeRaw,
  credit: CreditAccountSnapshotRaw | null,
  canViewFinancial: boolean,
): DashboardAlertItemDto[] {
  const items: DashboardAlertItemDto[] = [];

  if (canViewFinancial && credit) {
    if (credit.status === 'FROZEN' || credit.availablePoints <= 0) {
      items.push({
        code: 'CREDIT_LOW',
        severity: 'CRITICAL',
        title: credit.status === 'FROZEN' ? '积分账户已冻结' : '可用算力积分已耗尽',
        detail:
          credit.status === 'FROZEN'
            ? '当前账户处于冻结态，新发起的 AI 任务将被拦截'
            : '当前可用积分余额为 0，请及时充值避免主动获客中断',
        count: 1,
        actionType: 'INSPECT_NAV',
        actionLabel: '去充值积分',
        targetPath: '/settings/billing',
      });
    } else if (credit.availablePoints < probe.creditLowThreshold) {
      items.push({
        code: 'CREDIT_LOW',
        severity: 'WARNING',
        title: '算力积分余额告急',
        detail: `当前可用 ${credit.availablePoints} 点，低于预警线 ${probe.creditLowThreshold} 点`,
        count: 1,
        actionType: 'INSPECT_NAV',
        actionLabel: '查看余额',
        targetPath: '/settings/billing',
      });
    }
  }

  if (probe.totalActiveDevices > 0 && probe.onlineDevices === 0) {
    const names = probe.offlineDeviceNames.join('、') || '已绑定电脑';
    items.push({
      code: 'DESKTOP_OFFLINE',
      severity: 'CRITICAL',
      title: '电脑助手全部离线',
      detail: `${names} 当前离线或已暂停，内容发布与巡检任务将顺延`,
      count: probe.totalActiveDevices,
      actionType: 'INSPECT_NAV',
      actionLabel: '检查电脑助手',
      targetPath: '/settings/desktop',
    });
  } else if (probe.unhealthySlotsCount > 0) {
    items.push({
      code: 'DESKTOP_OFFLINE',
      severity: 'WARNING',
      title: `${probe.unhealthySlotsCount} 个平台账号槽位需重登`,
      detail: '部分发布或巡检账号登录态已失效，请前往电脑助手重新扫码',
      count: probe.unhealthySlotsCount,
      actionType: 'INSPECT_NAV',
      actionLabel: '去处理槽位',
      targetPath: '/settings/desktop',
    });
  }

  if (probe.errorWecomConnections.length > 0) {
    items.push({
      code: 'WECOM_ERROR',
      severity: 'CRITICAL',
      title: '企微连接状态异常',
      detail: `${probe.errorWecomConnections.join('、')} 授权或回调异常，私域自动回复已受影响`,
      count: probe.errorWecomConnections.length,
      actionType: 'INSPECT_NAV',
      actionLabel: '修复企微连接',
      targetPath: '/scrm?tab=config',
    });
  }

  if (probe.humanTakeoverSessions > 0) {
    items.push({
      code: 'WECOM_ERROR',
      severity: 'CRITICAL',
      title: `${probe.humanTakeoverSessions} 个私域会话待人工接管`,
      detail: '客户触发了人工转接条件，请尽快进入私域托管台回复',
      count: probe.humanTakeoverSessions,
      actionType: 'INSPECT_NAV',
      actionLabel: '立即接管',
      targetPath: '/scrm?tab=live',
    });
  }

  if (probe.overdueTotalLeads > 0) {
    const storeText = probe.overdueStoreNames.length > 0 ? `（涉及 ${probe.overdueStoreNames.join('、')}）` : '';
    const isCritical = probe.overdueHighIntentLeads > 0;
    items.push({
      code: 'LEAD_OVERDUE',
      severity: isCritical ? 'CRITICAL' : 'WARNING',
      title: isCritical
        ? `${probe.overdueHighIntentLeads} 条高意向线索已逾期未跟进`
        : `${probe.overdueTotalLeads} 条线索已过计划跟进时间`,
      detail: `共 ${probe.overdueTotalLeads} 条待跟进线索逾期${storeText}，建议优先联系避免流失`,
      count: probe.overdueTotalLeads,
      actionType: 'INSPECT_NAV',
      actionLabel: '去处理逾期线索',
      targetPath: '/crm?overdueOnly=true',
    });
  }

  if (probe.pendingApprovals > 0) {
    const isCritical = probe.pendingApprovalsOver24h > 0;
    items.push({
      code: 'APPROVAL_BACKLOG',
      severity: isCritical ? 'CRITICAL' : 'WARNING',
      title: `${probe.pendingApprovals} 条 AI 待审批事项积压`,
      detail: isCritical
        ? `其中 ${probe.pendingApprovalsOver24h} 条已等待超过 24 小时，请及时审批放行`
        : '数字员工提交的外发或敏感动作正在等待确认',
      count: probe.pendingApprovals,
      actionType: 'INSPECT_NAV',
      actionLabel: '去审批',
      targetPath: '/approvals',
    });
  }

  const contentIssues = probe.failedPublishOrRenderCount + probe.complianceBlockedCount;
  if (contentIssues > 0) {
    items.push({
      code: 'PUBLISH_OR_COMPLIANCE_FAILED',
      severity: 'WARNING',
      title: `${contentIssues} 项内容发布失败或被合规拦截`,
      detail: `近 7 天发布/成片失败 ${probe.failedPublishOrRenderCount} 项，合规拦截 ${probe.complianceBlockedCount} 项`,
      count: contentIssues,
      actionType: 'INSPECT_NAV',
      actionLabel: '查看内容任务',
      targetPath: '/viral',
    });
  }

  // Feature 903：合同履约到期预警探针（<=7天/已逾期标 CRITICAL 红灯但不强制切入整屏救火态）
  if (probe.legalExpiringTotal > 0) {
    items.push({
      code: 'LEGAL_CONTRACT_EXPIRING',
      severity: probe.legalExpiringCritical > 0 ? 'CRITICAL' : 'WARNING',
      title: `${probe.legalExpiringTotal} 份合同 15 天内到期或待续约处理`,
      detail:
        probe.legalExpiringCritical > 0
          ? `其中 ${probe.legalExpiringCritical} 份距今不足 7 天或已逾期，建议尽快处理续约或发解约通知`
          : '合同关键履约期限临近，点击直达履约台账处理',
      count: probe.legalExpiringTotal,
      actionType: 'INSPECT_NAV',
      actionLabel: '查看履约台账',
      targetPath: '/legal?tab=ledger&filter=expiring',
    });
  }

  // Feature 903：927 企微一线高危客诉上报待跟进探针（超 24h 升 CRITICAL 红灯）
  if (probe.legalEscalatedOpenCount > 0) {
    items.push({
      code: 'LEGAL_COMPLAINT_ESCALATED',
      severity: probe.legalEscalatedOver24hCount > 0 ? 'CRITICAL' : 'WARNING',
      title: `${probe.legalEscalatedOpenCount} 条一线高危客诉待跟进`,
      detail:
        probe.legalEscalatedOver24hCount > 0
          ? `其中 ${probe.legalEscalatedOver24hCount} 条已超过 24 小时未处理，请尽快介入并生成和解方案`
          : '门店一线在企微侧边栏紧急上报了高危客诉，点击查看详情并处理',
      count: probe.legalEscalatedOpenCount,
      actionType: 'INSPECT_NAV',
      actionLabel: '查看客诉详情',
      targetPath: probe.legalEscalatedLatestId
        ? `/legal?tab=ledger&disputeId=${probe.legalEscalatedLatestId}`
        : '/legal?tab=ledger',
    });
  }

  // 严格红灯优先，同级别保持业务优先级顺序
  return items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'CRITICAL' ? -1 : 1));
}

/** 确定性摘要纯函数（0 LLM 调用，100% 来自 PG 真实返回值，杜绝数字幻觉） */
export function formatDeterministicSummary(
  spec: DashboardQuerySpec,
  payload: DashboardToolPayloadDto,
): string {
  const rangeLabel = spec.range === 'TODAY' ? '今日' : spec.range === '30D' ? '近 30 天' : '近 7 天';
  switch (payload.kind) {
    case 'TREND': {
      const firstSeries = payload.series[0];
      const total = firstSeries ? firstSeries.data.reduce((acc, v) => acc + v, 0) : 0;
      const maxVal = firstSeries && firstSeries.data.length > 0 ? Math.max(...firstSeries.data) : 0;
      const peakIdx = firstSeries ? firstSeries.data.indexOf(maxVal) : -1;
      const peakDay = peakIdx >= 0 ? payload.xAxis[peakIdx] : null;
      return peakDay && maxVal > 0
        ? `${rangeLabel}累计 ${total}，峰值出现在 ${peakDay}（${maxVal}）。`
        : `${rangeLabel}累计 ${total}，已按日生成趋势视图。`;
    }
    case 'DISTRIBUTION':
    case 'DONUT': {
      const top = payload.items[0];
      if (!top) return `${rangeLabel}暂无可展示的分布数据。`;
      const shareText = typeof top.sharePct === 'number' ? `，占比 ${top.sharePct}%` : '';
      return `${rangeLabel}首位为「${top.label}」（${top.value}${shareText}），共覆盖 ${payload.items.length} 项。`;
    }
    case 'KPI': {
      const topMetrics = payload.metrics.slice(0, 2).map((m) => `${m.label} ${m.value}`);
      return topMetrics.length > 0
        ? `${rangeLabel}核心读数：${topMetrics.join('，')}。`
        : `${rangeLabel}暂无核心指标读数。`;
    }
    case 'TABLE':
      return `${rangeLabel}共查询到 ${payload.rows.length} 条经营明细记录。`;
  }
}

/** 按角色与多店权益生成推荐问数芯片列表 */
export function getRecommendedQuestions(role: UserRole, canCompareStores: boolean): string[] {
  const base = [
    '近 7 天各渠道线索占比和转化排行',
    '近 7 天线索漏斗转化率拆解',
    '近 7 天每天新增线索与触达趋势',
    '近 7 天 AI 帮省了多少人工工时',
  ];
  if (canCompareStores && role === 'tenant_owner') {
    base.splice(1, 0, '近 7 天各门店线索与成交转化对比');
  }
  return base.slice(0, 4);
}
