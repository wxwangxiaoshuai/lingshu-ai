import {
  VIRAL_PLATFORM_LABELS,
  VIRAL_PUBLISH_ITEM_STATUS_LABELS,
  type ViralPlatform,
  type ViralPublishItemStatus,
} from '@lingshu/shared';
import { EmptyState, Modal, StatusBadge, Surface, Text, ViralButton } from '@lingshu/ui';
import type { ViralTaskPublishItemSummary, ViralTaskSummaryView } from '../../api/viral';

export interface ViralPublishItemsModalProps {
  readonly task: ViralTaskSummaryView | null;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRetry: (item: ViralTaskPublishItemSummary) => void;
  readonly onResume: (item: ViralTaskPublishItemSummary) => void;
  readonly onReconcile: (item: ViralTaskPublishItemSummary) => void;
  readonly onCancel: (item: ViralTaskPublishItemSummary) => void;
}

const SCHEDULE_TIME_FMT = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

/** 单任务多平台发布明细居中弹窗（复用 Modal，支持单条重试/继续验证/核实/取消排期） */
export function ViralPublishItemsModal(props: ViralPublishItemsModalProps) {
  const items = props.task?.publishItems ?? [];
  const disabled = props.readOnly || !props.canPublish;

  return (
    <Modal
      open={Boolean(props.task)}
      onOpenChange={props.onOpenChange}
      title={props.task ? `${props.task.title} · 各平台发布进度` : '各平台发布进度'}
      size="lg"
    >
      {items.length === 0 ? (
        <EmptyState title="暂无发布明细" description="该任务尚未发起桌面端发布，请先编辑草稿后点击发布。" />
      ) : (
        <div className="flex flex-col gap-2.5">
          {items.map((item) => (
            <Surface
              key={item.id}
              tone="plain"
              radius="md"
              border="hairline"
              padding="sm"
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <Text weight="medium">
                  {VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform} · {item.accountDisplayName}
                </Text>
                {item.scheduledAt ? (
                  <Text size="label" tone="muted" mono>
                    排期时间：{SCHEDULE_TIME_FMT.format(new Date(item.scheduledAt))}
                  </Text>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone={
                    item.status === 'PUBLISHED'
                      ? 'green'
                      : item.status === 'FAILED'
                        ? 'red'
                        : item.status === 'NEED_HUMAN' || item.status === 'NEEDS_RECONCILE'
                          ? 'orange'
                          : 'blue'
                  }
                >
                  {VIRAL_PUBLISH_ITEM_STATUS_LABELS[item.status as ViralPublishItemStatus] ?? item.status}
                </StatusBadge>
                {item.status === 'NEED_HUMAN' ? (
                  <ViralButton size="card" variant="primary" disabled={disabled} onClick={() => props.onResume(item)}>
                    继续发布
                  </ViralButton>
                ) : null}
                {item.status === 'NEEDS_RECONCILE' ? (
                  <ViralButton size="card" variant="secondary" disabled={disabled} onClick={() => props.onReconcile(item)}>
                    核实状态
                  </ViralButton>
                ) : null}
                {item.status === 'FAILED' && item.failureConfirmedUnsubmitted ? (
                  <ViralButton size="card" variant="secondary" disabled={disabled} onClick={() => props.onRetry(item)}>
                    仅重试此条
                  </ViralButton>
                ) : null}
                {item.status === 'SCHEDULED' ? (
                  <ViralButton size="card" variant="ghost" disabled={disabled} onClick={() => props.onCancel(item)}>
                    取消排期
                  </ViralButton>
                ) : null}
              </div>
            </Surface>
          ))}
        </div>
      )}
    </Modal>
  );
}
