import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import type { CreditBucketCategory, CreditBucketStatus, CreditLedgerEntryType, StoreId } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  Button,
  Card,
  ChartDistributionBar,
  ChartTrend,
  DataTable,
  DateRange,
  EmptyState,
  InlineCallout,
  PageSkeleton,
  Pagination,
  Progress,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Tabs,
  Tag,
  Text,
  Tooltip,
  TooltipProvider,
  type ChartDistributionSegment,
  type DataTableColumn,
  type DateRangeValue,
} from '@lingshu/ui';
import {
  merchantCreditApi,
  type MerchantCreditBucketDto,
  type MerchantCreditLedgerDto,
  type MerchantCreditSummaryDto,
  type MerchantCreditTrendDto,
} from '../../api/credit-api';
import { MerchantApiError } from '../../api-client';
import { useMerchantSession } from '../../session/merchant-session';
import { canBuyCreditPackStatus } from '../../layout/subscription-banner';
import {
  BUCKET_CATEGORY_META,
  BUCKET_CATEGORY_OPTIONS,
  BUCKET_STATUS_META,
  BUCKET_STATUS_OPTIONS,
  formatBucketSourceForMerchant,
  formatDateOnly,
  formatDateTime,
  formatMeterKeyForMerchant,
  getBucketCarryoverHint,
  isExpiringWithinDays,
  LEDGER_ENTRY_META,
  LEDGER_ENTRY_OPTIONS,
  MERCHANT_METER_OPTIONS,
} from './credit-labels';
import { MerchantLedgerDetailDrawer } from './MerchantLedgerDetailDrawer';
import {
  SubscriptionActionDrawers,
  type SubscriptionDrawerAction,
} from './SubscriptionActionDrawers';
import { SubscriptionOverviewCard } from './SubscriptionOverviewCard';

const DEFAULT_PAGE_SIZE = 10;

export function MerchantBillingPage() {
  const navigate = useNavigate();
  const { user, tenant, stores, subscriptionView, refreshSubscription } = useMerchantSession();
  const canManageBilling = Boolean(user && hasPermission(user.role, 'billing.manage'));
  const canBuyCreditPack = canBuyCreditPackStatus(subscriptionView?.subscription.status);
  const isMultiStore = stores.length > 1;
  const storeNameMap = useMemo(() => new Map(stores.map((s) => [s.id, s.name])), [stores]);
  const [requestedAction, setRequestedAction] = useState<SubscriptionDrawerAction>(null);

  const [summary, setSummary] = useState<MerchantCreditSummaryDto | null>(null);
  const [trendDays, setTrendDays] = useState<'7' | '30'>('7');
  const [trend, setTrend] = useState<MerchantCreditTrendDto | null>(null);
  /** 独立于下方筛选表的全量活跃积分桶，专供「活跃积分桶构成」占比图使用（P1-03） */
  const [activeBucketsForChart, setActiveBucketsForChart] = useState<readonly MerchantCreditBucketDto[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'buckets' | 'ledger'>('buckets');

  // 积分构成筛选态
  const [bucketCategory, setBucketCategory] = useState<string>('all');
  const [bucketStatus, setBucketStatus] = useState<string>('ACTIVE');
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [bucketPage, setBucketPage] = useState(1);
  const [bucketPageSize, setBucketPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [buckets, setBuckets] = useState<readonly MerchantCreditBucketDto[]>([]);
  const [bucketsTotal, setBucketsTotal] = useState(0);
  const [bucketsLoading, setBucketsLoading] = useState(false);
  const [bucketsError, setBucketsError] = useState<string | null>(null);

  // 变动流水筛选态
  const [ledgerType, setLedgerType] = useState<string>('all');
  const [ledgerMeter, setLedgerMeter] = useState<string>('all');
  const [ledgerStore, setLedgerStore] = useState<string>('all');
  const [ledgerRange, setLedgerRange] = useState<DateRangeValue>({ from: null, to: null });
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [ledgers, setLedgers] = useState<readonly MerchantCreditLedgerDto[]>([]);
  const [ledgersTotal, setLedgersTotal] = useState(0);
  const [ledgersLoading, setLedgersLoading] = useState(false);
  const [ledgersError, setLedgersError] = useState<string | null>(null);
  const [selectedLedger, setSelectedLedger] = useState<MerchantCreditLedgerDto | null>(null);

  const loadSummaryAndTrend = useCallback(async (days: 7 | 30) => {
    setInitError(null);
    try {
      const [sumRes, trendRes, activeBucketsRes] = await Promise.all([
        merchantCreditApi.getSummary(),
        merchantCreditApi.getUsageTrend(days),
        merchantCreditApi.listBuckets({ page: 1, pageSize: 100, status: 'ACTIVE' }),
      ]);
      setSummary(sumRes);
      setTrend(trendRes);
      setActiveBucketsForChart(activeBucketsRes.items);
    } catch (err) {
      setInitError(err instanceof MerchantApiError ? err.message : '加载算力积分概览失败，请稍后重试');
    } finally {
      setLoadingInit(false);
    }
  }, []);

  const loadBuckets = useCallback(async () => {
    setBucketsLoading(true);
    setBucketsError(null);
    try {
      const res = await merchantCreditApi.listBuckets({
        page: bucketPage,
        pageSize: bucketPageSize,
        bucketCategory: bucketCategory === 'all' ? undefined : (bucketCategory as CreditBucketCategory),
        status: expiringOnly ? 'ACTIVE' : bucketStatus === 'all' ? undefined : (bucketStatus as CreditBucketStatus),
        expiringWithinDays: expiringOnly ? 7 : undefined,
      });
      setBuckets(res.items);
      setBucketsTotal(res.pagination.total);
    } catch (err) {
      setBucketsError(err instanceof MerchantApiError ? err.message : '加载积分构成失败');
    } finally {
      setBucketsLoading(false);
    }
  }, [bucketPage, bucketPageSize, bucketCategory, bucketStatus, expiringOnly]);

  const loadLedgers = useCallback(async () => {
    setLedgersLoading(true);
    setLedgersError(null);
    try {
      const res = await merchantCreditApi.listLedger({
        page: ledgerPage,
        pageSize: ledgerPageSize,
        entryType: ledgerType === 'all' ? undefined : (ledgerType as CreditLedgerEntryType),
        meterKey: ledgerMeter === 'all' ? undefined : ledgerMeter,
        storeId: isMultiStore && ledgerStore !== 'all' ? (ledgerStore as StoreId) : undefined,
        from: ledgerRange.from ?? undefined,
        to: ledgerRange.to ?? undefined,
      });
      setLedgers(res.items);
      setLedgersTotal(res.pagination.total);
    } catch (err) {
      setLedgersError(err instanceof MerchantApiError ? err.message : '加载变动流水失败');
    } finally {
      setLedgersLoading(false);
    }
  }, [ledgerPage, ledgerPageSize, ledgerType, ledgerMeter, ledgerStore, ledgerRange, isMultiStore]);

  useEffect(() => {
    void refreshSubscription();
  }, [refreshSubscription]);

  useEffect(() => {
    void loadSummaryAndTrend(trendDays === '30' ? 30 : 7);
  }, [loadSummaryAndTrend, trendDays]);

  useEffect(() => {
    void loadBuckets();
  }, [loadBuckets]);

  useEffect(() => {
    if (activeTab === 'ledger') void loadLedgers();
  }, [activeTab, loadLedgers]);

  const distributionSegments = useMemo<readonly ChartDistributionSegment[]>(() => {
    const totals = new Map<CreditBucketCategory, number>();
    for (const b of activeBucketsForChart) {
      if (b.status !== 'ACTIVE' || b.remainingPoints <= 0) continue;
      totals.set(b.bucketCategory, (totals.get(b.bucketCategory) ?? 0) + b.remainingPoints);
    }
    return Array.from(totals.entries()).map(([cat, value]) => ({
      key: cat,
      label: BUCKET_CATEGORY_META[cat].label,
      value,
      colorIndex: BUCKET_CATEGORY_META[cat].colorIndex,
    }));
  }, [activeBucketsForChart]);

  const bucketColumns = useMemo<readonly DataTableColumn<MerchantCreditBucketDto>[]>(
    () => [
      {
        key: 'rank',
        header: '扣减顺位',
        cell: (row) => {
          const idx = buckets.findIndex((b) => b.id === row.id);
          return row.status === 'ACTIVE' && idx >= 0 ? (
            <Tag tone="gray">#{(bucketPage - 1) * bucketPageSize + idx + 1}</Tag>
          ) : (
            <Text size="label" tone="subtle">—</Text>
          );
        },
      },
      {
        key: 'category',
        header: '积分类型',
        cell: (row) => {
          const meta = BUCKET_CATEGORY_META[row.bucketCategory];
          return <Tag tone={meta.tone}>{meta.label}</Tag>;
        },
      },
      {
        key: 'remaining',
        header: '剩余 / 总额（点）',
        cell: (row) => {
          const pct = row.totalPoints > 0 ? Math.round((row.remainingPoints / row.totalPoints) * 100) : 0;
          return (
            <div className="flex min-w-44 items-center gap-3">
              <div className="w-20">
                <Progress value={pct} aria-label={`${BUCKET_CATEGORY_META[row.bucketCategory].label}剩余比例`} />
              </div>
              <Text size="label" mono>
                {row.remainingPoints.toLocaleString()} / {row.totalPoints.toLocaleString()}
              </Text>
            </div>
          );
        },
      },
      {
        key: 'expiresAt',
        header: '到期时间',
        cell: (row) => (
          <div className="flex items-center gap-2">
            <Text size="label" mono>{formatDateOnly(row.expiresAt)}</Text>
            {row.status === 'ACTIVE' && isExpiringWithinDays(row.expiresAt, 7) ? (
              <Tag tone="orange">即将过期</Tag>
            ) : null}
          </div>
        ),
      },
      {
        key: 'refundable',
        header: '支持退回',
        cell: (row) => <Text size="label" tone="muted">{row.refundable ? '按约可退' : '不可退'}</Text>,
      },
      {
        key: 'status',
        header: '状态',
        cell: (row) => {
          const meta = BUCKET_STATUS_META[row.status];
          return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
        },
      },
      {
        key: 'source',
        header: '来源说明',
        cell: (row) => {
          const carryoverHint = getBucketCarryoverHint(row.sourceType);
          return (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Text size="label" tone="muted">
                  {formatBucketSourceForMerchant(row.sourceDomain, row.sourceRefId)}
                </Text>
                {carryoverHint.badge ? <Tag tone="turquoise">{carryoverHint.badge}</Tag> : null}
              </div>
              {carryoverHint.subtext ? (
                <Text as="div" size="label" tone="subtle">
                  {carryoverHint.subtext}
                </Text>
              ) : null}
            </div>
          );
        },
      },
    ],
    [bucketPage, buckets],
  );

  const ledgerColumns = useMemo<readonly DataTableColumn<MerchantCreditLedgerDto>[]>(() => {
    const cols: DataTableColumn<MerchantCreditLedgerDto>[] = [
      {
        key: 'createdAt',
        header: '变动时间',
        cell: (row) => <Text size="label" mono>{formatDateTime(row.createdAt)}</Text>,
      },
      {
        key: 'entryType',
        header: '变动类型',
        cell: (row) => {
          const meta = LEDGER_ENTRY_META[row.entryType];
          return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
        },
      },
      {
        key: 'meterKey',
        header: '业务动作',
        cell: (row) => <Text size="body">{formatMeterKeyForMerchant(row.meterKey)}</Text>,
      },
    ];
    if (isMultiStore) {
      cols.push({
        key: 'store',
        header: '门店',
        cell: (row) => (
          <Text size="label" tone="muted">
            {row.storeId ? (storeNameMap.get(row.storeId) ?? '指定门店') : '全门店共享'}
          </Text>
        ),
      });
    }
    cols.push(
      {
        key: 'deltaPoints',
        header: '点数变动',
        numeric: true,
        align: 'right',
        cell: (row) => (
          <Text size="body" weight="semibold" mono tone={row.deltaPoints > 0 ? 'success' : 'default'}>
            {row.deltaPoints > 0 ? `+${row.deltaPoints.toLocaleString()}` : row.deltaPoints.toLocaleString()}
          </Text>
        ),
      },
      {
        key: 'balanceAfter',
        header: '变动后余额',
        numeric: true,
        align: 'right',
        cell: (row) => <Text size="label" mono>{row.balanceAfterPoints.toLocaleString()}</Text>,
      },
      {
        key: 'allocations',
        header: '扣减明细',
        align: 'right',
        sticky: 'right',
        cell: (row) => (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => setSelectedLedger(row)}
          >
            {row.allocations.length > 1 ? `${row.allocations.length} 批积分扣减` : '查看明细'}
          </Button>
        ),
      },
    );
    return cols;
  }, [isMultiStore, storeNameMap]);

  if (loadingInit) {
    return <PageSkeleton variant="dashboard" label="正在加载算力积分与双账本概览" />;
  }

  if (initError || !summary) {
    return (
      <InlineCallout tone="error">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>算力积分概览加载失败：{initError ?? '请检查网络后重试'}</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void loadSummaryAndTrend(trendDays === '30' ? 30 : 7)}>
            重新加载
          </Button>
        </div>
      </InlineCallout>
    );
  }

  const telecomYuan = ((tenant?.telecomBalanceMicros ?? 0) / 1_000_000).toFixed(2);
  const storeOptions = [
    { value: 'all', label: '全部门店' },
    ...stores.map((s) => ({ value: s.id, label: s.name })),
  ];

  return (
    <TooltipProvider>
    <div className="space-y-5">
      <SubscriptionOverviewCard
        view={subscriptionView}
        canManage={canManageBilling}
        onOpenPricing={() => setRequestedAction('pricing')}
        onOpenUpgrade={() => setRequestedAction('upgrade')}
        onOpenRenewal={() => setRequestedAction('renewal')}
        onOpenCreditPack={() => setRequestedAction('credit-pack')}
        onOpenDowngrade={() => setRequestedAction('downgrade')}
        onCancelDowngrade={() => setRequestedAction('cancel-downgrade')}
        onOpenAdvisor={() => setRequestedAction('advisor')}
      />

      {summary.status === 'FROZEN' ? (
        <InlineCallout tone="error">
          积分账户已冻结：{summary.frozenReason || '账户存在风控异常'}。当前暂无法发起新的 AI 消耗任务，历史记录仍可查阅，请联系平台顾问处理。
        </InlineCallout>
      ) : null}

      {summary.overdraftPoints > 0 ? (
        <InlineCallout tone="error">
          当前存在 {summary.overdraftPoints.toLocaleString()} 点待补扣额度，下次套餐发放或充值将优先自动抵扣。
        </InlineCallout>
      ) : null}

      {summary.expiringWithin7DaysPoints > 0 ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              未来 7 天内将有 {summary.expiringWithin7DaysPoints.toLocaleString()} 点算力积分到期，系统会优先消耗临期额度。
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setActiveTab('buckets');
                setExpiringOnly(true);
                setBucketStatus('ACTIVE');
                setBucketPage(1);
              }}
            >
              查看临期积分
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {/* 双账本物理分区头（BR-02） */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="space-y-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Text as="h2" size="section" weight="semibold">算力积分账本</Text>
              <StatusBadge tone={summary.status === 'FROZEN' ? 'red' : 'green'}>
                {summary.status === 'FROZEN' ? '已冻结' : '正常'}
              </StatusBadge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void navigate('/settings/orders')}>
                查看历史订单
              </Button>
              {canManageBilling ? (
                canBuyCreditPack ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => setRequestedAction('credit-pack')}
                  >
                    购买加油包
                  </Button>
                ) : (
                  <Tooltip content="开通正式方案后即可随时按需补充能量点加油包。">
                    <span className="inline-flex">
                      <Button type="button" size="sm" variant="primary" disabled>
                        购买加油包
                      </Button>
                    </span>
                  </Tooltip>
                )
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Surface tone="selected" radius="md" padding="md" className="space-y-1">
              <Text size="label" tone="muted">净可用积分</Text>
              <Text
                as="div"
                size="heading"
                weight="semibold"
                mono
                tone={summary.signedNetAvailablePoints < 0 ? 'danger' : 'default'}
              >
                {summary.signedNetAvailablePoints.toLocaleString()}
              </Text>
              <Text size="label" tone="subtle">可直接发起 AI 任务</Text>
            </Surface>

            <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
              <Text size="label" tone="muted">桶内剩余总额</Text>
              <Text as="div" size="heading" weight="semibold" mono>
                {summary.availablePoints.toLocaleString()}
              </Text>
              <Text size="label" tone="subtle">活跃积分桶合计</Text>
            </Surface>

            <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
              <Text size="label" tone="muted">执行中暂扣</Text>
              <Text as="div" size="heading" weight="semibold" mono>
                {summary.heldPoints.toLocaleString()}
              </Text>
              <Text size="label" tone="subtle">任务完成后按实结算</Text>
            </Surface>

            <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
              <Text size="label" tone="muted">待补扣透支</Text>
              <Text
                as="div"
                size="heading"
                weight="semibold"
                mono
                tone={summary.overdraftPoints > 0 ? 'danger' : 'default'}
              >
                {summary.overdraftPoints.toLocaleString()}
              </Text>
              <Text size="label" tone="subtle">入账时优先自动抵扣</Text>
            </Surface>
          </div>
        </Card>

        <Card className="flex flex-col justify-between space-y-3 lg:col-span-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Text as="h2" size="section" weight="semibold">独立通讯余额</Text>
              <Tag tone="gray">外呼专用</Tag>
            </div>
            <Text as="div" size="heading" weight="semibold" mono>
              ¥{telecomYuan}
            </Text>
            <Text as="p" size="label" tone="muted">
              用于 AI 外呼与语音触达，与算力积分独立核算。明细账单数据接入中。
            </Text>
          </div>
        </Card>
      </div>

      {/* 趋势图与活跃桶构成 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text as="h3" size="body" weight="semibold">算力消耗与入账趋势</Text>
            <SegmentedControl
              aria-label="选择统计周期"
              value={trendDays}
              onValueChange={(v) => setTrendDays(v as '7' | '30')}
              options={[
                { value: '7', label: '近 7 天' },
                { value: '30', label: '近 30 天' },
              ]}
            />
          </div>
          <ChartTrend
            ariaLabel={`近 ${trendDays} 天算力消耗与入账趋势`}
            data={(trend?.points ?? []) as unknown as readonly Record<string, unknown>[]}
            xKey="date"
            series={[
              { key: 'consumedPoints', label: '每日消耗', colorIndex: 1 },
              { key: 'grantedPoints', label: '每日入账', colorIndex: 2, dashed: true },
            ]}
            emptyText={`近 ${trendDays} 天暂无算力积分变动`}
            valueFormatter={(n) => `${n.toLocaleString()} 点`}
          />
        </Card>

        <Card className="space-y-3 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <Text as="h3" size="body" weight="semibold">活跃积分桶构成</Text>
            <Text size="label" tone="muted" mono>共 {summary.availablePoints.toLocaleString()} 点</Text>
          </div>
          <ChartDistributionBar
            ariaLabel="活跃积分桶构成"
            segments={distributionSegments}
            unit=" 点"
            emptyText="暂无活跃积分构成"
          />
          <Text as="p" size="label" tone="subtle">
            系统默认按优先级从高到低、临近到期优先的原则自动扣减。
          </Text>
        </Card>
      </div>

      {/* 积分构成 / 变动流水 */}
      <Card className="space-y-4">
        <Tabs
          ariaLabel="算力积分明细切换"
          value={activeTab}
          onChange={(v) => setActiveTab(v as 'buckets' | 'ledger')}
          items={[
            { value: 'buckets', label: '积分构成' },
            { value: 'ledger', label: '变动流水' },
          ]}
        />

        {activeTab === 'buckets' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="w-40">
                <SelectInput
                  aria-label="按积分类型筛选"
                  value={bucketCategory}
                  onValueChange={(v) => {
                    setBucketCategory(v);
                    setBucketPage(1);
                  }}
                  options={BUCKET_CATEGORY_OPTIONS}
                />
              </div>
              <div className="w-36">
                <SelectInput
                  aria-label="按积分桶状态筛选"
                  value={expiringOnly ? 'ACTIVE' : bucketStatus}
                  disabled={expiringOnly}
                  onValueChange={(v) => {
                    setBucketStatus(v);
                    setBucketPage(1);
                  }}
                  options={BUCKET_STATUS_OPTIONS}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant={expiringOnly ? 'primary' : 'secondary'}
                onClick={() => {
                  setExpiringOnly((prev) => !prev);
                  setBucketPage(1);
                }}
              >
                仅看 7 天内临期
              </Button>
            </div>

            {!bucketsLoading && !bucketsError && buckets.length === 0 ? (
              <EmptyState
                title="暂无算力积分记录"
                description="开通套餐或获赠体验额度后，可在此查看余额构成与消耗明细。"
              />
            ) : (
              <DataTable
                label="算力积分构成列表"
                columns={bucketColumns}
                rows={buckets}
                getRowKey={(r) => r.id}
                loading={bucketsLoading}
                error={bucketsError ?? undefined}
                onRetry={() => void loadBuckets()}
              />
            )}

            {bucketsTotal > 0 ? (
              <Pagination
                aria-label="积分构成分页"
                page={bucketPage}
                pageSize={bucketPageSize}
                total={bucketsTotal}
                onPageChange={setBucketPage}
                onPageSizeChange={(next) => {
                  setBucketPageSize(next);
                  setBucketPage(1);
                }}
              />
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="w-40">
                <SelectInput
                  aria-label="按变动类型筛选"
                  value={ledgerType}
                  onValueChange={(v) => {
                    setLedgerType(v);
                    setLedgerPage(1);
                  }}
                  options={LEDGER_ENTRY_OPTIONS}
                />
              </div>
              <div className="w-44">
                <SelectInput
                  aria-label="按业务动作筛选"
                  value={ledgerMeter}
                  onValueChange={(v) => {
                    setLedgerMeter(v);
                    setLedgerPage(1);
                  }}
                  options={MERCHANT_METER_OPTIONS}
                />
              </div>
              {isMultiStore ? (
                <div className="w-40">
                  <SelectInput
                    aria-label="按门店筛选"
                    value={ledgerStore}
                    onValueChange={(v) => {
                      setLedgerStore(v);
                      setLedgerPage(1);
                    }}
                    options={storeOptions}
                  />
                </div>
              ) : null}
              <DateRange
                ariaLabel="按变动日期范围筛选"
                value={ledgerRange}
                onChange={(next) => {
                  setLedgerRange(next);
                  setLedgerPage(1);
                }}
              />
            </div>

            {!ledgersLoading && !ledgersError && ledgers.length === 0 ? (
              <EmptyState
                title="暂无积分变动流水"
                description="可尝试调整筛选条件或扩大日期范围后重试。"
              />
            ) : (
              <DataTable
                label="算力积分变动流水列表"
                columns={ledgerColumns}
                rows={ledgers}
                getRowKey={(r) => r.id}
                loading={ledgersLoading}
                error={ledgersError ?? undefined}
                onRetry={() => void loadLedgers()}
              />
            )}

            {ledgersTotal > 0 ? (
              <Pagination
                aria-label="变动流水分页"
                page={ledgerPage}
                pageSize={ledgerPageSize}
                total={ledgersTotal}
                onPageChange={setLedgerPage}
                onPageSizeChange={(next) => {
                  setLedgerPageSize(next);
                  setLedgerPage(1);
                }}
              />
            ) : null}
          </div>
        )}
      </Card>

      <MerchantLedgerDetailDrawer
        entry={selectedLedger}
        open={Boolean(selectedLedger)}
        showStore={isMultiStore}
        storeName={selectedLedger?.storeId ? storeNameMap.get(selectedLedger.storeId) : undefined}
        onOpenChange={(open) => {
          if (!open) setSelectedLedger(null);
        }}
      />

      <SubscriptionActionDrawers
        view={subscriptionView}
        canManage={canManageBilling}
        action={requestedAction}
        onActionChange={setRequestedAction}
        onRefreshAll={() => {
          void refreshSubscription();
          void loadSummaryAndTrend(trendDays === '30' ? 30 : 7);
          void loadBuckets();
        }}
      />
    </div>
    </TooltipProvider>
  );
}
