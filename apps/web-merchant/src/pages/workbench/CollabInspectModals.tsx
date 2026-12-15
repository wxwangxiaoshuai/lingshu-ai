import { DelegationTaskGraphCardStepSchema, type A2UIV1Message, type AsyncInboxItem, type HandoffViewDto } from '@lingshu/shared';
import { Button, Divider, Heading, Modal, Skeleton, StatusBadge, Surface, Text } from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';

/** 按最新卡片匹配当前会话内的结果，避免将其他任务的摘要带入弹窗。 */
export function findTaskSummary(frames: readonly A2UIV1Message[], id: string) {
  for (const frame of frames.toReversed()) {
    if (!('updateComponents' in frame)) continue;
    for (const item of frame.updateComponents.components) {
      if (item.component !== 'delegation_task_graph' || !Array.isArray(item.props?.steps)) continue;
      const match = item.props.steps.find((step: unknown) =>
        DelegationTaskGraphCardStepSchema.safeParse(step).data?.delegationId === id,
      );
      if (match) return DelegationTaskGraphCardStepSchema.parse(match).resultSummary ?? null;
    }
  }
  return null;
}

/** 子数字员工结果检视居中 Modal（U7 仅居中 Modal，U4 仅布局类） */
export function SubagentResultModal({
  open,
  delegationId,
  summary,
  onClose,
}: {
  readonly open: boolean;
  readonly delegationId: string | null;
  readonly summary: string | null;
  readonly onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title="协同子任务结果" size="md">
      <div className="space-y-3">
        <Surface tone="subtle" padding="sm">
          <Text size="body" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {summary?.trim() || '暂未获取到结果，请稍后重新打开。'}
          </Text>
        </Surface>
        {delegationId ? (
          <Text size="label" tone="muted" mono>
            任务编号：{delegationId}
          </Text>
        ) : null}
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={onClose}>
            我知道了
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** 跨会话交接单详情居中 Modal（U7 仅居中 Modal，可读名称为主行，严禁暴露裸 ID 替代业务名） */
export function HandoffDetailModal({
  open,
  handoffId,
  onClose,
  onOpenTargetSession,
}: {
  readonly open: boolean;
  readonly handoffId: string | null;
  readonly onClose: () => void;
  readonly onOpenTargetSession: (sessionId: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<HandoffViewDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !handoffId) {
      setDetail(null);
      setError(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void merchantAgentApi
      .getHandoffDetail(handoffId)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '加载交接单失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, handoffId]);

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title="跨员工交接单详情" size="md">
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : error ? (
        <div className="space-y-3">
          <Text size="body" tone="danger">
            {error}
          </Text>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      ) : detail ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={4}>
              {detail.fromAgentName} → {detail.toAgentName}
            </Heading>
            <div className="flex items-center gap-2">
              <StatusBadge tone="gray">{detail.handoffTypeLabel}</StatusBadge>
              <StatusBadge tone={detail.status === 'COMPLETED' ? 'green' : detail.status === 'REJECTED' ? 'orange' : 'blue'}>
                {detail.statusLabel}
              </StatusBadge>
              <Text size="label" tone="muted" className="tabular-nums">
                第 {detail.hopCount}/{detail.maxHops} 跳
              </Text>
            </div>
          </div>

          <Surface tone="subtle" padding="sm">
            <div className="space-y-2">
              <div>
                <Text size="label" tone="muted">
                  交接目标
                </Text>
                <Text size="body">{detail.packet.goal}</Text>
              </div>
              <Divider />
              <div>
                <Text size="label" tone="muted">
                  脱敏背景摘要
                </Text>
                <Text size="body">{detail.packet.factsSummary}</Text>
              </div>
              <div>
                <Text size="label" tone="muted">
                  期望产出
                </Text>
                <Text size="body">{detail.packet.expectedDeliverable}</Text>
              </div>
            </div>
          </Surface>

          {detail.timeline.length > 0 ? (
            <div className="space-y-1.5">
              <Text size="label" tone="muted">
                状态流转记录
              </Text>
              <ul className="space-y-1">
                {detail.timeline.map((t, i) => (
                  <li key={`${t.at}-${i}`} className="flex items-center justify-between gap-2">
                    <Text size="label">{t.label}</Text>
                    <Text size="label" tone="muted" className="tabular-nums">
                      {new Date(t.at).toLocaleString('zh-CN')}
                    </Text>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              关闭
            </Button>
            {detail.canOpenTarget && detail.targetSessionId ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenTargetSession(detail.targetSessionId!);
                }}
              >
                前往目标会话
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/** 异步协同待汇总收件箱预览居中 Modal（U7 仅居中 Modal） */
export function AsyncInboxPreviewModal({
  open,
  items,
  onClose,
}: {
  readonly open: boolean;
  readonly items: readonly AsyncInboxItem[];
  readonly onClose: () => void;
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title="后台协同待汇总结果" size="md">
      <div className="space-y-3">
        {items.length === 0 ? (
          <Text size="body" tone="muted">
            当前暂无待汇总的后台协同任务。
          </Text>
        ) : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.delegationId}>
                <Surface tone="subtle" padding="sm">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Text size="body" weight="semibold">
                        {item.agentName}
                      </Text>
                      <StatusBadge tone={item.status === 'COMPLETED' ? 'green' : item.status === 'FAILED' ? 'red' : 'gray'}>
                        {item.status === 'COMPLETED' ? '已完成' : item.status === 'FAILED' ? '执行失败' : '已取消'}
                      </StatusBadge>
                    </div>
                    <Text size="label" tone="subtle">
                      {item.summary}
                    </Text>
                  </div>
                </Surface>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={onClose}>
            知道了
          </Button>
        </div>
      </div>
    </Modal>
  );
}
