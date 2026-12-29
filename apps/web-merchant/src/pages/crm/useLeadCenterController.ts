import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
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
import { toast } from '@lingshu/ui';
import { merchantLeadApi, type LeadListResponseDto } from './lead-api';
import type { LeadKpiKey, QuickLeadPreset } from './lead-ui-helpers';

export function useLeadCenterController(storeCountFallback: number) {
  const [searchParams, setSearchParams] = useSearchParams();

  const [range, setRange] = useState<'7d' | '30d' | 'all'>('30d');
  const [activeKpi, setActiveKpi] = useState<LeadKpiKey>('ALL');
  const [quickPreset, setQuickPreset] = useState<QuickLeadPreset>('ALL');
  const [moreOpen, setMoreOpen] = useState(false);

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

  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [listData, setListData] = useState<LeadListResponseDto | null>(null);
  const [summary, setSummary] = useState<LeadAttributionSummaryDto | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const listReqSeqRef = useRef(0);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<LeadId>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [detailLeadId, setDetailLeadId] = useState<LeadId | null>(null);

  useEffect(() => {
    const paramLeadId = searchParams.get('leadId');
    if (paramLeadId?.startsWith('ld_')) setDetailLeadId(paramLeadId as LeadId);
    const paramStatus = searchParams.get('status');
    if (paramStatus && LEAD_STATUSES.includes(paramStatus as LeadStatus)) {
      setStatusFilter(paramStatus);
      setMoreOpen(true);
    }
    if (searchParams.get('overdueOnly') === 'true') {
      setQuickPreset('OVERDUE');
    }
    const paramView = searchParams.get('viewFilter');
    if (
      paramView === 'ALL' ||
      paramView === 'WITH_CONTACT' ||
      paramView === 'SOCIAL_COMMENT' ||
      paramView === 'MAP_PROSPECT'
    ) {
      setViewFilter(paramView);
      if (paramView !== 'ALL') setMoreOpen(true);
    }
  }, [searchParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const scopedStoreId = storeFilter !== 'ALL' ? (storeFilter as StoreId) : undefined;

  const loadSummary = useCallback(async () => {
    try {
      const summaryRes = await merchantLeadApi.getSummary({
        storeId: scopedStoreId,
        range,
        attributionModel: 'FIRST_TOUCH',
        groupBy: 'sourceChannel',
      });
      setSummary(summaryRes);
    } catch {
      // 汇总失败不阻断列表展示
    }
  }, [scopedStoreId, range]);

  const loadList = useCallback(async () => {
    const seq = ++listReqSeqRef.current;
    if (!hasLoadedOnceRef.current) setInitialLoading(true);
    else setRefreshing(true);
    setErrorMsg(null);
    try {
      let statuses: LeadStatus[] | undefined;
      let status: LeadStatus | undefined = statusFilter !== 'ALL' ? (statusFilter as LeadStatus) : undefined;
      let intentLevel: LeadIntentLevel | undefined = intentFilter !== 'ALL' ? (intentFilter as LeadIntentLevel) : undefined;
      let overdueOnly = false;
      let needsAttentionOnly = false;
      let assigneeScope: 'ALL' | 'ME' | undefined;

      if (activeKpi === 'QUALIFIED') statuses = ['QUALIFIED', 'WON'];
      else if (activeKpi === 'WON') status = 'WON';
      else if (activeKpi === 'NEEDS_ATTENTION') needsAttentionOnly = true;

      if (quickPreset === 'ACTIVE') statuses = ['NEW', 'CONTACTING', 'QUALIFIED'];
      else if (quickPreset === 'OVERDUE') overdueOnly = true;
      else if (quickPreset === 'HIGH_INTENT') intentLevel = 'A';
      else if (quickPreset === 'MINE') assigneeScope = 'ME';

      const listRes = await merchantLeadApi.listLeads({
        range,
        status,
        statuses,
        intentLevel,
        sourceChannel: channelFilter !== 'ALL' ? channelFilter : undefined,
        viewFilter: viewFilter !== 'ALL' ? viewFilter : undefined,
        handoffState: handoffFilter !== 'ALL' ? (handoffFilter as LeadHandoffState) : undefined,
        storeId: scopedStoreId,
        assigneeUserId:
          assigneeScope === 'ME' ? undefined : assigneeFilter !== 'ALL' ? (assigneeFilter as UserId) : undefined,
        assigneeScope,
        overdueOnly: overdueOnly || undefined,
        needsAttentionOnly: needsAttentionOnly || undefined,
        keyword: debouncedKeyword || undefined,
        page,
        pageSize,
      });
      if (seq !== listReqSeqRef.current) return;
      setListData(listRes);
      setSelectedIds(new Set());
      hasLoadedOnceRef.current = true;
    } catch (err) {
      if (seq !== listReqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : '加载线索列表失败');
    } finally {
      if (seq === listReqSeqRef.current) {
        setInitialLoading(false);
        setRefreshing(false);
      }
    }
  }, [
    range,
    activeKpi,
    quickPreset,
    statusFilter,
    intentFilter,
    channelFilter,
    viewFilter,
    handoffFilter,
    scopedStoreId,
    assigneeFilter,
    debouncedKeyword,
    page,
  ]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const refreshAll = useCallback(() => {
    void Promise.all([loadSummary(), loadList()]);
  }, [loadSummary, loadList]);

  function handleResetFilters() {
    setActiveKpi('ALL');
    setQuickPreset('ALL');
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
        toast.warning(res.degradedReasonZh ?? '暂未能派发，请检查积分余额或数字员工状态');
      } else {
        toast.success(`已重新派发给「${res.toAgentName ?? res.toAgentCode}」`);
      }
      refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新派发失败');
    }
  }

  async function runBatch(
    action: () => Promise<{ readonly succeededCount: number; readonly failedItems: readonly unknown[] }>,
    okText: (count: number) => string,
    partialText: (ok: number, fail: number) => string,
    failFallback: string,
  ) {
    if (selectedIds.size === 0) return;
    setBatchBusy(true);
    try {
      const res = await action();
      if (res.failedItems.length > 0) toast.warning(partialText(res.succeededCount, res.failedItems.length));
      else toast.success(okText(res.succeededCount));
      refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : failFallback);
    } finally {
      setBatchBusy(false);
    }
  }

  const handleBatchAssign = (assigneeUserId: UserId | null) =>
    runBatch(
      () => merchantLeadApi.batchUpdateLeads({ leadIds: Array.from(selectedIds), assigneeUserId }),
      (n) => `已为 ${n} 条线索更新跟进人`,
      (ok, f) => `已更新 ${ok} 条，${f} 条未生效`,
      '批量指派失败',
    );

  const handleBatchStatus = (targetStatus: LeadStatus) =>
    runBatch(
      () => merchantLeadApi.batchUpdateLeads({ leadIds: Array.from(selectedIds), targetStatus }),
      (n) => `已批量更新 ${n} 条线索状态`,
      (ok, f) => `已更新 ${ok} 条，${f} 条未生效`,
      '批量变更状态失败',
    );

  const handleBatchHandoff = () =>
    runBatch(
      () =>
        merchantLeadApi.batchHandoffLeads({
          leadIds: Array.from(selectedIds),
          idempotencyPrefix: `ui_${Date.now()}`,
        }),
      (n) => `已批量派发 ${n} 条线索给数字员工`,
      (ok, f) => `已派发 ${ok} 条，${f} 条需人工接手`,
      '批量派发失败',
    );

  const showStore = (listData?.storeCount ?? storeCountFallback) > 1;
  const assigneeSelectOptions = useMemo(
    () => (listData?.assignees ?? []).map((u) => ({ value: u.id, label: u.displayName })),
    [listData?.assignees],
  );
  const activeMoreCount =
    (viewFilter !== 'ALL' ? 1 : 0) +
    (statusFilter !== 'ALL' ? 1 : 0) +
    (intentFilter !== 'ALL' ? 1 : 0) +
    (channelFilter !== 'ALL' ? 1 : 0) +
    (handoffFilter !== 'ALL' ? 1 : 0) +
    (storeFilter !== 'ALL' ? 1 : 0) +
    (assigneeFilter !== 'ALL' ? 1 : 0);

  /** 切换 KPI 指标卡时清理冲突的状态/承接筛选，保证口径唯一不返 0 */
  function selectKpi(key: LeadKpiKey) {
    setQuickPreset('ALL');
    setStatusFilter('ALL');
    if (key === 'NEEDS_ATTENTION') setHandoffFilter('ALL');
    setActiveKpi((prev) => (prev === key && key !== 'ALL' ? 'ALL' : key));
    setPage(1);
  }

  /** 切换快捷视角时清理冲突的扩展筛选 */
  function selectQuickPreset(preset: QuickLeadPreset) {
    setActiveKpi('ALL');
    if (preset === 'ACTIVE' || preset === 'OVERDUE') setStatusFilter('ALL');
    if (preset === 'HIGH_INTENT') setIntentFilter('ALL');
    if (preset === 'MINE') setAssigneeFilter('ALL');
    setQuickPreset(preset);
    setPage(1);
  }

  function updateStatusFilter(v: string) {
    setActiveKpi('ALL');
    if (quickPreset === 'ACTIVE' || quickPreset === 'OVERDUE') setQuickPreset('ALL');
    setStatusFilter(v);
    setPage(1);
  }

  function updateIntentFilter(v: string) {
    if (quickPreset === 'HIGH_INTENT') setQuickPreset('ALL');
    setIntentFilter(v);
    setPage(1);
  }

  function updateAssigneeFilter(v: string) {
    if (quickPreset === 'MINE') setQuickPreset('ALL');
    setAssigneeFilter(v);
    setPage(1);
  }

  return {
    range, setRange,
    activeKpi, selectKpi,
    quickPreset, selectQuickPreset,
    moreOpen, setMoreOpen,
    viewFilter, setViewFilter,
    statusFilter, updateStatusFilter,
    intentFilter, updateIntentFilter,
    channelFilter, setChannelFilter,
    handoffFilter, setHandoffFilter,
    storeFilter, setStoreFilter,
    assigneeFilter, updateAssigneeFilter,
    keyword, setKeyword,
    page, setPage,
    scopedStoreId,
    initialLoading, refreshing, errorMsg,
    listData, summary,
    selectedIds, setSelectedIds, batchBusy,
    detailLeadId, setDetailLeadId,
    showStore, assigneeSelectOptions, activeMoreCount,
    hasActiveFilter: activeKpi !== 'ALL' || quickPreset !== 'ALL' || activeMoreCount > 0 || keyword.trim().length > 0,
    loadList, refreshAll,
    handleResetFilters, handleCloseDetail,
    handleQuickRetryHandoff,
    handleBatchAssign, handleBatchStatus, handleBatchHandoff,
  };
}
