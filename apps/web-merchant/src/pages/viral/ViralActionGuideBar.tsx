import { InlineCallout, Text, ViralButton } from '@lingshu/ui';
import type { ViralTaskSummaryView } from '../../api/viral';

export interface ViralActionGuideBarProps {
  readonly tasks: readonly ViralTaskSummaryView[];
  readonly hasMonitors: boolean;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly onGoTasks: (statusFilter?: string) => void;
  readonly onConfigureMonitor: () => void;
  readonly onFeed: () => void;
}

/** 唯一动态行动指引条：按紧急度仅推 1 件最紧要动作，避免顶部横幅堆叠 */
export function ViralActionGuideBar(props: ViralActionGuideBarProps) {
  const needHuman = props.tasks.some((t) => t.status === 'NEED_HUMAN');
  const needActionCount = props.tasks.filter(
    (t) => t.status === 'NEED_HUMAN' || t.status === 'NEEDS_RECONCILE',
  ).length;
  const failedCount = props.tasks.filter((t) => t.status === 'DECONSTRUCT_FAILED').length;
  const hasReady = props.tasks.some((t) => t.status === 'READY');
  const readyCount = props.tasks.filter((t) => t.status === 'READY' || t.status === 'DRAFTING').length;

  if (needActionCount > 0) {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label">
            有 {needActionCount} 条发布任务等待桌面端人工验证或核实发布结果，请及时处理避免超时。
          </Text>
          <ViralButton
            size="card"
            variant="secondary"
            onClick={() => props.onGoTasks(needHuman ? 'NEED_HUMAN' : 'NEEDS_RECONCILE')}
          >
            立即处理
          </ViralButton>
        </div>
      </InlineCallout>
    );
  }

  if (failedCount > 0) {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label">
            有 {failedCount} 条追爆任务拆解失败，可前往「创作与发布」一键重新拆解。
          </Text>
          <ViralButton size="card" variant="secondary" onClick={() => props.onGoTasks('DECONSTRUCT_FAILED')}>
            查看并重试
          </ViralButton>
        </div>
      </InlineCallout>
    );
  }

  if (readyCount > 0) {
    return (
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label">
            有 {readyCount} 条追爆草稿已就绪，选好门店实拍素材即可一键发布到多个平台。
          </Text>
          <ViralButton
            size="card"
            variant="secondary"
            onClick={() => props.onGoTasks(hasReady ? 'READY' : 'DRAFTING')}
          >
            去编辑发布
          </ViralButton>
        </div>
      </InlineCallout>
    );
  }

  if (!props.hasMonitors && props.canPublish && !props.readOnly) {
    return (
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label">
            尚未配置行业关键词或同行对标号；配置后系统将免费自动发现同城爆款并推送到此处。
          </Text>
          <ViralButton size="card" variant="secondary" onClick={props.onConfigureMonitor}>
            开启免费盯盘
          </ViralButton>
        </div>
      </InlineCallout>
    );
  }

  return null;
}
