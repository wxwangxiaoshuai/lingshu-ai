import { VIRAL_CONTENT_FORMAT_LABELS, VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { RefreshCw } from 'lucide-react';
import { EmptyState, Heading, Tag, Text, ViralButton, ViralRadarCard, ViralSelect } from '@lingshu/ui';
import type { ViralRadarItemView } from '../../api/viral';
import { radarInsight, radarMediaBadge, radarMetricText, radarSourceMeta } from './viral-page-helpers';

export interface ViralRadarPanelProps {
  readonly items: readonly ViralRadarItemView[];
  readonly sourceFilter: string;
  readonly showIgnored: boolean;
  readonly canRefresh: boolean;
  readonly refreshing: boolean;
  readonly chasingItemId: string | null;
  readonly readOnly: boolean;
  readonly hasMonitors: boolean;
  readonly coverUrls: Readonly<Record<string, string>>;
  readonly onSourceFilter: (value: string) => void;
  readonly onToggleShowIgnored: () => void;
  readonly onRefresh: () => void;
  readonly onConfigure: () => void;
  readonly onFeed: () => void;
  readonly onInspect: (item: ViralRadarItemView) => void;
  readonly onIgnore: (item: ViralRadarItemView) => void;
  readonly onRestore: (item: ViralRadarItemView) => void;
  readonly onChase: (item: ViralRadarItemView) => void;
}

/** 发现爆款面板：真实盯盘态、已忽略筛选开关与封面卡片网格 */
export function ViralRadarPanel(props: ViralRadarPanelProps) {
  const sourced = props.items.filter((item) => {
    if (props.sourceFilter === 'keyword') return item.sourceType === 'RADAR_KEYWORD';
    if (props.sourceFilter === 'benchmark') return item.sourceType === 'RADAR_BENCHMARK';
    return true;
  });
  const ignoredCount = sourced.filter((item) => item.status === 'IGNORED').length;
  const filtered = sourced.filter((item) =>
    props.showIgnored ? item.status === 'IGNORED' : item.status !== 'IGNORED',
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Heading level={2} size="viral-section">
            {props.showIgnored ? '已忽略的推荐' : '今日爆款推荐'}
          </Heading>
          {props.hasMonitors ? (
            <Tag tone="green" dot>
              自动盯盘中
            </Tag>
          ) : (
            <Tag tone="gray">未开启盯盘</Tag>
          )}
          <Text size="label" tone="muted">
            发现爆款不消耗积分
          </Text>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ViralSelect
            aria-label="按来源筛选"
            value={props.sourceFilter}
            onValueChange={props.onSourceFilter}
            options={[
              { value: 'all', label: '全部来源' },
              { value: 'keyword', label: '行业关键词（云端）' },
              { value: 'benchmark', label: '同行对标账号（桌面端）' },
            ]}
          />
          {ignoredCount > 0 || props.showIgnored ? (
            <ViralButton variant="ghost" onClick={props.onToggleShowIgnored}>
              {props.showIgnored ? '返回推荐列表' : `已忽略 (${ignoredCount})`}
            </ViralButton>
          ) : null}
          {props.canRefresh ? (
            <ViralButton
              variant="secondary"
              loading={props.refreshing}
              disabled={props.readOnly || !props.hasMonitors}
              onClick={props.onRefresh}
            >
              <RefreshCw aria-hidden="true" />
              立即刷新
            </ViralButton>
          ) : null}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title={
            props.showIgnored
              ? '暂无已忽略的推荐'
              : props.hasMonitors
                ? '本轮暂无新的高潜爆款'
                : '尚未开启同行盯盘'
          }
          description={
            props.showIgnored
              ? '已忽略的内容可随时点击「恢复推荐」回到列表中。'
              : props.hasMonitors
                ? '你可以直接粘贴一条爆款链接立刻试做，或等待下一轮免费巡检。'
                : '填几个行业词或同行主页，系统将按套餐频次免费巡检并推荐高赞内容。'
          }
          action={
            props.showIgnored ? (
              <ViralButton variant="secondary" onClick={props.onToggleShowIgnored}>
                返回推荐列表
              </ViralButton>
            ) : props.hasMonitors ? (
              <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onFeed}>
                发起追爆
              </ViralButton>
            ) : (
              <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onConfigure}>
                去配置盯盘
              </ViralButton>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((item) => {
            const isIgnored = item.status === 'IGNORED';
            const isChasing = props.chasingItemId === item.id;
            return (
              <ViralRadarCard
                key={item.id}
                platformLabel={VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform}
                mediaBadge={radarMediaBadge(item)}
                mediaKind={item.durationSec != null ? 'video' : 'image'}
                coverUrl={item.coverFileId ? props.coverUrls[item.coverFileId] : null}
                evidenceText={item.highPotentialReason ?? '同行高潜内容'}
                metricText={radarMetricText(item)}
                title={item.title}
                sourceMeta={radarSourceMeta(item)}
                insightText={radarInsight(item)}
                formatLabel={VIRAL_CONTENT_FORMAT_LABELS[item.recommendedFormat]}
                isHighPotential={item.isHighPotential}
                isIgnored={isIgnored}
                chaseLoading={isChasing}
                chaseDisabled={props.readOnly || Boolean(props.chasingItemId)}
                onInspect={() => props.onInspect(item)}
                onIgnore={() => (isIgnored ? props.onRestore(item) : props.onIgnore(item))}
                onStartChase={() => props.onChase(item)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
