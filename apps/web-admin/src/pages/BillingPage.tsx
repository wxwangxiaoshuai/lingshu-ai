import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ComingSoonState,
  EmptyState,
  FeishuButton,
  LarkCard,
  LightTable,
  PageContainer,
  PageSkeleton,
  toast,
} from '@lingshu/ui';
import { adminFetch } from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';

export interface RateCard {
  meterKey: string;
  displayName: string;
  unitName: string;
  pointsPerUnit: number;
  markupBps: number;
}

export function BillingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'rate-cards' | 'plans'>('rate-cards');

  const rateCards = useQuery({
    queryKey: ['admin-rate-cards'],
    queryFn: () => adminFetch<RateCard[]>('/api/v1/admin/pricing/rate-cards'),
  });

  const updateRateMutation = useMutation({
    mutationFn: (card: RateCard) =>
      adminFetch<RateCard>(
        `/api/v1/admin/pricing/rate-cards/${encodeURIComponent(card.meterKey)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            pointsPerUnit: card.pointsPerUnit + 1,
            markupBps: card.markupBps,
          }),
        },
      ),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['admin-rate-cards'] });
      toast.success(
        `已热更新 ${updated.displayName} 计价为 ${updated.pointsPerUnit} 点/${updated.unitName}`,
      );
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <PageContainer
      title="订阅与计费"
      description="配置平台算力计价倍率（pricing_rate_cards）与订阅套餐计费策略"
    >
      <div role="tablist" aria-label="订阅与计费子视图" className="flex gap-1 border-b border-hairline pb-3">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'rate-cards'}
          onClick={() => setActiveTab('rate-cards')}
          className={`rounded-lg px-3 py-1.5 text-label font-medium transition-colors ${
            activeTab === 'rate-cards'
              ? 'bg-surface-selected text-brand-action'
              : 'text-content-muted hover:bg-surface-hover hover:text-content'
          }`}
        >
          计价倍率配置
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'plans'}
          onClick={() => setActiveTab('plans')}
          className={`rounded-lg px-3 py-1.5 text-label font-medium transition-colors ${
            activeTab === 'plans'
              ? 'bg-surface-selected text-brand-action'
              : 'text-content-muted hover:bg-surface-hover hover:text-content'
          }`}
        >
          订阅套餐
        </button>
      </div>

      {activeTab === 'plans' ? (
        <ComingSoonState
          moduleName="订阅套餐配置"
          description="支持配置套餐档位、赠送积分额度与权益门禁规则（后续 Feature 002 承接）。"
          homeLabel="系统概览"
          onBackHome={() => void navigate('/overview')}
        />
      ) : rateCards.isPending ? (
        <PageSkeleton variant="table" label="正在加载计价倍率配置" />
      ) : rateCards.isError ? (
        <AdminApiErrorPage
          error={rateCards.error}
          isFetching={rateCards.isFetching}
          onRetry={() => void rateCards.refetch()}
        />
      ) : rateCards.data.length === 0 ? (
        <EmptyState
          title="暂无计价倍率配置"
          description="尚未初始化 pricing_rate_cards 计费项。"
        />
      ) : (
        <LarkCard className="overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
            <h2 className="text-body font-semibold text-content">
              热更新计价倍率配置（pricing_rate_cards）
            </h2>
            <span className="text-label text-content-muted">
              修改后即时生效，不影响存量已结算流水
            </span>
          </div>
          <LightTable label="计价倍率配置">
            <thead className="bg-surface-subtle text-content-muted">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">Meter Key</th>
                <th scope="col" className="px-5 py-3 font-medium">计费项</th>
                <th scope="col" className="px-5 py-3 font-medium">折算积分</th>
                <th scope="col" className="px-5 py-3 font-medium">加价系数</th>
                <th scope="col" className="px-5 py-3 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {rateCards.data.map((card) => (
                <tr key={card.meterKey} className="h-12">
                  <td className="px-5 font-mono text-brand-action">{card.meterKey}</td>
                  <td className="px-5 font-medium">{card.displayName}</td>
                  <td className="px-5 font-mono">
                    {card.pointsPerUnit} 点 / {card.unitName}
                  </td>
                  <td className="px-5 font-mono">{(card.markupBps / 10_000).toFixed(2)}x</td>
                  <td className="px-5 text-right">
                    <FeishuButton
                      type="button"
                      size="sm"
                      disabled={updateRateMutation.isPending}
                      loading={
                        updateRateMutation.isPending &&
                        updateRateMutation.variables?.meterKey === card.meterKey
                      }
                      onClick={() => updateRateMutation.mutate(card)}
                    >
                      +1 点热调
                    </FeishuButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </LightTable>
        </LarkCard>
      )}
    </PageContainer>
  );
}
