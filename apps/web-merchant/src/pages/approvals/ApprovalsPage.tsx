import type { HitlApprovalStatus, HitlApprovalViewDto, StoreId } from '@lingshu/shared';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { PageContainer, Tabs, toast } from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';
import { useMerchantSession } from '../../session/merchant-session';
import { ApprovalDetailDrawer } from './ApprovalDetailDrawer';
import { ApprovalsTableSection } from './ApprovalsTableSection';
import { ProgressiveTrustTab } from './ProgressiveTrustTab';

type ApprovalsTabKey = 'pending' | 'all' | 'trust';

/** 商家端 /approvals 审批中心：老板/店长三 Tab 处理 + 门店执行专员「我发起的审批」只读视图 */
export function ApprovalsPage() {
  const { user, stores, currentStoreId, pendingApprovalCount, refreshPendingApprovalCount } = useMerchantSession();
  const role = user?.role ?? 'store_operator';
  const canApprove = hasAnyPermission(role, ['content.publish', 'lead.handoff']);
  const isMultiStore = stores.length > 1;
  const isOwner = role === 'tenant_owner';

  const [activeTab, setActiveTab] = useState<ApprovalsTabKey>(canApprove ? 'pending' : 'all');
  const [items, setItems] = useState<HitlApprovalViewDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [selectedStoreId, setSelectedStoreId] = useState<StoreId | ''>('');
  const [selectedStatus, setSelectedStatus] = useState<HitlApprovalStatus | ''>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载审批列表失败');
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

  return (
    <PageContainer
      title={canApprove ? '审批中心' : '我发起的审批'}
      description={
        canApprove
          ? '集中处理数字员工触发的内容发布、高敏外呼与临时雇佣确认，支持临期置顶与连续清零。'
          : '查看您发起的高风险操作审批进度与处理意见。'
      }
    >
      <div className="space-y-4">
        {canApprove ? (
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
        ) : null}

        {canApprove && activeTab === 'trust' ? (
          <ProgressiveTrustTab isMultiStore={isMultiStore} currentStoreId={currentStoreId} />
        ) : (
          <ApprovalsTableSection
            items={items}
            total={total}
            page={page}
            pageSize={pageSize}
            loading={loading}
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
      </div>

      <ApprovalDetailDrawer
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
