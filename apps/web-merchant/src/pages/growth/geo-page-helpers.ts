import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  type GeoAnchorPageItemDto,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
} from '@lingshu/shared';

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
  if (state === 'PASS') return '合规通过';
  if (state === 'REJECTED') return '未通过合规检查，请修订';
  return '保存资料后检查合规';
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
  if (/积分不足|INSUFFICIENT|CREDIT_/i.test(text)) return '积分不足，请充值后再生成';
  if (/STRUCTURED_OUTPUT|结构化输出|不合规/i.test(text)) return '稿件格式没有整理成功，请再生成一次';
  if (/未通过合规|COMPLIANCE_/i.test(text)) return '稿件未通过合规检查，请调整后重试';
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
    return { tone: 'warning', message: `已生成 ${created} 篇，另有 ${failed.length} 篇未完成，请稍后补生成` };
  }
  return { tone: 'success', message: '稿件已生成，请核对后分发' };
}

export function publishBlockReason(page: GeoAnchorPageItemDto): string | null {
  if (page.adminForceOffline) return '平台已暂停公开访问，恢复前不能上线';
  if (!page.factsComplete) return '请先补全名称、业务、地区和联系方式';
  if (page.complianceState !== 'PASS') {
    return page.complianceState === 'REJECTED' ? '合规未通过，请修订后再上线' : '请先保存资料并完成合规检查';
  }
  return null;
}
