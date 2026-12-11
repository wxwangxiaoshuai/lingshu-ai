import { useState } from 'react';
import { JOB_QUEUE_LABELS, type JobQueueName, type QueueOverviewDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Card,
  Divider,
  Heading,
  MetricCapsule,
  StatusBadge,
  Text,
} from '@lingshu/ui';

export interface QueueOverviewCardsProps {
  readonly queues: readonly QueueOverviewDto[];
  readonly canManageJobs: boolean;
  readonly busyQueue: JobQueueName | null;
  readonly onPause: (queueName: JobQueueName) => Promise<void>;
  readonly onResume: (queueName: JobQueueName) => Promise<void>;
  readonly onInspectQueue: (queueName: JobQueueName) => void;
  readonly onDialogOpenChange: (open: boolean) => void;
}

export function QueueOverviewCards({
  queues,
  canManageJobs,
  busyQueue,
  onPause,
  onResume,
  onInspectQueue,
  onDialogOpenChange,
}: QueueOverviewCardsProps) {
  const [pauseTarget, setPauseTarget] = useState<JobQueueName | null>(null);

  const handleSetPauseTarget = (target: JobQueueName | null) => {
    setPauseTarget(target);
    onDialogOpenChange(target !== null);
  };

  const pauseLabel = pauseTarget ? JOB_QUEUE_LABELS[pauseTarget] : '';

  return (
    <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {queues.map((q) => {
          const queueLabel = JOB_QUEUE_LABELS[q.queueName] ?? q.queueName;
          const isBusy = busyQueue === q.queueName;
          return (
            <Card key={q.queueName} padding="md" className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Heading level={3} size="section">
                      {queueLabel}
                    </Heading>
                    <StatusBadge tone={q.paused ? 'orange' : 'green'}>
                      {q.paused ? '已暂停' : '运行中'}
                    </StatusBadge>
                  </div>
                  <Text as="p" size="label" tone="muted">
                    {q.description}
                  </Text>
                </div>

                <div className="flex items-center gap-2">
                  <Button type="button"
                    variant="text"
                    size="sm"
                    onClick={() => onInspectQueue(q.queueName)}
                  >
                    查看任务
                  </Button>
                  {canManageJobs ? (
                    q.paused ? (
                      <Button type="button"
                        variant="primary"
                        size="sm"
                        loading={isBusy}
                        onClick={() => void onResume(q.queueName)}
                      >
                        恢复队列
                      </Button>
                    ) : (
                      <Button type="button"
                        variant="danger-outline"
                        size="sm"
                        loading={isBusy}
                        onClick={() => handleSetPauseTarget(q.queueName)}
                      >
                        暂停队列
                      </Button>
                    )
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                <MetricCapsule label="等待" value={String(q.counts.waiting)} />
                <MetricCapsule label="执行中" value={String(q.counts.active)} />
                <MetricCapsule label="延迟" value={String(q.counts.delayed)} />
                <MetricCapsule label="已完成" value={String(q.counts.completed)} />
                <MetricCapsule
                  label="失败"
                  value={String(q.counts.failed)}
                  highlight={q.counts.failed > 0}
                />
                <MetricCapsule
                  label="死信"
                  value={String(q.counts.dlq)}
                  highlight={q.counts.dlq > 0}
                />
              </div>

              <Divider />

              <div className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted">
                  在线 Worker 数
                </Text>
                <Text size="label" mono tone={q.workerCount === null ? 'muted' : 'default'}>
                  {q.workerCount === null ? '托管模式不可见' : String(q.workerCount)}
                </Text>
              </div>
            </Card>
          );
        })}
      </div>

      <AlertDialog
        open={pauseTarget !== null}
        onOpenChange={(open) => {
          if (!open) handleSetPauseTarget(null);
        }}
        title={`确认暂停队列「${pauseLabel}」？`}
        description="暂停后新入队任务将排队等待，不会中止正在执行的任务。"
        confirmLabel="确认暂停"
        tone="danger"
        onConfirm={async () => {
          if (!pauseTarget) return;
          const target = pauseTarget;
          handleSetPauseTarget(null);
          await onPause(target);
        }}
      />
    </>
  );
}
