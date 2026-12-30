import type {
  BenefitAllocationMode,
  ChargingStrategy,
  ConnectorDto,
  ModelType,
  ModelWireProtocol,
  PlanCode,
  PricingMeterEntity,
  PricingMeterMode,
} from '@lingshu/shared';
import { buildConnectorToolMeterKey } from '@lingshu/shared';
import {
  MODEL_TYPE_MANIFEST,
  resolveRecommendedMeterMode,
} from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  BENEFIT_ALLOCATION_LABELS,
  CHARGING_STRATEGY_LABELS,
} from '../../pages/billing/billing-labels';
import {
  discountBpsToFoldText,
  markupBpsToMultiplierText,
} from './pricing-units';

/** 峰谷窗口草稿（weekday 1=周一..7=周日，对齐 OffPeakWindowSchema） */
export interface PeakWindowDraft {
  readonly weekdays: readonly number[];
  readonly startTime: string;
  readonly endTime: string;
}

/** 锁定模型上下文（从模型网关原位唤起时传入） */
export interface LockedPricingModel {
  readonly modelKey: string;
  readonly displayName: string;
  readonly modelType?: ModelType;
  readonly protocol?: ModelWireProtocol;
}

/** 锁定官方连接器工具上下文（从连接器管理原位唤起时传入，1:1 唯一确定 meterKey） */
export interface LockedPricingConnectorTool {
  readonly connectorId: string;
  readonly connectorSlug: string;
  readonly connectorName: string;
  readonly rawToolName: string;
  readonly toolDisplayName: string;
  readonly meterKey: string;
}

/** 计价规则新建时可关联的官方连接器工具资源项 */
export interface ConnectorToolPricingOption {
  readonly meterKey: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly rawToolName: string;
  readonly toolDisplayName: string;
  readonly displayName: string;
  readonly alreadyPriced: boolean;
}

/** 将官方连接器列表展平为「计价规则正向关联」可选连接器工具清单 */
export function buildConnectorToolPricingOptions(
  connectors: readonly ConnectorDto[],
  existingMeterKeys: ReadonlySet<string>,
): ConnectorToolPricingOption[] {
  const out: ConnectorToolPricingOption[] = [];
  for (const conn of connectors) {
    if (conn.ownerScope !== 'PLATFORM') continue;
    for (const tool of conn.toolsSnapshot) {
      const meterKey = tool.meterKey || buildConnectorToolMeterKey(conn.slug, tool.rawToolName);
      const toolDisplayName = tool.displayName || tool.rawToolName;
      const displayName = `${conn.name} · ${toolDisplayName}`.slice(0, 64);
      out.push({
        meterKey,
        connectorId: conn.id,
        connectorName: conn.name,
        rawToolName: tool.rawToolName,
        toolDisplayName,
        displayName,
        alreadyPriced: existingMeterKeys.has(meterKey),
      });
    }
  }
  return out;
}

/** 计价规则表单完整状态 */
export interface PricingMeterFormState {
  readonly meterKey: string;
  readonly displayName: string;
  readonly mode: PricingMeterMode;
  readonly strategy: ChargingStrategy;
  readonly freeOnFailure: boolean;
  readonly unitName: string;
  readonly unitCostYuan: string;
  readonly priceBasisText: string;
  readonly inputUncachedYuan: string;
  readonly inputCachedYuan: string;
  readonly cacheWriteYuan: string;
  readonly outputYuan: string;
  readonly multiplierText: string;
  readonly pointsPerUnit: string;
  readonly offPeakBenefitMode: BenefitAllocationMode;
  readonly offPeakEnabled: boolean;
  readonly peakWindows: readonly PeakWindowDraft[];
  readonly offPeakDiscountText: string;
  readonly holidayDatesText: string;
  readonly planDiscountTexts: Record<PlanCode, string>;
  readonly changeNote: string;
}

export const MODE_OPTIONS = [
  { value: 'LLM_TOKEN', label: '按词元计费（Token）' },
  { value: 'FLAT_UNIT', label: '按量计费' },
];

export const STRATEGY_OPTIONS = [
  { value: 'COST_MARKUP', label: CHARGING_STRATEGY_LABELS.COST_MARKUP },
  { value: 'FIXED_POINTS', label: CHARGING_STRATEGY_LABELS.FIXED_POINTS },
  { value: 'PLATFORM_ABSORBED', label: CHARGING_STRATEGY_LABELS.PLATFORM_ABSORBED },
];

export const BENEFIT_OPTIONS = [
  { value: 'PASS_THROUGH', label: BENEFIT_ALLOCATION_LABELS.PASS_THROUGH },
  { value: 'PLATFORM_ARBITRAGE', label: BENEFIT_ALLOCATION_LABELS.PLATFORM_ARBITRAGE },
];

export const MULTIPLIER_PRESETS = ['1.5', '2', '2.5', '3'] as const;
export const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;
export const WEEKDAY_VALUES = [1, 2, 3, 4, 5, 6, 7] as const;

export const PLAN_DISCOUNT_FIELDS: readonly { readonly code: PlanCode; readonly label: string }[] = [
  { code: 'TRIAL', label: '体验版折数（折）' },
  { code: 'LITE', label: '轻量获客组折数（折）' },
  { code: 'PRO', label: '全能增长小队折数（折）' },
  { code: 'ENTERPRISE', label: '企业定制版折数（折）' },
];

const EMPTY_PLAN_DISCOUNTS: Record<PlanCode, string> = {
  TRIAL: '',
  LITE: '',
  PRO: '',
  ENTERPRISE: '',
};

/** 按模型主类型与协议 Manifest 解析默认计量形态与计价单位 */
export function resolveRecommendedPricingPreset(
  modelType: ModelType,
  protocol?: ModelWireProtocol,
): {
  readonly mode: PricingMeterMode;
  readonly unitName: string;
  readonly typeLabel: string;
} {
  const manifest = MODEL_TYPE_MANIFEST[modelType];
  return {
    mode: resolveRecommendedMeterMode(modelType, protocol),
    unitName: manifest.recommendedUnitName,
    typeLabel: manifest.label,
  };
}

/** 根据编辑实体、锁定模型或锁定连接器工具生成计价表单初始态 */
export function createInitialPricingMeterFormState(
  editingMeter: PricingMeterEntity | null,
  lockedModel?: LockedPricingModel | null,
  lockedConnectorTool?: LockedPricingConnectorTool | null,
): PricingMeterFormState {
  if (editingMeter) {
    return buildStateFromEditingMeter(editingMeter);
  }
  if (lockedConnectorTool) {
    const title = `${lockedConnectorTool.connectorName} · ${lockedConnectorTool.toolDisplayName}`.slice(0, 64);
    return {
      meterKey: lockedConnectorTool.meterKey,
      displayName: title,
      mode: 'FLAT_UNIT',
      strategy: 'FIXED_POINTS',
      freeOnFailure: true,
      unitName: '次',
      unitCostYuan: '',
      priceBasisText: '1',
      inputUncachedYuan: '',
      inputCachedYuan: '0',
      cacheWriteYuan: '0',
      outputYuan: '',
      multiplierText: '2.5',
      pointsPerUnit: '1',
      offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      offPeakEnabled: false,
      peakWindows: [],
      offPeakDiscountText: '',
      holidayDatesText: '',
      planDiscountTexts: { ...EMPTY_PLAN_DISCOUNTS },
      changeNote: '连接器工具原位配价',
    };
  }
  if (lockedModel) {
    const preset = resolveRecommendedPricingPreset(
      lockedModel.modelType ?? 'llm',
      lockedModel.protocol,
    );
    return {
      meterKey: lockedModel.modelKey,
      displayName: lockedModel.displayName,
      mode: preset.mode,
      strategy: preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP',
      freeOnFailure: true,
      unitName: preset.unitName,
      unitCostYuan: '',
      priceBasisText: '1',
      inputUncachedYuan: '',
      inputCachedYuan: '0',
      cacheWriteYuan: '0',
      outputYuan: '',
      multiplierText: '2.5',
      pointsPerUnit: '1',
      offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      offPeakEnabled: false,
      peakWindows: [],
      offPeakDiscountText: '',
      holidayDatesText: '',
      planDiscountTexts: { ...EMPTY_PLAN_DISCOUNTS },
      changeNote: '模型网关原位配价',
    };
  }
  return {
    meterKey: '',
    displayName: '',
    mode: 'FLAT_UNIT',
    strategy: 'FIXED_POINTS',
    freeOnFailure: true,
    unitName: '次',
    unitCostYuan: '0.05',
    priceBasisText: '1',
    inputUncachedYuan: '2.00',
    inputCachedYuan: '0',
    cacheWriteYuan: '0',
    outputYuan: '8.00',
    multiplierText: '2.5',
    pointsPerUnit: '20',
    offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
    offPeakEnabled: false,
    peakWindows: [],
    offPeakDiscountText: '',
    holidayDatesText: '',
    planDiscountTexts: { ...EMPTY_PLAN_DISCOUNTS },
    changeNote: '',
  };
}

function buildStateFromEditingMeter(m: PricingMeterEntity): PricingMeterFormState {
  const isFlat = m.costConfig.mode === 'FLAT_UNIT';
  const offPeak = m.costConfig.mode === 'LLM_TOKEN' ? m.costConfig.offPeakSchedule : undefined;
  const fixedPts =
    m.chargeConfig.strategy === 'FIXED_POINTS'
      ? String(
          m.mode === 'LLM_TOKEN'
            ? (m.chargeConfig.inputUncachedPointsPerMillion ?? 200)
            : (m.chargeConfig.pointsPerUnit ?? 20),
        )
      : '20';

  return {
    meterKey: m.meterKey,
    displayName: m.displayName,
    mode: m.mode,
    strategy: m.chargeConfig.strategy,
    freeOnFailure: m.freeOnFailure,
    unitName: isFlat ? m.costConfig.unitName : '次',
    unitCostYuan: isFlat ? microsToYuanString(m.costConfig.unitCostMicros) : '0.05',
    priceBasisText: isFlat ? String(m.costConfig.priceBasisUnits ?? 1) : '1',
    inputUncachedYuan: isFlat ? '2.00' : microsToYuanString(m.costConfig.inputUncachedPricePerMillionMicros),
    inputCachedYuan: isFlat ? '0' : microsToYuanString(m.costConfig.inputCachedPricePerMillionMicros ?? 0),
    cacheWriteYuan: isFlat ? '0' : microsToYuanString(m.costConfig.cacheWritePricePerMillionMicros ?? 0),
    outputYuan: isFlat ? '8.00' : microsToYuanString(m.costConfig.outputPricePerMillionMicros),
    multiplierText:
      m.chargeConfig.strategy === 'COST_MARKUP'
        ? markupBpsToMultiplierText(m.chargeConfig.markupBps)
        : '2.5',
    pointsPerUnit: fixedPts,
    offPeakBenefitMode:
      m.chargeConfig.strategy === 'COST_MARKUP'
        ? m.chargeConfig.offPeakBenefitMode
        : 'PLATFORM_ARBITRAGE',
    offPeakEnabled: Boolean(offPeak?.enabled),
    peakWindows: offPeak?.enabled
      ? offPeak.peakWindows.map((w) => ({
          weekdays: [...w.weekdays],
          startTime: w.startTime,
          endTime: w.endTime,
        }))
      : [],
    offPeakDiscountText: offPeak?.enabled ? String(offPeak.offPeakDiscountBps / 1000) : '',
    holidayDatesText: offPeak?.enabled ? (offPeak.holidayDates ?? []).join(', ') : '',
    planDiscountTexts: {
      TRIAL: discountBpsToFoldText(m.planDiscountBps.TRIAL),
      LITE: discountBpsToFoldText(m.planDiscountBps.LITE),
      PRO: discountBpsToFoldText(m.planDiscountBps.PRO),
      ENTERPRISE: discountBpsToFoldText(m.planDiscountBps.ENTERPRISE),
    },
    changeNote: '',
  };
}
