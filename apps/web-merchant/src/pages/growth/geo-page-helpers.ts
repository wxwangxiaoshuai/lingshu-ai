import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  type GeoAnchorPageItemDto,
  type GeoOverviewDto,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
} from '@lingshu/shared';

export type GeoTabKey = 'keywords' | 'anchors' | 'syndicate' | 'poi';

export interface GeoActionGuideItem {
  readonly tone: 'info' | 'success';
  readonly message: string;
  readonly primaryLabel: string;
  readonly targetTab: GeoTabKey;
  readonly secondaryLabel?: string;
  readonly secondaryTab?: GeoTabKey;
}

export type KeywordMentionState = 'unmentioned' | 'mentioned' | 'unprobed';

/** 判定当前门店是否处于首次进入无数据态（FR-02） */
export function isFirstTimeEmpty(input: {
  readonly termsCount: number;
  readonly anchorsCount: number;
  readonly itemsCount: number;
}): boolean {
  return input.termsCount === 0 && input.anchorsCount === 0 && input.itemsCount === 0;
}

/** 根据三大引擎最近一次实查结果判定问题是否被 AI 推荐（FR-04） */
export function keywordMentionState(
  keywordId: string,
  recentProbes: GeoOverviewDto['recentProbes'],
): KeywordMentionState {
  const probes = recentProbes.filter((p) => p.keywordId === keywordId && p.status === 'SUCCEEDED');
  if (probes.length === 0) return 'unprobed';
  const latestByEngine = new Map<string, (typeof probes)[number]>();
  for (const p of probes) {
    if (!latestByEngine.has(p.engine)) latestByEngine.set(p.engine, p);
  }
  const latest = [...latestByEngine.values()];
  if (latest.some((p) => p.brandMentioned === true || (typeof p.brandRank === 'number' && p.brandRank > 0))) {
    return 'mentioned';
  }
  return 'unmentioned';
}

/** 顶部动态「建议先做」优先级计算（BR-02：名片 > 地图信息 > 未推荐问题） */
export function computeActionGuide(input: {
  readonly anchor?: GeoAnchorPageItemDto;
  readonly mismatchPoiCount: number;
  readonly unmentionedKeywordCount: number;
}): GeoActionGuideItem {
  const anchorNotReady =
    !input.anchor ||
    !input.anchor.factsComplete ||
    (input.anchor.indexState !== 'INDEXABLE' && !input.anchor.adminForceOffline);

  if (anchorNotReady) {
    return {
      tone: 'info',
      message: !input.anchor?.factsComplete
        ? '你的官方门店名片还缺必填资料，补齐并公开后 AI 才能读到门店信息。'
        : '官方门店名片尚未公开上线，公开后顾客在 AI 搜店时才能看到你的名片。',
      primaryLabel: '去完善并公开名片',
      targetTab: 'anchors',
      ...(input.mismatchPoiCount > 0
        ? { secondaryLabel: `还有 ${input.mismatchPoiCount} 个地图信息待核对`, secondaryTab: 'poi' as const }
        : {}),
    };
  }
  if (input.mismatchPoiCount > 0) {
    return {
      tone: 'info',
      message: `有 ${input.mismatchPoiCount} 个地图平台的门店信息与本店不一致，改齐后能减少 AI 抓错地址电话。`,
      primaryLabel: '去核对地图信息',
      targetTab: 'poi',
      ...(input.unmentionedKeywordCount > 0
        ? { secondaryLabel: `有 ${input.unmentionedKeywordCount} 个问题没推荐我`, secondaryTab: 'keywords' as const }
        : {}),
    };
  }
  if (input.unmentionedKeywordCount > 0) {
    return {
      tone: 'info',
      message: `当前有 ${input.unmentionedKeywordCount} 个顾客常问问题 AI 还没推荐你，写几篇文章发到高引用平台抢推荐。`,
      primaryLabel: '去看未推荐问题',
      targetTab: 'keywords',
    };
  }
  return {
    tone: 'success',
    message: '门店名片、地图信息与重点问题状态良好，建议保持定期发文与每周复查。',
    primaryLabel: '去写新文章保持曝光',
    targetTab: 'syndicate',
  };
}

/** 生成页头「让总管家帮我办」一次性预填提示语（FR-01） */
export function buildGeoConciergePrompt(storeName: string, guide?: GeoActionGuideItem): string {
  const prefix = storeName ? `帮我的门店「${storeName}」做一下 AI 搜店获客优化：` : '帮我做一下 AI 搜店获客优化：';
  if (!guide || guide.tone === 'success') {
    return `${prefix}帮我查一下最近豆包、DeepSeek、腾讯元宝的推荐情况，并安排下一批推荐文章。`;
  }
  return `${prefix}${guide.message}请先给我具体执行方案。`;
}

const COMPLETENESS_FIELDS: ReadonlyArray<{ readonly key: string; readonly label: string }> = [
  { key: 'storeName', label: '门店名称' },
  { key: 'mainBusiness', label: '主营业务' },
  { key: 'city', label: '所在城市' },
  { key: 'address', label: '详细地址' },
  { key: 'businessHours', label: '营业时间' },
  { key: 'contactPhone', label: '联系电话' },
  { key: 'coverUrl', label: '门头封面图' },
];

/** 计算官方门店名片资料完善度（7 项）与缺项列表（FR-06） */
export function computeAnchorCompleteness(
  snapshot: Record<string, unknown> | null | undefined,
): { readonly percent: number; readonly filled: number; readonly total: number; readonly missing: readonly string[] } {
  const data = snapshot ?? {};
  const missing: string[] = [];
  for (const field of COMPLETENESS_FIELDS) {
    const val = data[field.key];
    if (typeof val !== 'string' || !val.trim()) missing.push(field.label);
  }
  const total = COMPLETENESS_FIELDS.length;
  const filled = total - missing.length;
  return { percent: Math.round((filled / total) * 100), filled, total, missing };
}

/** 空字段统一显示「未填写」，避免名片卡出现空白行 */
export function displayFact(value: unknown): string {
  if (typeof value === 'string') return value.trim() || '未填写';
  if (value == null || value === '') return '未填写';
  return String(value);
}

export function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

/** 渠道矩阵接口字段为 citedCount；兼容旧前端误读的 aiCitedCount */
export function citedCountOf(row: {
  readonly citedCount?: number;
  readonly aiCitedCount?: number;
}): number {
  return row.citedCount ?? row.aiCitedCount ?? 0;
}

export function normalizeChannelMetrics(
  rows: ReadonlyArray<Partial<GeoSyndicateChannelMetricsItemDto> & { readonly aiCitedCount?: number }> | undefined,
): GeoSyndicateChannelMetricsItemDto[] {
  return (rows ?? []).map((row) => ({
    channel: row.channel ?? '',
    channelLabel: row.channelLabel ?? '',
    publishedCount: row.publishedCount ?? 0,
    draftCount: row.draftCount ?? 0,
    citedCount: citedCountOf(row),
    citationRatePct: row.citationRatePct ?? 0,
    leadsCount: row.leadsCount ?? 0,
  }));
}

export function complianceLabel(state: string): string {
  if (state === 'PASS') return '内容安全已通过';
  if (state === 'REJECTED') return '内容安全未通过，请修改';
  return '保存资料后自动检查';
}

/** 旧核查记录曾把本店资料标成「官方标准信息」，展示时改回商家能核对的说法 */
export function displayPoiCopy(pack: string | null | undefined): string {
  if (!pack) return '';
  return pack.replace(/^【官方标准信息】/, '本店资料：');
}

/** 把渠道失败原因收成商家能看懂的话，避免把内部错误码直接弹出来 */
export function readableSyndicateFailReason(reason: string | undefined): string {
  const text = (reason ?? '').trim();
  if (!text) return '生成失败，请稍后重试';
  if (/MODEL_PROVIDER_UNAVAILABLE|HTTP 401|通道暂不可用|无可用模型|全部熔断|未配置可用模型|路由策略|模型服务|模型.*不可用/i.test(text)) {
    return '内容生成服务暂时不可用，请稍后重试';
  }
  if (/TIMEOUT|超时/i.test(text)) return '生成超时，请稍后重试';
  if (/积分不足|INSUFFICIENT|CREDIT_/i.test(text)) return '能量点不足，请充值后再生成';
  if (/STRUCTURED_OUTPUT|结构化输出|不合规/i.test(text)) return '稿件格式没有整理成功，请再生成一次';
  if (/未通过合规|COMPLIANCE_/i.test(text)) return '稿件未通过内容安全检查，请调整后重试';
  if (/^[A-Z0-9_]+$/.test(text)) return '生成失败，请稍后重试';
  return text;
}

export function summarizeSyndicateGenerate(input: {
  readonly items?: readonly unknown[];
  readonly failedChannels?: ReadonlyArray<{ channel: string; reason?: string }>;
  readonly failed?: ReadonlyArray<{ channel: string; reason?: string; message?: string }>;
}): { tone: 'success' | 'warning' | 'error'; message: string } {
  const created = input.items?.length ?? 0;
  const failed = input.failedChannels ?? input.failed ?? [];
  if (created === 0) {
    const first = failed[0] as { channel: string; reason?: string; message?: string } | undefined;
    const channel = first ? (GEO_SYNDICATE_CHANNEL_LABELS[first.channel as GeoSyndicateChannel] ?? first.channel) : '';
    const reason = readableSyndicateFailReason(first?.reason ?? first?.message);
    return {
      tone: 'error',
      message: channel ? `${channel}稿件没有生成成功：${reason}` : `稿件没有生成成功：${reason}`,
    };
  }
  if (failed.length > 0) {
    return { tone: 'warning', message: `已写好 ${created} 篇，另有 ${failed.length} 篇未完成，请稍后补写` };
  }
  return { tone: 'success', message: '文章已写好，请核对后发布' };
}

export function publishBlockReason(page: GeoAnchorPageItemDto): string | null {
  if (page.adminForceOffline) return '平台已暂停公开访问，恢复前不能上线';
  if (!page.factsComplete) return '请先补全名称、业务、地区和联系方式';
  if (page.complianceState !== 'PASS') {
    return page.complianceState === 'REJECTED' ? '内容安全未通过，请修改后再公开' : '请先保存资料并完成内容安全检查';
  }
  return null;
}
