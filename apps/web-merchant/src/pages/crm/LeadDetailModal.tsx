import { useEffect, useMemo, useState } from 'react';
import type { LeadDetailDto, LeadId, UserId } from '@lingshu/shared';
import { AlertDialog, Modal, PageSkeleton, StatusBadge, toast } from '@lingshu/ui';
import { LeadDetailFollowPanel, type LeadFollowFormState } from './LeadDetailFollowPanel';
import { LeadDetailInfoColumn } from './LeadDetailInfoColumn';
import { merchantLeadApi } from './lead-api';
import { formatHandoffStateLabel, STATUS_TONE, toDatetimeLocalValue } from './lead-ui-helpers';

interface LeadDetailModalProps {
  readonly leadId: LeadId | null;
  readonly open: boolean;
  readonly canFollow: boolean;
  readonly canHandoff: boolean;
  readonly showStore: boolean;
  readonly assigneeOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}

function createInitialForm(detail: LeadDetailDto): LeadFollowFormState {
  return {
    targetStatus: detail.status,
    intentLevel: detail.intentLevel,
    assigneeUserId: detail.assigneeUserId ?? '',
    dealYuan: '',
    dealNote: '',
    lostReason: detail.lostReason,
    invalidReason: detail.invalidReason,
    closeNote: detail.closeNote ?? '',
    followNote: '',
    nextFollowUpLocal: toDatetimeLocalValue(detail.nextFollowUpAt),
  };
}

export function LeadDetailModal({
  leadId,
  open,
  canFollow,
  canHandoff,
  showStore,
  assigneeOptions,
  onClose,
  onUpdated,
}: LeadDetailModalProps) {
  const [detail, setDetail] = useState<LeadDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [revealedPhone, setRevealedPhone] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [dealError, setDealError] = useState<string | undefined>(undefined);

  const [form, setForm] = useState<LeadFollowFormState | null>(null);
  const [baseline, setBaseline] = useState<LeadFollowFormState | null>(null);

  async function loadDetail(id: LeadId) {
    setLoading(true);
    try {
      const res = await merchantLeadApi.getDetail(id);
      setDetail(res);
      setRevealedPhone(null);
      const init = createInitialForm(res);
      setForm(init);
      setBaseline(init);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载线索详情失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) {
      setRevealedPhone(null);
      setDealError(undefined);
      return;
    }
    if (leadId) {
      void loadDetail(leadId);
    }
  }, [open, leadId]);

  const isDirty = useMemo(() => {
    if (!form || !baseline || !canFollow) return false;
    return (
      form.targetStatus !== baseline.targetStatus ||
      form.intentLevel !== baseline.intentLevel ||
      form.assigneeUserId !== baseline.assigneeUserId ||
      form.dealYuan.trim() !== '' ||
      form.dealNote.trim() !== '' ||
      form.lostReason !== baseline.lostReason ||
      form.invalidReason !== baseline.invalidReason ||
      form.closeNote !== baseline.closeNote ||
      form.followNote.trim() !== '' ||
      form.nextFollowUpLocal !== baseline.nextFollowUpLocal
    );
  }, [form, baseline, canFollow]);

  function handleRequestClose() {
    if (isDirty && !saving) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }

  async function handleRevealPhone() {
    if (!detail) return;
    setRevealing(true);
    try {
      const res = await merchantLeadApi.revealPhone(detail.id);
      setRevealedPhone(res.phone);
      toast.info('已显示完整号码，本次查看已记录安全审计');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取完整手机号失败');
    } finally {
      setRevealing(false);
    }
  }

  async function handleSaveProgress() {
    if (!detail || !form || !baseline) return;
    const rawDeal = form.dealYuan.trim();
    let cents: number | null = null;
    if (rawDeal !== '') {
      const parsed = Number(rawDeal);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setDealError('请输入大于 0 的有效金额（元）');
        return;
      }
      cents = Math.round(parsed * 100);
    }
    setDealError(undefined);
    setSaving(true);
    try {
      const nextFollowUpChanged = form.nextFollowUpLocal !== baseline.nextFollowUpLocal;
      const nextFollowUpAtValue = nextFollowUpChanged
        ? form.nextFollowUpLocal
          ? new Date(form.nextFollowUpLocal).toISOString()
          : null
        : undefined;
      const assigneeChanged = form.assigneeUserId !== baseline.assigneeUserId;

      const updated = await merchantLeadApi.updateProgress(detail.id, {
        ...(form.targetStatus !== baseline.targetStatus ? { targetStatus: form.targetStatus } : {}),
        ...(form.intentLevel !== baseline.intentLevel ? { intentLevel: form.intentLevel } : {}),
        ...(assigneeChanged
          ? { assigneeUserId: form.assigneeUserId ? (form.assigneeUserId as UserId) : null }
          : {}),
        ...(cents && cents > 0 ? { dealAmountDeltaCents: cents } : {}),
        ...(form.dealNote.trim() ? { dealNote: form.dealNote.trim() } : {}),
        ...(form.targetStatus === 'LOST' ? { lostReason: form.lostReason } : {}),
        ...(form.targetStatus === 'INVALID' ? { invalidReason: form.invalidReason } : {}),
        ...(form.closeNote.trim() ? { closeNote: form.closeNote.trim() } : {}),
        ...(form.followNote.trim() ? { note: form.followNote.trim() } : {}),
        ...(nextFollowUpChanged ? { nextFollowUpAt: nextFollowUpAtValue } : {}),
      });
      setDetail(updated);
      const nextInit = createInitialForm(updated);
      setForm(nextInit);
      setBaseline(nextInit);
      toast.success('跟进进度已保存');
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存进度失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleDispatchHandoff() {
    if (!detail) return;
    setHandoffBusy(true);
    try {
      const res = await merchantLeadApi.dispatchHandoff(detail.id, {});
      if (res.handoffState === 'DEGRADED') {
        toast.warning(res.degradedReasonZh ?? '暂未能派发，请检查积分余额或数字员工状态');
      } else {
        toast.success(`已派发给「${res.toAgentName ?? res.toAgentCode}」承接`);
      }
      await loadDetail(detail.id);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '派发数字员工失败');
    } finally {
      setHandoffBusy(false);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) handleRequestClose();
        }}
        title={detail ? `${detail.customerName} · 线索详情` : '线索详情'}
        size="xl"
        viewport="stable"
      >
        {loading || !detail || !form ? (
          <PageSkeleton variant="detail" />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={STATUS_TONE[detail.status]}>{detail.statusLabel}</StatusBadge>
              <StatusBadge tone={detail.intentLevel === 'A' ? 'orange' : 'gray'}>
                {detail.intentLevelLabel}
              </StatusBadge>
              <StatusBadge tone={detail.handoffState === 'DEGRADED' ? 'orange' : 'blue'}>
                {formatHandoffStateLabel(detail.handoffState)}
              </StatusBadge>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(320px,1fr)]">
              <LeadDetailInfoColumn
                detail={detail}
                revealedPhone={revealedPhone}
                revealing={revealing}
                handoffBusy={handoffBusy}
                canFollow={canFollow}
                canHandoff={canHandoff}
                showStore={showStore}
                onRevealPhone={() => void handleRevealPhone()}
                onDispatchHandoff={() => void handleDispatchHandoff()}
                onMergedAttribution={() => {
                  void loadDetail(detail.id);
                  onUpdated();
                }}
                onCloseModal={onClose}
              />
              <LeadDetailFollowPanel
                detail={detail}
                canFollow={canFollow}
                saving={saving}
                isDirty={isDirty}
                dealError={dealError}
                form={form}
                assigneeOptions={assigneeOptions}
                onChange={(patch) => {
                  if (patch.dealYuan !== undefined && dealError) setDealError(undefined);
                  setForm((prev) => (prev ? { ...prev, ...patch } : prev));
                }}
                onSave={() => void handleSaveProgress()}
              />
            </div>
          </div>
        )}
      </Modal>

      <AlertDialog
        open={confirmDiscardOpen}
        onOpenChange={setConfirmDiscardOpen}
        title="放弃未保存的跟进记录？"
        description="您修改了当前线索的跟进信息尚未保存，关闭后修改将丢失。"
        confirmLabel="放弃并关闭"
        tone="danger"
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
      />
    </>
  );
}
