import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Building2, CreditCard } from 'lucide-react';
import { MetricCapsule, PageContainer, PageSkeleton } from '@lingshu/ui';
import { adminFetch } from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';

export interface OverviewData {
  activeTenants: number;
  grossMarginPct: number;
  onlineDesktopNodes: number;
  complianceBlocksToday: number;
}

export function OverviewPage() {
  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminFetch<OverviewData>('/api/v1/admin/overview'),
  });

  return (
    <PageContainer
      title="系统概览"
      description="实时观测平台活跃租户、算力毛利率、在线桌面执行端与合规闸门拦截态势"
    >
      {overview.isPending ? (
        <PageSkeleton variant="dashboard" label="正在加载系统概览" />
      ) : overview.isError ? (
        <AdminApiErrorPage
          error={overview.error}
          isFetching={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      ) : (
        <>
          <section aria-label="核心经营指标" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <MetricCapsule
              label="活跃付费租户"
              value={String(overview.data?.activeTenants ?? '--')}
              subText="两级租户隔离运行中"
            />
            <MetricCapsule
              label="平台算力毛利率"
              value={overview.data ? `${overview.data.grossMarginPct}%` : '--'}
              subText="双账本实时核算"
              highlight
            />
            <MetricCapsule
              label="在线桌面执行端"
              value={String(overview.data?.onlineDesktopNodes ?? '--')}
              subText="WSS 心跳正常"
            />
            <MetricCapsule
              label="今日合规闸门拦截"
              value={String(overview.data?.complianceBlocksToday ?? '--')}
              subText="广告法与平台词库"
            />
          </section>

          <section aria-label="常用治理快捷入口" className="space-y-3">
            <h2 className="text-body font-semibold text-content">常用治理快捷入口</h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Link
                to="/tenants"
                className="group flex items-center justify-between gap-4 rounded-2xl border border-outline bg-surface p-5 transition-colors hover:border-brand-action/40 hover:bg-surface-selected/30"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-selected text-brand-action">
                    <Building2 className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-body font-semibold text-content group-hover:text-brand-action">
                      商家/租户管理
                    </div>
                    <p className="text-label text-content-muted">
                      查看入驻商家租户列表、套餐档位、算力积分与独立通讯余额。
                    </p>
                  </div>
                </div>
                <ArrowRight
                  className="h-4 w-4 shrink-0 text-content-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brand-action"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>

              <Link
                to="/billing"
                className="group flex items-center justify-between gap-4 rounded-2xl border border-outline bg-surface p-5 transition-colors hover:border-brand-action/40 hover:bg-surface-selected/30"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-selected text-brand-action">
                    <CreditCard className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-body font-semibold text-content group-hover:text-brand-action">
                      订阅与计费
                    </div>
                    <p className="text-label text-content-muted">
                      热更新算力计价倍率配置（pricing_rate_cards），修改后即时生效。
                    </p>
                  </div>
                </div>
                <ArrowRight
                  className="h-4 w-4 shrink-0 text-content-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brand-action"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
            </div>
          </section>
        </>
      )}
    </PageContainer>
  );
}
