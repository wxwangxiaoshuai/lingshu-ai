import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  hasPermission,
  LEAD_HANDOFF_STATE_LABELS,
  LEAD_HANDOFF_STATES,
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_INTENT_LEVELS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type LeadAttributionSummaryDto,
  type LeadHandoffState,
  type LeadId,
  type LeadIntentLevel,
  type LeadListItemDto,
  type LeadStatus,
  type StoreId,
  type UserId,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  MetricCapsule,
  PageContainer,
  PageSkeleton,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
  type TagTone,
} from '@lingshu/ui';
import { BarChart3, Plus, RotateCcw, Settings2 } from 'lucide-react';
import { merchantTeamApi } from '../../api-client';
import { useMerchantSession } from '../../session/merchant-session';
import { LeadAttributionReviewModal } from './LeadAttributionReviewModal';
import { LeadCreateImportModal } from './LeadCreateImportModal';
import { LeadDetailModal } from './LeadDetailModal';
import { LeadSettingsModal } from './LeadSettingsModal';
import { merchantLeadApi, type LeadListResponseDto } from './lead-api';

const STATUS_TONE: Readonly<Record<LeadStatus, TagTone>> = {
  NEW: 'blue',
  CONTACTING: 'blue',
  QUALIFIED: 'green',
  WON: 'green',
  LOST: 'gray',
  INVALID: 'gray',
};

const HANDOFF_TONE: Readonly<Record<LeadHandoffState, TagTone>> = {
  NONE: 'gray',
  DISPATCHED: 'blue',
  ACCEPTED: 'blue',
  COMPLETED: 'green',
  DEGRADED: 'orange',
};

function formatFollowUpLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function LeadCenterPage() {
  const { user, stores } = useMerchantSession();
  const [searchParams, setSearchParams] = useSearchParams();

  const role = user?.role ?? 'store_operator';
  const canFollow = hasPermission(role, 'lead.follow');
  const canHandoff = hasPermission(role, 'lead.handoff');

  const [range, setRange] = useState<'7d' | '30d' | 'all'>('30d');
  const [viewFilter, setViewFilter] = useState<'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT'>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [intentFilter, setIntentFilter] = useState<string>('ALL');
  const [channelFilter, setChannelFilter] = useState<string>('ALL');
  const [handoffFilter, setHandoffFilter] = useState<string>('ALL');
  const [storeFilter, setStoreFilter] = useState<string>('ALL');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('ALL');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [memberOptions, setMemberOptions] = useState<ReadonlyArray<{ readonly value: string; readonly label: string }>>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [listData, setListData] = useState<LeadListResponseDto | null>(null);
  const [summary, setSummary] = useState<LeadAttributionSummaryDto | null>(null);

  const [detailLeadId, setDetailLeadId] = useState<LeadId | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // 支持 URL 深链 ?leadId=ld_xxx 自动打开对应详情 Modal
  useEffect(() => {
    const paramLeadId = searchParams.get('leadId');
    if (paramLeadId && paramLeadId.startsWith('ld_')) {
      setDetailLeadId(paramLeadId as LeadId);
    }
    const paramStatus = searchParams.get('status');
    if (paramStatus && LEAD_STATUSES.includes(paramStatus as LeadStatus)) {
      setStatusFilter(paramStatus);
    }
    const paramView = searchParams.get('viewFilter');
    if (paramView === 'ALL' || paramView === 'WITH_CONTACT' || paramView === 'SOCIAL_COMMENT' || paramView === 'MAP_PROSPECT') {
      setViewFilter(paramView);
    }
  }, [searchParams]);

  // 关键词搜索 300ms 防抖，避免每次按键触发列表 + 汇总双请求
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(keyword.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  // 静默拉取团队在职成员用于跟进人筛选（无团队权限时静默降级不报错）
  useEffect(() => {
    let active = true;
    merchantTeamApi
      .listMembers({ status: 'ACTIVE' })
      .then((res) => {
        if (!active) return;
        setMemberOptions(
          res.items.map((m) => ({
            value: m.id,
            label: m.displayName || m.mobile || '团队成员',
          })),
        );
      })
      .catch(() => {
        // 无 team.manage 权限时静默忽略，列表加载后自动从当前页提取已有跟进人
      });
    return () => {
      active = false;
    };
  }, []);

  const scopedStoreId = storeFilter !== 'ALL' ? (storeFilter as StoreId) : undefined;
  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [listRes, summaryRes] = await Promise.all([
        merchantLeadApi.listLeads({
          status: statusFilter !== 'ALL' ? (statusFilter as LeadStatus) : undefined,
          intentLevel: intentFilter !== 'ALL' ? (intentFilter as LeadIntentLevel) : undefined,
          sourceChannel: channelFilter !== 'ALL' ? channelFilter : undefined,
          viewFilter: viewFilter !== 'ALL' ? viewFilter : undefined,
          handoffState: handoffFilter !== 'ALL' ? (handoffFilter as LeadHandoffState) : undefined,
          storeId: scopedStoreId,
          assigneeUserId: assigneeFilter !== 'ALL' ? (assigneeFilter as UserId) : undefined,
          keyword: debouncedKeyword || undefined,
          page,
          pageSize,
        }),
        merchantLeadApi.getSummary({
          storeId: scopedStoreId,
          range,
          attributionModel: 'FIRST_TOUCH',
          groupBy: 'sourceChannel',
        }),
      ]);
      setListData(listRes);
      setSummary(summaryRes);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载线索数据失败');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, intentFilter, channelFilter, viewFilter, handoffFilter, scopedStoreId, assigneeFilter, debouncedKeyword, page, range]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function handleResetFilters() {
    setViewFilter('ALL');
    setStatusFilter('ALL');
    setIntentFilter('ALL');
    setChannelFilter('ALL');
    setHandoffFilter('ALL');
    setStoreFilter('ALL');
    setAssigneeFilter('ALL');
    setKeyword('');
    setDebouncedKeyword('');
    setPage(1);
  }

  function handleCloseDetail() {
    setDetailLeadId(null);
    if (searchParams.has('leadId')) {
      const next = new URLSearchParams(searchParams);
      next.delete('leadId');
      setSearchParams(next, { replace: true });
    }
  }

  async function handleQuickRetryHandoff(lead: LeadListItemDto) {
    try {
      const res = await merchantLeadApi.dispatchHandoff(lead.id, {});
      if (res.handoffState === 'DEGRADED') {
        toast.warning(res.degradedReasonZh ?? '重派未成功，请核查积分或数字员工状态');
      } else {
        toast.success(`已重新派发给「${res.toAgentName ?? res.toAgentCode}」`);
      }
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重试交接失败');
    }
  }

  const showStore = (listData?.storeCount ?? stores.length) > 1;
  const fallbackAssignees = Array.from(
    new Map(
      (listData?.items ?? [])
        .filter((r) => r.assigneeUserId && r.assigneeName)
        .map((r) => [r.assigneeUserId!, { value: r.assigneeUserId!, label: r.assigneeName! }]),
    ).values(),
  );
  const assigneeSelectOptions = memberOptions.length > 0 ? memberOptions : fallbackAssignees;
  const hasActiveFilter =
    viewFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    intentFilter !== 'ALL' ||
    channelFilter !== 'ALL' ||
    handoffFilter !== 'ALL' ||
    storeFilter !== 'ALL' ||
    assigneeFilter !== 'ALL' ||
    keyword.trim().length > 0;

  const columns: DataTableColumn<LeadListItemDto>[] = [
    {
      key: 'customer',
      header: '客户',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body" weight="medium" as="div">{r.customerName}</Text>
          <Text size="label" tone="muted" mono as="div">
            {r.phoneMasked ?? r.contactNote ?? '无联系方式'}
          </Text>
        </div>
      ),
    },
    {
      key: 'source',
      header: '来源与意图',
      cell: (r) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone="gray">{r.firstTouchChannelLabel}</StatusBadge>
            {r.touchpointCount > 1 ? (
              <StatusBadge tone="blue">{r.touchpointCount} 次触达</StatusBadge>
            ) : null}
          </div>
          {r.lastTouchIntentTag || r.firstTouchIntentTag ? (
            <Text size="label" tone="muted" as="div">
              {r.lastTouchIntentTag ?? r.firstTouchIntentTag}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'intentLevel',
      header: '意向',
      cell: (r) => (
        <StatusBadge tone={r.intentLevel === 'A' ? 'orange' : 'gray'}>
          {r.intentLevelLabel}
        </StatusBadge>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => <StatusBadge tone={STATUS_TONE[r.status]}>{r.statusLabel}</StatusBadge>,
    },
    {
      key: 'handoff',
      header: '跨 Agent 交接',
      cell: (r) => (
        <div className="space-y-1">
          <StatusBadge tone={HANDOFF_TONE[r.handoffState]}>{r.handoffStateLabel}</StatusBadge>
          {r.handoffTargetAgentName ? (
            <Text size="label" tone="muted" as="div">{r.handoffTargetAgentName}</Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'nextFollowUpAt',
      header: '下次跟进',
      cell: (r) => {
        if (!r.nextFollowUpAt) return <Text size="label" tone="muted">—</Text>;
        const isActive = r.status === 'NEW' || r.status === 'CONTACTING' || r.status === 'QUALIFIED';
        const isOverdue = isActive && new Date(r.nextFollowUpAt).getTime() <= Date.now();
        const label = formatFollowUpLabel(r.nextFollowUpAt);
        return isOverdue ? (
          <StatusBadge tone="orange">已逾期 · {label}</StatusBadge>
        ) : (
          <Text size="label" mono>{label}</Text>
        );
      },
    },
    {
      key: 'assignee',
      header: '跟进人',
      cell: (r) => <Text size="label">{r.assigneeName ?? '未指派'}</Text>,
    },
    ...(showStore
      ? [
          {
            key: 'store',
            header: '归属门店',
            cell: (r: LeadListItemDto) => <Text size="label">{r.storeName}</Text>,
          },
        ]
      : []),
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => setDetailLeadId(r.id)}>
            查看详情
          </Button>
          {canHandoff && r.handoffState === 'DEGRADED' ? (
            <Button size="sm" variant="primary" onClick={() => void handleQuickRetryHandoff(r)}>
              重试交接
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const totals = summary?.totals;

  return (
    <PageContainer
      title="线索中心"
      description="统一沉淀多渠道潜客归因、跨数字员工自动接力与轻量成交/流失复盘。"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setReviewOpen(true)}>
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            渠道复盘
          </Button>
          {canHandoff ? (
            <Button variant="secondary" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              归因与交接设置
            </Button>
          ) : null}
          {canFollow ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              录入线索
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-5">
        {/* 顶部 4 枚漏斗指标胶囊（白底无灰块） */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid flex-1 grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricCapsule label="本期新增线索" value={String(totals?.totalCount ?? 0)} />
            <MetricCapsule label="高意向（含成交）" value={String(totals?.qualifiedCount ?? 0)} />
            <MetricCapsule
              label="待接力 / 降级"
              value={String(totals?.degradedCount ?? 0)}
              highlight={(totals?.degradedCount ?? 0) > 0}
              active={handoffFilter === 'DEGRADED'}
              subText={handoffFilter === 'DEGRADED' ? '已筛选降级线索（点击取消）' : '点击一键筛选降级线索'}
              onClick={() => {
                setHandoffFilter((prev) => (prev === 'DEGRADED' ? 'ALL' : 'DEGRADED'));
                setPage(1);
              }}
            />
            <MetricCapsule
              label="已成交单数 / 金额"
              value={`${totals?.wonCount ?? 0} 单 · ¥${((totals?.totalDealAmountCents ?? 0) / 100).toLocaleString('zh-CN')}`}
            />
          </div>
          <SegmentedControl
            aria-label="漏斗统计时间范围"
            value={range}
            onValueChange={(v) => setRange(v as '7d' | '30d' | 'all')}
            options={[
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
              { value: 'all', label: '全部' },
            ]}
          />
        </div>

        {/* 多维筛选条 */}
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="线索视角切换"
            value={viewFilter}
            onValueChange={(v) => {
              setViewFilter(v as 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT');
              setPage(1);
            }}
            options={[
              { value: 'ALL', label: '全部线索' },
              { value: 'WITH_CONTACT', label: '已留资/已加微' },
              { value: 'SOCIAL_COMMENT', label: '公域评论' },
              { value: 'MAP_PROSPECT', label: '地图拓客' },
            ]}
          />
          <div className="w-40">
            <SelectInput
              aria-label="按状态筛选"
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部状态' },
                ...LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_LABELS[s] })),
              ]}
            />
          </div>
          <div className="w-36">
            <SelectInput
              aria-label="按意向筛选"
              value={intentFilter}
              onValueChange={(v) => {
                setIntentFilter(v);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部意向' },
                ...LEAD_INTENT_LEVELS.map((lv) => ({ value: lv, label: LEAD_INTENT_LEVEL_LABELS[lv] })),
              ]}
            />
          </div>
          <div className="w-40">
            <SelectInput
              aria-label="按来源渠道筛选"
              value={channelFilter}
              onValueChange={(v) => {
                setChannelFilter(v);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部渠道' },
                ...(listData?.sourceChannels ?? []).map((c) => ({ value: c.code, label: c.label })),
              ]}
            />
          </div>
          <div className="w-36">
            <SelectInput
              aria-label="按交接状态筛选"
              value={handoffFilter}
              onValueChange={(v) => {
                setHandoffFilter(v);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: '全部交接态' },
                ...LEAD_HANDOFF_STATES.map((st) => ({ value: st, label: LEAD_HANDOFF_STATE_LABELS[st] })),
              ]}
            />
          </div>
          {showStore ? (
            <div className="w-40">
              <SelectInput
                aria-label="按归属门店筛选"
                value={storeFilter}
                onValueChange={(v) => {
                  setStoreFilter(v);
                  setPage(1);
                }}
                options={[
                  { value: 'ALL', label: '全部门店' },
                  ...stores.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            </div>
          ) : null}
          {assigneeSelectOptions.length > 0 ? (
            <div className="w-36">
              <SelectInput
                aria-label="按跟进人筛选"
                value={assigneeFilter}
                onValueChange={(v) => {
                  setAssigneeFilter(v);
                  setPage(1);
                }}
                options={[
                  { value: 'ALL', label: '全部跟进人' },
                  ...assigneeSelectOptions,
                ]}
              />
            </div>
          ) : null}
          <div className="min-w-52 flex-1">
            <TextInput
              aria-label="搜索线索"
              name="leadKeyword"
              autoComplete="off"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setPage(1);
              }}
              placeholder="搜索客户称呼、手机号或意图词…"
            />
          </div>
          {hasActiveFilter ? (
            <Button variant="ghost" size="sm" onClick={handleResetFilters}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              重置筛选
            </Button>
          ) : null}
        </div>

        {/* 列表区域 */}
        {loading ? (
          <PageSkeleton variant="table" />
        ) : errorMsg ? (
          <EmptyState
            title="线索列表加载失败"
            description={errorMsg}
            action={<Button variant="primary" onClick={() => void loadData()}>重新加载</Button>}
          />
        ) : !listData || listData.items.length === 0 ? (
          <EmptyState
            title={hasActiveFilter ? '当前筛选下暂无线索' : '暂无线索'}
            description={
              hasActiveFilter
                ? '可尝试调整筛选条件或重置筛选查看全部线索。'
                : '暂无线索。接入获客渠道或手动录入后，线索将自动归因并交接给数字员工跟进。'
            }
            action={
              hasActiveFilter ? (
                <Button variant="secondary" onClick={handleResetFilters}>重置筛选</Button>
              ) : canFollow ? (
                <Button variant="primary" onClick={() => setCreateOpen(true)}>录入首条线索</Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-4">
            <DataTable
              label="线索列表"
              columns={columns}
              rows={listData.items}
              getRowKey={(r) => r.id}
            />
            <Pagination
              page={listData.page}
              pageSize={listData.pageSize}
              total={listData.total}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      {/* 4 个固定视口居中 Modal（零 Drawer） */}
      <LeadDetailModal
        leadId={detailLeadId}
        open={Boolean(detailLeadId)}
        canFollow={canFollow}
        canHandoff={canHandoff}
        showStore={showStore}
        onClose={handleCloseDetail}
        onUpdated={() => void loadData()}
      />
      <LeadAttributionReviewModal
        storeId={scopedStoreId}
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
      />
      <LeadCreateImportModal
        defaultStoreId={scopedStoreId}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void loadData()}
      />
      <LeadSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </PageContainer>
  );
}
