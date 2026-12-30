import {
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PLATFORM_LABELS,
  VIRAL_SOURCE_TYPE_LABELS,
  type ViralContentFormat,
  type ViralPlatform,
  type ViralSourceType,
} from '@lingshu/shared';
import type {
  ViralComplianceHitView,
  ViralDraftView,
  ViralGeneView,
  ViralRadarItemView,
  ViralTaskSummaryView,
} from '../../api/viral';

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
        : (VIRAL_SOURCE_TYPE_LABELS[item.sourceType as ViralSourceType] ?? '发现爆款');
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

/** 仅放行 https:// / http:// 安全外链 */
export function safeExternalHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function formatTaskPlatforms(platforms: readonly ViralPlatform[] | undefined): string {
  if (!platforms || platforms.length === 0) return '待生成目标平台';
  return platforms.map((p) => VIRAL_PLATFORM_LABELS[p] ?? p).join(' / ');
}

export function formatTaskShape(row: ViralTaskSummaryView): string {
  const format = row.contentFormat
    ? VIRAL_CONTENT_FORMAT_LABELS[row.contentFormat as ViralContentFormat]
    : '待生成形式';
  return `${format} · ${formatTaskPlatforms(row.platforms)}`;
}

export function complianceLabel(status: ViralTaskSummaryView['complianceStatus']): string {
  if (status === 'BLOCKED') return '含违规词';
  if (status === 'WARNING') return '建议优化';
  if (status === 'PASS') return '合规通过';
  return '待检查';
}

export function taskActionLabel(row: ViralTaskSummaryView): string {
  if (row.status === 'DECONSTRUCT_FAILED') return '重新拆解';
  if (row.status === 'NEED_HUMAN') return '继续发布';
  if (row.status === 'NEEDS_RECONCILE') return '核实发布状态';
  if (row.status === 'DRAFTING' || row.status === 'DECONSTRUCTING') return '生成并微调';
  return '编辑与发布';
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
  if (status === 'COLLECTED') return '已更新';
  if (status === 'UNAVAILABLE') return '作品不可见';
  if (status === 'FAILED') return '拉取失败';
  return '待更新';
}

export function trendWindowLabel(windowCode: string): string {
  if (windowCode === '24H') return '发布 24 小时';
  if (windowCode === '72H') return '发布 72 小时';
  if (windowCode === '168H') return '发布 7 天';
  if (windowCode === 'MANUAL') return '手动刷新';
  return windowCode;
}

/** 分镜口播词标签 */
export function storyboardSpokenLabel(index: number, total: number): string {
  if (index === 0) return '开场钩子口播词';
  if (index === total - 1 && total > 1) return '行动号召口播词（已含评论区暗号）';
  if (index === 1) return '痛点拆解口播词';
  return '门店实景口播词';
}

/** 从基因 structureJson 中提取真实三段节奏，缺失时按推荐形式兜底 */
export function extractGeneSteps(gene: ViralGeneView): readonly [string, string, string] {
  const raw = gene.structureJson ?? {};
  const list = Array.isArray(raw.steps) ? raw.steps : Array.isArray(raw.beats) ? raw.beats : null;
  if (list && list.length >= 3) {
    const names = list.slice(0, 3).map((item) => {
      if (typeof item === 'string' && item.trim()) return item.trim().slice(0, 10);
      if (item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string') {
        return String((item as { label: string }).label).trim().slice(0, 10);
      }
      return '';
    });
    if (names[0] && names[1] && names[2]) return [names[0], names[1], names[2]];
  }
  if (gene.recommendedFormat === 'IMAGE_NOTE') return ['场景吸睛', '细节实拍', '预约引导'];
  if (gene.recommendedFormat === 'SPOKEN_SCRIPT') return ['痛点发问', '干货解答', '到店承诺'];
  return ['3秒吸睛', '实拍证明', '引导留资'];
}

/** 解析草稿合规命中明细（对齐 R-06：按字段与文本全量映射） */
export function extractDraftComplianceHits(draft: ViralDraftView | null): readonly ViralComplianceHitView[] {
  const hits = draft?.complianceResultJson?.hits;
  return Array.isArray(hits) ? hits : [];
}

/** 提取行业推荐盯盘关键词（兜底防空白，闭环 R-09） */
export function recommendIndustryKeywords(industry: string | null | undefined): readonly string[] {
  const key = (industry ?? '').trim();
  if (/餐饮|美食|火锅|烧烤|茶饮|咖啡/.test(key)) {
    return ['同城探店实拍', '老板亲自做菜', '到店必点招牌', '性价比套餐测评'];
  }
  if (/美业|医美|护肤|口腔|丽人/.test(key)) {
    return ['抗初老门店实拍', '真实顾客体验对比', '避坑科普口播', '同城探店团购'];
  }
  if (/教育|培训|少儿|留学/.test(key)) {
    return ['家长最关心问题', '真实课堂实拍', '避坑选课指南', '学员进步案例'];
  }
  if (/家居|装修|建材|全屋/.test(key)) {
    return ['完工实景探店', '装修避坑干货', '预算透明清单', '老房改造对比'];
  }
  return ['同城门店实拍', '真实顾客反馈', '行业避坑干货', '到店体验测评'];
}

export const PLAN_NAME: Record<string, string> = {
  TRIAL: '面试体验版',
  LITE: '轻量获客组',
  PRO: '全能增长小队',
  ENTERPRISE: '企业定制版',
};

export const SWEEP_CADENCE_LABEL: Record<string, string> = {
  WEEKLY_2: '每周 2 次自动盯盘',
  DAILY_1: '每日 1 次自动盯盘',
  DAILY_2: '每日 2 次自动盯盘',
};
