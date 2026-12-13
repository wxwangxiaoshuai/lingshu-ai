import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TenantId } from '@lingshu/shared';
import {
  Button,
  CreditBucketRatioBar,
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  InlineCallout,
  PageSkeleton,
  ScrollArea,
  StatusBadge,
  Surface,
  Tabs,
  Tag,
  Text,
  type CreditBucketSegment,
  type DataTableColumn,
} from '@lingshu/ui';
import { MoreHorizontal } from 'lucide-react';
import {
  adminCreditApi,
  formatMicrosToYuan,
  type AdminCreditBucketDto,
  type AdminCreditHoldDto,
  type AdminCreditLedgerDto,
  type AdminCreditSummaryDto,
} from '../../api/credit-api';
import { ApiHttpError } from '../../api-client';
import {
  ADMIN_BUCKET_CATEGORY_META,
  ADMIN_BUCKET_STATUS_META,
  ADMIN_HOLD_STATUS_META,
  ADMIN_LEDGER_ENTRY_META,
  formatAdminDateTime,
} from './credit-labels';
import { AdjustCreditsModal, CalibrateBalanceModal, FreezeAccountModal } from './AdminCreditActionModals';

export interface AdminTenantCreditPanelProps {
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly canAdjust: boolean;
  readonly onMutated?: () => void;
}

/** 嵌入「租户管理」详情抽屉的单租户算力积分面板（方案 A 收拢） */
export function AdminTenantCreditPanel(props: AdminTenantCreditPanelProps) {
  const [summary, setSummary] = useState<AdminCreditSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'buckets' | 'ledger' | 'holds'>('buckets');

  const [buckets, setBuckets] = useState<readonly AdminCreditBucketDto[]>([]);
  const [ledgers, setLedgers] = useState<readonly AdminCreditLedgerDto[]>([]);
  const [holds, setHolds] = useState<readonly AdminCreditHoldDto[]>([]);
  const [subLoading, setSubLoading] = useState(false);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [calibrateOpen, setCalibrateOpen] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminCreditApi.getAccountSummary(props.tenantId);
      setSummary(res);
    } catch (err) {
      setError(err instanceof ApiHttpError ? err.message : '加载租户积分概览失败');
    } finally {
      setLoading(false);
    }
  }, [props.tenantId]);

  const loadSubTab = useCallback(async () => {
    setSubLoading(true);
    try {
      if (subTab === 'buckets') {
        const res = await adminCreditApi.listBuckets({
          tenantId: props.tenantId,
          sortBy: 'deduction_order',
          page: 1,
          pageSize: 30,
        });
        setBuckets(res.items);
      } else if (subTab === 'ledger') {
        const res = await adminCreditApi.listLedger({
          tenantId: props.tenantId,
          page: 1,
          pageSize: 30,
        });
        setLedgers(res.items);
      } else {
        const res = await adminCreditApi.listHolds({
          tenantId: props.tenantId,
          page: 1,
          pageSize: 30,
        });
        setHolds(res.items);
      }
    } finally {
      setSubLoading(false);
    }
  }, [props.tenantId, subTab]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadSubTab();
  }, [loadSubTab]);

  const refreshAll = useCallback(() => {
    void loadSummary();
    void loadSubTab();
    props.onMutated?.();
  }, [loadSummary, loadSubTab, props]);

  const bucketCols = useMemo<readonly DataTableColumn<AdminCreditBucketDto>[]>(
    () => [
      {
        key: 'cat',
        header: '类型',
        cell: (r) => <Tag tone={ADMIN_BUCKET_CATEGORY_META[r.bucketCategory].tone}>{ADMIN_BUCKET_CATEGORY_META[r.bucketCategory].label}</Tag>,
      },
      {
        key: 'priority',
        header: '优先级',
        numeric: true,
        cell: (r) => <Text size="label" mono>{r.priority}</Text>,
      },
      {
        key: 'points',
        header: '剩余 / 总额',
        numeric: true,
        cell: (r) => <Text size="label" mono>{r.remainingPoints.toLocaleString()} / {r.totalPoints.toLocaleString()}</Text>,
      },
      {
        key: 'status',
        header: '状态',
        cell: (r) => <StatusBadge tone={ADMIN_BUCKET_STATUS_META[r.status].tone}>{ADMIN_BUCKET_STATUS_META[r.status].label}</StatusBadge>,
      },
      {
        key: 'expires',
        header: '到期时间',
        cell: (r) => <Text size="label" mono>{formatAdminDateTime(r.expiresAt)}</Text>,
      },
    ],
    [],
  );

  const ledgerCols = useMemo<readonly DataTableColumn<AdminCreditLedgerDto>[]>(
    () => [
      {
        key: 'time',
        header: '时间',
        cell: (r) => <Text size="label" mono>{formatAdminDateTime(r.createdAt)}</Text>,
      },
      {
        key: 'type',
        header: '类型',
        cell: (r) => <StatusBadge tone={ADMIN_LEDGER_ENTRY_META[r.entryType].tone}>{ADMIN_LEDGER_ENTRY_META[r.entryType].label}</StatusBadge>,
      },
      {
        key: 'delta',
        header: '点数变动',
        numeric: true,
        align: 'right',
        cell: (r) => (
          <Text size="label" weight="semibold" mono tone={r.deltaPoints > 0 ? 'success' : 'default'}>
            {r.deltaPoints > 0 ? `+${r.deltaPoints.toLocaleString()}` : r.deltaPoints.toLocaleString()}
          </Text>
        ),
      },
      {
        key: 'cost',
        header: '成本 / 收入',
        numeric: true,
        align: 'right',
        cell: (r) => (
          <Text size="label" mono tone="muted">
            {formatMicrosToYuan(r.costCnyMicros)} / {formatMicrosToYuan(r.revenueCnyMicros)}
          </Text>
        ),
      },
      {
        key: 'allocs',
        header: '分摊明细',
        cell: (r) =>
          r.allocations.length === 0 ? (
            <Text size="label" tone="subtle">—</Text>
          ) : (
            <div className="space-y-0.5">
              {r.allocations.map((a) => (
                <Text key={a.id} as="div" size="label" mono tone="muted">
                  {a.bucketId} ({a.deltaPoints > 0 ? `+${a.deltaPoints}` : a.deltaPoints} · {formatMicrosToYuan(a.unitValueMicros)}/点)
                </Text>
              ))}
            </div>
          ),
      },
    ],
    [],
  );

  const holdCols = useMemo<readonly DataTableColumn<AdminCreditHoldDto>[]>(
    () => [
      {
        key: 'id',
        header: '冻结单号',
        cell: (r) => <Text size="label" mono>{r.id}</Text>,
      },
      {
        key: 'status',
        header: '状态',
        cell: (r) => <StatusBadge tone={ADMIN_HOLD_STATUS_META[r.status].tone}>{ADMIN_HOLD_STATUS_META[r.status].label}</StatusBadge>,
      },
      {
        key: 'points',
        header: '预估 / 实扣',
        numeric: true,
        cell: (r) => (
          <Text size="label" mono>
            {r.estimatedPoints.toLocaleString()} / {r.actualPoints === null ? '—' : r.actualPoints.toLocaleString()}
          </Text>
        ),
      },
      {
        key: 'expires',
        header: '超时截止',
        cell: (r) => <Text size="label" mono>{formatAdminDateTime(r.expiresAt)}</Text>,
      },
    ],
    [],
  );

  if (loading) {
    return <PageSkeleton variant="detail" label="正在加载算力积分资产" />;
  }

  if (error || !summary) {
    return <InlineCallout tone="error">{error ?? '加载租户积分概览失败'}</InlineCallout>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge tone={summary.status === 'FROZEN' ? 'red' : 'green'}>
          积分账户：{summary.status === 'FROZEN' ? '已冻结' : '正常'}
        </StatusBadge>
        {props.canAdjust ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="primary" onClick={() => setAdjustOpen(true)}>
              人工调账
            </Button>
            <Button
              type="button"
              size="sm"
              variant={summary.status === 'ACTIVE' ? 'danger-outline' : 'secondary'}
              onClick={() => setFreezeOpen(true)}
            >
              {summary.status === 'ACTIVE' ? '冻结积分账户' : '解冻积分账户'}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="secondary" aria-label="更多积分操作">
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setCalibrateOpen(true)}>
                  校准余额
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>

      {summary.status === 'FROZEN' && summary.frozenReason ? (
        <InlineCallout tone="error">积分冻结原因：{summary.frozenReason}</InlineCallout>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Surface tone="selected" radius="md" padding="sm" className="space-y-1">
          <Text size="label" tone="muted">净可用积分</Text>
          <Text as="div" size="heading" weight="semibold" mono tone={summary.signedNetAvailablePoints < 0 ? 'danger' : 'default'}>
            {summary.signedNetAvailablePoints.toLocaleString()}
          </Text>
        </Surface>
        <Surface tone="subtle" radius="md" padding="sm" className="space-y-1">
          <Text size="label" tone="muted">桶内剩余</Text>
          <Text as="div" size="heading" weight="semibold" mono>{summary.availablePoints.toLocaleString()}</Text>
        </Surface>
        <Surface tone="subtle" radius="md" padding="sm" className="space-y-1">
          <Text size="label" tone="muted">在途冻结</Text>
          <Text as="div" size="heading" weight="semibold" mono>{summary.heldPoints.toLocaleString()}</Text>
        </Surface>
        <Surface tone="subtle" radius="md" padding="sm" className="space-y-1">
          <Text size="label" tone="muted">透支负债</Text>
          <Text as="div" size="heading" weight="semibold" mono tone={summary.overdraftPoints > 0 ? 'danger' : 'default'}>
            {summary.overdraftPoints.toLocaleString()}
          </Text>
        </Surface>
      </div>

      <Surface tone="plain" border="outline" radius="md" padding="md">
        <CreditBucketRatioBar
          ariaLabel="活跃积分桶占比"
          totalPoints={summary.availablePoints}
          unitLabel="点"
          segments={(() => {
            const totals = new Map<string, number>();
            for (const b of buckets) {
              if (b.status !== 'ACTIVE' || b.remainingPoints <= 0) continue;
              totals.set(b.bucketCategory, (totals.get(b.bucketCategory) ?? 0) + b.remainingPoints);
            }
            const hues: readonly CreditBucketSegment['hue'][] = ['blue', 'turquoise', 'wathet', 'orange'];
            return Array.from(totals.entries()).map(([cat, points], idx) => ({
              key: cat,
              label:
                ADMIN_BUCKET_CATEGORY_META[cat as keyof typeof ADMIN_BUCKET_CATEGORY_META]?.label ?? cat,
              points,
              hue: hues[idx % hues.length] ?? 'blue',
            }));
          })()}
        />
      </Surface>

      <Tabs
        ariaLabel="单租户积分明细切换"
        value={subTab}
        onChange={(v) => setSubTab(v as 'buckets' | 'ledger' | 'holds')}
        items={[
          { value: 'buckets', label: '积分桶' },
          { value: 'ledger', label: '变动流水' },
          { value: 'holds', label: '在途冻结' },
        ]}
      />

      <ScrollArea ariaLabel="租户积分明细表" orientation="horizontal">
        {subTab === 'buckets' ? (
          <DataTable
            label="租户积分桶"
            columns={bucketCols}
            rows={buckets}
            getRowKey={(r) => r.id}
            loading={subLoading}
            emptyText="该租户暂无积分桶"
          />
        ) : subTab === 'ledger' ? (
          <DataTable
            label="租户变动流水"
            columns={ledgerCols}
            rows={ledgers}
            getRowKey={(r) => r.id}
            loading={subLoading}
            emptyText="该租户暂无变动流水"
          />
        ) : (
          <DataTable
            label="租户在途冻结"
            columns={holdCols}
            rows={holds}
            getRowKey={(r) => r.id}
            loading={subLoading}
            emptyText="该租户暂无在途冻结记录"
          />
        )}
      </ScrollArea>

      {props.canAdjust ? (
        <>
          <AdjustCreditsModal
            open={adjustOpen}
            tenantId={props.tenantId}
            tenantName={props.tenantName}
            summary={summary}
            onOpenChange={setAdjustOpen}
            onRefreshSummary={loadSummary}
            onSucceeded={refreshAll}
          />
          <FreezeAccountModal
            open={freezeOpen}
            tenantId={props.tenantId}
            tenantName={props.tenantName}
            currentStatus={summary.status}
            onOpenChange={setFreezeOpen}
            onSucceeded={refreshAll}
          />
          <CalibrateBalanceModal
            open={calibrateOpen}
            tenantId={props.tenantId}
            tenantName={props.tenantName}
            onOpenChange={setCalibrateOpen}
            onSucceeded={refreshAll}
          />
        </>
      ) : null}
    </div>
  );
}
