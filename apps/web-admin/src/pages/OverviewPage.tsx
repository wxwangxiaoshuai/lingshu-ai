import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity, Building2, MonitorSmartphone, ShieldAlert, TrendingUp } from 'lucide-react';
import {
  Card,
  DataTable,
  EmptyState,
  Heading,
  PageContainer,
  PageSkeleton,
  StatCard,
  StatusBadge,
  Surface,
  Text,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminFetch, adminTenantsApi, type AdminTenantSummaryDto } from '../api-client';
import { AdminApiErrorPage } from './AdminApiErrorPage';
import { TENANT_STATUS_LABELS, formatDateTime } from './tenant-labels';

export interface OverviewData {
  activeTenants: number;
  grossMarginPct: number;
  onlineDesktopNodes: number;
  complianceBlocksToday: number;
}

/** 待处理事务分类：无接口前计数位显示「—」，不得写成「暂无待处理」以免误导为无事务（C-15） */
const PENDING_CATEGORIES = ['待审核认证', '风控冻结申请', '队列死信', '桌面端离线'] as const;

const TENANT_COLUMNS: readonly DataTableColumn<AdminTenantSummaryDto>[] = [
  { key: 'name', header: '商家名称', cell: (row) => <Text weight="medium">{row.name}</Text> },
  { key: 'industry', header: '行业', cell: (row) => row.industry },
  { key: 'plan', header: '套餐', cell: (row) => row.planName ?? row.planCode },
  { key: 'status', header: '状态', cell: (row) => <StatusBadge tone="blue">{TENANT_STATUS_LABELS[row.status] ?? row.status}</StatusBadge> },
  { key: 'createdAt', header: '入驻时间', cell: (row) => formatDateTime(row.createdAt) },
];

function PendingStrip() {
  return (
    <Surface as="section" aria-label="待处理事务" tone="plain" border="outline" radius="lg" padding="md">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <Text weight="semibold">待处理事务</Text>
        {PENDING_CATEGORIES.map((name) => (
          <div key={name} className="flex items-center gap-2" title="数据接入中">
            <Text size="label" tone="muted">{name}</Text>
            <Text weight="semibold" mono tone="subtle">—</Text>
          </div>
        ))}
        <Text size="label" tone="subtle" className="ml-auto">数据接入中</Text>
      </div>
    </Surface>
  );
}

function KpiGrid({ data }: { data: OverviewData }) {
  return (
    <section aria-label="核心经营指标" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <StatCard label="活跃付费租户" value={String(data.activeTenants)} hue="blue" icon={<Building2 className="size-4" strokeWidth={1.75} />} />
      <StatCard label="平台算力毛利率" value={`${data.grossMarginPct}%`} hue="turquoise" icon={<TrendingUp className="size-4" strokeWidth={1.75} />} />
      <StatCard label="在线桌面执行端" value={String(data.onlineDesktopNodes)} hue="wathet" icon={<MonitorSmartphone className="size-4" strokeWidth={1.75} />} />
      <StatCard label="今日合规闸门拦截" value={String(data.complianceBlocksToday)} hue="red" icon={<ShieldAlert className="size-4" strokeWidth={1.75} />} />
    </section>
  );
}

function PendingDataCard(props: { title: string; icon: ReactNode }) {
  return (
    <Card className="space-y-3">
      <Heading level={2} size="section">{props.title}</Heading>
      <EmptyState icon={props.icon} title="数据接入中" description="该模块的数据接口接入后将在此展示" />
    </Card>
  );
}

function LatestTenants() {
  const tenants = useQuery({
    queryKey: ['admin-overview-latest-tenants'],
    queryFn: () => adminTenantsApi.list({ page: 1, pageSize: 5 }),
  });
  return (
    <section aria-label="最新入驻商家" className="space-y-3">
      <div className="flex items-center justify-between">
        <Heading level={2} size="section">最新入驻商家</Heading>
        <Link to="/tenants"><Text size="label" tone="brand" weight="medium">查看全部</Text></Link>
      </div>
      <DataTable
        label="最新入驻商家"
        columns={TENANT_COLUMNS}
        rows={tenants.data?.items ?? []}
        getRowKey={(row) => row.id}
        loading={tenants.isPending}
        error={tenants.isError ? '最新入驻商家加载失败' : undefined}
        onRetry={() => void tenants.refetch()}
        emptyText="暂无入驻商家"
      />
    </section>
  );
}

/** 管理端系统概览：异常优先（待处理事务条）→ KPI → 趋势 / 健康 → 最新入驻商家 */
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
      ) : overview.isError || !overview.data ? (
        <AdminApiErrorPage
          error={overview.error}
          isFetching={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      ) : (
        <>
          <PendingStrip />
          <KpiGrid data={overview.data} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <PendingDataCard title="平台运行趋势" icon={<Activity className="size-5" strokeWidth={1.75} />} />
            <PendingDataCard title="系统健康" icon={<ShieldAlert className="size-5" strokeWidth={1.75} />} />
          </div>
          <LatestTenants />
        </>
      )}
    </PageContainer>
  );
}
