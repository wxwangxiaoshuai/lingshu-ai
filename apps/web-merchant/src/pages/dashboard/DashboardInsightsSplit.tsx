import type {
  DashboardFunnelStageDto,
  DashboardPublicVoiceDto,
  DashboardSnapshotDto,
  StoreId,
} from '@lingshu/shared';
import {
  Button,
  CockpitFunnel,
  CockpitPanel,
  CockpitRankRow,
  EmptyState,
  SegmentedControl,
  Text,
  type CockpitFunnelStage,
  type CockpitPublicVoiceItem,
} from '@lingshu/ui';
import { useState } from 'react';
import { formatMetricValue } from './dashboard-format';

type RankTab = 'channels' | 'agents' | 'stores';

export interface DashboardInsightsSplitProps {
  readonly publicVoice: DashboardPublicVoiceDto;
  readonly funnel: readonly DashboardFunnelStageDto[];
  readonly rankings: DashboardSnapshotDto['rankings'];
  readonly isMultiStore: boolean;
  readonly canSwitchStore: boolean;
  readonly canCompareStores: boolean;
  readonly canViewFinancial: boolean;
  readonly onFunnelStageClick: (stageKey: string) => void;
  readonly onSelectStore: (storeId: StoreId) => void;
  readonly onNavigate: (path: string) => void;
}

const STAGE_COLOR: Record<DashboardFunnelStageDto['key'], 1 | 2 | 4 | 5> = {
  NEW: 1,
  CONTACTED: 2,
  HIGH_INTENT: 4,
  WON: 5,
};

/** 7:5 深度洞察双栏：左栏公域声量 + 4 阶单调漏斗，右栏带占比光条的效能排行 */
export function DashboardInsightsSplit({
  publicVoice,
  funnel,
  rankings,
  isMultiStore,
  canSwitchStore,
  canCompareStores,
  canViewFinancial,
  onFunnelStageClick,
  onSelectStore,
  onNavigate,
}: DashboardInsightsSplitProps) {
  const [rankTab, setRankTab] = useState<RankTab>('channels');
  // 多店老板均展示「门店」Tab（企业版直接看对比并支持点击切店；非企业版展示升级企业版引导）
  const showStoreTab = canCompareStores || (isMultiStore && canSwitchStore);
  const activeTab: RankTab = rankTab === 'stores' && !showStoreTab ? 'channels' : rankTab;

  const voiceItems: CockpitPublicVoiceItem[] = [
    {
      key: 'viral',
      label: '追爆播放曝光',
      valueText: publicVoice.viralImpressions.value.toLocaleString('zh-CN'),
      available: publicVoice.viralImpressions.available,
    },
    {
      key: 'geo',
      label: 'AI 搜索提及率',
      valueText: `${publicVoice.geoMentionRatePct.value.toFixed(1)}%`,
      available: publicVoice.geoMentionRatePct.available,
    },
    {
      key: 'published',
      label: '已发布内容',
      valueText: `${publicVoice.publishedContents.value.toLocaleString('zh-CN')} 篇`,
      available: publicVoice.publishedContents.available,
    },
  ];

  const funnelStages: CockpitFunnelStage[] = funnel.map((s) => ({
    key: s.key,
    label: s.label,
    count: s.count,
    conversionPct: s.conversionPct,
    colorIndex: STAGE_COLOR[s.key],
  }));

  const tabOptions: readonly { readonly value: RankTab; readonly label: string }[] = showStoreTab
    ? [
        { value: 'channels', label: '渠道' },
        { value: 'agents', label: '数字员工' },
        { value: 'stores', label: '门店' },
      ]
    : [
        { value: 'channels', label: '渠道' },
        { value: 'agents', label: '数字员工' },
      ];

  const maxChannelLeads = Math.max(1, ...rankings.channels.map((c) => c.leadsCount));
  const maxAgentHours = Math.max(0.1, ...rankings.agents.map((a) => a.savedHours));
  const maxStoreLeads = Math.max(1, ...rankings.stores.map((s) => s.leadsCount));

  return (
    <div className="cockpit-split">
      <CockpitPanel
        title="公域声量与全域转化漏斗"
        headerExtra={
          <Text size="label" tone="muted">
            同源单调统计 · 点击下钻
          </Text>
        }
      >
        <CockpitFunnel
          publicVoiceItems={voiceItems}
          stages={funnelStages}
          onStageClick={onFunnelStageClick}
        />
      </CockpitPanel>

      <CockpitPanel
        title="效能排行"
        headerExtra={
          <SegmentedControl
            size="sm"
            aria-label="排行维度切换"
            value={activeTab}
            onValueChange={(v) => setRankTab(v as RankTab)}
            options={tabOptions}
          />
        }
      >
        {activeTab === 'channels' ? (
          rankings.channels.length === 0 ? (
            <EmptyState title="暂无渠道排行数据" description="当前周期尚未沉淀带来源归因的线索。" />
          ) : (
            <div className="space-y-1.5" role="list" aria-label="渠道效能排行">
              {rankings.channels.map((item, idx) => (
                <CockpitRankRow
                  key={item.channel}
                  rank={idx + 1}
                  label={item.label}
                  subLabel={`占比 ${item.sharePct.toFixed(1)}% · A 级 ${item.highIntentCount}`}
                  valueText={`${item.leadsCount} 线索 · ${item.wonCount} 成交`}
                  secondaryValueText={
                    canViewFinancial && typeof item.dealAmountCents === 'number'
                      ? formatMetricValue(item.dealAmountCents, 'CNY_CENTS')
                      : undefined
                  }
                  fillPct={(item.leadsCount / maxChannelLeads) * 100}
                />
              ))}
            </div>
          )
        ) : activeTab === 'agents' ? (
          rankings.agents.length === 0 ? (
            <EmptyState title="暂无数字员工战绩" description="当前周期数字员工尚未产出可统计的动作。" />
          ) : (
            <div className="space-y-1.5" role="list" aria-label="数字员工效能排行">
              {rankings.agents.map((item, idx) => (
                <CockpitRankRow
                  key={item.domain}
                  rank={idx + 1}
                  label={item.label}
                  subLabel={`完成 ${item.completedActions.toLocaleString('zh-CN')} 次动作`}
                  valueText={`省时 ${item.savedHours.toFixed(1)} 小时`}
                  secondaryValueText={
                    canViewFinancial && typeof item.consumedPoints === 'number'
                      ? `消耗 ${item.consumedPoints.toLocaleString('zh-CN')} 积分`
                      : undefined
                  }
                  fillPct={(item.savedHours / maxAgentHours) * 100}
                />
              ))}
            </div>
          )
        ) : !canCompareStores ? (
          <EmptyState
            title="按门店对比排行需升级企业定制版"
            description="当前套餐支持在顶栏切换单店或全店汇总；升级企业定制版即可解锁跨门店效能排行与跨门店问数对比。"
            action={
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={() => onNavigate('/settings/billing')}
              >
                了解并升级企业定制版
              </Button>
            }
          />
        ) : rankings.stores.length === 0 ? (
          <EmptyState title="暂无门店对比数据" description="当前周期尚未产生可对比的多门店线索。" />
        ) : (
          <div className="space-y-1.5" role="list" aria-label="门店效能排行">
            {rankings.stores.map((item, idx) => (
              <CockpitRankRow
                key={item.storeId}
                rank={idx + 1}
                label={item.storeName}
                subLabel={`转化率 ${item.conversionPct.toFixed(1)}% · 点击切换门店视角`}
                valueText={`${item.leadsCount} 线索 · ${item.wonCount} 成交`}
                secondaryValueText={
                  canViewFinancial && typeof item.dealAmountCents === 'number'
                    ? formatMetricValue(item.dealAmountCents, 'CNY_CENTS')
                    : undefined
                }
                fillPct={(item.leadsCount / maxStoreLeads) * 100}
                onClick={() => onSelectStore(item.storeId)}
                ariaLabel={`切换到 ${item.storeName} 经营视角`}
              />
            ))}
          </div>
        )}
      </CockpitPanel>
    </div>
  );
}
