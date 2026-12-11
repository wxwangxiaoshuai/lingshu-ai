import { useEffect, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Accordion,
  Divider,
  Drawer,
  EmptyState,
  InlineCallout,
  Skeleton,
  StatusBadge,
  Surface,
  Tag,
  Text,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  CATALOG_STATUS_META,
  CHARGING_STRATEGY_LABELS,
  formatAdminDateTime,
  METER_MODE_META,
  PURCHASE_CHANNEL_META,
} from './billing-labels';

export interface VersionRecordItem {
  readonly id: string;
  readonly version: number;
  readonly changeNote: string;
  readonly createdBy: string;
  readonly createdAt: string | Date;
  readonly snapshot: unknown;
}

export interface AdminVersionHistoryDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targetKind: 'sku' | 'meter';
  readonly targetKey: string | null;
  readonly targetTitle?: string;
}

interface SnapshotSummaryField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

const FEATURE_LABELS: Readonly<Record<string, string>> = {
  orchestrator: 'AI 总管家',
  growth_trial: '获客体验',
  acquisition: '内容获客',
  geo: 'GEO 排名',
  wecom_basic: '企微私域',
  radar: '评论雷达',
  voice_outbound: 'AI 外呼',
  legal: '法务风控',
  live_host: 'AI 直播',
  multi_store_brain: '多店经营大脑',
  private_skill: '专属技能库',
};

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' ? (val as Record<string, unknown>) : {};
}

function asNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function formatDiscountBps(bps: number | null): string {
  if (bps === null || bps >= 10000) return '无折扣（原价）';
  return bps % 100 === 0 ? `${bps / 100} 折` : `${(bps / 1000).toFixed(1)} 折`;
}

/** 将 SKU 或计量规则快照解析为运营可读的结构化字段列表 */
function extractSnapshotFields(
  kind: 'sku' | 'meter',
  rawSnapshot: unknown,
): { readonly fields: readonly SnapshotSummaryField[]; readonly features: readonly string[]; readonly statusKey: string | null } {
  const s = asRecord(rawSnapshot);
  const statusKey = typeof s.status === 'string' ? s.status : null;
  const statusLabel = statusKey && statusKey in CATALOG_STATUS_META
    ? CATALOG_STATUS_META[statusKey as keyof typeof CATALOG_STATUS_META].label
    : (statusKey ?? '—');

  if (kind === 'sku') {
    const payload = asRecord(s.payload);
    const discounts = asRecord(s.cycleDiscounts ?? s.cycle_discounts);
    const baseMicros = asNumber(s.basePriceMicros ?? s.base_price_micros);
    const promoMicros = asNumber(discounts.firstMonthPromoPriceMicros);
    const monthlyPts = asNumber(payload.monthlyGrantPoints ?? payload.grantPoints);
    const carryoverBps = asNumber(payload.carryoverRateBps);
    const storageGb = asNumber(payload.freeStorageGb);
    const concurrency = asNumber(payload.cloudConcurrencyLimit);
    const packDiscountBps = asNumber(payload.creditPackDiscountBps);
    const channelKey = typeof (s.purchaseChannel ?? s.purchase_channel) === 'string'
      ? String(s.purchaseChannel ?? s.purchase_channel)
      : null;
    const channelLabel = channelKey && channelKey in PURCHASE_CHANNEL_META
      ? PURCHASE_CHANNEL_META[channelKey as keyof typeof PURCHASE_CHANNEL_META].label
      : '—';

    const fields: SnapshotSummaryField[] = [
      { key: 'status', label: '商品状态', value: statusLabel },
      { key: 'basePrice', label: '基准价', value: baseMicros !== null ? `¥${microsToYuanString(baseMicros)}` : '—', mono: true },
      { key: 'channel', label: '售卖渠道', value: channelLabel },
    ];
    if (promoMicros !== null) {
      fields.push({ key: 'promoPrice', label: '首月特惠价', value: `¥${microsToYuanString(promoMicros)}`, mono: true });
    }
    if (monthlyPts !== null) {
      fields.push({ key: 'grantPoints', label: '赠送能量点', value: `${monthlyPts.toLocaleString()} 点`, mono: true });
    }
    if (carryoverBps !== null) {
      fields.push({ key: 'carryover', label: '月度结转比例', value: `${Math.round(carryoverBps / 100)}%`, mono: true });
    }
    if (storageGb !== null) {
      fields.push({ key: 'storage', label: '免费素材空间', value: `${storageGb} GB`, mono: true });
    }
    if (concurrency !== null) {
      fields.push({ key: 'concurrency', label: '云端并发上限', value: `${concurrency} 路`, mono: true });
    }
    if (packDiscountBps !== null) {
      fields.push({ key: 'packDiscount', label: '加油包折扣', value: formatDiscountBps(packDiscountBps) });
    }

    const rawFeatures = Array.isArray(payload.features)
      ? payload.features.filter((f): f is string => typeof f === 'string')
      : [];
    const features = rawFeatures.map((f) => FEATURE_LABELS[f] ?? f);
    return { fields, features, statusKey };
  }

  // 计量与计价规则快照
  const modeKey = typeof s.mode === 'string' ? s.mode : null;
  const modeLabel = modeKey && modeKey in METER_MODE_META
    ? METER_MODE_META[modeKey as keyof typeof METER_MODE_META].label
    : (modeKey ?? '—');
  const cost = asRecord(s.costConfig ?? s.cost_config);
  const unitName = typeof cost.unitName === 'string' ? cost.unitName : '单位';
  const unitCostMicros = asNumber(cost.unitCostMicros);
  const priceBasisUnits = asNumber(cost.priceBasisUnits);
  const charge = asRecord(s.chargeConfig ?? s.charge_config);
  const stratKey = typeof charge.strategy === 'string' ? charge.strategy : null;
  const stratLabel = stratKey && stratKey in CHARGING_STRATEGY_LABELS
    ? CHARGING_STRATEGY_LABELS[stratKey as keyof typeof CHARGING_STRATEGY_LABELS]
    : (stratKey ?? '—');
  const markupBps = asNumber(charge.markupBps);
  const ptsPerUnit = asNumber(charge.pointsPerUnit);
  const freeOnFailure = typeof (s.freeOnFailure ?? s.free_on_failure) === 'boolean'
    ? Boolean(s.freeOnFailure ?? s.free_on_failure)
    : null;

  const fields: SnapshotSummaryField[] = [
    { key: 'status', label: '规则状态', value: statusLabel },
    { key: 'mode', label: '计费模式', value: modeLabel },
    ...(modeKey === 'FLAT_UNIT' && unitCostMicros !== null
      ? [
          {
            key: 'unitCost',
            label: '按量进价',
            value:
              priceBasisUnits !== null && priceBasisUnits > 1
                ? `¥${microsToYuanString(unitCostMicros)} / ${priceBasisUnits.toLocaleString()} ${unitName}`
                : `¥${microsToYuanString(unitCostMicros)} / ${unitName}`,
            mono: true,
          },
        ]
      : []),
    { key: 'strategy', label: '扣分策略', value: stratLabel },
    {
      key: 'rate',
      label: '计价参数',
      value:
        stratKey === 'PLATFORM_ABSORBED'
          ? '平台承担（0 积分，仅记 COGS）'
          : markupBps !== null
            ? `成本加价 ${(markupBps / 10000).toFixed(2)}x`
            : ptsPerUnit !== null
              ? `${ptsPerUnit} 点 / 单位`
              : '按百万 Token 固定点数',
      mono: stratKey !== 'PLATFORM_ABSORBED',
    },
    {
      key: 'failure',
      label: '失败策略',
      value: freeOnFailure === null ? '—' : freeOnFailure ? '失败免扣' : '照常计费',
    },
  ];

  return { fields, features: [], statusKey };
}

/** 计算相邻两个版本之间的业务字段变更摘要 */
function diffSnapshotFields(
  current: readonly SnapshotSummaryField[],
  prev: readonly SnapshotSummaryField[] | null,
): readonly { readonly label: string; readonly from: string; readonly to: string }[] {
  if (!prev) return [];
  const prevMap = new Map(prev.map((f) => [f.key, f.value]));
  const changes: { label: string; from: string; to: string }[] = [];
  for (const field of current) {
    const oldVal = prevMap.get(field.key);
    if (oldVal !== undefined && oldVal !== field.value) {
      changes.push({ label: field.label, from: oldVal, to: field.value });
    }
  }
  return changes;
}

/** 管理端不可变历史版本快照抽屉（运营可读摘要 + 变更对比 + 可折叠原始 JSON，FR-09 / FR-10） */
export function AdminVersionHistoryDrawer(props: AdminVersionHistoryDrawerProps) {
  const [items, setItems] = useState<readonly VersionRecordItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open || !props.targetKey) return;
    setLoading(true);
    setError(null);
    let cancelled = false;
    const req =
      props.targetKind === 'sku'
        ? adminBillingApi.listSkuVersions(props.targetKey, 1, 30)
        : adminBillingApi.listMeterVersions(props.targetKey, 1, 30);

    void req
      .then((res) => {
        if (!cancelled) setItems(res.items as readonly VersionRecordItem[]);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载版本历史失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.targetKind, props.targetKey]);

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`版本历史 · ${props.targetTitle ?? props.targetKey ?? ''}`}
      description="展示每次调价、改配或上下架的业务变更对比，保障运营审计可追溯"
    >
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : error ? (
        <InlineCallout tone="error">{error}</InlineCallout>
      ) : items.length === 0 ? (
        <EmptyState title="暂无版本记录" description="保存新配置后将自动归档版本快照。" />
      ) : (
        <div className="space-y-4">
          {items.map((item, idx) => {
            const parsed = extractSnapshotFields(props.targetKind, item.snapshot);
            const prevItem = items[idx + 1];
            const prevParsed = prevItem
              ? extractSnapshotFields(props.targetKind, prevItem.snapshot)
              : null;
            const diffs = diffSnapshotFields(parsed.fields, prevParsed ? prevParsed.fields : null);
            const statusTone =
              parsed.statusKey && parsed.statusKey in CATALOG_STATUS_META
                ? CATALOG_STATUS_META[parsed.statusKey as keyof typeof CATALOG_STATUS_META].tone
                : 'gray';

            return (
              <Surface
                key={item.id}
                tone="plain"
                border="outline"
                radius="lg"
                padding="md"
                className="space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag tone={idx === 0 ? 'blue' : 'gray'}>
                      v{item.version}{idx === 0 ? ' · 当前' : ''}
                    </Tag>
                    <Text size="body" weight="semibold">
                      {item.changeNote || '常规配置更新'}
                    </Text>
                  </div>
                  <Text size="label" mono tone="subtle">
                    {formatAdminDateTime(item.createdAt)}
                  </Text>
                </div>

                {diffs.length > 0 ? (
                  <Surface tone="selected" radius="md" padding="sm" className="space-y-1.5">
                    <Text size="label" weight="semibold" tone="brand-action">
                      较上一版本（v{prevItem?.version}）变更
                    </Text>
                    <div className="flex flex-wrap gap-2">
                      {diffs.map((d) => (
                        <Tag key={d.label} tone="blue">
                          {d.label}：{d.from} → {d.to}
                        </Tag>
                      ))}
                    </div>
                  </Surface>
                ) : null}

                <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
                  {parsed.fields.map((f) => (
                    <div key={f.key} className="space-y-0.5">
                      <Text as="div" size="label" tone="muted">{f.label}</Text>
                      {f.key === 'status' ? (
                        <StatusBadge tone={statusTone}>{f.value}</StatusBadge>
                      ) : (
                        <Text as="div" size="label" weight="medium" mono={f.mono}>
                          {f.value}
                        </Text>
                      )}
                    </div>
                  ))}
                </div>

                {parsed.features.length > 0 ? (
                  <div className="space-y-1.5">
                    <Text as="div" size="label" tone="muted">包含 AI 能力</Text>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.features.map((feat) => (
                        <Tag key={feat} tone="turquoise">{feat}</Tag>
                      ))}
                    </div>
                  </div>
                ) : null}

                <Divider />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Text size="label" tone="subtle">
                    操作人账号：<Text size="label" mono tone="muted">{item.createdBy}</Text>
                  </Text>
                </div>

                <Accordion
                  type="single"
                  collapsible
                  items={[
                    {
                      value: `raw-${item.id}`,
                      title: '查看原始技术快照（供研发排障）',
                      content: (
                        <Surface tone="subtle" border="hairline" radius="sm" padding="sm">
                          <Text
                            as="pre"
                            size="label"
                            mono
                            className="max-h-48 overflow-auto whitespace-pre-wrap break-all"
                          >
                            {JSON.stringify(item.snapshot, null, 2)}
                          </Text>
                        </Surface>
                      ),
                    },
                  ]}
                />
              </Surface>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}
