import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PLATFORM_LABELS,
  VIRAL_SOURCE_TYPE_LABELS,
  VIRAL_TASK_STATUS_LABELS,
  hasAllPermissions,
  type ViralContentFormat,
  type ViralPlatform,
  type ViralSensitivity,
  type ViralSourceType,
  type ViralTaskStatus,
} from '@lingshu/shared';
import {
  Accordion,
  Button,
  DataTable,
  EmptyState,
  Heading,
  InlineCallout,
  MetricCapsule,
  Modal,
  ModalFormFooter,
  PageContainer,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  UnderlineTabs,
  ViralFeedComposer,
  ViralGeneCard,
  ViralPhoneStage,
  ViralQuotaPill,
  ViralRadarCard,
  ViralStoryboardCard,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import {
  viralApi,
  type ViralGeneView,
  type ViralMonitorsResponse,
  type ViralRadarItemView,
  type ViralRoiOverviewResponse,
  type ViralTaskDetailResponse,
  type ViralTaskSummaryView,
} from '../../api/viral';
import { scrmApi, type ScrmChannelEntryDto } from '../scrm/scrm.api';

type ViralTabKey = 'radar' | 'tasks' | 'genes' | 'roi';

const CNY_FORMATTER = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const PERCENT_FORMATTER = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** P1-1：整数分安全格式化为人民币（避免浮点除法，满足宪章第 8 条与 [B2] 门禁） */
function formatCentsToCny(cents: number): string {
  const safe = Math.trunc(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  return `${sign}${CNY_FORMATTER.format(Number(`${yuan}.${String(fen).padStart(2, '0')}`))}`;
}

function formatDurationSec(durationSec: number): string {
  const safe = Math.max(0, Math.trunc(durationSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 商家端一级页面：追爆中心（/viral）
 * 严格遵循门禁 U4：业务层只写布局类，全部视觉原语来自 @lingshu/ui，零 Drawer、零裸原生表单控件。
 */
export function ViralCenterPage() {
  const { user, tenant, currentStoreId } = useMerchantSession();
  const isReadOnly = useMerchantReadOnly();
  const scopeKey = [tenant?.id, isReadOnly, user?.id, user?.role, currentStoreId].join('/');
  return <ViralCenterWorkspace key={scopeKey} />;
}

function ViralCenterWorkspace() {
  const { user, tenant, currentStoreId } = useMerchantSession();
  const isReadOnly = useMerchantReadOnly();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as ViralTabKey | null) ?? 'radar';
  const [activeTab, setActiveTab] = useState<ViralTabKey>(
    ['radar', 'tasks', 'genes', 'roi'].includes(initialTab) ? initialTab : 'radar',
  );

  const canPublish = Boolean(user && hasAllPermissions(user.role, ['content.publish', 'desktop.operate']));
  const scopedStoreId = currentStoreId ?? undefined;

  const [loading, setLoading] = useState(true);
  const [monitors, setMonitors] = useState<ViralMonitorsResponse | null>(null);
  const [radarItems, setRadarItems] = useState<readonly ViralRadarItemView[]>([]);
  const [tasks, setTasks] = useState<readonly ViralTaskSummaryView[]>([]);
  const [genes, setGenes] = useState<readonly ViralGeneView[]>([]);
  const [roi, setRoi] = useState<ViralRoiOverviewResponse | null>(null);
  const [includeIgnored, setIncludeIgnored] = useState(false);

  const [feedOpen, setFeedOpen] = useState(false);
  const [feedMode, setFeedMode] = useState<'link' | 'text'>('link');
  const [feedLink, setFeedLink] = useState('');
  const [feedText, setFeedText] = useState('');
  const [selectedRadarItemId, setSelectedRadarItemId] = useState<string | undefined>(undefined);
  const [submittingFeed, setSubmittingFeed] = useState(false);

  const [monitorOpen, setMonitorOpen] = useState(false);
  const [sensitivity, setSensitivity] = useState<ViralSensitivity>('STANDARD');
  const [newKeyword, setNewKeyword] = useState('');

  const [editorTask, setEditorTask] = useState<ViralTaskSummaryView | null>(null);
  const [editorDetail, setEditorDetail] = useState<ViralTaskDetailResponse | null>(null);
  const [editorDraftId, setEditorDraftId] = useState<string | null>(null);
  const [editorLoading, setEditorLoading] = useState(false);
  const [savingEditor, setSavingEditor] = useState(false);
  const [publishingEditor, setPublishingEditor] = useState(false);
  const [refreshingRadar, setRefreshingRadar] = useState(false);
  const [assetPickerSegIdx, setAssetPickerSegIdx] = useState<number | null>(null);
  const [candidateAssets, setCandidateAssets] = useState<ReadonlyArray<{ readonly id: string; readonly title: string }>>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [editableSegments, setEditableSegments] = useState<
    Array<{ segmentId: string; timeRangeLabel: string; assetId: string | null; assetName: string; spokenText: string }>
  >([]);
  const [aiHook, setAiHook] = useState(false);
  const [scrmEntries, setScrmEntries] = useState<ScrmChannelEntryDto[]>([]);
  const [selectedScrmEntryId, setSelectedScrmEntryId] = useState<string>('__NONE__');
  const [consumedDeepLinkDraftId, setConsumedDeepLinkDraftId] = useState<string | null>(null);

  useEffect(() => {
    if (!editorTask) return;
    void scrmApi
      .listChannelEntries(scopedStoreId)
      .then((res) => setScrmEntries(res.items.filter((e) => e.isEnabled && Boolean(e.secretCode))))
      .catch(() => undefined);
  }, [editorTask, scopedStoreId]);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [m, r, t, g, ro] = await Promise.all([
          viralApi.getMonitors(scopedStoreId, signal),
          viralApi.listRadar({ storeId: scopedStoreId, includeIgnored }, signal),
          viralApi.listTasks(scopedStoreId, signal),
          viralApi.listGenes(scopedStoreId, signal),
          viralApi.getRoiOverview(scopedStoreId, signal),
        ]);
        if (signal?.aborted) return;
        setMonitors(m);
        setRadarItems(r.items);
        setTasks(t.items);
        setGenes(g.items);
        setRoi(ro);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        toast.error('加载追爆中心数据失败，请稍后重试');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [scopedStoreId, includeIgnored],
  );

  // 切店/撤权时 AbortController 丢弃旧响应（AC-28 / INV-01）
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll, tenant?.id, user?.id, user?.role, currentStoreId]);

  const handleTabChange = (next: string) => {
    const key = next as ViralTabKey;
    setActiveTab(key);
    setSearchParams(key === 'radar' ? {} : { tab: key }, { replace: true });
  };

  const openEditorForTask = useCallback(async (row: ViralTaskSummaryView, targetDraftId?: string) => {
    setEditorTask(row);
    setEditorDetail(null);
    setEditorDraftId(targetDraftId ?? null);
    setAssetPickerSegIdx(null);
    setEditorLoading(true);
    try {
      const detail = await viralApi.getTaskDetail(row.id);
      setEditorDetail(detail);
      const primaryDraft =
        (targetDraftId ? detail.drafts.find((d) => d.id === targetDraftId) : undefined) ?? detail.drafts[0];
      setEditorDraftId(primaryDraft?.id ?? null);
      const segs =
        primaryDraft && primaryDraft.storyboardJson.length > 0
          ? primaryDraft.storyboardJson.map((seg, idx) => ({
              segmentId: seg.segmentId ?? `seg_${idx + 1}`,
              timeRangeLabel: seg.timeRangeLabel ?? `${idx * 10}-${(idx + 1) * 10}s`,
              assetId: seg.assetId ?? null,
              assetName: seg.assetName ?? (seg.assetId ? '已选实拍素材' : '待选门店实拍素材'),
              spokenText: seg.spokenText ?? '',
            }))
          : primaryDraft
            ? [
                {
                  segmentId: 'seg_1',
                  timeRangeLabel: '0-15s',
                  assetId: null,
                  assetName: '待选门店实拍素材',
                  spokenText: primaryDraft.bodyText,
                },
              ]
            : [];
      setEditableSegments(segs);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载任务草稿失败');
    } finally {
      setEditorLoading(false);
    }
  }, []);

  // R2-P1-7：消费 URL draftId 深链，自动切换到任务 Tab 并定位打开对应分镜弹窗
  const deepLinkDraftId = searchParams.get('draftId');
  useEffect(() => {
    if (!deepLinkDraftId || loading || consumedDeepLinkDraftId === deepLinkDraftId || tasks.length === 0) return;
    setConsumedDeepLinkDraftId(deepLinkDraftId);
    setActiveTab('tasks');
    void (async () => {
      for (const t of tasks) {
        try {
          const detail = await viralApi.getTaskDetail(t.id);
          if (detail.drafts.some((d) => d.id === deepLinkDraftId)) {
            await openEditorForTask(t, deepLinkDraftId);
            return;
          }
        } catch {
          // 跳过不可读任务继续匹配
        }
      }
      await openEditorForTask(tasks[0]!, deepLinkDraftId);
    })();
  }, [deepLinkDraftId, loading, consumedDeepLinkDraftId, tasks, openEditorForTask]);

  const activeEditorDraft =
    (editorDraftId ? editorDetail?.drafts.find((d) => d.id === editorDraftId) : undefined) ??
    editorDetail?.drafts[0] ??
    null;

  const handleOpenAssetPicker = async (segIdx: number) => {
    setAssetPickerSegIdx(segIdx);
    if (candidateAssets.length > 0) return;
    setLoadingAssets(true);
    try {
      const res = await viralApi.listCandidateAssets(scopedStoreId);
      setCandidateAssets(res.items ?? []);
    } catch {
      toast.error('加载本店实拍素材失败，请稍后重试');
    } finally {
      setLoadingAssets(false);
    }
  };

  const handlePublishEditorDraft = async () => {
    if (!editorTask || !activeEditorDraft) return;
    setPublishingEditor(true);
    try {
      const slotsRes = await viralApi.listDesktopSlots(activeEditorDraft.platform).catch(() => ({ items: [] }));
      const readySlot =
        slotsRes.items.find((s) => s.platform === activeEditorDraft.platform && s.health === 'READY') ??
        slotsRes.items[0];
      const fallbackSlotId = editorDetail?.publishItems.find((p) => p.platform === activeEditorDraft.platform)?.accountSlotId;
      const accountSlotId = readySlot?.id ?? fallbackSlotId;
      if (!accountSlotId) {
        toast.info('请先在桌面端绑定该平台发布账号槽位后再发起发布');
        return;
      }
      await viralApi.publishTask(editorTask.id, {
        targets: [
          {
            draftId: activeEditorDraft.id as never,
            expectedVersion: activeEditorDraft.version,
            contentSnapshotHash: activeEditorDraft.contentSnapshotHash,
            accountSlotId: accountSlotId as never,
          },
        ],
        idempotencyKey: `ui_pub_${activeEditorDraft.id}_v${activeEditorDraft.version}`,
      });
      toast.success(canPublish ? '已发起矩阵发布任务' : '已提交发布审批，等待老板或店长确认');
      setEditorTask(null);
      setEditorDetail(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起发布或送审失败');
    } finally {
      setPublishingEditor(false);
    }
  };

  const handleSaveEditorDraft = async () => {
    const primaryDraft = activeEditorDraft;
    if (!editorTask || !primaryDraft) {
      toast.info('当前任务暂无可保存草稿，请先生成多平台草稿');
      return;
    }
    setSavingEditor(true);
    try {
      const mergedText = editableSegments.map((s) => s.spokenText).filter(Boolean).join('\n');
      await viralApi.updateDraft(primaryDraft.id, {
        expectedVersion: primaryDraft.version,
        bodyText: mergedText || primaryDraft.bodyText,
        scriptText: mergedText || primaryDraft.bodyText,
        storyboard: editableSegments.map((s, idx) => ({
          segmentId: s.segmentId,
          order: idx + 1,
          timeRangeLabel: s.timeRangeLabel,
          assetId: s.assetId as never,
          spokenText: s.spokenText,
          aiHookEnabled: idx === 0 ? aiHook : false,
        })),
      });
      toast.success('已保存分镜修改并完成 0 积分合规与差异化复检');
      setEditorTask(null);
      setEditorDetail(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存分镜修改失败');
    } finally {
      setSavingEditor(false);
    }
  };

  const handleFeedSubmit = async () => {
    setSubmittingFeed(true);
    try {
      await viralApi.feedTask({
        storeId: scopedStoreId as never,
        radarItemId: selectedRadarItemId as never,
        inputType: feedMode === 'link' ? 'MANUAL_LINK' : 'MANUAL_TEXT',
        referenceLink: feedMode === 'link' ? feedLink.trim() : undefined,
        referenceText: feedMode === 'text' ? feedText.trim() : undefined,
        idempotencyKey: `ui_feed_${Date.now()}`,
      });
      toast.success('已完成爆款拆解并创建追爆任务');
      setFeedOpen(false);
      setFeedLink('');
      setFeedText('');
      setSelectedRadarItemId(undefined);
      handleTabChange('tasks');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起追爆失败');
    } finally {
      setSubmittingFeed(false);
    }
  };

  const handleRefreshRadar = async () => {
    setRefreshingRadar(true);
    try {
      await viralApi.refreshRadar(scopedStoreId);
      toast.success('已触发本轮爆款雷达巡检（发现列表不消耗积分）');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '雷达刷新失败');
    } finally {
      setRefreshingRadar(false);
    }
  };

  const handleSaveMonitorKeyword = async () => {
    if (!newKeyword.trim()) return;
    try {
      await viralApi.saveMonitors({
        storeId: scopedStoreId as never,
        sensitivity,
        keywords: [{ value: newKeyword.trim(), status: 'ACTIVE' }],
        benchmarkAccounts: [],
      });
      toast.success('监控关键词已保存');
      setNewKeyword('');
      setMonitorOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存监控配置失败');
    }
  };

  const taskColumns: readonly DataTableColumn<ViralTaskSummaryView>[] = [
    {
      key: 'title',
      header: '追爆任务',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <Text weight="medium">{row.title}</Text>
          <Text size="label" tone="muted">
            {VIRAL_SOURCE_TYPE_LABELS[row.sourceType as ViralSourceType] ?? '手动发起'}
          </Text>
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <StatusBadge
          tone={
            row.status === 'PUBLISHED'
              ? 'green'
              : row.status === 'NEEDS_RECONCILE' || row.status === 'NEED_HUMAN'
                ? 'orange'
                : row.status === 'FAILED'
                  ? 'red'
                  : 'blue'
          }
        >
          {VIRAL_TASK_STATUS_LABELS[row.status as ViralTaskStatus] ?? '处理中'}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (row) => (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void openEditorForTask(row)}>
            分镜微调
          </Button>
        </div>
      ),
    },
  ];

  type RoiWorkRow = ViralRoiOverviewResponse['works'][number];
  const roiColumns: readonly DataTableColumn<RoiWorkRow>[] = [
    {
      key: 'title',
      header: '已发布作品',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <Text weight="medium">{row.title}</Text>
          <Text size="label" tone="muted">
            {VIRAL_PLATFORM_LABELS[row.platform as ViralPlatform] ?? row.platform} · {row.accountDisplayName}
          </Text>
        </div>
      ),
    },
    {
      key: 'exposure',
      header: '曝光 / 播放',
      numeric: true,
      cell: (row) => <Text mono>{row.exposure.toLocaleString('zh-CN')}</Text>,
    },
    ...(roi?.canViewLeads
      ? [
          {
            key: 'leadCount',
            header: '归因线索 / A 级',
            numeric: true,
            cell: (row: RoiWorkRow) => (
              <Text mono>
                {row.leadCount ?? 0} / {row.intentACount ?? 0}
              </Text>
            ),
          },
          {
            key: 'wonAmountCents',
            header: '成交单数 / 金额',
            numeric: true,
            cell: (row: RoiWorkRow) => (
              <Text mono>
                {row.wonDealCount ?? 0} 单 ·{' '}
                {row.wonAmountCents != null ? formatCentsToCny(row.wonAmountCents) : '—'}
              </Text>
            ),
          },
        ]
      : []),
    {
      key: 'refresh',
      header: '操作',
      sticky: 'right',
      cell: (row) =>
        canPublish ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void viralApi
                .refreshWorkMetrics(row.publishItemId)
                .then(() => toast.success('已发起互动数据刷新'))
                .catch((err) => toast.error(err instanceof Error ? err.message : '刷新冷却中'))
            }
          >
            刷新数据
          </Button>
        ) : (
          <Text size="label" tone="muted">
            仅查看
          </Text>
        ),
    },
  ];

  return (
    <PageContainer>
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <Heading>追爆中心</Heading>
            <Text size="label" tone="muted">
              探爆款 · 拆基因 · 融实拍 · 过合规 · 安全矩阵发布与线索 ROI 闭环
            </Text>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {monitors ? (
              <ViralQuotaPill
                usedKeywords={monitors.quota.usedKeywords}
                maxKeywords={monitors.quota.maxKeywords}
                usedAccounts={monitors.quota.usedBenchmarkAccounts}
                maxAccounts={monitors.quota.maxBenchmarkAccounts}
              />
            ) : null}
            {canPublish ? (
              <Button variant="secondary" disabled={isReadOnly} onClick={() => setMonitorOpen(true)}>
                监控配置
              </Button>
            ) : null}
            <Button
              variant="primary"
              disabled={isReadOnly}
              onClick={() => {
                setSelectedRadarItemId(undefined);
                setFeedOpen(true);
              }}
            >
              发起追爆
            </Button>
          </div>
        </div>

        {isReadOnly ? (
          <InlineCallout tone="warn">
            当前企业处于只读保护状态，仅允许浏览历史爆款基因与效果复盘，无法发起新拆解、成片或外发操作。
          </InlineCallout>
        ) : !canPublish ? (
          <InlineCallout tone="info">
            当前为运营专员视图：您可发起爆款拆解、微调分镜并提交审批；最终矩阵发布由店长或老板审批确认后执行。
          </InlineCallout>
        ) : null}

        <UnderlineTabs
          ariaLabel="追爆中心功能分区"
          value={activeTab}
          onChange={handleTabChange}
          items={[
            { value: 'radar', label: `爆款雷达 (${radarItems.length})` },
            { value: 'tasks', label: `追爆任务 (${tasks.length})` },
            { value: 'genes', label: `爆款基因库 (${genes.length})` },
            { value: 'roi', label: `效果与 ROI (${roi?.works.length ?? 0})` },
          ]}
        />

        {loading ? (
          <div className="py-12 text-center" role="status" aria-live="polite">
            <Text tone="muted">正在加载追爆中心数据…</Text>
          </div>
        ) : null}

        {!loading && activeTab === 'radar' ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusBadge tone="green">定时巡检中</StatusBadge>
                <Text size="label" tone="muted">
                  发现推荐列表不消耗积分
                </Text>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => setIncludeIgnored((v) => !v)}>
                  {includeIgnored ? '隐藏已忽略' : '查看已忽略'}
                </Button>
                {canPublish ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={refreshingRadar}
                    disabled={isReadOnly}
                    onClick={() => void handleRefreshRadar()}
                  >
                    刷新雷达
                  </Button>
                ) : null}
              </div>
            </div>

            {radarItems.length === 0 ? (
              <EmptyState
                title="暂无爆款雷达推荐"
                description="可直接粘贴爆款链接、截图或口播文发起追爆，或配置行业词与对标账号开启免费定时巡检。"
                action={
                  <Button variant="primary" disabled={isReadOnly} onClick={() => setFeedOpen(true)}>
                    发起追爆
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {radarItems.map((item) => (
                  <ViralRadarCard
                    key={item.id}
                    platformLabel={VIRAL_PLATFORM_LABELS[item.platform as ViralPlatform] ?? item.platform}
                    mediaBadge={
                      item.durationSec != null ? formatDurationSec(item.durationSec) : `${item.imageCount ?? 3} 张`
                    }
                    evidenceText={item.highPotentialReason ?? '高潜爆款'}
                    metricText={item.authorName ?? '行业热榜'}
                    title={item.title}
                    sourceMeta={VIRAL_SOURCE_TYPE_LABELS[item.sourceType as ViralSourceType] ?? '爆款雷达'}
                    insightText="点击拆解可查看开场钩子、转化路径与适配门店的差异化改编建议"
                    formatLabel={VIRAL_CONTENT_FORMAT_LABELS[item.recommendedFormat as ViralContentFormat] ?? '轻量短视频'}
                    isHighPotential={item.isHighPotential}
                    chaseDisabled={isReadOnly}
                    onInspect={() => {
                      setSelectedRadarItemId(item.id);
                      setFeedMode('text');
                      setFeedText(item.title);
                      setFeedOpen(true);
                    }}
                    onIgnore={() => void viralApi.ignoreRadar(item.id).then(() => loadAll())}
                    onStartChase={() => {
                      setSelectedRadarItemId(item.id);
                      setFeedMode('text');
                      setFeedText(item.title);
                      setFeedOpen(true);
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        ) : null}

        {!loading && activeTab === 'tasks' ? (
          tasks.length === 0 ? (
            <EmptyState
              title="还没有追爆任务"
              description="投喂一条同城爆款链接或口播文，系统将自动拆解结构并融合门店实拍素材生成多平台差异化草稿。"
              action={
                <Button variant="primary" disabled={isReadOnly} onClick={() => setFeedOpen(true)}>
                  立即发起追爆
                </Button>
              }
            />
          ) : (
            <DataTable label="追爆任务列表" columns={taskColumns} rows={tasks} getRowKey={(r) => r.id} />
          )
        ) : null}

        {!loading && activeTab === 'genes' ? (
          genes.length === 0 ? (
            <EmptyState
              title="爆款基因库暂为空"
              description="完成追爆并拿到线索成交的高表现作品，可一键沉淀为可复用的品牌或门店爆款基因。"
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {genes.map((g) => (
                <ViralGeneCard
                  key={g.id}
                  name={g.name}
                  scopeLabel={g.scope === 'BRAND_SHARED' ? '品牌共享' : '本店专属'}
                  hookType={g.hookType}
                  formatLabel={VIRAL_CONTENT_FORMAT_LABELS[g.recommendedFormat]}
                  steps={['3 秒痛点钩子', '门店实拍证明', '暗号到店引导']}
                  reuseCount={g.reuseCount}
                  leadsCount={g.totalLeadsAttributed}
                  dealsCount={g.totalDealsWon}
                  onReuse={() => {
                    setSelectedRadarItemId(undefined);
                    setFeedMode('text');
                    setFeedText(`复用基因：${g.name}`);
                    setFeedOpen(true);
                  }}
                />
              ))}
            </div>
          )
        ) : null}

        {!loading && activeTab === 'roi' ? (
          <div className="flex flex-col gap-4">
            <Accordion
              items={[
                {
                  value: 'caliber',
                  title: '统计口径说明',
                  content:
                    '互动率分母按视频播放量、图文曝光量汇总，自动排除零曝光样本；线索与成交按 30 天左闭右开、成交前末次有效触达独占归因口径统计。',
                },
              ]}
            />
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCapsule label="已发布作品" value={String(roi?.summary.publishedCount ?? 0)} />
              <MetricCapsule
                label="累计曝光 / 播放"
                value={(roi?.summary.totalExposure ?? 0).toLocaleString('zh-CN')}
              />
              <MetricCapsule
                label="综合互动率"
                value={
                  roi?.summary.aggregateEngagementRate != null
                    ? PERCENT_FORMATTER.format(roi.summary.aggregateEngagementRate)
                    : '—'
                }
              />
              {roi?.canViewLeads ? (
                <MetricCapsule
                  label="归因线索 / 成交"
                  value={`${roi.summary.totalLeads ?? 0} / ${roi.summary.totalWonDeals ?? 0}`}
                />
              ) : null}
            </div>
            {roi && roi.works.length > 0 ? (
              <DataTable
                label="追爆已发作品效果表"
                columns={roiColumns}
                rows={roi.works}
                getRowKey={(r) => r.publishItemId}
              />
            ) : (
              <EmptyState
                title="暂无已发布作品效果数据"
                description="作品经桌面端发布后将在 24h / 72h / 7d 自动回采互动并关联线索转化。"
              />
            )}
          </div>
        ) : null}
      </div>

      {/* 居中弹窗 1：发起追爆 */}
      <Modal
        open={feedOpen}
        onOpenChange={setFeedOpen}
        title="发起一键追爆"
        size="lg"
        footer={
          <ModalFormFooter
            onCancel={() => setFeedOpen(false)}
            onSubmit={() => void handleFeedSubmit()}
            submitLabel="开始拆解爆款"
            loading={submittingFeed}
            submitDisabled={isReadOnly}
          />
        }
      >
        <ViralFeedComposer
          mode={feedMode}
          onModeChange={setFeedMode}
          linkValue={feedLink}
          onLinkChange={setFeedLink}
          textValue={feedText}
          onTextChange={setFeedText}
          estimatedPointsText="自动核验可用积分 · 拆解预估 10 积分"
        />
      </Modal>

      {/* 居中弹窗 2：监控配置（展示已有监控列表 + 新增关键词） */}
      <Modal
        open={monitorOpen}
        onOpenChange={setMonitorOpen}
        title="爆款雷达监控配置"
        size="md"
        footer={
          <ModalFormFooter
            onCancel={() => setMonitorOpen(false)}
            onSubmit={() => void handleSaveMonitorKeyword()}
            submitLabel="保存配置"
            submitDisabled={isReadOnly}
          />
        }
      >
        <div className="flex flex-col gap-4">
          {monitors && monitors.items.length > 0 ? (
            <div className="flex flex-col gap-2">
              <Text size="label" weight="medium">
                已配置监控项（{monitors.items.length}）
              </Text>
              <div className="flex flex-col gap-1.5">
                {monitors.items.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 py-1">
                    <Text size="label">{m.displayName}</Text>
                    <StatusBadge tone={m.status === 'ACTIVE' ? 'green' : 'gray'}>
                      {m.status === 'ACTIVE' ? '巡检中' : '已暂停'}
                    </StatusBadge>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Text size="label" weight="medium">
              高潜爆款灵敏度
            </Text>
            <SelectInput
              aria-label="高潜爆款灵敏度"
              value={sensitivity}
              onValueChange={(v) => setSensitivity(v as ViralSensitivity)}
              options={[
                { label: '宽松（互动 ≥ 1.5 倍）', value: 'LOOSE' },
                { label: '标准（互动 ≥ 2 倍）', value: 'STANDARD' },
                { label: '严格（互动 ≥ 3 倍）', value: 'STRICT' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="viral-monitor-keyword">
              <Text size="label" weight="medium">
                新增行业关键词
              </Text>
            </label>
            <TextInput
              id="viral-monitor-keyword"
              aria-label="新增行业关键词"
              name="viralMonitorKeyword"
              autoComplete="off"
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              placeholder="输入新增行业关键词（如：静安种植牙、同城轻医美）…"
            />
          </div>
        </div>
      </Modal>

      {/* 居中大弹窗 3：分镜微调与保存（加载真实草稿数据并持久化至后端） */}
      <Modal
        open={Boolean(editorTask)}
        onOpenChange={(o) => {
          if (!o) {
            setEditorTask(null);
            setEditorDetail(null);
          }
        }}
        title={editorTask ? `分镜微调 · ${editorTask.title}` : '分镜微调'}
        size="xl"
        viewport="stable"
        scroll="pane"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="secondary"
              loading={publishingEditor}
              disabled={isReadOnly || editorLoading || !activeEditorDraft}
              onClick={() => void handlePublishEditorDraft()}
            >
              {canPublish ? '确认发布' : '提交审批'}
            </Button>
            <ModalFormFooter
              onCancel={() => {
                setEditorTask(null);
                setEditorDetail(null);
                setAssetPickerSegIdx(null);
              }}
              onSubmit={() => void handleSaveEditorDraft()}
              submitLabel="保存分镜修改"
              loading={savingEditor}
              submitDisabled={isReadOnly || editorLoading || !activeEditorDraft}
            />
          </div>
        }
      >
        {editorLoading ? (
          <div className="py-12 text-center" role="status" aria-live="polite">
            <Text tone="muted">正在加载分镜草稿…</Text>
          </div>
        ) : editableSegments.length === 0 ? (
          <EmptyState
            title="当前任务尚未生成草稿"
            description="请先为该任务生成多平台差异化草稿后再进行分镜微调。"
          />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <ViralPhoneStage
                formatLabel={`${VIRAL_CONTENT_FORMAT_LABELS[(activeEditorDraft?.contentFormat ?? 'LIGHT_VIDEO') as ViralContentFormat]} · 9:16`}
                durationText={formatDurationSec(editableSegments.length * 10)}
                subtitleText={editableSegments[0]?.spokenText ?? ''}
                bgmLabel="轻快节奏（探店/种草）"
                hasAttributionHook
              />
            </div>
            <div className="flex flex-col gap-3 lg:col-span-8">
              <InlineCallout tone="info">
                仅换素材、字幕或背景音乐免重跑配音（0 积分）；修改口播词将即时触发 0 积分合规复检，并自动作废旧版本审批单防止旧稿误发。
              </InlineCallout>
              {scrmEntries.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Text size="label" tone="muted">挂载私域暗号钩子：</Text>
                  <SelectInput
                    aria-label="挂载私域暗号钩子"
                    value={selectedScrmEntryId}
                    onValueChange={(val) => {
                      setSelectedScrmEntryId(val);
                      const found = scrmEntries.find((e) => e.id === val);
                      if (found?.secretCode && editableSegments.length > 0) {
                        setEditableSegments((prev) => {
                          const lastIdx = prev.length - 1;
                          return prev.map((s, i) =>
                            i === lastIdx && !s.spokenText.includes(found.secretCode!)
                              ? { ...s, spokenText: `${s.spokenText}\n私信回复「${found.secretCode}」领取门店专属福利` }
                              : s,
                          );
                        });
                        toast.success(`已插入私域暗号「${found.secretCode}」`);
                      }
                    }}
                    options={[
                      { value: '__NONE__', label: '选择已启用的私域活码暗号…' },
                      ...scrmEntries.map((e) => ({
                        value: e.id,
                        label: `${e.name}（暗号：${e.secretCode}）`,
                      })),
                    ]}
                  />
                </div>
              )}
              {editableSegments.map((seg, idx) => (
                <div key={seg.segmentId} className="flex flex-col gap-2">
                  <ViralStoryboardCard
                    index={idx + 1}
                    timeRangeLabel={seg.timeRangeLabel}
                    assetName={seg.assetName}
                    spokenText={seg.spokenText}
                    showAiHookToggle={idx === 0}
                    aiHookEnabled={idx === 0 ? aiHook : false}
                    onChangeAsset={() => void handleOpenAssetPicker(idx)}
                    onChangeSpokenText={(next) =>
                      setEditableSegments((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, spokenText: next } : item)),
                      )
                    }
                    onToggleAiHook={idx === 0 ? setAiHook : undefined}
                  />
                  {assetPickerSegIdx === idx ? (
                    <div className="flex flex-col gap-2 px-2 py-2">
                      <Text size="label" weight="medium">
                        选择本店 932 实拍素材（选中后点击保存即落盘）
                      </Text>
                      {loadingAssets ? (
                        <Text size="label" tone="muted">
                          正在加载素材库…
                        </Text>
                      ) : candidateAssets.length === 0 ? (
                        <Text size="label" tone="muted">
                          当前门店暂无可用实拍素材，请先前往素材库上传
                        </Text>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {candidateAssets.map((asset) => (
                            <Button
                              key={asset.id}
                              size="sm"
                              variant={seg.assetId === asset.id ? 'primary' : 'secondary'}
                              onClick={() => {
                                setEditableSegments((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, assetId: asset.id, assetName: asset.title } : item,
                                  ),
                                );
                                setAssetPickerSegIdx(null);
                              }}
                            >
                              {asset.title}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </PageContainer>
  );
}
