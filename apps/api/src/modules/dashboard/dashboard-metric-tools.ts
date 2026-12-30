import {
  AI_ROI_MINUTES_PER_ACTION,
  hasPermission,
  type DashboardDetailColumn,
  type DashboardDetailRow,
  type DashboardQuerySpec,
  type DashboardToolPayloadDto,
  type PlanCode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  dashboardAlertsRepository,
  dashboardMetricsRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildAlertItems,
  computeSavedHours,
  formatChannelLabel,
  resolveDashboardTimeWindow,
} from './dashboard.constants.js';

export type ControlledToolExecResult =
  | { readonly status: 'OK'; readonly payload: DashboardToolPayloadDto }
  | { readonly status: 'DEGRADED'; readonly degradedReason: string };

export interface ControlledToolScope {
  readonly planCode: PlanCode;
  readonly authorizedStoreIds: readonly StoreId[];
  readonly selectedStoreId?: StoreId | 'ALL';
}

function resolveEffectiveStoreIds(scope: ControlledToolScope): StoreId[] | null {
  if (scope.authorizedStoreIds.length === 0) return [];
  if (!scope.selectedStoreId || scope.selectedStoreId === 'ALL') {
    return [...scope.authorizedStoreIds];
  }
  if (!scope.authorizedStoreIds.includes(scope.selectedStoreId)) {
    return null;
  }
  return [scope.selectedStoreId];
}

function toPct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

/** 纯整数分转元文本（避免浮点精度误差） */
function formatCentsToYuanText(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.trunc(Math.abs(cents));
  const yuan = Math.trunc(abs / 100);
  const rem = abs % 100;
  return rem === 0 ? `${sign}${yuan}` : `${sign}${yuan}.${String(rem).padStart(2, '0')}`;
}

/**
 * 6 类受控只读经营查询工具白名单执行器（严禁自由 SQL）
 * - 强制注入 tenantId、authorizedStoreIds、canViewFinancial 与 planCode
 * - 门店或套餐降级越权时不抛 500，返回 DEGRADED 以便问数拦截或 Pin 卡片温和降级
 */
export async function executeControlledMetricTool(
  db: LingShuDb,
  ctx: TenantContext,
  scope: ControlledToolScope,
  spec: DashboardQuerySpec,
  now: Date = new Date(),
): Promise<ControlledToolExecResult> {
  const canViewFinancial = hasPermission(ctx.role, 'billing.view');
  const effectiveStoreIds = resolveEffectiveStoreIds(scope);
  if (effectiveStoreIds === null) {
    return {
      status: 'DEGRADED',
      degradedReason: '所属门店或权限范围已变更，当前视角暂不可读取',
    };
  }

  if (spec.toolId === 'query_store_comparison') {
    if (scope.planCode !== 'ENTERPRISE' || ctx.role !== 'tenant_owner') {
      return {
        status: 'DEGRADED',
        degradedReason: '跨门店对比仅对企业定制版老板开放，当前权限或套餐暂不可查看',
      };
    }
  }

  const window = resolveDashboardTimeWindow(spec.range, now);
  const limit = spec.limit ?? 8;

  return withTenantTransaction(db, ctx.tenantId, async (tx) => {
    switch (spec.toolId) {
      case 'query_lead_funnel': {
        const f = await dashboardMetricsRepository.queryMonotonicLeadFunnel(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
          spec.channelFilter,
        );
        const rows: DashboardDetailRow[] = [
          { stage: '新增线索', count: f.newLeads, rate: '100%' },
          { stage: '已触达', count: f.contacted, rate: `${toPct(f.contacted, f.newLeads)}%` },
          { stage: '高意向', count: f.highIntent, rate: `${toPct(f.highIntent, f.contacted)}%` },
          { stage: '已成交', count: f.won, rate: `${toPct(f.won, f.highIntent)}%` },
        ];
        const columns: DashboardDetailColumn[] = [
          { key: 'stage', label: '漏斗阶段', align: 'left' },
          { key: 'count', label: '线索数', align: 'right' },
          { key: 'rate', label: '阶段转化率', align: 'right' },
        ];
        if (spec.chartType === 'TABLE') {
          return { status: 'OK', payload: { kind: 'TABLE', columns, rows } };
        }
        return {
          status: 'OK',
          payload: {
            kind: 'DISTRIBUTION',
            unit: 'COUNT',
            items: [
              { label: '新增线索', value: f.newLeads, sharePct: 100 },
              { label: '已触达', value: f.contacted, sharePct: toPct(f.contacted, f.newLeads) },
              { label: '高意向', value: f.highIntent, sharePct: toPct(f.highIntent, f.newLeads) },
              { label: '已成交', value: f.won, sharePct: toPct(f.won, f.newLeads) },
            ],
            detailColumns: columns,
            detailRows: rows,
          },
        };
      }

      case 'query_channel_trend': {
        const rows = await dashboardMetricsRepository.queryDailyLeadTrend(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
          spec.channelFilter,
        );
        return {
          status: 'OK',
          payload: {
            kind: 'TREND',
            unit: 'COUNT',
            xAxis: rows.map((r) => r.dayKey),
            series: [
              { name: '新增线索', data: rows.map((r) => r.leadsCount) },
              { name: '已触达', data: rows.map((r) => r.contactedCount) },
            ],
            detailColumns: [
              { key: 'day', label: '日期', align: 'left' },
              { key: 'leads', label: '新增线索', align: 'right' },
              { key: 'contacted', label: '已触达', align: 'right' },
            ],
            detailRows: rows.map((r) => ({
              day: r.dayKey,
              leads: r.leadsCount,
              contacted: r.contactedCount,
            })),
          },
        };
      }

      case 'query_channel_ranking': {
        const rows = await dashboardMetricsRepository.queryChannelRanking(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
          limit,
        );
        const total = rows.reduce((acc, r) => acc + r.leadsCount, 0);
        const detailColumns: DashboardDetailColumn[] = [
          { key: 'channel', label: '获客渠道', align: 'left' },
          { key: 'leads', label: '线索数', align: 'right' },
          { key: 'highIntent', label: '高意向', align: 'right' },
          { key: 'won', label: '成交数', align: 'right' },
          ...(canViewFinancial
            ? [{ key: 'dealYuan', label: '成交额(元)', align: 'right' as const }]
            : []),
        ];
        const detailRows: DashboardDetailRow[] = rows.map((r) => ({
          channel: formatChannelLabel(r.channel),
          leads: r.leadsCount,
          highIntent: r.highIntentCount,
          won: r.wonCount,
          ...(canViewFinancial ? { dealYuan: formatCentsToYuanText(r.dealAmountCents) } : {}),
        }));

        if (spec.chartType === 'TABLE') {
          return { status: 'OK', payload: { kind: 'TABLE', columns: detailColumns, rows: detailRows } };
        }
        if (spec.chartType === 'DONUT') {
          return {
            status: 'OK',
            payload: {
              kind: 'DONUT',
              unit: 'COUNT',
              items: rows.map((r) => ({
                label: formatChannelLabel(r.channel),
                value: r.leadsCount,
                sharePct: toPct(r.leadsCount, total),
              })),
              detailColumns,
              detailRows,
            },
          };
        }
        return {
          status: 'OK',
          payload: {
            kind: 'DISTRIBUTION',
            unit: 'COUNT',
            items: rows.map((r) => ({
              label: formatChannelLabel(r.channel),
              value: r.leadsCount,
              sharePct: toPct(r.leadsCount, total),
              secondaryText: `成交 ${r.wonCount}`,
            })),
            detailColumns,
            detailRows,
          },
        };
      }

      case 'query_store_comparison': {
        const rows = await dashboardMetricsRepository.queryStoreComparison(
          tx,
          ctx.tenantId,
          scope.authorizedStoreIds,
          window.startAt,
          window.endAt,
          limit,
        );
        const total = rows.reduce((acc, r) => acc + r.leadsCount, 0);
        const detailColumns: DashboardDetailColumn[] = [
          { key: 'storeName', label: '门店', align: 'left' },
          { key: 'leads', label: '新增线索', align: 'right' },
          { key: 'won', label: '成交数', align: 'right' },
          { key: 'rate', label: '转化率', align: 'right' },
          ...(canViewFinancial
            ? [{ key: 'dealYuan', label: '成交额(元)', align: 'right' as const }]
            : []),
        ];
        const detailRows: DashboardDetailRow[] = rows.map((r) => ({
          storeName: r.storeName,
          leads: r.leadsCount,
          won: r.wonCount,
          rate: `${toPct(r.wonCount, r.leadsCount)}%`,
          ...(canViewFinancial ? { dealYuan: formatCentsToYuanText(r.dealAmountCents) } : {}),
        }));
        if (spec.chartType === 'TABLE') {
          return { status: 'OK', payload: { kind: 'TABLE', columns: detailColumns, rows: detailRows } };
        }
        return {
          status: 'OK',
          payload: {
            kind: 'DISTRIBUTION',
            unit: 'COUNT',
            items: rows.map((r) => ({
              label: r.storeName,
              value: r.leadsCount,
              sharePct: toPct(r.leadsCount, total),
              secondaryText: `成交 ${r.wonCount}`,
            })),
            detailColumns,
            detailRows,
          },
        };
      }

      case 'query_ai_roi_breakdown': {
        const actions = await dashboardMetricsRepository.queryAiRoiActions(
          tx,
          ctx.tenantId,
          effectiveStoreIds,
          window.startAt,
          window.endAt,
        );
        const { savedHours, totalMinutes } = computeSavedHours(actions);
        const breakdown = [
          { label: '企微自动回复', count: actions.wecomAutoReply, minutes: actions.wecomAutoReply * AI_ROI_MINUTES_PER_ACTION.wecomAutoReply },
          { label: 'AI 内容创作', count: actions.contentGenerated, minutes: actions.contentGenerated * AI_ROI_MINUTES_PER_ACTION.contentGenerated },
          { label: '矩阵自动发布', count: actions.matrixPublished, minutes: actions.matrixPublished * AI_ROI_MINUTES_PER_ACTION.matrixPublished },
          { label: '公域线索挖掘', count: actions.publicLeadMined, minutes: actions.publicLeadMined * AI_ROI_MINUTES_PER_ACTION.publicLeadMined },
          { label: '沉默唤醒/朋友圈', count: actions.nurtureTriggered, minutes: actions.nurtureTriggered * AI_ROI_MINUTES_PER_ACTION.nurtureTriggered },
        ];
        const detailColumns: DashboardDetailColumn[] = [
          { key: 'action', label: 'AI 执行动作', align: 'left' },
          { key: 'count', label: '完成次数', align: 'right' },
          { key: 'hours', label: '折算省时(小时)', align: 'right' },
        ];
        const detailRows: DashboardDetailRow[] = breakdown.map((b) => ({
          action: b.label,
          count: b.count,
          hours: Math.round(b.minutes / 6) / 10,
        }));

        if (spec.chartType === 'KPI') {
          return {
            status: 'OK',
            payload: {
              kind: 'KPI',
              metrics: [
                { key: 'SAVED_HOURS', label: 'AI 累计省时', value: savedHours, unit: 'HOURS' },
                { key: 'TOTAL_ACTIONS', label: '完成动作总数', value: breakdown.reduce((s, b) => s + b.count, 0), unit: 'COUNT' },
              ],
              detailColumns,
              detailRows,
            },
          };
        }
        return {
          status: 'OK',
          payload: {
            kind: 'DISTRIBUTION',
            unit: 'HOURS',
            items: breakdown.map((b) => ({
              label: b.label,
              value: Math.round(b.minutes / 6) / 10,
              sharePct: toPct(b.minutes, totalMinutes),
              secondaryText: `${b.count} 次`,
            })),
            detailColumns,
            detailRows,
          },
        };
      }

      case 'query_exception_summary': {
        const probe = await dashboardAlertsRepository.probeAlerts(tx, ctx.tenantId, effectiveStoreIds, now);
        const credit = await dashboardMetricsRepository.getCreditAccountSnapshot(tx, ctx.tenantId);
        const alerts = buildAlertItems(probe, credit, canViewFinancial);
        const columns: DashboardDetailColumn[] = [
          { key: 'severity', label: '级别', align: 'left' },
          { key: 'title', label: '异常项', align: 'left' },
          { key: 'count', label: '数量', align: 'right' },
        ];
        const rows: DashboardDetailRow[] = alerts.map((a) => ({
          severity: a.severity === 'CRITICAL' ? '红灯高危' : '黄灯预警',
          title: a.title,
          count: a.count,
        }));
        if (spec.chartType === 'KPI') {
          const criticalCount = alerts.filter((a) => a.severity === 'CRITICAL').length;
          return {
            status: 'OK',
            payload: {
              kind: 'KPI',
              metrics: [
                { key: 'CRITICAL_ALERTS', label: '红灯高危异常', value: criticalCount, unit: 'COUNT' },
                { key: 'TOTAL_ALERTS', label: '全部异常项', value: alerts.length, unit: 'COUNT' },
              ],
              detailColumns: columns,
              detailRows: rows,
            },
          };
        }
        return { status: 'OK', payload: { kind: 'TABLE', columns, rows } };
      }
    }
  });
}
