import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2, MonitorSmartphone, ShieldAlert, TrendingUp } from 'lucide-react';
import {
  Card,
  DataTable,
  Divider,
  Heading,
  Icon,
  InlineCallout,
  PageContainer,
  PageSkeleton,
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
  {
    key: 'name',
    header: '商家名称',
    cell: (row) => (
      <div className="flex items-center gap-2.5">
        <Surface tone="selected" radius="sm" className="flex size-7 shrink-0 items-center justify-center">
          <Text size="label" weight="semibold" tone="brand">{Array.from(row.name)[0] ?? '商'}</Text>
        </Surface>
        <Text weight="medium">{row.name}</Text>
      </div>
    ),
  },
  { key: 'industry', header: '行业', cell: (row) => row.industry },
  { key: 'plan', header: '套餐', cell: (row) => row.planName ?? row.planCode ?? '—' },
  {
    key: 'status',
    header: '状态',
    cell: (row) => (
      <StatusBadge tone={row.status === 'ACTIVE' ? 'green' : 'gray'}>
        {TENANT_STATUS_LABELS[row.status] ?? row.status}
      </StatusBadge>
    ),
  },
  { key: 'createdAt', header: '入驻时间', cell: (row) => <Text size="label" tone="muted" mono>{formatDateTime(row.createdAt)}</Text> },
];

/** 合并待处理事务与核心 KPI 的单面板（1:1 对齐 admin.html .panel + .todo + .metrics） */
function OverviewSummaryPanel({ data }: { readonly data: OverviewData }) {
  const metrics = [
    {
      label: '活跃付费租户',
      value: data.activeTenants.toLocaleString(),
      highlight: true,
      icon: <Icon tone="brand"><Building2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></Icon>,
    },
    {
      label: '平台算力毛利率',
      value: `${data.grossMarginPct}%`,
      highlight: false,
      icon: <Icon tone="success"><TrendingUp className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></Icon>,
    },
    {
      label: '在线桌面执行端',
      value: data.onlineDesktopNodes.toLocaleString(),
      highlight: false,
      icon: <Icon tone="brand"><MonitorSmartphone className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></Icon>,
    },
    {
      label: '今日合规拦截',
      value: data.complianceBlocksToday.toLocaleString(),
      highlight: false,
      icon: <Icon tone="warning"><ShieldAlert className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></Icon>,
    },
  ] as const;

  return (
    <Card className="space-y-4">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="section">待处理事务</Heading>
          <Text size="label" tone="muted">数据接入中</Text>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {PENDING_CATEGORIES.map((name) => (
            <div key={name} className="flex items-center gap-2" title="数据接入中">
              <Text size="label" tone="muted">{name}</Text>
              <Text weight="semibold" mono>—</Text>
            </div>
          ))}
        </div>
      </div>

      <Divider />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {metrics.map((m) => (
          <div key={m.label} className="space-y-1.5 px-1">
            <div className="flex items-center gap-2">
              {m.icon}
              <Text size="label" tone="muted">{m.label}</Text>
            </div>
            <Text as="div" size="heading" weight="semibold" mono tone={m.highlight ? 'brand' : 'default'}>
              {m.value}
            </Text>
          </div>
        ))}
      </div>
    </Card>
  );
}

function LatestTenants() {
  const tenants = useQuery({
    queryKey: ['admin-overview-latest-tenants'],
    queryFn: () => adminTenantsApi.list({ page: 1, pageSize: 5 }),
  });
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <Heading level={2} size="section">最新入驻商家</Heading>
        <Link to="/tenants"><Text size="label" tone="brand" weight="medium">查看全部 →</Text></Link>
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
    </Card>
  );
}

/** 管理端系统概览（1:1 对齐 admin.html 原型）：合并待办+KPI 面板 → 未接入提示条 → 最新入驻商家面板 */
export function OverviewPage() {
  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminFetch<OverviewData>('/api/v1/admin/overview'),
  });

  return (
    <PageContainer
      title="系统概览"
      actions={<Text size="label" tone="muted">待办、趋势与健康数据接入中</Text>}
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
        <div className="space-y-4">
          <OverviewSummaryPanel data={overview.data} />
          <InlineCallout tone="info">
            平台运行趋势与系统健康尚未接入，当前优先展示实时核心指标与最新入驻商家。
          </InlineCallout>
          <LatestTenants />
        </div>
      )}
    </PageContainer>
  );
}
