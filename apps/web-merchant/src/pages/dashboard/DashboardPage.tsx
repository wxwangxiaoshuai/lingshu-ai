import type { DashboardRange } from '@lingshu/shared';
import {
  Button,
  CockpitAskDock,
  CockpitHero,
  CockpitKpiGrid,
  CockpitRoiStrip,
  CockpitStage,
  EmptyState,
  InlineCallout,
  PageContainer,
  PageSkeleton,
  SegmentedControl,
  SelectInput,
  Text,
} from '@lingshu/ui';
import { Bell, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useMerchantSession } from '../../session/merchant-session';
import {
  DashboardAskResultSlot,
  DashboardOnboardingPanel,
} from './DashboardAskAndOnboarding';
import { DashboardBriefModal, DashboardRoiFormulaModal } from './DashboardBriefModal';
import {
  DASHBOARD_RANGE_OPTIONS,
  formatShortUpdatedTime,
  getDefaultAskSuggestions,
  toCockpitKpiItems,
} from './dashboard-format';
import { DashboardInsightsSplit } from './DashboardInsightsSplit';
import { DashboardPinnedSection } from './DashboardPinnedSection';
import { DashboardRadarPanel } from './DashboardRadarPanel';
import { useDashboardController } from './useDashboardController';

/** 商家端「经营驾驶舱」（/dashboard，Feature 908）：单屏自适应液态经营指挥台 */
export function DashboardPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, stores, currentStoreId } = useMerchantSession();
  const ctrl = useDashboardController();
  const [briefModalTab, setBriefModalTab] = useState<'history' | 'settings' | null>(null);
  const [formulaOpen, setFormulaOpen] = useState(false);

  const openBriefConfigParam = searchParams.get('openBriefConfig');
  useEffect(() => {
    if (openBriefConfigParam !== 'true' || !ctrl.snapshot) return;
    setBriefModalTab(ctrl.snapshot.scope.canManageRoutines ? 'settings' : 'history');
    const next = new URLSearchParams(searchParams);
    next.delete('openBriefConfig');
    setSearchParams(next, { replace: true });
  }, [openBriefConfigParam, ctrl.snapshot, searchParams, setSearchParams]);

  const handleDashboardNavigate = (path: string) => {
    if (path.startsWith('/dashboard?openBriefConfig=true')) {
      setBriefModalTab(ctrl.snapshot?.scope.canManageRoutines ? 'settings' : 'history');
      return;
    }
    void navigate(path);
  };

  const goToWorkbench = (prefillPrompt: string) => {
    void navigate('/workbench', { state: { prefillPrompt } });
  };

  const handleFunnelStageClick = (stageKey: string) => {
    if (stageKey === 'HIGH_INTENT') {
      void navigate('/crm?status=QUALIFIED');
      return;
    }
    if (stageKey === 'WON') {
      void navigate('/crm?status=WON');
      return;
    }
    void navigate('/crm');
  };

  if (ctrl.loading && !ctrl.snapshot) {
    return (
      <PageContainer width="workspace" title="经营驾驶舱">
        <PageSkeleton />
      </PageContainer>
    );
  }

  if (ctrl.errorMessage && !ctrl.snapshot) {
    return (
      <PageContainer width="workspace" title="经营驾驶舱">
        <EmptyState
          title="经营驾驶舱加载失败"
          description={ctrl.errorMessage}
          action={
            <Button
              type="button"
              variant="primary"
              onClick={() => void ctrl.loadSnapshot({ forceRefresh: true })}
            >
              重新加载
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const snap = ctrl.snapshot;
  if (!snap) return null;

  const isFirefight = snap.viewMode === 'FIREFIGHT';
  const isColdStart = snap.viewMode === 'COLD_START';
  const askSuggestions = getDefaultAskSuggestions(snap.scope.canCompareStores);
  const updatedTime = formatShortUpdatedTime(snap.updatedAt);

  const roiHighlights = [
    { label: '企微自动回复', count: snap.aiRoi.actions.wecomAutoReply, unit: '条' },
    { label: '内容创作', count: snap.aiRoi.actions.contentGenerated, unit: '篇' },
    { label: '矩阵发布', count: snap.aiRoi.actions.matrixPublished, unit: '次' },
    { label: '公域挖线索', count: snap.aiRoi.actions.publicLeadMined, unit: '条' },
    { label: '私域唤醒', count: snap.aiRoi.actions.nurtureTriggered, unit: '次' },
  ];

  const radarBlock = (
    <DashboardRadarPanel
      alerts={snap.alerts}
      onNavigate={handleDashboardNavigate}
      onContinueInWorkbench={goToWorkbench}
    />
  );

  return (
    <PageContainer
      width="workspace"
      title="经营驾驶舱"
      description={
        updatedTime
          ? `更新于 ${updatedTime}${snap.scope.canViewFinancial ? '' : ' · 运营专员视角'}`
          : undefined
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            aria-label="经营统计周期"
            value={ctrl.range}
            onValueChange={(next) => ctrl.setRange(next as DashboardRange)}
            options={DASHBOARD_RANGE_OPTIONS}
          />
          {snap.scope.canSwitchStore && snap.scope.stores.length > 1 ? (
            <SelectInput
              aria-label="按门店筛选"
              value={snap.scope.selectedStoreId}
              onValueChange={ctrl.setStoreId}
              options={[
                { value: 'ALL', label: `全部门店（${snap.scope.stores.length} 家）` },
                ...snap.scope.stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          ) : null}
          {snap.scope.canManageRoutines ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setBriefModalTab('settings')}
            >
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              <span>早报与预警设置</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={ctrl.refreshing}
            onClick={() => void ctrl.loadSnapshot({ forceRefresh: true })}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>刷新</span>
          </Button>
        </div>
      }
    >
      <CockpitStage>
        <CockpitHero
          title={snap.latestBrief?.title ?? '今日 AI 经营早报'}
          badgeLabel={
            snap.latestBrief ? (snap.latestBrief.isToday ? '今日已送达' : '最近一期') : '尚未开启'
          }
          summary={
            snap.latestBrief?.summary ??
            '开启每日 AI 经营早报后，总管家将在每天早上自动汇总线索、转化与待处理异常。'
          }
          urgent={isFirefight}
          actions={
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setBriefModalTab('history')}
              >
                历史早报
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={() =>
                  goToWorkbench(
                    snap.latestBrief
                      ? `结合最新早报「${snap.latestBrief.title}」给我 3 条今日优先执行动作：${snap.latestBrief.summary}`
                      : '帮我生成今天的经营复盘并开启每日 AI 经营早报',
                  )
                }
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>追问总管家</span>
              </Button>
            </>
          }
        >
          <CockpitAskDock
            value={ctrl.question}
            onChange={ctrl.setQuestion}
            onSubmit={() => void ctrl.submitQuestion()}
            suggestions={askSuggestions}
            onSelectSuggestion={(text) => void ctrl.submitQuestion(text)}
            loading={ctrl.asking}
          />
        </CockpitHero>

        {ctrl.askNotice ? (
          <InlineCallout tone={ctrl.askNotice.tone} aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <Text size="label" weight="semibold" as="div">
                  {ctrl.askNotice.title}
                </Text>
                <Text size="label" tone="muted" as="div">
                  {ctrl.askNotice.description}
                </Text>
              </div>
              {ctrl.askNotice.actionPath && ctrl.askNotice.actionLabel ? (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => void navigate(ctrl.askNotice!.actionPath!)}
                >
                  {ctrl.askNotice.actionLabel}
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}

        {ctrl.askResult ? (
          <DashboardAskResultSlot
            question={ctrl.question}
            result={ctrl.askResult}
            pinCount={snap.pins.length}
            pinning={ctrl.pinning}
            onPin={() => void ctrl.pinCurrentResult()}
            onSelectSuggestion={(text) => void ctrl.submitQuestion(text)}
            onContinueInWorkbench={goToWorkbench}
            onDismiss={() => ctrl.setAskResult(null)}
          />
        ) : null}

        {isColdStart ? (
          <DashboardOnboardingPanel
            steps={snap.onboardingSteps}
            onNavigate={handleDashboardNavigate}
            onContinueInWorkbench={goToWorkbench}
          />
        ) : (
          <>
            {isFirefight ? radarBlock : null}

            <CockpitKpiGrid
              items={toCockpitKpiItems(snap.kpis)}
              footer={
                <CockpitRoiStrip
                  savedHours={snap.aiRoi.savedHours}
                  actionHighlights={roiHighlights}
                  creditConsumedPoints={snap.aiRoi.creditConsumedPoints}
                  isPartialStoreCost={snap.aiRoi.isPartialStoreCost}
                  onOpenFormula={() => setFormulaOpen(true)}
                />
              }
            />

            {!isFirefight ? radarBlock : null}

            <DashboardInsightsSplit
              publicVoice={snap.publicVoice}
              funnel={snap.funnel}
              rankings={snap.rankings}
              isMultiStore={snap.scope.isMultiStore}
              canSwitchStore={snap.scope.canSwitchStore}
              canCompareStores={snap.scope.canCompareStores}
              canViewFinancial={snap.scope.canViewFinancial}
              onFunnelStageClick={handleFunnelStageClick}
              onSelectStore={ctrl.setStoreId}
              onNavigate={handleDashboardNavigate}
            />
          </>
        )}

        <DashboardPinnedSection
          pins={snap.pins}
          refreshingPinId={ctrl.refreshingPinId}
          deletingPinId={ctrl.deletingPinId}
          onRefreshPin={(pinId, nextRange) => void ctrl.refreshPin(pinId, nextRange)}
          onDeletePin={(pinId) => void ctrl.deletePin(pinId)}
          onContinueInWorkbench={goToWorkbench}
        />
      </CockpitStage>

      {user ? (
        <DashboardBriefModal
          open={briefModalTab !== null}
          initialTab={briefModalTab ?? 'history'}
          canManageRoutines={snap.scope.canManageRoutines}
          role={user.role}
          stores={stores}
          currentStoreId={currentStoreId ?? null}
          onClose={() => setBriefModalTab(null)}
          onNavigate={(path) => void navigate(path)}
          onContinueInWorkbench={goToWorkbench}
          onBriefChanged={() => void ctrl.loadSnapshot({ forceRefresh: true })}
        />
      ) : null}

      <DashboardRoiFormulaModal
        open={formulaOpen}
        aiRoi={snap.aiRoi}
        onClose={() => setFormulaOpen(false)}
      />
    </PageContainer>
  );
}
