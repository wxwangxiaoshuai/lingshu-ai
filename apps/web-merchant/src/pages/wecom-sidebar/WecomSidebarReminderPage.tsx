import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LEAD_STATUS_LABELS, type LeadStatus } from '@lingshu/shared';
import { Button, EmptyState, SidebarBriefBanner, SidebarShellFrame, Text, toast } from '@lingshu/ui';
import { openWecomUserProfile } from './wecom-jssdk';
import { wecomSidebarApi, type SidebarReminderDetailDto } from './wecom-sidebar.api';

function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '即将到期';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '即将到期';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** 企微应用消息预约跟进提醒落地页（/wecom-sidebar/reminder?leadId=...） */
export function WecomSidebarReminderPage() {
  const [searchParams] = useSearchParams();
  const leadId = searchParams.get('leadId') ?? '';
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SidebarReminderDetailDto | null>(null);

  const loadDetail = () => {
    if (!leadId) {
      setError('缺少客户线索参数');
      setLoading(false);
      return;
    }
    setLoading(true);
    void wecomSidebarApi
      .getReminderDetail(leadId)
      .then((res) => {
        setDetail(res);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '加载提醒详情失败');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadDetail();
  }, [leadId]);

  const handleOpenChat = async () => {
    if (!detail?.externalUserId) {
      toast.error('该客户尚未关联企微外部联系人');
      return;
    }
    const res = await openWecomUserProfile(detail.externalUserId);
    if (!res.ok) {
      toast.error('当前环境不支持直接拉起企微客户资料，请在企微客户端内打开');
    }
  };

  const handleQuickFollowUp = async (delayDays: number | null) => {
    if (!detail?.externalUserId) {
      toast.error('该客户尚未关联企微外部联系人，请在商家端操作');
      return;
    }
    setActionBusy(true);
    try {
      const nextFollowUpAt =
        delayDays !== null
          ? new Date(Date.now() + delayDays * 24 * 3600_000).toISOString()
          : null;
      await wecomSidebarApi.recordProgress({
        externalUserId: detail.externalUserId,
        action: 'SET_FOLLOW_UP',
        nextFollowUpAt,
        note: delayDays === null ? '已完成本次预约跟进' : `客户预约跟进延后 ${delayDays} 天`,
        idempotencyKey: `sb_rem_${delayDays ?? 'done'}_${detail.leadId}_${Date.now()}`,
      });
      toast.success(delayDays === null ? '已标记完成本次跟进' : `已将预约跟进延后 ${delayDays} 天`);
      loadDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新跟进状态失败');
    } finally {
      setActionBusy(false);
    }
  };

  const statusLabel =
    detail && detail.status in LEAD_STATUS_LABELS
      ? LEAD_STATUS_LABELS[detail.status as LeadStatus]
      : (detail?.status ?? '跟进中');

  return (
    <SidebarShellFrame header={<Text size="body" weight="semibold">预约跟进提醒</Text>}>
      {loading ? (
        <div role="status" aria-live="polite" className="py-6">
          <Text size="label" tone="muted">正在加载客户资料…</Text>
        </div>
      ) : error || !detail ? (
        <EmptyState title="无法查看提醒详情" description={error ?? '未找到对应线索'} />
      ) : (
        <div className="flex flex-col gap-3">
          <SidebarBriefBanner
            title={detail.customerName}
            subtitle={`预约时间 ${formatLocalDateTime(detail.nextFollowUpAt)}`}
            badgeLabel={statusLabel}
            badgeTone="orange"
          >
            <div className="flex flex-col gap-2">
              {detail.promisedOffer && <Text size="label" tone="default">已承诺福利：{detail.promisedOffer}</Text>}
              <Text as="p" size="label" tone="muted">
                {detail.note || '请在企微客户端内直接与该客户联系，跟进后可一键更新状态。'}
              </Text>
            </div>
          </SidebarBriefBanner>

          <div className="flex flex-wrap items-center gap-2">
            {detail.externalUserId && (
              <Button variant="primary" size="sm" onClick={() => void handleOpenChat()}>
                去私聊客户
              </Button>
            )}
            <Button variant="secondary" size="sm" loading={actionBusy} onClick={() => void handleQuickFollowUp(null)}>
              已完成跟进
            </Button>
            <Button variant="ghost" size="sm" loading={actionBusy} onClick={() => void handleQuickFollowUp(1)}>
              延后 1 天
            </Button>
            <Button variant="ghost" size="sm" loading={actionBusy} onClick={() => void handleQuickFollowUp(3)}>
              延后 3 天
            </Button>
            <Button variant="ghost" size="sm" loading={actionBusy} onClick={() => void handleQuickFollowUp(7)}>
              延后 1 周
            </Button>
          </div>
        </div>
      )}
    </SidebarShellFrame>
  );
}
