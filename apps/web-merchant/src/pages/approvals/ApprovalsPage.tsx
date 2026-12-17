import type { HitlApprovalStatus, HitlApprovalViewDto, StoreId } from '@lingshu/shared';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { PageContainer, Tabs, TeamPageFrame } from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';
import { useMerchantSession } from '../../session/merchant-session';
import { ApprovalDetailModal } from './ApprovalDetailModal';
import { ApprovalsTableSection } from './ApprovalsTableSection';
import { ProgressiveTrustTab } from './ProgressiveTrustTab';

type ApprovalsTabKey = 'pending' | 'all' | 'trust';
const ALLOWED_APPROVAL_TABS = new Set<ApprovalsTabKey>(['pending', 'all', 'trust']);
const ALLOWED_APPROVAL_STATUSES = new Set<HitlApprovalStatus>([
  'PENDING',
  'APPROVED',
  'APPROVED_WITH_EDITS',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

/** 商家端 /approvals 审批中心：老板/店长三 Tab 处理 + 门店执行专员「我发起的审批」只读视图 */
export function ApprovalsPage() {
  const searchParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const { user, stores, currentStoreId, pendingApprovalCount, refreshPendingApprovalCount } = useMerchantSession();
  const role = user?.role ?? 'store_operator';
  const canApprove = hasAnyPermission(role, ['content.publish', 'lead.handoff']);
  const isMultiStore = stores.length > 1;
  const isOwner = role === 'tenant_owner';

  const tabParam = searchParams.get('tab') as ApprovalsTabKey | null;
  const statusParam = searchParams.get('status') as HitlApprovalStatus | null;
  const approvalIdParam = searchParams.get('approvalId');
  const resolvedInitialTab: ApprovalsTabKey =
    tabParam && ALLOWED_APPROVAL_TABS.has(tabParam) && (canApprove || tabParam === 'all')
      ? tabParam
      : canApprove
        ? 'pending'
        : 'all';

  const [activeTab, setActiveTab] = useState<ApprovalsTabKey>(resolvedInitialTab);
  const [items, setItems] = useState<HitlApprovalViewDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [selectedStoreId, setSelectedStoreId] = useState<StoreId | ''>('');
  const [selectedStatus, setSelectedStatus] = useState<HitlApprovalStatus | ''>(
    statusParam && ALLOWED_APPROVAL_STATUSES.has(statusParam) ? statusParam : '',
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    approvalIdParam && approvalIdParam.startsWith('hitl_') ? approvalIdParam : null,
  );

  const loadApprovals = useCallback(async () => {
    if (canApprove && activeTab === 'trust') return;
    setLoading(true);
    try {
      const isPendingTab = canApprove && activeTab === 'pending';
      const res = await merchantAgentApi.listApprovals({
        status: isPendingTab ? 'PENDING' : selectedStatus || undefined,
        storeId: selectedStoreId || undefined,
        keyword: keyword.trim() || undefined,
        sort: isPendingTab ? 'expires_asc' : 'created_desc',
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(res.total);
      setError(null);
    } catch (err) {
      setItems([]);
      setTotal(0);
      setError(err instanceof Error ? err.message : '审批记录加载失败，请重新加载。');
    } finally {
      setLoading(false);
    }
  }, [canApprove, activeTab, selectedStatus, selectedStoreId, keyword, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadApprovals();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadApprovals, currentStoreId]);

  const selectedIndex = selectedId ? items.findIndex((i) => i.id === selectedId) : -1;
  const selectedApproval = selectedIndex >= 0 ? (items[selectedIndex] ?? null) : null;

  async function handleDecided(decidedId: string) {
    await refreshPendingApprovalCount();
    const isPendingTab = canApprove && activeTab === 'pending';
    const nextCandidate = isPendingTab ? items.find((i) => i.id !== decidedId && i.status === 'PENDING') : null;
    await loadApprovals();
    if (isPendingTab && nextCandidate) {
      setSelectedId(nextCandidate.id);
    } else if (isPendingTab) {
      setSelectedId(null);
    }
  }

  const tabs = canApprove ? (
    <Tabs
      ariaLabel="审批中心视图切换"
      value={activeTab}
      onChange={(val) => {
        setActiveTab(val as ApprovalsTabKey);
        setPage(1);
        setSelectedId(null);
      }}
      items={[
        {
          value: 'pending',
          label: pendingApprovalCount > 0 ? `待我审批（${pendingApprovalCount > 99 ? '99+' : pendingApprovalCount}）` : '待我审批',
        },
        { value: 'all', label: '全部记录' },
        { value: 'trust', label: '自动授权规则' },
      ]}
    />
  ) : undefined;

  return (
    <PageContainer width="workspace">
      <TeamPageFrame className="approvals-page" title={canApprove ? '审批中心' : '我发起的审批'} tabs={tabs}>
        {canApprove && activeTab === 'trust' ? (
          <ProgressiveTrustTab currentStoreId={currentStoreId} />
        ) : (
          <ApprovalsTableSection
            items={items}
            total={total}
            page={page}
            pageSize={pageSize}
            loading={loading}
            error={error}
            mode={!canApprove ? 'mine' : activeTab === 'pending' ? 'pending' : 'all'}
            isMultiStore={isMultiStore}
            isOwner={isOwner}
            stores={stores}
            selectedStoreId={selectedStoreId}
            selectedStatus={selectedStatus}
            keyword={keyword}
            onStoreChange={(v) => {
              setSelectedStoreId(v);
              setPage(1);
            }}
            onStatusChange={(v) => {
              setSelectedStatus(v);
              setPage(1);
            }}
            onKeywordChange={(v) => {
              setKeyword(v);
              setPage(1);
            }}
            onPageChange={setPage}
            onRefresh={() => void loadApprovals()}
            onOpenDetail={(item) => setSelectedId(item.id)}
          />
        )}
      </TeamPageFrame>

      <ApprovalDetailModal
        approval={selectedApproval}
        onClose={() => setSelectedId(null)}
        hasPrev={selectedIndex > 0}
        hasNext={selectedIndex >= 0 && selectedIndex < items.length - 1}
        onPrev={() => {
          if (selectedIndex > 0) setSelectedId(items[selectedIndex - 1]!.id);
        }}
        onNext={() => {
          if (selectedIndex >= 0 && selectedIndex < items.length - 1) setSelectedId(items[selectedIndex + 1]!.id);
        }}
        onDecided={handleDecided}
      />
    </PageContainer>
  );
}
