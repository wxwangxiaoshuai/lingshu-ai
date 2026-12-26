import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { hasAllPermissions, hasPermission } from '@lingshu/shared';
import { Compass, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Heading, InlineCallout, PageContainer, Text, ViralButton, ViralQuotaPill, ViralSelect, ViralTabs, toast } from '@lingshu/ui';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import { viralApi, type ViralRadarItemView, type ViralTaskSummaryView } from '../../api/viral';
import { ViralFeedModal } from './ViralFeedModal';
import { ViralGenesPanel } from './ViralGenesPanel';
import { ViralInspectModal } from './ViralInspectModal';
import { ViralMonitorModal } from './ViralMonitorModal';
import { ViralRadarPanel } from './ViralRadarPanel';
import { ViralRoiPanel } from './ViralRoiPanel';
import { ViralStoryboardModal } from './ViralStoryboardModal';
import { ViralTasksPanel } from './ViralTasksPanel';
import { DEFAULT_GENERATE, useViralCenterData } from './useViralCenterData';
import type { ViralTabKey } from './viral-page-helpers';

/** 商家端一级页面：追爆中心（/viral），布局对齐 931 原型四 Tab 工作台 */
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
  const multiStore = stores.length > 1 && user?.role === 'tenant_owner';
  const [scopeStoreId, setScopeStoreId] = useState<string>(multiStore ? '' : (currentStoreId ?? ''));
  const scopedStoreId = scopeStoreId || undefined;
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const data = useViralCenterData(scopedStoreId, includeIgnored);
  const [sourceFilter, setSourceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [feedOpen, setFeedOpen] = useState(false);
  const [feedGeneId, setFeedGeneId] = useState<string | undefined>();
  const [feedSeed, setFeedSeed] = useState<string | undefined>();
  const [inspectItem, setInspectItem] = useState<ViralRadarItemView | null>(null);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [refreshingRadar, setRefreshingRadar] = useState(false);
  const [consumedDeepLinkDraftId, setConsumedDeepLinkDraftId] = useState<string | null>(null);
  const storeNames = useMemo(() => Object.fromEntries(stores.map((s) => [s.id, s.name])), [stores]);

  useEffect(() => {
    const controller = new AbortController();
    data.setLoading(true);
    void data.loadAll(controller.signal);
    return () => controller.abort();
  }, [data.loadAll, tenant?.id, user?.id, user?.role, currentStoreId]);

  const handleTabChange = (next: string) => {
    const key = next as ViralTabKey;
    setActiveTab(key);
    setSearchParams(key === 'radar' ? {} : { tab: key }, { replace: true });
  };

  const deepLinkDraftId = searchParams.get('draftId');
  useEffect(() => {
    if (!deepLinkDraftId || data.loading || consumedDeepLinkDraftId === deepLinkDraftId || data.tasks.length === 0) return;
    setConsumedDeepLinkDraftId(deepLinkDraftId);
    setActiveTab('tasks');
    void (async () => {
      for (const t of data.tasks) {
        try {
          const detail = await viralApi.getTaskDetail(t.id);
          if (detail.drafts.some((d) => d.id === deepLinkDraftId)) {
            await data.openEditorForTask(t);
            return;
          }
        } catch {
          // 跳过不可读任务继续匹配
        }
      }
      await data.openEditorForTask(data.tasks[0]!);
    })();
  }, [deepLinkDraftId, data.loading, consumedDeepLinkDraftId, data.tasks, data.openEditorForTask]);

  const startChaseFromRadar = async (item: ViralRadarItemView) => {
    setInspectItem(null);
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
      toast.success('已按该爆款创建追爆任务');
      handleTabChange('tasks');
      await data.loadAll();
      await data.openEditorForTask({
        id: task.id, title: task.title, storeId: item.storeId, sourceType: item.sourceType, status: 'DRAFTING', updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '一键追爆失败');
    }
  };

  return (
    <PageContainer>
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading size="metric">追爆中心</Heading>
          <div className="flex flex-wrap items-center gap-2.5">
            {multiStore ? (
              <ViralSelect aria-label="选择门店" value={scopeStoreId} onValueChange={setScopeStoreId} options={[{ value: '', label: '全部门店（连锁总览）' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]} />
            ) : null}
            {data.monitors ? (
              <ViralQuotaPill usedKeywords={data.monitors.quota.usedKeywords} maxKeywords={data.monitors.quota.maxKeywords} usedAccounts={data.monitors.quota.usedBenchmarkAccounts} maxAccounts={data.monitors.quota.maxBenchmarkAccounts} />
            ) : null}
            {canPublish ? (
              <ViralButton variant="secondary" disabled={isReadOnly} onClick={() => setMonitorOpen(true)}>
                <SlidersHorizontal aria-hidden="true" />
                监控配置
              </ViralButton>
            ) : null}
            {canChat ? (
              <ViralButton
                variant="secondary"
                disabled={isReadOnly}
                onClick={() =>
                  navigate('/workbench', {
                    state: {
                      prefillPrompt: '帮我搜一下近期抖音/小红书上我们行业的高赞爆款，看看哪些值得追爆',
                    },
                  })
                }
              >
                <Compass aria-hidden="true" />
                让总管家搜全网爆款
              </ViralButton>
            ) : null}
            <ViralButton size="cta" variant="primary" disabled={isReadOnly} onClick={() => { setFeedGeneId(undefined); setFeedSeed(undefined); setFeedOpen(true); }}>
              <Sparkles aria-hidden="true" />
              发起追爆
            </ViralButton>
          </div>
        </div>
        {isReadOnly ? (
          <InlineCallout tone="warn">当前企业处于只读保护状态，仅允许浏览历史爆款基因与效果复盘，无法发起新拆解、成片或外发操作。</InlineCallout>
        ) : !canPublish ? (
          <InlineCallout tone="info">当前角色为门店执行专员：可投喂拆解与微调分镜，外发将自动提交老板/店长审批。</InlineCallout>
        ) : null}
        <ViralTabs ariaLabel="追爆模块切换" value={activeTab} onChange={handleTabChange} items={[
          { value: 'radar', label: '爆款雷达' }, { value: 'tasks', label: '追爆任务' }, { value: 'genes', label: '爆款基因库' }, { value: 'roi', label: '效果与 ROI' },
        ]} />
        {data.loading ? <div className="py-12 text-center" role="status" aria-live="polite"><Text tone="muted">正在加载追爆中心数据…</Text></div> : null}
        {!data.loading && activeTab === 'radar' ? (
          <ViralRadarPanel
            items={data.radarItems} sourceFilter={sourceFilter} includeIgnored={includeIgnored} canRefresh={canPublish} refreshing={refreshingRadar}
            readOnly={isReadOnly} hasMonitors={(data.monitors?.items.length ?? 0) > 0} coverUrls={data.coverUrls}
            onSourceFilter={setSourceFilter}
            onToggleIgnored={() => {
              const ignored = data.radarItems.filter((item) => item.status === 'IGNORED');
              void Promise.all(ignored.map((item) => viralApi.restoreRadar(item.id)))
                .then(() => {
                  setIncludeIgnored(false);
                  return data.loadAll();
                })
                .catch((err) => toast.error(err instanceof Error ? err.message : '恢复忽略失败'));
            }}
            onRefresh={() => {
              setRefreshingRadar(true);
              void viralApi.refreshRadar(scopedStoreId).then(() => toast.success('已触发雷达刷新，下次手动刷新冷却 30 分钟')).catch((err) => toast.error(err instanceof Error ? err.message : '雷达刷新失败')).finally(() => setRefreshingRadar(false));
            }}
            onConfigure={() => setMonitorOpen(true)} onInspect={setInspectItem}
            onIgnore={(item) => void viralApi.ignoreRadar(item.id).then(() => data.loadAll())}
            onRestore={(item) => void viralApi.restoreRadar(item.id).then(() => data.loadAll())}
            onChase={(item) => void startChaseFromRadar(item)}
          />
        ) : null}
        {!data.loading && activeTab === 'tasks' ? (
          <ViralTasksPanel
            tasks={data.tasks} storeNames={storeNames} showStore={multiStore && !scopeStoreId} statusFilter={statusFilter}
            readOnly={isReadOnly} canPublish={canPublish} onStatusFilter={setStatusFilter} onOpen={(row) => void data.openEditorForTask(row)}
            onResume={(row) => {
              if (!row.needHumanItemId) return toast.info('请在桌面端完成验证后继续发布');
              void viralApi.resumePublishItem(row.needHumanItemId).then(() => data.loadAll()).catch((err) => toast.error(err instanceof Error ? err.message : '继续发布失败'));
            }}
            onReconcile={(row) => {
              if (!row.reconcileItemId) return toast.info('正在查询作品列表核实，未确认前请勿重发');
              void viralApi.reconcilePublishItem(row.reconcileItemId, { action: 'AUTO_CHECK' }).then(() => data.loadAll()).catch((err) => toast.error(err instanceof Error ? err.message : '核实失败'));
            }}
            onFeed={() => setFeedOpen(true)}
          />
        ) : null}
        {!data.loading && activeTab === 'genes' ? (
          <ViralGenesPanel genes={data.genes} storeNames={storeNames} onReuse={(gene) => { setFeedGeneId(gene.id); setFeedSeed(`复用基因：${gene.name}`); setFeedOpen(true); }} />
        ) : null}
        {!data.loading && activeTab === 'roi' ? (
          <ViralRoiPanel
            roi={data.roi}
            canPublish={canPublish}
            onRefresh={(id) => void viralApi.refreshWorkMetrics(id).then(() => toast.success('已发起互动数据刷新')).catch((err) => toast.error(err instanceof Error ? err.message : '刷新冷却中'))}
            onScanComments={
              canChat && !isReadOnly
                ? (row) =>
                    navigate('/workbench', {
                      state: {
                        prefillPrompt: `帮我只读巡检已发布作品《${row.title}》的评论区，找出问价/问地址/想预约的高意向客户并生成防吞评回复话术`,
                      },
                    })
                : undefined
            }
          />
        ) : null}
      </div>
      <ViralFeedModal
        key={`${feedOpen}-${feedGeneId ?? ''}`} open={feedOpen} readOnly={isReadOnly} storeId={scopedStoreId} geneId={feedGeneId} seedText={feedSeed}
        onOpenChange={setFeedOpen}
        onCreated={async (task) => {
          handleTabChange('tasks');
          await data.loadAll();
          await data.openEditorForTask({ id: task.id, title: task.title, storeId: scopedStoreId ?? currentStoreId ?? '', sourceType: 'MANUAL_LINK', status: 'DRAFTING', updatedAt: new Date().toISOString() });
        }}
      />
      <ViralInspectModal
        item={inspectItem}
        coverUrl={inspectItem?.coverFileId ? data.coverUrls[inspectItem.coverFileId] : null}
        chaseDisabled={isReadOnly}
        onOpenChange={(open) => { if (!open) setInspectItem(null); }}
        onStartChase={(item) => void startChaseFromRadar(item)}
      />
      <ViralMonitorModal open={monitorOpen} readOnly={isReadOnly} storeId={scopedStoreId ?? currentStoreId ?? undefined} monitors={data.monitors} onOpenChange={setMonitorOpen} onSaved={() => data.loadAll()} />
      <ViralStoryboardModal
        task={data.editorTask} detail={data.editorDetail} loading={data.editorLoading} readOnly={isReadOnly} canPublish={canPublish} storeId={scopedStoreId}
        onClose={() => { data.setEditorTask(null); data.setEditorDetail(null); }}
        onReload={async () => {
          if (!data.editorTask) return;
          data.setEditorDetail(await viralApi.getTaskDetail(data.editorTask.id));
          await data.loadAll();
        }}
      />
    </PageContainer>
  );
}
