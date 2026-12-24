import { Button, MetricCapsule, ProgressRing } from '@lingshu/ui';
import type { GeoOverviewDto } from '@lingshu/shared';

const money = (n: number) => (n / 100).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' });

/** 前两张卡只展示结果；后两张卡把入口放进卡片内，避免按钮掉到卡片外面 */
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
            aria-label={mentionReady ? `品牌 AI 提及率 ${r.mentionRatePct}%` : '尚无有效提及率'}
            value={mentionReady ? r.mentionRatePct : undefined}
          />
        }
        label="品牌 AI 提及率"
        value={mentionReady ? r.mentionRatePct + '%' : '—'}
        subText={'近 ' + days + ' 天 · 仅统计有效结果'}
      />
      <MetricCapsule
        highlight={tab === 'anchors'}
        label="近 30 天 AI 抓取"
        value={String(r.crawlerHits30d)}
        subText={`已收录 ${r.indexedAnchorCount} / ${r.maxIndexedStores} 家门店`}
      />
      <MetricCapsule
        label={'近 ' + days + ' 天带来的咨询'}
        value={String(r.geoLeadsCount)}
        subText="顾客从名片或文章找过来的咨询"
        action={<Button variant="text" onClick={onLeads}>查看线索中心</Button>}
      />
      <MetricCapsule
        label={'近 ' + days + ' 天带来的成交'}
        value={r.geoWonDealAmountCents === null ? '—' : money(r.geoWonDealAmountCents)}
        subText={r.allowFullRoiFunnel ? '可按搜索词查看成交' : '升级全能增长小队解锁'}
        action={
          <Button variant="text" onClick={onRoi}>
            {r.allowFullRoiFunnel ? '查看搜索词成交' : '查看套餐说明'}
          </Button>
        }
      />
    </div>
  );
}
