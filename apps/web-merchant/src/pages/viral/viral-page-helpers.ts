import {
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PLATFORM_LABELS,
  VIRAL_SOURCE_TYPE_LABELS,
  type ViralContentFormat,
  type ViralPlatform,
  type ViralSourceType,
} from '@lingshu/shared';
import type { ViralRadarItemView, ViralTaskSummaryView } from '../../api/viral';

export type ViralTabKey = 'radar' | 'tasks' | 'genes' | 'roi';

export const CNY_FORMATTER = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const PERCENT_FORMATTER = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 整数分安全格式化为人民币，避免浮点除法 */
export function formatCentsToCny(cents: number): string {
  const safe = Math.trunc(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return `${sign}${CNY_FORMATTER.format(Number(`${yuan}.${String(fen).padStart(2, '0')}`))}`;
}

export function formatDurationSec(durationSec: number): string {
  const safe = Math.max(0, Math.trunc(durationSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function radarMediaBadge(item: ViralRadarItemView): string {
  if (item.durationSec != null) return formatDurationSec(item.durationSec);
  return `${item.imageCount ?? 3} 张`;
}

export function radarMetricText(item: ViralRadarItemView): string {
  const m = item.metricsJson ?? {};
  const plays = typeof m.plays === 'number' ? m.plays : null;
  const likes = typeof m.likes === 'number' ? m.likes : null;
  const collects = typeof m.collects === 'number' ? m.collects : null;
  if (plays != null) return `${plays.toLocaleString('zh-CN')} 播放`;
  if (likes != null || collects != null) {
    return `${((likes ?? 0) + (collects ?? 0)).toLocaleString('zh-CN')} 赞藏`;
  }
  return item.authorName ?? '行业热榜';
}

export function radarSourceMeta(item: ViralRadarItemView): string {
  const source =
    item.sourceType === 'RADAR_BENCHMARK'
      ? '对标号'
      : item.sourceType === 'RADAR_KEYWORD'
        ? '行业词'
        : (VIRAL_SOURCE_TYPE_LABELS[item.sourceType as ViralSourceType] ?? '爆款雷达');
  return item.authorName ? `${source} · ${item.authorName}` : source;
}

export function radarOpeningLine(item: ViralRadarItemView): string {
  return item.highPotentialReason ?? '先抛出顾客最关心的问题，再给出本店可验证的答案。';
}

export function radarNarrativeLine(item: ViralRadarItemView): string {
  if (item.recommendedFormat === 'IMAGE_NOTE') return '场景切入 → 实拍细节 → 预约提示';
  if (item.recommendedFormat === 'SPOKEN_SCRIPT') return '顾客疑问 → 店主回答 → 服务承诺';
  return '开场钩子 → 实拍过程 → 转化引导';
}

export function radarInsight(item: ViralRadarItemView): string {
  return item.highPotentialReason
    ? `${item.highPotentialReason}。可结合本店实拍素材改写成适合门店的内容。`
    : '点击封面可查看开场钩子、叙事顺序与本店改编建议。';
}

export function formatTaskPlatforms(platforms: readonly ViralPlatform[] | undefined): string {
  if (!platforms || platforms.length === 0) return '待生成目标平台';
  return platforms.map((p) => VIRAL_PLATFORM_LABELS[p] ?? p).join(' / ');
}

export function formatTaskShape(row: ViralTaskSummaryView): string {
  const format = row.contentFormat
    ? VIRAL_CONTENT_FORMAT_LABELS[row.contentFormat as ViralContentFormat]
    : '待生成形态';
  return `${format} · ${formatTaskPlatforms(row.platforms)}`;
}

export function complianceLabel(status: ViralTaskSummaryView['complianceStatus']): string {
  if (status === 'BLOCKED') return '合规拦截';
  if (status === 'WARNING') return '1 处建议优化';
  if (status === 'PASS') return '合规通过';
  return '待复检';
}

export function taskActionLabel(row: ViralTaskSummaryView): string {
  if (row.status === 'NEED_HUMAN') return '继续发布';
  if (row.status === 'NEEDS_RECONCILE') return '核实发布状态';
  if (row.status === 'DRAFTING' || row.status === 'DECONSTRUCTING') return '生成并微调';
  return '微调并发布';
}

export function relativeReuseLabel(iso: string | null | undefined): string {
  if (!iso) return '尚未复用';
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));
  if (days <= 0) return '最近复用：今天';
  if (days < 7) return `最近复用：${days} 天前`;
  if (days < 30) return `最近复用：${Math.floor(days / 7)} 周前`;
  return `最近复用：${Math.floor(days / 30)} 个月前`;
}

export function metricsStatusLabel(status: string): string {
  if (status === 'COLLECTED') return '已回采';
  if (status === 'UNAVAILABLE') return '不可见（已停采）';
  if (status === 'FAILED') return '回采失败';
  return '待回采';
}

/** 分镜口播词标签对齐原型四段叙事角色 */
export function storyboardSpokenLabel(index: number, total: number): string {
  if (index === 0) return '开场钩子口播词';
  if (index === total - 1 && total > 1) return '行动号召口播词（已嵌入归因暗号）';
  if (index === 1) return '痛点拆解口播词';
  return '产品/服务实景口播词';
}

export const PLAN_NAME: Record<string, string> = {
  TRIAL: '体验版',
  LITE: '轻量获客组',
  PRO: '全能增长小队',
  ENTERPRISE: '企业定制版',
};

export const SWEEP_CADENCE_LABEL: Record<string, string> = {
  WEEKLY_2: '每周 2 次自动巡检',
  DAILY_1: '每日 1 次自动巡检',
  DAILY_2: '每日 2 次自动巡检',
};
