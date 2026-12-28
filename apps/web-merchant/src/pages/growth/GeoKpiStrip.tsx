import { Button, MetricCapsule, ProgressRing } from '@lingshu/ui';
import type { GeoOverviewDto } from '@lingshu/shared';

const money = (n: number) => (n / 100).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' });

/** 4 格核心效果指标条（对齐 COPY-03 大白话文案与等宽数字规范） */
export function GeoKpiStrip({
  report: r,
  days,
  tab,
  onLeads,
  onRoi,
}: {
  report: GeoOverviewDto;
  days: string;
  tab: string;
  onLeads: () => void;
  onRoi: () => void;
}) {
  const mentionReady = (r.recentProbes ?? []).some(
    (p) => p.status === 'SUCCEEDED' && Date.parse(p.createdAt) >= Date.now() - Number(days) * 86400000,
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <MetricCapsule
        highlight={tab === 'keywords'}
        visual={
          <ProgressRing
            aria-label={mentionReady ? `AI 推荐到你的比例 ${r.mentionRatePct}%` : '尚无有效推荐比例'}
            value={mentionReady ? r.mentionRatePct : undefined}
          />
        }
        label="AI 推荐到你的比例"
        value={mentionReady ? `${r.mentionRatePct}%` : '—'}
        subText={`近 ${days} 天 · 按有效实查结果统计`}
      />
      <MetricCapsule
        highlight={tab === 'anchors'}
        label="AI 来读过你名片"
        value={`${r.crawlerHits30d} 次`}
        subText={`已公开 ${r.indexedAnchorCount} / ${r.maxIndexedStores} 家门店`}
      />
      <MetricCapsule
        label={`近 ${days} 天带来咨询`}
        value={String(r.geoLeadsCount)}
        subText="顾客从名片或文章找过来的咨询"
        action={<Button variant="text" onClick={onLeads}>查看咨询客户</Button>}
      />
      <MetricCapsule
        label={`近 ${days} 天带来成交`}
        value={r.geoWonDealAmountCents === null ? '—' : money(r.geoWonDealAmountCents)}
        subText={r.allowFullRoiFunnel ? '可按顾客问题查看成交' : '升级全能增长小队解锁'}
        action={
          <Button variant="text" onClick={onRoi}>
            {r.allowFullRoiFunnel ? '看各问题成交' : '查看套餐说明'}
          </Button>
        }
      />
    </div>
  );
}
