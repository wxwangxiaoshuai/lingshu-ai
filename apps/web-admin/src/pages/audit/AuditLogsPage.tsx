import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AUDIT_ACTION_LABELS, type AuditLogListItemDto } from '@lingshu/shared';
import { useAdminSession } from '../../session/admin-session';
import {
  Button,
  DataTable,
  DateRange,
  EmptyState,
  OpsEntityCell,
  PageContainer,
  Pagination,
  SelectInput,
  Text,
  TextInput,
  type DataTableColumn,
  type DateRangeValue,
} from '@lingshu/ui';
import { adminAuditApi } from '../../api/audit-logs-api';
import { AuditLogDetailModal } from './AuditLogDetailModal';

function shanghaiDate(offsetDays: number): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  const utc = Date.UTC(pick('year'), pick('month') - 1, pick('day') + offsetDays);
  return new Date(utc).toISOString().slice(0, 10);
}

function defaultRange(): DateRangeValue {
  return { from: shanghaiDate(-6), to: shanghaiDate(0) };
}

function formatAuditTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`;
}

const ACTION_OPTIONS = [
  { value: '', label: '全部动作' },
  ...Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })),
];

export function AuditLogsPage() {
  const session = useAdminSession();
  const [q, setQ] = useState('');
  const [draftQ, setDraftQ] = useState('');
  const [action, setAction] = useState('');
  const [range, setRange] = useState<DateRangeValue>(defaultRange);
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);

  const allTime = !range.from && !range.to;
  const list = useQuery({
    queryKey: ['admin-audit-logs', session.user?.id, q, action, range, page],
    queryFn: () =>
      adminAuditApi.list({
        q: q || undefined,
        action: action || undefined,
        allTime,
        from: range.from ? `${range.from}T00:00:00+08:00` : undefined,
        to: range.to ? `${range.to}T23:59:59.999+08:00` : undefined,
        page,
      }),
  });
  const detail = useQuery({
    queryKey: ['admin-audit-log', session.user?.id, detailId],
    queryFn: () => adminAuditApi.getDetail(detailId!),
    enabled: Boolean(detailId),
  });

  const columns: readonly DataTableColumn<AuditLogListItemDto>[] = useMemo(
    () => [
      {
        key: 'time',
        header: '时间',
        cell: (row) => <Text size="label" mono>{formatAuditTime(row.createdAt)}</Text>,
      },
      {
        key: 'action',
        header: '动作',
        cell: (row) => (
          <OpsEntityCell markName={row.actionLabel} name={row.actionLabel} sub={row.actionCode ?? row.action} />
        ),
      },
      {
        key: 'actor',
        header: '操作人',
        cell: (row) => <OpsEntityCell markName={row.actor.name} name={row.actor.name} sub={row.actor.id} />,
      },
      {
        key: 'tenant',
        header: '商家',
        cell: (row) => <OpsEntityCell markName={row.tenant.name} name={row.tenant.name} sub={row.tenant.id} />,
      },
      {
        key: 'target',
        header: '对象',
        cell: (row) => <OpsEntityCell markName={row.target.name} name={row.target.name} sub={row.target.id} />,
      },
      {
        key: 'ops',
        header: '操作',
        sticky: 'right',
        cell: (row) => (
          <Button type="button" variant="text" size="sm" onClick={() => setDetailId(row.id)}>
            查看详情
          </Button>
        ),
      },
    ],
    [],
  );

  const clearFilters = () => {
    setDraftQ('');
    setQ('');
    setAction('');
    setRange(defaultRange());
    setPage(1);
  };

  return (
    <PageContainer
      title="审计日志"
      width="workspace"
      actions={
        <Button type="button" variant="secondary" onClick={() => void list.refetch()}>
          刷新
        </Button>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <TextInput
          name="q"
          autoComplete="off"
          value={draftQ}
          onChange={(event) => setDraftQ(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              setQ(draftQ.trim());
              setPage(1);
            }
          }}
          placeholder="搜索商家、操作人、对象或追踪号"
          aria-label="搜索商家、操作人、对象或追踪号"
        />
        <SelectInput
          value={action}
          onValueChange={(value) => {
            setAction(value);
            setPage(1);
          }}
          options={ACTION_OPTIONS}
          aria-label="动作"
        />
        <DateRange
          value={range}
          onChange={(next) => {
            setRange(next);
            setPage(1);
          }}
          ariaLabel="时间范围"
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setQ(draftQ.trim());
            setPage(1);
          }}
        >
          搜索
        </Button>
      </div>

      {list.isPending ? (
        <DataTable
          label="正在加载审计记录"
          columns={columns}
          rows={[]}
          getRowKey={(row) => row.id}
          loading
        />
      ) : list.isError ? (
        <EmptyState title="审计记录加载失败，请重试。" actionLabel="重试" onAction={() => void list.refetch()} />
      ) : (list.data?.items.length ?? 0) === 0 ? (
        list.data?.hasAny ? (
          <EmptyState title="没有符合条件的记录" actionLabel="清除筛选" onAction={clearFilters} />
        ) : (
          <EmptyState title="还没有审计记录" description="敏感操作发生后，记录会出现在这里。" />
        )
      ) : (
        <>
          <DataTable
            label="审计日志"
            columns={columns}
            rows={list.data?.items ?? []}
            getRowKey={(row) => row.id}
          />
          <Pagination
            page={page}
            pageSize={20}
            total={list.data?.pagination.total ?? 0}
            onPageChange={setPage}
          />
        </>
      )}

      <AuditLogDetailModal
        open={Boolean(detailId)}
        detail={detail.data ?? null}
        onClose={() => setDetailId(null)}
      />
    </PageContainer>
  );
}
