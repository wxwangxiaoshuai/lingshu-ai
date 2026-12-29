import type { DashboardAlertItemDto } from '@lingshu/shared';
import { Button, CockpitPanel, StatusBadge, Text } from '@lingshu/ui';
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import { useState } from 'react';

const DEFAULT_VISIBLE_ALERT_COUNT = 4;

export interface DashboardRadarPanelProps {
  readonly alerts: readonly DashboardAlertItemDto[];
  readonly onNavigate: (path: string) => void;
  readonly onContinueInWorkbench: (prompt: string) => void;
}

/** 异常预警雷达：0 异常收敛为 40px 绿色平静条；有异常按红灯优先展示，超 4 条默认折叠并提供展开入口 */
export function DashboardRadarPanel({
  alerts,
  onNavigate,
  onContinueInWorkbench,
}: DashboardRadarPanelProps) {
  const [expanded, setExpanded] = useState(false);

  if (alerts.length === 0) {
    return (
      <section className="cockpit-calm-bar" aria-label="经营异常监控状态">
        <div className="flex items-center gap-2">
          <StatusBadge tone="green">运行正常</StatusBadge>
          <Text size="label" tone="muted">
            当前 6 类经营监控无阻断异常，数字员工持续值守中
          </Text>
        </div>
        <Text size="label" tone="muted" mono>
          0 项告警
        </Text>
      </section>
    );
  }

  const criticalCount = alerts.filter((item) => item.severity === 'CRITICAL').length;
  const hasMore = alerts.length > DEFAULT_VISIBLE_ALERT_COUNT;
  const visibleAlerts =
    hasMore && !expanded ? alerts.slice(0, DEFAULT_VISIBLE_ALERT_COUNT) : alerts;
  const remainingCount = alerts.length - DEFAULT_VISIBLE_ALERT_COUNT;

  return (
    <CockpitPanel
      title="异常预警雷达"
      urgent={criticalCount > 0}
      badge={
        <StatusBadge tone={criticalCount > 0 ? 'red' : 'orange'}>
          {alerts.length} 项待处理
        </StatusBadge>
      }
      headerExtra={
        <Text size="label" tone="muted">
          红灯阻断优先置顶
        </Text>
      }
    >
      <div role="list" aria-label="异常预警清单">
        {visibleAlerts.map((alert) => {
          const isCritical = alert.severity === 'CRITICAL';
          const handleAction = () => {
            if (alert.actionType === 'INSPECT_NAV' && alert.targetPath) {
              onNavigate(alert.targetPath);
              return;
            }
            onContinueInWorkbench(
              alert.prefillPrompt ?? `帮我排查并处理「${alert.title}」：${alert.detail}`,
            );
          };

          return (
            <div key={`${alert.code}-${alert.title}`} role="listitem" className="cockpit-list-row">
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className={isCritical ? 'cockpit-lamp is-critical' : 'cockpit-lamp is-warning'}
                />
                <div className="min-w-0 space-y-0.5">
                  <Text size="label" weight="semibold" as="div">
                    {alert.title}
                  </Text>
                  <Text size="label" tone="muted" as="div">
                    {alert.detail}
                  </Text>
                </div>
              </div>
              <div className="shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant={isCritical || alert.actionType === 'AGENT_CONTINUE' ? 'primary' : 'secondary'}
                  onClick={handleAction}
                >
                  {alert.actionType === 'AGENT_CONTINUE' ? (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : null}
                  <span>{alert.actionLabel}</span>
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {hasMore ? (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>收起其余异常</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>展开其余 {remainingCount} 条</span>
              </>
            )}
          </Button>
        </div>
      ) : null}
    </CockpitPanel>
  );
}
