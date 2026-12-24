import { VIRAL_CONTENT_FORMAT_LABELS, VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { RefreshCw } from 'lucide-react';
import { EmptyState, Heading, Tag, Text, ViralButton, ViralRadarCard, ViralSelect } from '@lingshu/ui';
import type { ViralRadarItemView } from '../../api/viral';
import { radarInsight, radarMediaBadge, radarMetricText, radarSourceMeta } from './viral-page-helpers';

export interface ViralRadarPanelProps {
  readonly items: readonly ViralRadarItemView[];
  readonly sourceFilter: string;
  readonly includeIgnored: boolean;
  readonly canRefresh: boolean;
  readonly refreshing: boolean;
  readonly readOnly: boolean;
  readonly hasMonitors: boolean;
  readonly coverUrls: Readonly<Record<string, string>>;
  readonly onSourceFilter: (value: string) => void;
  readonly onToggleIgnored: () => void;
  readonly onRefresh: () => void;
  readonly onConfigure: () => void;
  readonly onInspect: (item: ViralRadarItemView) => void;
  readonly onIgnore: (item: ViralRadarItemView) => void;
  readonly onRestore: (item: ViralRadarItemView) => void;
  readonly onChase: (item: ViralRadarItemView) => void;
}

/** 爆款雷达：今日推荐、来源筛选与封面卡网格 */
export function ViralRadarPanel(props: ViralRadarPanelProps) {
  const sourced = props.items.filter((item) => {
    if (props.sourceFilter === 'keyword') return item.sourceType === 'RADAR_KEYWORD';
    if (props.sourceFilter === 'benchmark') return item.sourceType === 'RADAR_BENCHMARK';
    return true;
  });
  const ignoredCount = sourced.filter((item) => item.status === 'IGNORED').length;
  const filtered = sourced.filter((item) => props.includeIgnored || item.status !== 'IGNORED');

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Heading level={2} size="viral-section">今日推荐</Heading>
          <Tag tone="green" dot>
            巡检中
          </Tag>
          <Text size="label" tone="muted">
            发现内容不消耗积分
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
              { value: 'benchmark', label: '精准对标账号（桌面端）' },
            ]}
          />
          {ignoredCount > 0 ? (
            <ViralButton variant="ghost" disabled={props.readOnly} onClick={props.onToggleIgnored}>
              恢复忽略
            </ViralButton>
          ) : null}
          {props.canRefresh ? (
            <ViralButton variant="secondary" loading={props.refreshing} disabled={props.readOnly} onClick={props.onRefresh}>
              <RefreshCw aria-hidden="true" />
              刷新雷达
            </ViralButton>
          ) : null}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title={props.hasMonitors ? '本轮暂无新的高潜推荐' : '尚未配置行业关键词与对标账号'}
          description={
            props.hasMonitors
              ? '可手动发起追爆，或等待下一轮免费巡检。'
              : '配置后系统将按套餐频次自动巡检同行高潜爆款，发现列表 0 积分包干。'
          }
          action={
            props.hasMonitors ? undefined : (
              <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onConfigure}>
                配置行业对标
              </ViralButton>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((item) => (
            <ViralRadarCard
              key={item.id}
              platformLabel={VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform}
              mediaBadge={radarMediaBadge(item)}
              mediaKind={item.durationSec != null ? 'video' : 'image'}
              coverUrl={item.coverFileId ? props.coverUrls[item.coverFileId] : null}
              evidenceText={item.highPotentialReason ?? '高潜爆款'}
              metricText={radarMetricText(item)}
              title={item.title}
              sourceMeta={radarSourceMeta(item)}
              insightText={radarInsight(item)}
              formatLabel={VIRAL_CONTENT_FORMAT_LABELS[item.recommendedFormat]}
              isHighPotential={item.isHighPotential}
              chaseDisabled={props.readOnly}
              onInspect={() => props.onInspect(item)}
              onIgnore={() => (item.status === 'IGNORED' ? props.onRestore(item) : props.onIgnore(item))}
              onStartChase={() => props.onChase(item)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
