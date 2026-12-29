import type {
  DashboardKpiItemDto,
  DashboardMetricUnit,
  DashboardRange,
} from '@lingshu/shared';
import type { CockpitKpiCardItem } from '@lingshu/ui';

export const DASHBOARD_RANGE_OPTIONS: readonly { readonly value: DashboardRange; readonly label: string }[] = [
  { value: 'TODAY', label: '今日' },
  { value: '7D', label: '近 7 天' },
  { value: '30D', label: '近 30 天' },
];

export function getRangeLabel(range: DashboardRange): string {
  return DASHBOARD_RANGE_OPTIONS.find((item) => item.value === range)?.label ?? '近 7 天';
}

export function formatMetricValue(value: number, unit: DashboardMetricUnit): string {
  switch (unit) {
    case 'CNY_CENTS': {
      const yuan = value / 100;
      return `¥${yuan.toLocaleString('zh-CN', { minimumFractionDigits: yuan % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
    }
    case 'HOURS':
      return `${value.toFixed(1)} 小时`;
    case 'POINTS':
      return `${value.toLocaleString('zh-CN')} 积分`;
    case 'PERCENT':
      return `${value.toFixed(1)}%`;
    case 'COUNT':
    default:
      return value.toLocaleString('zh-CN');
  }
}

export function formatDelta(deltaPct: number | null | undefined): {
  readonly text: string;
  readonly trend: 'up' | 'down' | 'flat';
} {
  if (deltaPct === null || deltaPct === undefined) {
    return { text: '较上周期持平', trend: 'flat' };
  }
  if (deltaPct > 0) {
    return { text: `+${deltaPct.toFixed(1)}% 较上周期`, trend: 'up' };
  }
  if (deltaPct < 0) {
    return { text: `${deltaPct.toFixed(1)}% 较上周期`, trend: 'down' };
  }
  return { text: '0.0% 较上周期', trend: 'flat' };
}

export function toCockpitKpiItems(kpis: readonly DashboardKpiItemDto[]): readonly CockpitKpiCardItem[] {
  return kpis.map((item) => {
    const delta = formatDelta(item.deltaPct);
    return {
      key: item.key,
      label: item.label,
      valueText: formatMetricValue(item.value, item.unit),
      deltaText: delta.text,
      deltaTrend: delta.trend,
      accent: item.key === 'AI_SAVED_HOURS' || item.key === 'DEAL_AMOUNT',
    };
  });
}

export function formatShortUpdatedTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function getDefaultAskSuggestions(canCompareStores: boolean): readonly string[] {
  const base = [
    '近 7 天各渠道线索趋势',
    '各渠道线索转化排行',
    '本周 AI 帮省人工拆解',
    '当前有哪些异常待处理',
  ];
  return canCompareStores ? [...base, '各门店线索与转化对比'] : base;
}
