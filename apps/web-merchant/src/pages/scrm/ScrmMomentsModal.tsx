import { useEffect, useState } from 'react';
import { WECOM_MOMENTS_RHYTHM_LABELS } from '@lingshu/shared';
import { Button, FormField, Modal, StatusBadge, Text, TextInput, Textarea, toast } from '@lingshu/ui';
import { scrmNurtureApi, type ScrmMomentsTaskDto } from './scrm-nurture.api';

export interface ScrmMomentsModalProps {
  readonly open: boolean;
  readonly task: ScrmMomentsTaskDto | null;
  readonly taskId?: string | null;
  readonly canPublish: boolean;
  readonly allowStaffNudge?: boolean;
  readonly onClose: () => void;
  readonly onUpdated?: () => void;
}

/** 合规朋友圈详情、文案微调、顺延排期与审批下发居中弹窗（/scrm 与 /workbench 复用，零 Drawer） */
export function ScrmMomentsModal(props: ScrmMomentsModalProps) {
  const [resolvedTask, setResolvedTask] = useState<ScrmMomentsTaskDto | null>(props.task);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contentText, setContentText] = useState('');
  const [scheduledDate, setScheduledDate] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    if (props.task) {
      setResolvedTask(props.task);
      setLoadError(null);
      setLoading(false);
      setContentText(props.task.contentText);
      setScheduledDate(props.task.scheduledDate);
      return;
    }
    if (!props.taskId) {
      setResolvedTask(null);
      setLoadError('未指定朋友圈任务');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setResolvedTask(null);
    setLoadError(null);
    setLoading(true);
    void scrmNurtureApi
      .listMomentsTasks()
      .then((res) => {
        if (cancelled) return;
        const hit = res.items.find((i) => i.id === props.taskId) ?? null;
        setResolvedTask(hit);
        if (hit) {
          setContentText(hit.contentText);
          setScheduledDate(hit.scheduledDate);
        } else {
          setLoadError('未找到该朋友圈任务，可能已被删除或无权查看。');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : '加载朋友圈排期失败，请稍后重试');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.task, props.taskId]);

  const task = resolvedTask;
  const isPending = task?.status === 'PENDING_APPROVAL' || task?.status === 'DRAFT';

  const handleSave = async () => {
    if (!task) return;
    setSubmitting(true);
    try {
      const updated = await scrmNurtureApi.updateMoments(task.id, { contentText, scheduledDate });
      setResolvedTask(updated);
      toast.success('朋友圈文案与排期已更新并通过合规检查');
      props.onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecide = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!task) return;
    setSubmitting(true);
    try {
      const updated = await scrmNurtureApi.approveMoments(task.id, {
        decision,
        idempotencyKey: `ui_moments_${task.id}_${Date.now()}`,
      });
      toast.success(
        decision === 'APPROVED'
          ? `已派发至 ${updated.totalStaffCount} 位员工企微，员工手机点「发表」即刻发布。`
          : '已驳回取消该朋友圈排期',
      );
      props.onUpdated?.();
      props.onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '审批操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleNudge = async () => {
    if (!task) return;
    setSubmitting(true);
    try {
      const res = await scrmNurtureApi.nudgeMoments(task.id);
      toast.success(
        res.nudgedCount > 0
          ? `已发送轻催（12 小时内不重复打扰），提醒 ${res.nudgedCount} 位未发表员工`
          : '暂无超 4 小时未发表且不在冷却期的员工',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '轻催失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={task ? `合规朋友圈 · ${WECOM_MOMENTS_RHYTHM_LABELS[task.rhythm]}` : '朋友圈任务详情'}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={props.onClose}>关闭</Button>
          {isPending && (
            <>
              <Button variant="secondary" loading={submitting} onClick={() => void handleSave()}>
                保存微调
              </Button>
              <Button
                variant="ghost"
                disabled={!props.canPublish || submitting}
                onClick={() => void handleDecide('REJECTED')}
              >
                驳回取消
              </Button>
              <Button
                variant="primary"
                disabled={!props.canPublish}
                loading={submitting}
                onClick={() => void handleDecide('APPROVED')}
              >
                批准并下发
              </Button>
            </>
          )}
          {!isPending && task?.status === 'SENT' && props.allowStaffNudge && props.canPublish && (
            <Button variant="secondary" loading={submitting} onClick={() => void handleNudge()}>
              轻催未发表员工（0 积分）
            </Button>
          )}
        </div>
      }
    >
      {loading ? (
        <Text size="body" tone="muted">正在加载朋友圈排期…</Text>
      ) : loadError ? (
        <Text size="body" tone="danger" role="alert">{loadError}</Text>
      ) : !task ? (
        <Text size="body" tone="muted">未找到该朋友圈排期任务。</Text>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={task.complianceStatus === 'PASS' ? 'green' : 'orange'}>
              {task.complianceSummary ?? '合规通过'}
            </StatusBadge>
            <Text size="label" tone="muted" mono>
              实拍图 {task.assetIdsJson.length} 张 · 目标员工 {task.totalStaffCount} 人
            </Text>
          </div>
          <FormField label="排期日期（YYYY-MM-DD）">
            {(field) => (
              <TextInput
                {...field}
                name="scheduledDate"
                autoComplete="off"
                placeholder="例如 2026-12-26…"
                value={scheduledDate}
                disabled={!isPending}
                onChange={(e) => setScheduledDate(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="朋友圈正文">
            {(field) => (
              <Textarea
                {...field}
                name="contentText"
                rows={5}
                value={contentText}
                disabled={!isPending}
                onChange={(e) => setContentText(e.target.value)}
              />
            )}
          </FormField>
        </div>
      )}
    </Modal>
  );
}
