import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { hasAllPermissions, hasPermission } from '@lingshu/shared';
import { SlidersHorizontal, Sparkles } from 'lucide-react';
import { Heading, InlineCallout, PageContainer, Text, ViralButton, ViralSelect, ViralTabs, toast } from '@lingshu/ui';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import { viralApi, type ViralRadarItemView, type ViralTaskSummaryView } from '../../api/viral';
import { ViralActionGuideBar } from './ViralActionGuideBar';
import { ViralFeedModal } from './ViralFeedModal';
import { ViralGenesPanel } from './ViralGenesPanel';
import { ViralInspectModal } from './ViralInspectModal';
import { ViralMonitorModal } from './ViralMonitorModal';
import { ViralOnboardingCanvas } from './ViralOnboardingCanvas';
import { ViralPromoteGeneModal } from './ViralPromoteGeneModal';
import { ViralPublishItemsModal } from './ViralPublishItemsModal';
import { ViralRadarPanel } from './ViralRadarPanel';
import { ViralRoiPanel } from './ViralRoiPanel';
import { ViralStoryboardModal } from './ViralStoryboardModal';
import { ViralTasksPanel } from './ViralTasksPanel';
import { DEFAULT_GENERATE, useViralCenterData } from './useViralCenterData';
import type { ViralTabKey } from './viral-page-helpers';

/** 商家端一级页面：追爆中心（/viral），四步顺手闭环轻工作台 */
export function ViralCenterPage() {
  const { user, tenant, currentStoreId } = useMerchantSession();
  const isReadOnly = useMerchantReadOnly();
  const scopeKey = [tenant?.id, isReadOnly, user?.id, user?.role, currentStoreId].join('/');
  return <ViralCenterWorkspace key={scopeKey} />;
}

function ViralCenterWorkspace() {
  const { user, tenant, stores, currentStoreId } = useMerchantSession();
  const isReadOnly = useMerchantReadOnly();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as ViralTabKey | null) ?? 'radar';
  const [activeTab, setActiveTab] = useState<ViralTabKey>(['radar', 'tasks', 'genes', 'roi'].includes(initialTab) ? initialTab : 'radar');
  const canPublish = Boolean(user && hasAllPermissions(user.role, ['content.publish', 'desktop.operate']));
  const canChat = Boolean(user && hasPermission(user.role, 'workspace.chat'));
  const isOwner = user?.role === 'tenant_owner';
  const multiStore = stores.length > 1 && isOwner;
  const [scopeStoreId, setScopeStoreId] = useState<string>(multiStore ? '' : (currentStoreId ?? ''));
  const scopedStoreId = scopeStoreId || undefined;
  const data = useViralCenterData(scopedStoreId);
  const [sourceFilter, setSourceFilter] = useState('all');
  const [showIgnored, setShowIgnored] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [feedOpen, setFeedOpen] = useState(false);
  const [feedGene, setFeedGene] = useState<{ id: string; name: string } | null>(null);
  const [inspectItem, setInspectItem] = useState<ViralRadarItemView | null>(null);
  const [publishDetailTask, setPublishDetailTask] = useState<ViralTaskSummaryView | null>(null);
  const [promoteTarget, setPromoteTarget] = useState<{ taskId: string; defaultName: string } | null>(null);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [refreshingRadar, setRefreshingRadar] = useState(false);
  const [chasingItemId, setChasingItemId] = useState<string | null>(null);
  const [consumedDeepLinkDraftId, setConsumedDeepLinkDraftId] = useState<string | null>(null);
  const storeNames = useMemo(() => Object.fromEntries(stores.map((s) => [s.id, s.name])), [stores]);

  useEffect(() => {
    const controller = new AbortController();
    data.setLoading(true);
    void data.loadAll(controller.signal);
    return () => controller.abort();
  }, [data.loadAll, tenant?.id, user?.id, user?.role, currentStoreId]);

  const handleTabChange = useCallback((next: string) => {
    const key = next as ViralTabKey;
    setActiveTab(key);
    setSearchParams(key === 'radar' ? {} : { tab: key }, { replace: true });
  }, [setSearchParams]);

  // 零 N+1 深链定位（闭环 FR-12 / R-07）：直接查任务列表 draftIds，未命中不误开首条
  const deepLinkDraftId = searchParams.get('draftId');
  useEffect(() => {
    if (!deepLinkDraftId || data.loading || consumedDeepLinkDraftId === deepLinkDraftId) return;
    setConsumedDeepLinkDraftId(deepLinkDraftId);
    setActiveTab('tasks');
    const matched = data.tasks.find((t) => t.draftIds?.includes(deepLinkDraftId));
    if (matched) {
      void data.openEditorForTask(matched, deepLinkDraftId);
    } else {
      toast.info('未在最近追爆任务中找到该草稿，请在列表中选择对应任务查看');
    }
  }, [deepLinkDraftId, data.loading, consumedDeepLinkDraftId, data.tasks, data.openEditorForTask]);

  const startChaseFromRadar = async (item: ViralRadarItemView) => {
    setChasingItemId(item.id);
    try {
      const task = await viralApi.feedTask({
        storeId: scopedStoreId as never,
        radarItemId: item.id as never,
        inputType: item.sourceUrl ? 'MANUAL_LINK' : 'MANUAL_TEXT',
        referenceLink: item.sourceUrl ?? undefined,
        referenceText: item.sourceUrl ? undefined : item.title,
        idempotencyKey: `ui_radar_${item.id}_${Date.now()}`,
      });
      await viralApi.generateDrafts(task.id, { ...DEFAULT_GENERATE, formats: [item.recommendedFormat], idempotencyKey: `ui_gen_${task.id}` });
      setInspectItem(null);
      toast.success('已按该爆款生成适合本店的草稿');
      handleTabChange('tasks');
      await data.loadAll();
      await data.openEditorForTask({
        id: task.id, title: task.title, storeId: item.storeId, sourceType: item.sourceType, status: 'DRAFTING', updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '一键追爆失败');
    } finally {
      setChasingItemId(null);
    }
  };

  const hasMonitors = (data.monitors?.items.length ?? 0) > 0;
  const isZeroState = !data.loading && !hasMonitors && data.radarItems.length === 0 && data.tasks.length === 0;
  const pendingTasksBadge = data.tasks.filter((t) =>
    ['READY', 'DRAFTING', 'NEED_HUMAN', 'NEEDS_RECONCILE', 'DECONSTRUCT_FAILED'].includes(t.status),
  ).length;
  const askBossSearch = () =>
    navigate('/workbench', { state: { prefillPrompt: '帮我搜一下近期抖音/小红书上我们行业的高赞爆款，看看哪些值得追爆' } });

  return (
    <PageContainer>
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading size="metric">追爆中心</Heading>
          <div className="flex flex-wrap items-center gap-2.5">
            {multiStore ? (
              <ViralSelect aria-label="选择门店" value={scopeStoreId} onValueChange={setScopeStoreId} options={[{ value: '', label: '全部门店（连锁总览）' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]} />
            ) : null}
            {canPublish ? (
              <ViralButton variant="secondary" disabled={isReadOnly} onClick={() => setMonitorOpen(true)}>
                <SlidersHorizontal aria-hidden="true" />
                盯盘设置
              </ViralButton>
            ) : null}
            <ViralButton size="cta" variant="primary" disabled={isReadOnly} onClick={() => { setFeedGene(null); setFeedOpen(true); }}>
              <Sparkles aria-hidden="true" />
              发起追爆
            </ViralButton>
          </div>
        </div>

        {isReadOnly ? (
          <InlineCallout tone="warn">当前企业处于只读保护状态，仅允许浏览历史模板与带客效果，无法发起新创作或发布。</InlineCallout>
        ) : !isZeroState ? (
          <ViralActionGuideBar
            tasks={data.tasks}
            hasMonitors={hasMonitors}
            readOnly={isReadOnly}
            canPublish={canPublish}
            onGoTasks={(filter) => { if (filter) setStatusFilter(filter); handleTabChange('tasks'); }}
            onConfigureMonitor={() => setMonitorOpen(true)}
            onFeed={() => { setFeedGene(null); setFeedOpen(true); }}
          />
        ) : null}

        {isZeroState ? (
          <ViralOnboardingCanvas
            readOnly={isReadOnly}
            canPublish={canPublish}
            canChat={canChat}
            onFeed={() => { setFeedGene(null); setFeedOpen(true); }}
            onAskBoss={askBossSearch}
            onConfigureMonitor={() => setMonitorOpen(true)}
          />
        ) : (
          <>
            <ViralTabs
              ariaLabel="追爆模块切换"
              value={activeTab}
              onChange={handleTabChange}
              items={[
                { value: 'radar', label: '发现爆款' },
                { value: 'tasks', label: '创作与发布', badge: pendingTasksBadge },
                { value: 'genes', label: '爆款模板库' },
                { value: 'roi', label: '带客效果' },
              ]}
            />
            {data.loading ? (
              <div className="py-12 text-center" role="status" aria-live="polite"><Text tone="muted">正在加载追爆中心数据…</Text></div>
            ) : null}
            {!data.loading && activeTab === 'radar' ? (
              <ViralRadarPanel
                items={data.radarItems} sourceFilter={sourceFilter} showIgnored={showIgnored} canRefresh={canPublish}
                refreshing={refreshingRadar} chasingItemId={chasingItemId} readOnly={isReadOnly} hasMonitors={hasMonitors} coverUrls={data.coverUrls}
                onSourceFilter={setSourceFilter}
                onToggleShowIgnored={() => setShowIgnored((v) => !v)}
                onRefresh={() => {
                  setRefreshingRadar(true);
                  void viralApi.refreshRadar(scopedStoreId).then(() => toast.success('已触发立即刷新，下次手动刷新冷却 30 分钟')).catch((err) => toast.error(err instanceof Error ? err.message : '刷新失败')).finally(() => setRefreshingRadar(false));
                }}
                onConfigure={() => setMonitorOpen(true)}
                onFeed={() => { setFeedGene(null); setFeedOpen(true); }}
                onInspect={setInspectItem}
                onIgnore={(item) => void viralApi.ignoreRadar(item.id).then(() => data.loadAll())}
                onRestore={(item) => void viralApi.restoreRadar(item.id).then(() => { toast.success('已恢复到推荐列表'); return data.loadAll(); })}
                onChase={(item) => void startChaseFromRadar(item)}
              />
            ) : null}
            {!data.loading && activeTab === 'tasks' ? (
              <ViralTasksPanel
                tasks={data.tasks} storeNames={storeNames} showStore={multiStore && !scopeStoreId} statusFilter={statusFilter}
                readOnly={isReadOnly} canPublish={canPublish} onStatusFilter={setStatusFilter}
                onOpen={(row) => void data.openEditorForTask(row)}
                onRetryDeconstruct={(row) => void viralApi.retryDeconstruct(row.id).then(() => { toast.success('已重新发起拆解'); return data.loadAll(); }).catch((err) => toast.error(err instanceof Error ? err.message : '重新拆解失败'))}
                onResume={(row) => {
                  if (!row.needHumanItemId) return toast.info('请在桌面端完成验证后继续发布');
                  void viralApi.resumePublishItem(row.needHumanItemId).then(() => data.loadAll()).catch((err) => toast.error(err instanceof Error ? err.message : '继续发布失败'));
                }}
                onReconcile={(row) => {
                  if (!row.reconcileItemId) return toast.info('正在核实发布结果，请勿重复提交');
                  void viralApi.reconcilePublishItem(row.reconcileItemId, { action: 'AUTO_CHECK' }).then(() => data.loadAll()).catch((err) => toast.error(err instanceof Error ? err.message : '核实失败'));
                }}
                onInspectPublishItems={setPublishDetailTask}
                onPromoteGene={(row) => setPromoteTarget({ taskId: row.id, defaultName: row.title })}
                onFeed={() => { setFeedGene(null); setFeedOpen(true); }}
              />
            ) : null}
            {!data.loading && activeTab === 'genes' ? (
              <ViralGenesPanel
                genes={data.genes} storeNames={storeNames}
                onReuse={(gene) => { setFeedGene({ id: gene.id, name: gene.name }); setFeedOpen(true); }}
                onGoTasks={() => handleTabChange('tasks')}
              />
            ) : null}
            {!data.loading && activeTab === 'roi' ? (
              <ViralRoiPanel
                roi={data.roi} canPublish={canPublish} readOnly={isReadOnly}
                onRefresh={(id) => void viralApi.refreshWorkMetrics(id).then(() => toast.success('已发起数据刷新')).catch((err) => toast.error(err instanceof Error ? err.message : '刷新冷却中'))}
                onPromoteGene={(row) => setPromoteTarget({ taskId: row.taskId, defaultName: row.title })}
                onScanComments={canChat && !isReadOnly ? (row) => navigate('/workbench', { state: { prefillPrompt: `帮我只读巡检已发布作品《${row.title}》的评论区，找出问价/问地址/想预约的高意向客户并生成防吞评回复话术` } }) : undefined}
              />
            ) : null}
          </>
        )}
      </div>

      <ViralFeedModal
        key={`${feedOpen}-${feedGene?.id ?? ''}`} open={feedOpen} readOnly={isReadOnly} storeId={scopedStoreId}
        geneId={feedGene?.id} geneName={feedGene?.name}
        onOpenChange={setFeedOpen}
        onCreated={async (task) => {
          handleTabChange('tasks');
          await data.loadAll();
          await data.openEditorForTask({ id: task.id, title: task.title, storeId: scopedStoreId ?? currentStoreId ?? '', sourceType: 'MANUAL_LINK', status: 'DRAFTING', updatedAt: new Date().toISOString() });
        }}
      />
      <ViralInspectModal
        item={inspectItem} coverUrl={inspectItem?.coverFileId ? data.coverUrls[inspectItem.coverFileId] : null}
        chaseDisabled={isReadOnly || Boolean(chasingItemId)} chaseLoading={Boolean(inspectItem && chasingItemId === inspectItem.id)}
        onOpenChange={(open) => { if (!open) setInspectItem(null); }}
        onStartChase={(item) => void startChaseFromRadar(item)}
      />
      <ViralMonitorModal open={monitorOpen} readOnly={isReadOnly} storeId={scopedStoreId ?? currentStoreId ?? undefined} monitors={data.monitors} onOpenChange={setMonitorOpen} onSaved={() => data.loadAll()} />
      <ViralPublishItemsModal
        task={publishDetailTask} readOnly={isReadOnly} canPublish={canPublish}
        onOpenChange={(open) => { if (!open) setPublishDetailTask(null); }}
        onRetry={(item) => void viralApi.retryPublishItem(item.id).then(() => { toast.success('已重新发起该平台发布'); setPublishDetailTask(null); return data.loadAll(); }).catch((err) => toast.error(err instanceof Error ? err.message : '重试失败'))}
        onResume={(item) => void viralApi.resumePublishItem(item.id).then(() => { toast.success('已继续发布'); setPublishDetailTask(null); return data.loadAll(); }).catch((err) => toast.error(err instanceof Error ? err.message : '继续发布失败'))}
        onReconcile={(item) => void viralApi.reconcilePublishItem(item.id, { action: 'AUTO_CHECK' }).then(() => { toast.success('已触发发布状态核实'); setPublishDetailTask(null); return data.loadAll(); }).catch((err) => toast.error(err instanceof Error ? err.message : '核实失败'))}
        onCancel={(item) => void viralApi.cancelPublishItem(item.id).then(() => { toast.success('已取消该平台定时排期'); setPublishDetailTask(null); return data.loadAll(); }).catch((err) => toast.error(err instanceof Error ? err.message : '取消排期失败'))}
      />
      <ViralPromoteGeneModal target={promoteTarget} isOwner={isOwner} readOnly={isReadOnly} onOpenChange={(open) => { if (!open) setPromoteTarget(null); }} onPromoted={() => data.loadAll()} />
      <ViralStoryboardModal
        task={data.editorTask} detail={data.editorDetail} initialDraftId={data.editorInitialDraftId}
        loading={data.editorLoading} readOnly={isReadOnly} canPublish={canPublish} storeId={scopedStoreId}
        onClose={() => { data.setEditorTask(null); data.setEditorDetail(null); data.setEditorInitialDraftId(null); }}
        onReload={async () => {
          if (!data.editorTask) return null;
          const next = await viralApi.getTaskDetail(data.editorTask.id);
          data.setEditorDetail(next);
          await data.loadAll();
          return next;
        }}
        onNavigate={(path) => navigate(path)}
      />
    </PageContainer>
  );
}
