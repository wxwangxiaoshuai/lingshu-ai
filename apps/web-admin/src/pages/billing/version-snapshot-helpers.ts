import { microsToYuanString } from '@lingshu/shared/money';
import type { VersionDiffRow } from '@lingshu/ui';
import {
  CATALOG_STATUS_META,
  CHARGING_STRATEGY_LABELS,
  METER_MODE_META,
  PURCHASE_CHANNEL_META,
} from './billing-labels';

export interface SnapshotSummaryField {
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
export function extractSnapshotFields(
  kind: 'sku' | 'meter',
  rawSnapshot: unknown,
): {
  readonly fields: readonly SnapshotSummaryField[];
  readonly features: readonly string[];
  readonly statusKey: string | null;
} {
  const s = asRecord(rawSnapshot);
  const statusKey = typeof s.status === 'string' ? s.status : null;
  const statusLabel =
    statusKey && statusKey in CATALOG_STATUS_META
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
    const channelKey =
      typeof (s.purchaseChannel ?? s.purchase_channel) === 'string'
        ? String(s.purchaseChannel ?? s.purchase_channel)
        : null;
    const channelLabel =
      channelKey && channelKey in PURCHASE_CHANNEL_META
        ? PURCHASE_CHANNEL_META[channelKey as keyof typeof PURCHASE_CHANNEL_META].label
        : '—';

    const fields: SnapshotSummaryField[] = [
      { key: 'status', label: '商品状态', value: statusLabel },
      {
        key: 'basePrice',
        label: '基准价',
        value: baseMicros !== null ? `¥${microsToYuanString(baseMicros)}` : '—',
        mono: true,
      },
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

  const modeKey = typeof s.mode === 'string' ? s.mode : null;
  const modeLabel =
    modeKey && modeKey in METER_MODE_META
      ? METER_MODE_META[modeKey as keyof typeof METER_MODE_META].label
      : (modeKey ?? '—');
  const cost = asRecord(s.costConfig ?? s.cost_config);
  const unitName = typeof cost.unitName === 'string' ? cost.unitName : '单位';
  const unitCostMicros = asNumber(cost.unitCostMicros);
  const priceBasisUnits = asNumber(cost.priceBasisUnits);
  const charge = asRecord(s.chargeConfig ?? s.charge_config);
  const stratKey = typeof charge.strategy === 'string' ? charge.strategy : null;
  const stratLabel =
    stratKey && stratKey in CHARGING_STRATEGY_LABELS
      ? CHARGING_STRATEGY_LABELS[stratKey as keyof typeof CHARGING_STRATEGY_LABELS]
      : (stratKey ?? '—');
  const markupBps = asNumber(charge.markupBps);
  const ptsPerUnit = asNumber(charge.pointsPerUnit);
  const freeOnFailure =
    typeof (s.freeOnFailure ?? s.free_on_failure) === 'boolean'
      ? Boolean(s.freeOnFailure ?? s.free_on_failure)
      : null;

  const offPeak = asRecord(cost.offPeakSchedule ?? cost.off_peak_schedule);
  const offPeakEnabled = typeof offPeak.enabled === 'boolean' ? offPeak.enabled : null;
  const offPeakDiscountBps = asNumber(offPeak.offPeakDiscountBps ?? offPeak.off_peak_discount_bps);
  const peakWindows = Array.isArray(offPeak.peakWindows ?? offPeak.peak_windows)
    ? ((offPeak.peakWindows ?? offPeak.peak_windows) as unknown[])
    : [];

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
    {
      key: 'offPeak',
      label: '峰谷时段',
      value:
        offPeakEnabled === null
          ? '—'
          : offPeakEnabled
            ? `已开启 · 谷时 ${formatDiscountBps(offPeakDiscountBps)} · 高峰窗 ${peakWindows.length} 段`
            : '未启用（全天原价）',
    },
  ];

  return { fields, features: [], statusKey };
}

/** 构造相邻版本的 VersionDiffTable 行数据 */
export function buildVersionDiffRows(
  current: readonly SnapshotSummaryField[],
  prev: readonly SnapshotSummaryField[] | null,
): readonly VersionDiffRow[] {
  if (!prev) return [];
  const prevMap = new Map(prev.map((f) => [f.key, f]));
  const rows: VersionDiffRow[] = [];
  const seen = new Set<string>();
  for (const field of current) {
    seen.add(field.key);
    const old = prevMap.get(field.key);
    const before = old?.value ?? '—';
    rows.push({
      key: field.key,
      label: field.label,
      before,
      after: field.value,
      changed: before !== field.value,
      mono: field.mono,
    });
  }
  for (const old of prev) {
    if (seen.has(old.key)) continue;
    rows.push({
      key: old.key,
      label: old.label,
      before: old.value,
      after: '—',
      changed: true,
      mono: old.mono,
    });
  }
  return rows;
}
