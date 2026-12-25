import { useCallback, useEffect, useState } from 'react';
import { hasPermission, WECOM_MOMENTS_RHYTHM_LABELS } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  StatusBadge,
  Surface,
  Switch,
  Tabs,
  Text,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmContactSyncModal } from './ScrmContactSyncModal';
import { ScrmFeedbackApplyModal } from './ScrmFeedbackApplyModal';
import { ScrmFeedbackPanel } from './ScrmFeedbackPanel';
import { ScrmMomentsModal } from './ScrmMomentsModal';
import {
  formatCampaignStatusLabel,
  scrmNurtureApi,
  type ScrmFeedbackInsightDto,
  type ScrmMomentsTaskDto,
  type ScrmNurtureOverviewDto,
  type ScrmWakeupCampaignDto,
} from './scrm-nurture.api';
import { ScrmWakeupDetailModal } from './ScrmWakeupDetailModal';

export type ScrmNurtureView = 'wakeup' | 'moments' | 'feedback';

export interface ScrmNurtureTabProps {
  readonly storeId?: string;
  readonly activeView: ScrmNurtureView;
  readonly canManageTenantConfig: boolean;
  readonly onViewChange: (view: ScrmNurtureView) => void;
}

/** 商家端 /scrm 第四 Tab「养熟与复盘」（三胶囊切换：沉默唤醒 / 合规朋友圈 / 盲区与反哺，零 Drawer） */
export function ScrmNurtureTab(props: ScrmNurtureTabProps) {
  const { user, stores } = useMerchantSession();
  const [overview, setOverview] = useState<ScrmNurtureOverviewDto | null>(null);
  const [campaigns, setCampaigns] = useState<ScrmWakeupCampaignDto[]>([]);
  const [moments, setMoments] = useState<ScrmMomentsTaskDto[]>([]);
  const [insights, setInsights] = useState<ScrmFeedbackInsightDto[]>([]);
  const [feedbackScope, setFeedbackScope] = useState<'TOP3_READONLY' | 'FULL_WITH_FEEDBACK'>('FULL_WITH_FEEDBACK');
  const [busy, setBusy] = useState(false);

  const [syncOpen, setSyncOpen] = useState(false);
  const [detailCampaignId, setDetailCampaignId] = useState<string | null>(null);
  const [activeMoment, setActiveMoment] = useState<ScrmMomentsTaskDto | null>(null);
  const [applyInsight, setApplyInsight] = useState<ScrmFeedbackInsightDto | null>(null);

  const canGenerate = Boolean(user && hasPermission(user.role, 'content.generate'));
  const canPublish = Boolean(user && hasPermission(user.role, 'content.publish'));
  const canSyncContacts = Boolean(user && hasPermission(user.role, 'connector.manage'));
  const canApplyKb = Boolean(user && hasPermission(user.role, 'kb.manage'));

  const loadData = useCallback(async () => {
    try {
      const [ov, campRes, momRes, fbRes] = await Promise.all([
        scrmNurtureApi.getOverview(),
        scrmNurtureApi.listWakeupCampaigns({ storeId: props.storeId }),
        scrmNurtureApi.listMomentsTasks({ storeId: props.storeId }),
        scrmNurtureApi.listFeedbackInsights({ windowDays: 7 }),
      ]);
      setOverview(ov);
      setCampaigns(campRes.items);
      setMoments(momRes.items);
      setInsights(fbRes.items);
      setFeedbackScope(fbRes.scope);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载养熟与复盘数据失败');
    }
  }, [props.storeId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleDraftWakeup = async () => {
    setBusy(true);
    try {
      const created = await scrmNurtureApi.draftWakeup({
        ...(props.storeId ? { storeId: props.storeId as import('@lingshu/shared').StoreId } : {}),
        tiers: ['D3', 'D7', 'D15'],
        idempotencyKey: `ui_wwdraft_${Date.now()}`,
      });
      toast.success('已生成沉默唤醒方案草稿，请核对话术后批准下发');
      await loadData();
      setDetailCampaignId(created.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '起草沉默唤醒方案失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDraftMoments = async (mode: 'SINGLE' | 'WEEKLY') => {
    setBusy(true);
    try {
      const res = await scrmNurtureApi.draftMoments({
        ...(props.storeId ? { storeId: props.storeId as import('@lingshu/shared').StoreId } : {}),
        mode,
        idempotencyKey: `ui_wmdraft_${mode}_${Date.now()}`,
      });
      toast.success(mode === 'WEEKLY' ? `已生成本周 ${res.items.length} 条朋友圈排期` : '已生成朋友圈草稿');
      await loadData();
      if (res.items[0]) setActiveMoment(res.items[0]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '起草朋友圈失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshFeedback = async () => {
    setBusy(true);
    try {
      await scrmNurtureApi.refreshFeedbackInsights();
      toast.success('已完成近 7 天盲区与流失抗拒点重新聚类');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '聚类分析失败');
    } finally {
      setBusy(false);
    }
  };

  const handleIgnoreFeedback = async (id: string) => {
    try {
      await scrmNurtureApi.ignoreFeedback(id);
      toast.success('已标记忽略');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleToggleAutomation = async (patch: { autoWakeupEnabled?: boolean; autoMomentsEnabled?: boolean }) => {
    setBusy(true);
    try {
      await scrmNurtureApi.updateAutomation(patch);
      toast.success('自动化巡检配置已更新');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新自动化配置失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Surface tone="plain" radius="lg" border="hairline" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-col gap-0.5">
              <Text size="label" tone="muted">当前可唤醒沉默客户</Text>
              <Text size="section" weight="semibold" mono>
                {overview?.silentEligibleCount ?? 0} 人
              </Text>
            </div>
            <div className="flex flex-col gap-0.5">
              <Text size="label" tone="muted">本月唤醒配额</Text>
              <Text size="body" weight="semibold" mono>
                {overview ? `${overview.wakeupQuota.used} / ${overview.wakeupQuota.limit}` : '—'}
              </Text>
            </div>
            <div className="flex flex-col gap-0.5">
              <Text size="label" tone="muted">本月朋友圈配额</Text>
              <Text size="body" weight="semibold" mono>
                {overview ? `${overview.momentsQuota.used} / ${overview.momentsQuota.limit}` : '—'}
              </Text>
            </div>
            {overview && (overview.entitlements.allowAutoWakeupRoutine || overview.entitlements.allowAutoMomentsSchedule) && (
              <div className="flex flex-wrap items-center gap-3">
                {overview.entitlements.allowAutoWakeupRoutine && (
                  <Switch
                    label="自动沉默巡检"
                    checked={overview.autoWakeupEnabled}
                    disabled={busy || !props.canManageTenantConfig}
                    onCheckedChange={(checked) => void handleToggleAutomation({ autoWakeupEnabled: checked })}
                  />
                )}
                {overview.entitlements.allowAutoMomentsSchedule && (
                  <Switch
                    label="自动周排期"
                    checked={overview.autoMomentsEnabled}
                    disabled={busy || !props.canManageTenantConfig}
                    onCheckedChange={(checked) => void handleToggleAutomation({ autoMomentsEnabled: checked })}
                  />
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canSyncContacts && (
              <Button variant="secondary" onClick={() => setSyncOpen(true)}>
                同步存量客户（0 积分）
              </Button>
            )}
            {props.activeView === 'wakeup' && (
              <Button variant="primary" disabled={!canGenerate} loading={busy} onClick={() => void handleDraftWakeup()}>
                AI 生成沉默唤醒方案
              </Button>
            )}
            {props.activeView === 'moments' && (
              <Button
                variant="primary"
                disabled={!canGenerate}
                loading={busy}
                onClick={() => void handleDraftMoments(overview?.entitlements.allowAutoMomentsSchedule ? 'WEEKLY' : 'SINGLE')}
              >
                {overview?.entitlements.allowAutoMomentsSchedule ? 'AI 生成本周朋友圈排期' : 'AI 起草一条朋友圈'}
              </Button>
            )}
            {props.activeView === 'feedback' && feedbackScope === 'FULL_WITH_FEEDBACK' && (
              <Button variant="primary" disabled={!canGenerate} loading={busy} onClick={() => void handleRefreshFeedback()}>
                重新分析近 7 天
              </Button>
            )}
          </div>
        </div>
      </Surface>

      <Tabs
        ariaLabel="养熟与复盘子视图"
        value={props.activeView}
        onChange={(v) => props.onViewChange(v as ScrmNurtureView)}
        items={[
          {
            value: 'wakeup',
            label: `沉默唤醒 (${campaigns.length})`,
            content:
              campaigns.length === 0 ? (
                <EmptyState
                  title="暂无沉默唤醒方案"
                  description="系统自动按 3 / 7 / 15 天静默梯队扫描可触达客户，避开日 1 / 月 4 次与 3 天防骚扰冷却窗。"
                  action={
                    <Button variant="primary" disabled={!canGenerate} loading={busy} onClick={() => void handleDraftWakeup()}>
                      立即起草沉默唤醒方案
                    </Button>
                  }
                />
              ) : (
                <div className="flex flex-col gap-2">
                  {campaigns.map((c) => (
                    <Surface key={c.id} tone="plain" radius="lg" border="hairline" padding="md">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <Text size="body" weight="semibold" truncate>{c.title}</Text>
                            <StatusBadge tone={c.status === 'SENT' ? 'green' : c.status === 'PENDING_APPROVAL' ? 'blue' : 'gray'}>
                              {formatCampaignStatusLabel(c.status)}
                            </StatusBadge>
                          </div>
                          <Text size="label" tone="muted" mono>
                            可触达 {c.eligibleCount} 人 · 已送达 {c.deliveredCustomerCount} · 72h 回聊 {c.replied72hCount} · 阶段前移 {c.progressed72hCount}
                          </Text>
                        </div>
                        <Button
                          variant={c.status === 'PENDING_APPROVAL' ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => setDetailCampaignId(c.id)}
                        >
                          {c.status === 'PENDING_APPROVAL' ? '审阅与下发' : '查看回执'}
                        </Button>
                      </div>
                    </Surface>
                  ))}
                </div>
              ),
          },
          {
            value: 'moments',
            label: `合规朋友圈 (${moments.length})`,
            content:
              moments.length === 0 ? (
                <EmptyState
                  title="暂无朋友圈养熟排期"
                  description="联动门店实拍素材与热销卖点，按门店日常、案例答疑、轻量福利轮换生成合规朋友圈。"
                  action={
                    <Button variant="primary" disabled={!canGenerate} loading={busy} onClick={() => void handleDraftMoments('SINGLE')}>
                      起草合规朋友圈
                    </Button>
                  }
                />
              ) : (
                <div className="flex flex-col gap-2">
                  {moments.map((m) => (
                    <Surface key={m.id} tone="plain" radius="lg" border="hairline" padding="md">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <Text size="body" weight="semibold" mono>{m.scheduledDate}</Text>
                            <StatusBadge tone="blue">{WECOM_MOMENTS_RHYTHM_LABELS[m.rhythm]}</StatusBadge>
                            <StatusBadge tone={m.status === 'SENT' ? 'green' : m.status === 'PENDING_APPROVAL' ? 'blue' : 'gray'}>
                              {formatCampaignStatusLabel(m.status)}
                            </StatusBadge>
                          </div>
                          <Text size="label" tone="subtle" truncate>{m.contentText.slice(0, 120)}</Text>
                        </div>
                        <Button
                          variant={m.status === 'PENDING_APPROVAL' ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => setActiveMoment(m)}
                        >
                          {m.status === 'PENDING_APPROVAL' ? '审阅与下发' : '查看详情'}
                        </Button>
                      </div>
                    </Surface>
                  ))}
                </div>
              ),
          },
          {
            value: 'feedback',
            label: `盲区与反哺 (${insights.length})`,
            content: (
              <ScrmFeedbackPanel
                scope={feedbackScope}
                items={insights}
                onIgnore={(id) => void handleIgnoreFeedback(id)}
                onApply={(item) => setApplyInsight(item)}
              />
            ),
          },
        ]}
      />

      <ScrmContactSyncModal open={syncOpen} onClose={() => setSyncOpen(false)} onTriggered={() => void loadData()} />
      <ScrmWakeupDetailModal
        open={Boolean(detailCampaignId)}
        campaignId={detailCampaignId}
        canPublish={canPublish}
        allowStaffNudge={overview?.entitlements.allowStaffNudge ?? false}
        onClose={() => setDetailCampaignId(null)}
        onUpdated={() => void loadData()}
      />
      <ScrmMomentsModal
        open={Boolean(activeMoment)}
        task={activeMoment}
        canPublish={canPublish}
        allowStaffNudge={overview?.entitlements.allowStaffNudge ?? false}
        onClose={() => setActiveMoment(null)}
        onUpdated={() => void loadData()}
      />
      <ScrmFeedbackApplyModal
        open={Boolean(applyInsight)}
        insight={applyInsight}
        canApplyKb={canApplyKb}
        stores={stores.map((s) => ({ id: s.id, name: s.name }))}
        onClose={() => setApplyInsight(null)}
        onApplied={() => void loadData()}
      />
    </div>
  );
}
