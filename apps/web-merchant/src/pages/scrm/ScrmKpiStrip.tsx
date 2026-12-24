import { Activity, CircleAlert, CircleCheck, Inbox } from 'lucide-react';
import { Divider, Heading, Icon, Surface, Text } from '@lingshu/ui';
import type { ScrmOverviewDto } from './scrm.api';

interface ScrmKpiStripProps {
  readonly overview: ScrmOverviewDto | null;
}

function connectionLabel(overview: ScrmOverviewDto | null): string {
  if (!overview || overview.connectionStatus === 'DISCONNECTED') return '未连接';
  if (overview.connectionStatus === 'ERROR') return '需授权';
  return '已连接';
}

/** 原型 KPI 条：AI 接待中 / 待人工接管 / 今日入池线索 / 企微连接 */
export function ScrmKpiStrip({ overview }: ScrmKpiStripProps) {
  const pending = overview?.pendingHumanCount ?? 0;
  const needsAuth = overview?.connectionStatus === 'ERROR';
  const items = [
    { label: 'AI 接待中', value: String(overview?.aiHostedCount ?? 0), icon: Activity, warn: false },
    { label: '待人工接管', value: String(pending), icon: CircleAlert, warn: pending > 0 },
    { label: '今日入池线索', value: String(overview?.todayLeadsCount ?? 0), icon: Inbox, warn: false },
    { label: '企微连接', value: connectionLabel(overview), icon: needsAuth ? CircleAlert : CircleCheck, warn: needsAuth },
  ] as const;

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {items.map((item, index) => (
          <div key={item.label} className="flex min-w-0 items-stretch gap-3">
            {index > 0 ? <Divider orientation="vertical" className="hidden lg:block" /> : null}
            <div className="flex min-w-0 items-center gap-3">
              <Surface tone="selected" radius="md" padding="sm">
                <Icon tone={item.warn ? 'warning' : 'brand'}>
                  <item.icon className="size-4" />
                </Icon>
              </Surface>
              <div className="min-w-0">
                <Text size="label" tone="muted">{item.label}</Text>
                <Heading level={2} size={item.label === '企微连接' ? 'section' : 'metric'}>
                  <Text mono={item.label !== '企微连接'} tone={item.warn ? 'warning' : 'default'}>
                    {item.value}
                  </Text>
                </Heading>
              </div>
            </div>
          </div>
        ))}
      </div>
    </Surface>
  );
}
