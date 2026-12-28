import { useEffect, useMemo, useState } from 'react';
import { AlertDialog, Button, FormField, Modal, StatusBadge, Surface, Text, Textarea, toast } from '@lingshu/ui';
import {
  formatCampaignStatusLabel,
  formatDispatchStatusLabel,
  scrmNurtureApi,
  type ScrmWakeupDetailDto,
} from './scrm-nurture.api';

export interface ScrmWakeupDetailModalProps {
  readonly open: boolean;
  readonly campaignId: string | null;
  readonly canPublish: boolean;
  readonly allowStaffNudge: boolean;
  readonly onClose: () => void;
  readonly onUpdated?: () => void;
}

/** 沉默唤醒详情弹窗：实拍图缩略图预览 + 批准前自动保存修改 + 驳回二次确认 */
export function ScrmWakeupDetailModal(props: ScrmWakeupDetailModalProps) {
  const [detail, setDetail] = useState<ScrmWakeupDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [editedTexts, setEditedTexts] = useState<Record<string, string>>({});
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    if (!props.campaignId) {
      setDetail(null);
      setLoadError('未指定沉默唤醒方案');
      setLoading(false);
      return;
    }
    let alive = true;
    setDetail(null);
    setLoadError(null);
    setEditedTexts({});
    setLoading(true);
    void scrmNurtureApi
      .getWakeupDetail(props.campaignId)
      .then((res) => {
        if (!alive) return;
        setDetail(res);
        const map: Record<string, string> = {};
        for (const g of res.campaign.groupsJson) map[g.groupKey] = g.text;
        setEditedTexts(map);
      })
      .catch((err) => {
        if (alive) {
          const msg = err instanceof Error ? err.message : '加载唤醒方案详情失败';
          setLoadError(msg);
          toast.error(msg);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [props.open, props.campaignId]);

  const camp = detail?.campaign ?? null;
  const isPending = camp?.status === 'PENDING_APPROVAL' || camp?.status === 'DRAFT';

  const isDirty = useMemo(() => {
    if (!camp) return false;
    return camp.groupsJson.some((g) => (editedTexts[g.groupKey] ?? g.text) !== g.text);
  }, [camp, editedTexts]);

  const saveEdits = async (): Promise<boolean> => {
    if (!camp) return false;
    const updated = await scrmNurtureApi.updateWakeup(camp.id, {
      groups: camp.groupsJson.map((g) => ({
        groupKey: g.groupKey,
        text: editedTexts[g.groupKey] ?? g.text,
      })),
    });
    setDetail((prev) => (prev ? { ...prev, campaign: updated } : prev));
    return true;
  };

  const handleSaveEdits = async () => {
    if (!camp) return;
    setSubmitting(true);
    try {
      await saveEdits();
      toast.success('话术微调已通过合规检查并保存');
      props.onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecision = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!camp) return;
    setSubmitting(true);
    try {
      // BR-03：批准前若有未保存修改，先自动保存过合规检查，失败则中止审批防丢稿
      if (decision === 'APPROVED' && isDirty) {
        await saveEdits();
      }
      const updated = await scrmNurtureApi.approveWakeup(camp.id, {
        decision,
        idempotencyKey: `ui_wakeup_${camp.id}_${Date.now()}`,
      });
      toast.success(
        decision === 'APPROVED'
          ? `已派发至 ${updated.totalStaffCount} 位员工企微，员工手机点「发送」即刻送达客户。`
          : '已取消该沉默唤醒方案',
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
    if (!camp) return;
    setSubmitting(true);
    try {
      const res = await scrmNurtureApi.nudgeWakeup(camp.id);
      toast.success(
        res.nudgedCount > 0
          ? `已发送轻催（12 小时内不重复打扰），提醒 ${res.nudgedCount} 位员工`
          : '暂无超 4 小时未确认且不在冷却期的员工',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '轻催失败');
    } finally {
      setSubmitting(false);
    }
  };

  const previews = detail?.assetPreviews ?? {};

  return (
    <>
      <Modal
        open={props.open}
        onOpenChange={(open) => !open && props.onClose()}
        title={camp?.title ?? '沉默唤醒方案详情'}
        size="lg"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={props.onClose}>关闭</Button>
            {isPending && (
              <>
                {isDirty && (
                  <Button variant="secondary" loading={submitting} onClick={() => void handleSaveEdits()}>
                    仅保存微调
                  </Button>
                )}
                <Button variant="ghost" disabled={!props.canPublish || submitting} onClick={() => setConfirmRejectOpen(true)}>
                  驳回取消
                </Button>
                <Button variant="primary" disabled={!props.canPublish} loading={submitting} onClick={() => void handleDecision('APPROVED')}>
                  {isDirty ? '保存修改并批准下发' : '批准并下发'}
                </Button>
              </>
            )}
            {!isPending && camp?.status === 'SENT' && props.allowStaffNudge && props.canPublish && (
              <Button variant="secondary" loading={submitting} onClick={() => void handleNudge()}>
                轻催未确认员工（0 积分）
              </Button>
            )}
          </div>
        }
      >
        {loading ? (
          <div role="status" aria-live="polite">
            <Text size="body" tone="muted">正在加载方案详情…</Text>
          </div>
        ) : loadError ? (
          <Text size="body" tone="danger" role="alert">{loadError}</Text>
        ) : !camp ? (
          <Text size="body" tone="muted">未找到该沉默唤醒方案。</Text>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge tone={camp.status === 'SENT' ? 'green' : camp.status === 'PENDING_APPROVAL' ? 'blue' : 'gray'}>
                {formatCampaignStatusLabel(camp.status)}
              </StatusBadge>
              <Text size="label" tone="subtle">
                可触达 <Text mono weight="semibold">{camp.eligibleCount}</Text> 人 · 已送达{' '}
                <Text mono weight="semibold">{camp.deliveredCustomerCount}</Text> 人 · 72h 回聊{' '}
                <Text mono weight="semibold">{camp.replied72hCount}</Text> 人
              </Text>
            </div>
            <div className="flex flex-col gap-3">
              {camp.groupsJson.map((g) => (
                <Surface key={g.groupKey} tone="plain" border="hairline" radius="md" padding="sm">
                  <div className="flex flex-col gap-2">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <Text size="body" weight="semibold" truncate className="min-w-0">{g.label}</Text>
                      <Text size="label" tone="muted" mono className="shrink-0">{g.customerCount} 人 · {g.assetIds.length} 图</Text>
                    </div>
                    <Text size="label" tone="muted" className="break-words">{g.reasonBasis}</Text>
                    {isPending ? (
                      <FormField label={`${g.label}话术`} hideLabel>
                        {(field) => (
                          <Textarea
                            {...field}
                            name={g.groupKey}
                            value={editedTexts[g.groupKey] ?? g.text}
                            onChange={(e) => setEditedTexts((prev) => ({ ...prev, [g.groupKey]: e.target.value }))}
                            rows={3}
                          />
                        )}
                      </FormField>
                    ) : (
                      <Text as="p" size="body" className="break-words">{g.text}</Text>
                    )}
                    {g.assetIds.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {g.assetIds.map((aid) => {
                          const p = previews[aid];
                          return (
                            <Surface key={aid} tone="subtle" border="hairline" radius="md" padding="sm">
                              <div className="flex items-center gap-2">
                                {p?.thumbUrl ? (
                                  <img src={p.thumbUrl} alt={p.title} width={44} height={44} className="h-11 w-11 object-cover" loading="lazy" />
                                ) : null}
                                <Text size="label" tone="muted" truncate className="max-w-[140px]">
                                  {p?.title ?? '门店实拍图'}
                                </Text>
                              </div>
                            </Surface>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </Surface>
              ))}
            </div>
            {detail && detail.dispatches.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Text size="body" weight="semibold">员工执行回执</Text>
                {detail.dispatches.map((d) => (
                  <div key={d.id} className="flex min-w-0 items-center justify-between gap-2 py-1">
                    <Text size="label" truncate className="min-w-0">{d.staffName}</Text>
                    <Text size="label" tone="muted" mono className="shrink-0">
                      覆盖 {d.targetCount} · 送达 {d.sentCount} · 拒发 {d.rejectedCount} · {formatDispatchStatusLabel(d.dispatchStatus)}
                    </Text>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
      <AlertDialog
        open={confirmRejectOpen}
        onOpenChange={(open) => !open && !submitting && setConfirmRejectOpen(false)}
        title="驳回并取消该沉默唤醒方案？"
        description="取消后不会下发至员工企微，如需触达可随时重新起草。"
        confirmLabel="确认驳回"
        tone="danger"
        loading={submitting}
        onConfirm={() => void handleDecision('REJECTED')}
      />
    </>
  );
}
