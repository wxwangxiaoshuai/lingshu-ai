import { useEffect, useState } from 'react';
import { WECOM_MOMENTS_RHYTHM_LABELS, type WecomAssetPreviewDto } from '@lingshu/shared';
import { AlertDialog, Button, FormField, Modal, StatusBadge, Surface, Text, TextInput, Textarea, toast } from '@lingshu/ui';
import { scrmNurtureApi, type ScrmMomentsTaskDto } from './scrm-nurture.api';

export interface ScrmMomentsModalProps {
  readonly open: boolean;
  readonly task: ScrmMomentsTaskDto | null;
  readonly taskId?: string | null;
  readonly assetPreviews?: Readonly<Record<string, WecomAssetPreviewDto>>;
  readonly canPublish: boolean;
  readonly allowStaffNudge?: boolean;
  readonly onClose: () => void;
  readonly onUpdated?: () => void;
}

/** 合规朋友圈详情弹窗：日期选择器 + 实拍图缩略图 + 模拟朋友圈预览 + 批准前自动保存 + 驳回二次确认 */
export function ScrmMomentsModal(props: ScrmMomentsModalProps) {
  const [resolvedTask, setResolvedTask] = useState<ScrmMomentsTaskDto | null>(props.task);
  const [resolvedPreviews, setResolvedPreviews] = useState<Readonly<Record<string, WecomAssetPreviewDto>>>(props.assetPreviews ?? {});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contentText, setContentText] = useState('');
  const [scheduledDate, setScheduledDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    if (props.assetPreviews) setResolvedPreviews(props.assetPreviews);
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
        if (res.assetPreviews) setResolvedPreviews(res.assetPreviews);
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
  }, [props.open, props.task, props.taskId, props.assetPreviews]);

  const task = resolvedTask;
  const isPending = task?.status === 'PENDING_APPROVAL' || task?.status === 'DRAFT';
  const isDirty = Boolean(task && (contentText !== task.contentText || scheduledDate !== task.scheduledDate));

  const saveEdits = async () => {
    if (!task) return;
    const updated = await scrmNurtureApi.updateMoments(task.id, { contentText, scheduledDate });
    setResolvedTask(updated);
  };

  const handleSave = async () => {
    if (!task) return;
    setSubmitting(true);
    try {
      await saveEdits();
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
      if (decision === 'APPROVED' && isDirty) {
        await saveEdits();
      }
      const updated = await scrmNurtureApi.approveMoments(task.id, {
        decision,
        idempotencyKey: `ui_moments_${task.id}_${Date.now()}`,
      });
      toast.success(
        decision === 'APPROVED'
          ? `已派发至 ${updated.totalStaffCount} 位员工企微，员工手机点「发表」即刻发布。`
          : '已驳回取消该朋友圈排期',
      );
      setConfirmRejectOpen(false);
      props.onUpdated?.();
      props.onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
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
    <>
      <Modal
        open={props.open}
        onOpenChange={(open) => !open && props.onClose()}
        title={task ? `合规朋友圈 · ${WECOM_MOMENTS_RHYTHM_LABELS[task.rhythm]}` : '朋友圈任务详情'}
        size="lg"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={props.onClose}>关闭</Button>
            {isPending && (
              <>
                {isDirty && (
                  <Button variant="secondary" loading={submitting} onClick={() => void handleSave()}>
                    仅保存微调
                  </Button>
                )}
                <Button variant="ghost" disabled={!props.canPublish || submitting} onClick={() => setConfirmRejectOpen(true)}>
                  驳回取消
                </Button>
                <Button variant="primary" disabled={!props.canPublish} loading={submitting} onClick={() => void handleDecide('APPROVED')}>
                  {isDirty ? '保存修改并批准下发' : '批准并下发'}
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
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={task.complianceStatus === 'PASS' ? 'green' : 'orange'}>
                  {task.complianceSummary ?? '合规通过'}
                </StatusBadge>
                <Text size="label" tone="muted" mono>
                  实拍图 {task.assetIdsJson.length} 张 · 目标员工 {task.totalStaffCount} 人
                </Text>
              </div>
              <FormField label="排期日期">
                {(field) => (
                  <TextInput
                    {...field}
                    type="date"
                    name="scheduledDate"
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
            <Surface tone="subtle" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-2.5">
                <Text size="label" tone="muted">客户朋友圈展示效果预览</Text>
                <Text as="p" size="body" className="whitespace-pre-wrap break-words">
                  {contentText || '暂无文案'}
                </Text>
                {task.assetIdsJson.length > 0 ? (
                  <div className="grid grid-cols-3 gap-2">
                    {task.assetIdsJson.map((aid) => {
                      const p = resolvedPreviews[aid];
                      return (
                        <Surface key={aid} tone="plain" border="hairline" radius="md" padding="none">
                          {p?.thumbUrl ? (
                            <img src={p.thumbUrl} alt={p.title} width={96} height={96} className="aspect-square w-full object-cover" loading="lazy" />
                          ) : (
                            <div className="flex aspect-square items-center justify-center p-2 text-center">
                              <Text size="label" tone="muted" truncate>{p?.title ?? '实拍图'}</Text>
                            </div>
                          )}
                        </Surface>
                      );
                    })}
                  </div>
                ) : (
                  <Text size="label" tone="muted">纯文字朋友圈（未配图）</Text>
                )}
              </div>
            </Surface>
          </div>
        )}
      </Modal>
      <AlertDialog
        open={confirmRejectOpen}
        onOpenChange={(open) => !open && !submitting && setConfirmRejectOpen(false)}
        title="驳回并取消该朋友圈排期？"
        description="取消后不会派发至员工企微发表。"
        confirmLabel="确认驳回"
        tone="danger"
        loading={submitting}
        onConfirm={() => void handleDecide('REJECTED')}
      />
    </>
  );
}
