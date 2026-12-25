import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LEAD_STATUS_LABELS, type LeadStatus } from '@lingshu/shared';
import { Button, EmptyState, SidebarBriefBanner, SidebarShellFrame, Text, toast } from '@lingshu/ui';
import { openWecomUserProfile } from './wecom-jssdk';
import { wecomSidebarApi, type SidebarReminderDetailDto } from './wecom-sidebar.api';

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
      toast.error('该客户尚未关联企微外部联系人 ID');
      return;
    }
    const res = await openWecomUserProfile(detail.externalUserId);
    if (!res.ok) {
      toast.error('当前环境不支持直接拉起企微客户资料，请在企微客户端内打开');
    }
  };

  const handleQuickFollowUp = async (mode: 'DONE' | 'DELAY_1D') => {
    if (!detail?.externalUserId) {
      toast.error('该客户尚未关联企微外部联系人，请在商家端操作');
      return;
    }
    setActionBusy(true);
    try {
      const nextFollowUpAt =
        mode === 'DELAY_1D'
          ? new Date(Date.now() + 24 * 3600_000).toISOString()
          : null;
      await wecomSidebarApi.recordProgress({
        externalUserId: detail.externalUserId,
        action: 'SET_FOLLOW_UP',
        nextFollowUpAt,
        note: mode === 'DONE' ? '已完成本次预约跟进' : '客户预约跟进延后 1 天',
        idempotencyKey: `sb_rem_${mode.toLowerCase()}_${detail.leadId}_${Date.now()}`,
      });
      toast.success(mode === 'DONE' ? '已标记完成本次跟进' : '已将预约跟进延后 1 天');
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
    <SidebarShellFrame
      header={
        <Text size="body" weight="semibold">
          预约跟进提醒
        </Text>
      }
    >
      {loading ? (
        <div role="status" aria-live="polite" className="py-6">
          <Text size="label" tone="muted">
            正在加载客户资料…
          </Text>
        </div>
      ) : error || !detail ? (
        <EmptyState title="无法查看提醒详情" description={error ?? '未找到对应线索'} />
      ) : (
        <div className="flex flex-col gap-3">
          <SidebarBriefBanner
            title={detail.customerName}
            subtitle={`预约时间 ${detail.nextFollowUpAt?.slice(0, 16).replace('T', ' ') ?? '即将到期'}`}
            badgeLabel={statusLabel}
            badgeTone="orange"
          >
            <div className="flex flex-col gap-2">
              {detail.promisedOffer && (
                <Text size="label" tone="default">
                  已承诺福利：{detail.promisedOffer}
                </Text>
              )}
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
            <Button
              variant="secondary"
              size="sm"
              loading={actionBusy}
              onClick={() => void handleQuickFollowUp('DONE')}
            >
              已完成跟进
            </Button>
            <Button
              variant="ghost"
              size="sm"
              loading={actionBusy}
              onClick={() => void handleQuickFollowUp('DELAY_1D')}
            >
              延后 1 天
            </Button>
          </div>
        </div>
      )}
    </SidebarShellFrame>
  );
}
