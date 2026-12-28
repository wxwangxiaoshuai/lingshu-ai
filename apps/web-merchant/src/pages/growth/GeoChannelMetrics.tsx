import { LightTable, Text } from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
} from '@lingshu/shared';

/** 各平台发文效果明细表（用于弹窗查看，不挤压主列表首屏） */
export function GeoChannelMetrics({ metrics }: { metrics: readonly GeoSyndicateChannelMetricsItemDto[] }) {
  if (!metrics.length) {
    return <Text tone="muted">当前周期暂无各平台发文统计数据。</Text>;
  }
  return (
    <LightTable label="各平台效果明细">
      <thead>
        <tr>
          <th>平台</th>
          <th>已发布</th>
          <th>草稿</th>
          <th>已被 AI 引用</th>
          <th>带来咨询</th>
        </tr>
      </thead>
      <tbody>
        {metrics.slice(0, 8).map((m) => (
          <tr key={m.channel}>
            <td>{channels[m.channel as GeoSyndicateChannel] ?? m.channelLabel ?? m.channel}</td>
            <td><Text mono>{m.publishedCount}</Text></td>
            <td><Text mono>{m.draftCount}</Text></td>
            <td><Text mono>{m.citedCount}</Text></td>
            <td><Text mono>{m.leadsCount}</Text></td>
          </tr>
        ))}
      </tbody>
    </LightTable>
  );
}
