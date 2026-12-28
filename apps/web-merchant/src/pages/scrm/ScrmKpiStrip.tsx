import { Activity, CircleAlert, CircleCheck, Inbox } from 'lucide-react';
import { Button, Divider, Icon, Surface, Text } from '@lingshu/ui';
import type { ScrmOverviewDto } from './scrm.api';

interface ScrmKpiStripProps {
  readonly overview: ScrmOverviewDto | null;
  readonly onClickAiHosted?: () => void;
  readonly onClickPendingHuman?: () => void;
  readonly onClickTodayLeads?: () => void;
  readonly onClickConnection?: () => void;
}

function connectionLabel(overview: ScrmOverviewDto | null): string {
  if (!overview || overview.connectionStatus === 'DISCONNECTED') return '未连接';
  if (overview.connectionStatus === 'ERROR') return '需授权';
  return '已连接';
}

/** 顶部 4 格可点击联动 KPI 条：AI 接待中 / 待人工接管 / 今日入池线索 / 企微连接 */
export function ScrmKpiStrip({
  overview,
  onClickAiHosted,
  onClickPendingHuman,
  onClickTodayLeads,
  onClickConnection,
}: ScrmKpiStripProps) {
  const pending = overview?.pendingHumanCount ?? 0;
  const needsAuth = overview?.connectionStatus === 'ERROR';
  const items = [
    {
      label: 'AI 接待中',
      value: String(overview?.aiHostedCount ?? 0),
      icon: Activity,
      warn: false,
      onClick: onClickAiHosted,
      hint: '查看 AI 托管会话',
    },
    {
      label: '待人工接管',
      value: String(pending),
      icon: CircleAlert,
      warn: pending > 0,
      onClick: onClickPendingHuman,
      hint: '查看待人工会话',
    },
    {
      label: '今日入池线索',
      value: String(overview?.todayLeadsCount ?? 0),
      icon: Inbox,
      warn: false,
      onClick: onClickTodayLeads,
      hint: '前往线索中心查看',
    },
    {
      label: '企微连接',
      value: connectionLabel(overview),
      icon: needsAuth ? CircleAlert : CircleCheck,
      warn: needsAuth,
      onClick: onClickConnection,
      hint: '查看连接状态与检测',
    },
  ] as const;

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="sm">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {items.map((item, index) => (
          <div key={item.label} className="flex min-w-0 items-stretch gap-2">
            {index > 0 ? <Divider orientation="vertical" className="hidden lg:block" /> : null}
            <Button
              variant="ghost"
              className="h-auto w-full justify-start p-2 text-left"
              aria-label={`${item.label} ${item.value}，${item.hint}`}
              onClick={item.onClick}
            >
              <div className="flex min-w-0 items-center gap-3">
                <Surface tone="selected" radius="md" padding="sm">
                  <Icon tone={item.warn ? 'warning' : 'brand'}>
                    <item.icon className="size-4" aria-hidden="true" />
                  </Icon>
                </Surface>
                <div className="flex min-w-0 flex-col">
                  <Text size="label" tone="muted">{item.label}</Text>
                  <Text
                    as="span"
                    size={item.label === '企微连接' ? 'section' : 'heading'}
                    weight="semibold"
                    mono={item.label !== '企微连接'}
                    tone={item.warn ? 'warning' : 'default'}
                  >
                    {item.value}
                  </Text>
                </div>
              </div>
            </Button>
          </div>
        ))}
      </div>
    </Surface>
  );
}
