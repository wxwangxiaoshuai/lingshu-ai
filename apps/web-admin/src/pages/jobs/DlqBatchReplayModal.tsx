import type { DlqBatchReplayItemDto, DlqBatchReplayResultDto } from '@lingshu/shared';
import {
  Button,
  DataTable,
  InlineCallout,
  MetricCapsule,
  Modal,
  StatusBadge,
  Text,
  type DataTableColumn,
} from '@lingshu/ui';

export interface DlqBatchReplayModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly queueLabel: string;
  readonly selectedCount: number;
  readonly submitting: boolean;
  readonly result: DlqBatchReplayResultDto | null;
  readonly onConfirm: () => Promise<void>;
}

const RESULT_COLUMNS: readonly DataTableColumn<DlqBatchReplayItemDto>[] = [
  {
    key: 'jobId',
    header: '原死信 ID',
    cell: (row) => (
      <Text size="label" mono>
        {row.jobId}
      </Text>
    ),
  },
  {
    key: 'status',
    header: '结果',
    cell: (row) => (
      <StatusBadge tone={row.ok ? 'green' : 'red'}>{row.ok ? '已重放' : '失败'}</StatusBadge>
    ),
  },
  {
    key: 'detail',
    header: '新任务 ID / 失败原因',
    cell: (row) =>
      row.ok ? (
        <Text size="label" mono>
          {row.replayedJobId ?? '—'}
        </Text>
      ) : (
        <Text size="label" tone="danger">
          {row.error ?? '重放失败'}
        </Text>
      ),
  },
];

/** 死信批量重放确认与逐条结果明细弹窗（AC-04 / BR-04） */
export function DlqBatchReplayModal({
  open,
  onOpenChange,
  queueLabel,
  selectedCount,
  submitting,
  result,
  onConfirm,
}: DlqBatchReplayModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={result ? '批量重放执行结果' : `确认批量重放 ${selectedCount} 条死信？`}
      description={
        result
          ? `已完成「${queueLabel}」死信批量重放，请核对以下逐条执行明细。`
          : `将从「${queueLabel}」死信队列把选中的 ${selectedCount} 条记录重新投递至原业务队列执行。`
      }
      footer={
        result ? (
          <div className="flex justify-end">
            <Button type="button" variant="primary" onClick={() => onOpenChange(false)}>
              完成
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={submitting} onClick={() => void onConfirm()}>
              确认重放（{selectedCount} 条）
            </Button>
          </div>
        )
      }
    >
      {result ? (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <MetricCapsule label="总计" value={String(result.total)} />
            <MetricCapsule label="成功" value={String(result.succeeded)} highlight />
            <MetricCapsule label="失败" value={String(result.failed)} />
          </div>
          {result.failed > 0 ? (
            <InlineCallout tone="warn">
              存在部分重放失败：失败记录仍保留在死信队列中，请根据下方错误原因排查后再处理。
            </InlineCallout>
          ) : null}
          <DataTable
            label="批量重放结果明细"
            columns={RESULT_COLUMNS}
            rows={result.items}
            getRowKey={(r) => r.jobId}
          />
        </div>
      ) : (
        <InlineCallout tone="info">
          幂等与安全提示：系统将为每条重放任务生成新的追踪链路并保留原幂等键，请确认下游故障已排除后再批量重放。
        </InlineCallout>
      )}
    </Modal>
  );
}
