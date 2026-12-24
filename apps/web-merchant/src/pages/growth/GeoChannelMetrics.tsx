import { Heading, LightTable, Surface } from '@lingshu/ui';
import {
  GEO_SYNDICATE_CHANNEL_LABELS as channels,
  type GeoSyndicateChannel,
  type GeoSyndicateChannelMetricsItemDto,
} from '@lingshu/shared';

export function GeoChannelMetrics({ metrics }: { metrics: readonly GeoSyndicateChannelMetricsItemDto[] }) {
  if (!metrics.length) return null;
  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="flex flex-col gap-3">
        <Heading level={2} size="section">各渠道效果</Heading>
        <LightTable label="各渠道效果">
          <thead>
            <tr>
              <th>渠道</th>
              <th>已发布</th>
              <th>AI 引用</th>
              <th>咨询</th>
            </tr>
          </thead>
          <tbody>
            {metrics.slice(0, 7).map((m) => (
              <tr key={m.channel}>
                <td>{channels[m.channel as GeoSyndicateChannel] ?? m.channelLabel ?? m.channel}</td>
                <td>{m.publishedCount}</td>
                <td>{m.citedCount}</td>
                <td>{m.leadsCount}</td>
              </tr>
            ))}
          </tbody>
        </LightTable>
      </div>
    </Surface>
  );
}
