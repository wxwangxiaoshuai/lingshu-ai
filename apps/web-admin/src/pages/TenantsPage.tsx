import { useQuery } from '@tanstack/react-query';
import type { PagedResult, PlanCode, TenantId, TenantStatus } from '@lingshu/shared';
import {
  EmptyState,
  LarkCard,
  LightTable,
  PageContainer,
  PageSkeleton,
  StatusBadge,
} from '@lingshu/ui';
import { adminFetch } from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';

export interface TenantRow {
  id: TenantId;
  name: string;
  industry: string;
  planCode: PlanCode;
  status: TenantStatus;
  creditBalance: number;
  telecomBalanceMicros: number;
}

export function TenantsPage() {
  const tenants = useQuery({
    queryKey: ['admin-tenants'],
    queryFn: () => adminFetch<PagedResult<TenantRow>>('/api/v1/admin/tenants?page=1&pageSize=20'),
  });

  return (
    <PageContainer
      title="商家/租户管理"
      description="查看商家租户入驻状态、套餐版本与算力积分/通讯双账本余额"
    >
      {tenants.isPending ? (
        <PageSkeleton variant="table" label="正在加载商家租户列表" />
      ) : tenants.isError ? (
        <AdminApiErrorPage
          error={tenants.error}
          isFetching={tenants.isFetching}
          onRetry={() => void tenants.refetch()}
        />
      ) : tenants.data.items.length === 0 ? (
        <EmptyState
          title="暂无商家租户"
          description="新注册的商家将自动出现在此处。"
        />
      ) : (
        <LarkCard className="overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
            <h2 className="text-body font-semibold text-content">商家租户与双账本总览</h2>
            <span className="text-label text-content-muted">
              共 {tenants.data.pagination.total} 家租户
            </span>
          </div>
          <LightTable label="商家租户">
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
              {tenants.data.items.map((row) => (
                <tr key={row.id} className="h-12 hover:bg-surface-subtle/50">
                  <td className="px-5 font-medium">{row.name}</td>
                  <td className="px-5 text-content-muted">{row.industry}</td>
                  <td className="px-5 font-mono">{row.planCode}</td>
                  <td className="px-5">
                    <StatusBadge tone={row.status === 'ACTIVE' ? 'green' : 'blue'}>
                      {row.status}
                    </StatusBadge>
                  </td>
                  <td className="px-5 font-mono">{row.creditBalance.toLocaleString()} 点</td>
                  <td className="px-5 font-mono">
                    ¥{(row.telecomBalanceMicros / 1_000_000).toFixed(2)}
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
