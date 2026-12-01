import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PagedResult, PlanCode, TenantId, TenantStatus } from '@lingshu/shared';
import { AppToaster, FeishuButton, InlineCallout, LightTable, LarkCard, MetricCapsule, StatusBadge, toast } from '@lingshu/ui';
import { adminFetch } from './api-client';

interface TenantRow {
  id: TenantId;
  name: string;
  industry: string;
  planCode: PlanCode;
  status: TenantStatus;
  creditBalance: number;
  telecomBalanceMicros: number;
}

interface RateCard {
  meterKey: string;
  displayName: string;
  unitName: string;
  pointsPerUnit: number;
  markupBps: number;
}

interface OverviewData {
  activeTenants: number;
  grossMarginPct: number;
  onlineDesktopNodes: number;
  complianceBlocksToday: number;
}

function QueryFeedback({ pending, failed, empty, retry }: {
  pending: boolean;
  failed: boolean;
  empty?: boolean;
  retry: () => void;
}) {
  if (pending) {
    return <div role="status" className="m-5 rounded-lg bg-surface-subtle p-3 text-body text-content-muted motion-safe:animate-pulse">正在加载…</div>;
  }
  if (failed) {
    return <InlineCallout tone="error">加载失败 <FeishuButton onClick={retry}>重试</FeishuButton></InlineCallout>;
  }
  if (empty) return <p role="status" className="p-5 text-body text-content-muted">暂无数据</p>;
  return null;
}

export function App() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'tenants' | 'pricing'>('tenants');

  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminFetch<OverviewData>('/api/v1/admin/overview'),
  });

  const tenants = useQuery({
    queryKey: ['admin-tenants'],
    queryFn: () => adminFetch<PagedResult<TenantRow>>('/api/v1/admin/tenants?page=1&pageSize=20'),
  });

  const rateCards = useQuery({
    queryKey: ['admin-rate-cards'],
    queryFn: () => adminFetch<RateCard[]>('/api/v1/admin/pricing/rate-cards'),
  });

  const updateRateMutation = useMutation({
    mutationFn: (card: RateCard) =>
      adminFetch<RateCard>(`/api/v1/admin/pricing/rate-cards/${encodeURIComponent(card.meterKey)}`, {
        method: 'PATCH',
        body: JSON.stringify({ pointsPerUnit: card.pointsPerUnit + 1, markupBps: card.markupBps }),
      }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['admin-rate-cards'] });
      toast.success(`已热更新 ${updated.displayName} 计价为 ${updated.pointsPerUnit} 点/${updated.unitName}`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <div className="min-h-screen bg-surface text-content">
      <AppToaster />
      <header className="sticky top-0 z-20 border-b border-hairline bg-surface/95 px-6 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-brand-action to-accent text-label font-semibold text-on-action">
              枢
            </div>
            <span className="text-body font-semibold">灵枢 AI · 管理端 Control Plane</span>
            <StatusBadge tone="blue">M1 商业化底座</StatusBadge>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-surface-subtle p-1 text-label">
            <button
              className={`rounded-md px-3 py-1.5 font-medium ${activeTab === 'tenants' ? 'bg-surface text-brand-action shadow-xs' : 'text-content-muted'}`}
              aria-pressed={activeTab === 'tenants'}
              onClick={() => setActiveTab('tenants')}
            >
              租户与 KYB
            </button>
            <button
              className={`rounded-md px-3 py-1.5 font-medium ${activeTab === 'pricing' ? 'bg-surface text-brand-action shadow-xs' : 'text-content-muted'}`}
              aria-pressed={activeTab === 'pricing'}
              onClick={() => setActiveTab('pricing')}
            >
              计价倍率配置
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] space-y-6 px-6 py-6">
        <QueryFeedback pending={overview.isPending} failed={overview.isError} retry={() => void overview.refetch()} />
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <MetricCapsule label="活跃付费租户" value={String(overview.data?.activeTenants ?? '--')} subText="两级租户隔离运行中" />
          <MetricCapsule
            label="平台算力毛利率"
            value={overview.data ? `${overview.data.grossMarginPct}%` : '--'}
            subText="双账本实时核算"
            highlight
          />
          <MetricCapsule label="在线桌面执行端" value={String(overview.data?.onlineDesktopNodes ?? '--')} subText="WSS 心跳正常" />
          <MetricCapsule label="今日合规闸门拦截" value={String(overview.data?.complianceBlocksToday ?? '--')} subText="广告法与平台词库" />
        </section>

        {activeTab === 'tenants' ? (
          <LarkCard className="p-0 overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <h2 className="text-body font-semibold">商家租户与双账本总览</h2>
              <span className="text-label text-content-muted">共 {tenants.data?.pagination.total ?? 0} 家租户</span>
            </div>
            <QueryFeedback pending={tenants.isPending} failed={tenants.isError} empty={tenants.data?.items.length === 0} retry={() => void tenants.refetch()} />
            {tenants.data && tenants.data.items.length > 0 && <LightTable label="商家租户">
              <thead className="bg-surface-subtle text-content-muted">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">商家名称</th>
                  <th scope="col" className="px-5 py-3 font-medium">行业</th>
                  <th scope="col" className="px-5 py-3 font-medium">套餐</th>
                  <th scope="col" className="px-5 py-3 font-medium">状态</th>
                  <th scope="col" className="px-5 py-3 font-medium">算力积分</th>
                  <th scope="col" className="px-5 py-3 font-medium">独立通讯余额</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {(tenants.data?.items ?? []).map((row) => (
                  <tr key={row.id} className="h-12 hover:bg-surface-subtle/50">
                    <td className="px-5 font-medium">{row.name}</td>
                    <td className="px-5 text-content-muted">{row.industry}</td>
                    <td className="px-5 font-mono">{row.planCode}</td>
                    <td className="px-5">
                      <StatusBadge tone={row.status === 'ACTIVE' ? 'green' : 'blue'}>{row.status}</StatusBadge>
                    </td>
                    <td className="px-5 font-mono">{row.creditBalance.toLocaleString()} 点</td>
                    <td className="px-5 font-mono">¥{(row.telecomBalanceMicros / 1_000_000).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </LightTable>}
          </LarkCard>
        ) : (
          <LarkCard className="p-0 overflow-hidden">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <h2 className="text-body font-semibold">热更新计价倍率配置（pricing_rate_cards）</h2>
              <span className="text-label text-content-muted">修改后即时生效，不影响存量已结算流水</span>
            </div>
            <QueryFeedback pending={rateCards.isPending} failed={rateCards.isError} empty={rateCards.data?.length === 0} retry={() => void rateCards.refetch()} />
            {rateCards.data && rateCards.data.length > 0 && <LightTable label="计价倍率配置">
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
                {(rateCards.data ?? []).map((card) => (
                  <tr key={card.meterKey} className="h-12">
                    <td className="px-5 font-mono text-brand-action">{card.meterKey}</td>
                    <td className="px-5 font-medium">{card.displayName}</td>
                    <td className="px-5 font-mono">
                      {card.pointsPerUnit} 点 / {card.unitName}
                    </td>
                    <td className="px-5 font-mono">{(card.markupBps / 10_000).toFixed(2)}x</td>
                    <td className="px-5 text-right">
                      <FeishuButton size="sm" disabled={updateRateMutation.isPending} loading={updateRateMutation.isPending && updateRateMutation.variables?.meterKey === card.meterKey} onClick={() => updateRateMutation.mutate(card)}>
                        +1 点热调
                      </FeishuButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </LightTable>}
          </LarkCard>
        )}
      </main>
    </div>
  );
}
