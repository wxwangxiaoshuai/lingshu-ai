import { useState } from 'react';
import { hasPermission } from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  MetricCapsule,
  PageContainer,
  PageSkeleton,
  Pagination,
  SegmentedControl,
} from '@lingshu/ui';
import { BarChart3, Plus, Settings2 } from 'lucide-react';
import { useMerchantSession } from '../../session/merchant-session';
import { LeadAttributionReviewModal } from './LeadAttributionReviewModal';
import { LeadBatchActionBar } from './LeadBatchActionBar';
import { LeadCreateImportModal } from './LeadCreateImportModal';
import { LeadDetailModal } from './LeadDetailModal';
import { LeadFilterBar } from './LeadFilterBar';
import { LeadSettingsModal } from './LeadSettingsModal';
import { buildLeadTableColumns } from './lead-table-columns';
import { useLeadCenterController } from './useLeadCenterController';

export function LeadCenterPage() {
  const { user, stores } = useMerchantSession();
  const role = user?.role ?? 'store_operator';
  const canFollow = hasPermission(role, 'lead.follow');
  const canHandoff = hasPermission(role, 'lead.handoff');
  const canBatch = canFollow || canHandoff;

  const ctrl = useLeadCenterController(stores.length);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const currentItems = ctrl.listData?.items ?? [];
  const columns = buildLeadTableColumns({
    canBatch,
    canHandoff,
    showStore: ctrl.showStore,
    currentItems,
    selectedIds: ctrl.selectedIds,
    onToggleAll: (checked) =>
      ctrl.setSelectedIds(checked ? new Set(currentItems.map((i) => i.id)) : new Set()),
    onToggleOne: (id, checked) =>
      ctrl.setSelectedIds((prev) => {
        const next = new Set(prev);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
      }),
    onOpenDetail: (id) => ctrl.setDetailLeadId(id),
    onRetryHandoff: (lead) => void ctrl.handleQuickRetryHandoff(lead),
  });

  const totals = ctrl.summary?.totals;
  const needsAttentionCount = totals?.needsAttentionCount ?? totals?.degradedCount ?? 0;

  return (
    <PageContainer
      title="线索中心"
      description="统一沉淀各渠道潜客、数字员工承接进度与跟进成交复盘。"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setReviewOpen(true)}>
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            渠道复盘
          </Button>
          {canHandoff ? (
            <Button variant="secondary" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              归因与承接设置
            </Button>
          ) : null}
          {canFollow ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              录入 / 导入线索
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid flex-1 grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricCapsule
              label="本期新增线索"
              value={String(totals?.totalCount ?? 0)}
              active={ctrl.activeKpi === 'ALL' && ctrl.quickPreset === 'ALL'}
              subText="点击查看本期全部"
              onClick={() => ctrl.selectKpi('ALL')}
            />
            <MetricCapsule
              label="高意向（含成交）"
              value={String(totals?.qualifiedCount ?? 0)}
              active={ctrl.activeKpi === 'QUALIFIED'}
              subText={ctrl.activeKpi === 'QUALIFIED' ? '已筛选高意向（点击取消）' : '点击筛选高意向线索'}
              onClick={() => ctrl.selectKpi('QUALIFIED')}
            />
            <MetricCapsule
              label="需处理（逾期/异常）"
              value={String(needsAttentionCount)}
              highlight={needsAttentionCount > 0}
              active={ctrl.activeKpi === 'NEEDS_ATTENTION'}
              subText={ctrl.activeKpi === 'NEEDS_ATTENTION' ? '已筛选需处理（点击取消）' : '点击一键筛查逾期与异常'}
              onClick={() => ctrl.selectKpi('NEEDS_ATTENTION')}
            />
            <MetricCapsule
              label="已成交"
              value={`${totals?.wonCount ?? 0} 单 · ¥${((totals?.totalDealAmountCents ?? 0) / 100).toLocaleString('zh-CN')}`}
              active={ctrl.activeKpi === 'WON'}
              subText={ctrl.activeKpi === 'WON' ? '已筛选已成交（点击取消）' : '点击查看已成交线索'}
              onClick={() => ctrl.selectKpi('WON')}
            />
          </div>
          <SegmentedControl
            aria-label="统计周期与列表时间范围"
            value={ctrl.range}
            onValueChange={(v) => {
              ctrl.setRange(v as '7d' | '30d' | 'all');
              ctrl.setPage(1);
            }}
            options={[
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
              { value: 'all', label: '全部' },
            ]}
          />
        </div>

        <LeadFilterBar
          quickPreset={ctrl.quickPreset}
          onQuickPresetChange={ctrl.selectQuickPreset}
          keyword={ctrl.keyword}
          onKeywordChange={(v) => { ctrl.setKeyword(v); ctrl.setPage(1); }}
          moreOpen={ctrl.moreOpen}
          onToggleMore={() => ctrl.setMoreOpen((v) => !v)}
          activeMoreCount={ctrl.activeMoreCount}
          hasActiveFilter={ctrl.hasActiveFilter}
          onReset={ctrl.handleResetFilters}
          viewFilter={ctrl.viewFilter}
          onViewFilterChange={(v) => { ctrl.setViewFilter(v); ctrl.setPage(1); }}
          statusFilter={ctrl.statusFilter}
          onStatusFilterChange={ctrl.updateStatusFilter}
          intentFilter={ctrl.intentFilter}
          onIntentFilterChange={ctrl.updateIntentFilter}
          channelFilter={ctrl.channelFilter}
          onChannelFilterChange={(v) => { ctrl.setChannelFilter(v); ctrl.setPage(1); }}
          handoffFilter={ctrl.handoffFilter}
          onHandoffFilterChange={(v) => { ctrl.setHandoffFilter(v); ctrl.setPage(1); }}
          storeFilter={ctrl.storeFilter}
          onStoreFilterChange={(v) => { ctrl.setStoreFilter(v); ctrl.setPage(1); }}
          assigneeFilter={ctrl.assigneeFilter}
          onAssigneeFilterChange={ctrl.updateAssigneeFilter}
          showStore={ctrl.showStore}
          stores={stores}
          sourceChannels={ctrl.listData?.sourceChannels ?? []}
          assigneeOptions={ctrl.assigneeSelectOptions}
        />

        <LeadBatchActionBar
          selectedCount={ctrl.selectedIds.size}
          canFollow={canFollow}
          canHandoff={canHandoff}
          busy={ctrl.batchBusy}
          assigneeOptions={ctrl.assigneeSelectOptions}
          onBatchAssign={ctrl.handleBatchAssign}
          onBatchStatus={ctrl.handleBatchStatus}
          onBatchHandoff={ctrl.handleBatchHandoff}
          onClearSelection={() => ctrl.setSelectedIds(new Set())}
        />

        {ctrl.initialLoading ? (
          <PageSkeleton variant="table" />
        ) : ctrl.errorMsg ? (
          <EmptyState
            title="线索列表加载失败"
            description={ctrl.errorMsg}
            action={<Button variant="primary" onClick={() => void ctrl.loadList()}>重新加载</Button>}
          />
        ) : !ctrl.listData || ctrl.listData.items.length === 0 ? (
          <EmptyState
            title={ctrl.hasActiveFilter ? '当前筛选下暂无线索' : '暂无线索'}
            description={
              ctrl.hasActiveFilter
                ? '可尝试调整筛选条件或重置查看全部线索。'
                : '接入获客渠道、手动录入或导入 Excel 表格后，线索将在此集中沉淀。'
            }
            action={
              ctrl.hasActiveFilter ? (
                <Button variant="secondary" onClick={ctrl.handleResetFilters}>重置筛选</Button>
              ) : canFollow ? (
                <Button variant="primary" onClick={() => setCreateOpen(true)}>录入或导入线索</Button>
              ) : undefined
            }
          />
        ) : (
          <div className={ctrl.refreshing ? 'space-y-4 opacity-60 transition-opacity' : 'space-y-4'}>
            <DataTable
              label="线索列表"
              columns={columns}
              rows={ctrl.listData.items}
              getRowKey={(r) => r.id}
              onRowClick={(r) => ctrl.setDetailLeadId(r.id)}
            />
            <Pagination
              page={ctrl.listData.page}
              pageSize={ctrl.listData.pageSize}
              total={ctrl.listData.total}
              onPageChange={ctrl.setPage}
            />
          </div>
        )}
      </div>

      <LeadDetailModal
        leadId={ctrl.detailLeadId}
        open={Boolean(ctrl.detailLeadId)}
        canFollow={canFollow}
        canHandoff={canHandoff}
        showStore={ctrl.showStore}
        assigneeOptions={ctrl.assigneeSelectOptions}
        onClose={ctrl.handleCloseDetail}
        onUpdated={ctrl.refreshAll}
      />
      <LeadAttributionReviewModal
        storeId={ctrl.scopedStoreId}
        initialRange={ctrl.range}
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        onDrillDownStatus={(st) => {
          setReviewOpen(false);
          ctrl.updateStatusFilter(st);
          ctrl.setMoreOpen(true);
        }}
      />
      <LeadCreateImportModal
        defaultStoreId={ctrl.scopedStoreId}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={ctrl.refreshAll}
      />
      <LeadSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </PageContainer>
  );
}
