import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TenantId } from '@lingshu/shared';
import {
  Button,
  CreditBucketRatioBar,
  DataTable,
  InlineCallout,
  OpsKvRow,
  OpsStatsStrip,
  PageSkeleton,
  ScrollArea,
  StatusBadge,
  Tabs,
  Text,
  type CreditBucketSegment,
  type DataTableColumn,
} from '@lingshu/ui';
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

const BUCKET_HUE: Readonly<Record<string, CreditBucketSegment['hue']>> = {
  GIFT: 'turquoise',
  SUBSCRIPTION: 'blue',
  TOPUP: 'wathet',
  COMPENSATION: 'orange',
  CUSTOM: 'orange',
};

/** 租户详情「算力积分」Tab：对齐原型 opStats + 桶占比 + 调账/校准 + 账本明细子 Tab */
export function AdminTenantCreditPanel(props: AdminTenantCreditPanelProps) {
  const [summary, setSummary] = useState<AdminCreditSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'buckets' | 'ledger' | 'holds'>('buckets');

  const [buckets, setBuckets] = useState<readonly AdminCreditBucketDto[]>([]);
  const [ledgers, setLedgers] = useState<readonly AdminCreditLedgerDto[]>([]);
  const [holds, setHolds] = useState<readonly AdminCreditHoldDto[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);
  const summaryReqSeqRef = useRef(0);
  const subReqSeqRef = useRef(0);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [calibrateOpen, setCalibrateOpen] = useState(false);

  const loadSummary = useCallback(async () => {
    const seq = ++summaryReqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminCreditApi.getAccountSummary(props.tenantId);
      if (seq !== summaryReqSeqRef.current) return;
      setSummary(res);
    } catch (err) {
      if (seq !== summaryReqSeqRef.current) return;
      setError(err instanceof ApiHttpError ? err.message : '加载租户积分概览失败');
    } finally {
      if (seq === summaryReqSeqRef.current) setLoading(false);
    }
  }, [props.tenantId]);

  const loadSubTab = useCallback(async () => {
    const seq = ++subReqSeqRef.current;
    setSubLoading(true);
    setSubError(null);
    try {
      if (subTab === 'buckets') {
        const res = await adminCreditApi.listBuckets({
          tenantId: props.tenantId,
          sortBy: 'deduction_order',
          page: 1,
          pageSize: 30,
        });
        if (seq !== subReqSeqRef.current) return;
        setBuckets(res.items);
      } else if (subTab === 'ledger') {
        const res = await adminCreditApi.listLedger({
          tenantId: props.tenantId,
          page: 1,
          pageSize: 30,
        });
        if (seq !== subReqSeqRef.current) return;
        setLedgers(res.items);
      } else {
        const res = await adminCreditApi.listHolds({
          tenantId: props.tenantId,
          page: 1,
          pageSize: 30,
        });
        if (seq !== subReqSeqRef.current) return;
        setHolds(res.items);
      }
    } catch (err) {
      if (seq !== subReqSeqRef.current) return;
      setSubError(err instanceof ApiHttpError ? err.message : '加载账本明细失败');
    } finally {
      if (seq === subReqSeqRef.current) setSubLoading(false);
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

  const ratioSegments = useMemo(() => {
    const totals = new Map<string, number>();
    for (const b of buckets) {
      if (b.status !== 'ACTIVE' || b.remainingPoints <= 0) continue;
      totals.set(b.bucketCategory, (totals.get(b.bucketCategory) ?? 0) + b.remainingPoints);
    }
    return Array.from(totals.entries()).map(([cat, points]) => ({
      key: cat,
      label: ADMIN_BUCKET_CATEGORY_META[cat as keyof typeof ADMIN_BUCKET_CATEGORY_META]?.label ?? cat,
      points,
      hue: BUCKET_HUE[cat] ?? 'blue',
    }));
  }, [buckets]);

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
        cell: (r) => (
          <StatusBadge tone={ADMIN_LEDGER_ENTRY_META[r.entryType].tone}>
            {ADMIN_LEDGER_ENTRY_META[r.entryType].label}
          </StatusBadge>
        ),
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
        cell: (r) => (
          <StatusBadge tone={ADMIN_HOLD_STATUS_META[r.status].tone}>
            {ADMIN_HOLD_STATUS_META[r.status].label}
          </StatusBadge>
        ),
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
    return (
      <InlineCallout tone="error">
        <span>{error ?? '加载租户积分概览失败'}</span>{' '}
        <Button type="button" size="sm" variant="link" onClick={() => void loadSummary()}>
          重试
        </Button>
      </InlineCallout>
    );
  }

  const activeBuckets = buckets.filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0);

  return (
    <div className="admin-ops space-y-1">
      {summary.status === 'FROZEN' ? (
        <InlineCallout tone="error">
          积分账户已冻结{summary.frozenReason ? `：${summary.frozenReason}` : ''}
        </InlineCallout>
      ) : null}

      <OpsStatsStrip
        ariaLabel="算力积分关键指标"
        items={[
          {
            key: 'net',
            label: '净可用积分',
            value: summary.signedNetAvailablePoints.toLocaleString(),
          },
          {
            key: 'held',
            label: '在途冻结',
            value: summary.heldPoints.toLocaleString(),
          },
          {
            key: 'overdraft',
            label: '透支负债',
            value: summary.overdraftPoints.toLocaleString(),
          },
          {
            key: 'expiring',
            label: '7日临期',
            value: summary.expiringWithin7DaysPoints.toLocaleString(),
          },
        ]}
      />

      <section className="admin-ops-block">
        <h3>活跃积分桶构成（扣减顺位：结转 → 月赠 → 加油包）</h3>
        <CreditBucketRatioBar
          hideHeader
          ariaLabel="活跃积分桶占比"
          totalPoints={summary.availablePoints}
          unitLabel="积分"
          segments={ratioSegments}
        />
      </section>

      {props.canAdjust ? (
        <div className="admin-ops-end-ops">
          <Button type="button" size="sm" variant="secondary" onClick={() => setAdjustOpen(true)}>
            人工调账
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setCalibrateOpen(true)}>
            校准余额
          </Button>
          <Button
            type="button"
            size="sm"
            variant="text"
            onClick={() => setFreezeOpen(true)}
          >
            {summary.status === 'ACTIVE' ? '冻结积分账户' : '解冻积分账户'}
          </Button>
        </div>
      ) : null}

      <section className="admin-ops-block">
        <h3>账本明细</h3>
        <Tabs
          ariaLabel="账本明细切换"
          value={subTab}
          onChange={(v) => setSubTab(v as 'buckets' | 'ledger' | 'holds')}
          items={[
            { value: 'buckets', label: '活跃分桶' },
            { value: 'ledger', label: '变动流水（含财务口径）' },
            { value: 'holds', label: '在途冻结' },
          ]}
        />

        {subError ? (
          <InlineCallout tone="error">
            <span>{subError}</span>{' '}
            <Button type="button" size="sm" variant="link" onClick={() => void loadSubTab()}>
              重试
            </Button>
          </InlineCallout>
        ) : subTab === 'buckets' ? (
          subLoading ? (
            <PageSkeleton variant="detail" label="正在加载分桶" />
          ) : activeBuckets.length === 0 ? (
            <Text size="label" tone="muted">该租户暂无活跃积分桶</Text>
          ) : (
            <div>
              {activeBuckets.map((b) => {
                const catLabel =
                  ADMIN_BUCKET_CATEGORY_META[b.bucketCategory]?.label ?? b.bucketCategory;
                const expiry = b.expiresAt
                  ? `${formatAdminDateTime(b.expiresAt)} 到期`
                  : '长期有效';
                return (
                  <OpsKvRow
                    key={b.id}
                    label={`${catLabel} · ${expiry}`}
                    value={`${b.remainingPoints.toLocaleString()} 积分`}
                    mono
                  />
                );
              })}
            </div>
          )
        ) : (
          <ScrollArea ariaLabel="租户积分明细表" orientation="horizontal">
            {subTab === 'ledger' ? (
              <DataTable
                label="变动流水"
                columns={ledgerCols}
                rows={ledgers}
                getRowKey={(r) => r.id}
                loading={subLoading}
                emptyText="该租户暂无变动流水"
              />
            ) : (
              <DataTable
                label="在途冻结"
                columns={holdCols}
                rows={holds}
                getRowKey={(r) => r.id}
                loading={subLoading}
                emptyText="该租户暂无在途冻结记录"
              />
            )}
          </ScrollArea>
        )}
      </section>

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
