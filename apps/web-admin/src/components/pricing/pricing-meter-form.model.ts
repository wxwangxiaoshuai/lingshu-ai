import type {
  ConnectorDto,
  ModelType,
  ModelWireProtocol,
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
  discountBpsToFoldText,
  markupBpsToMultiplierText,
} from './pricing-units';
import {
  EMPTY_PLAN_DISCOUNTS,
  type ConnectorToolPricingOption,
  type LockedPricingConnectorTool,
  type LockedPricingModel,
  type PricingMeterFormState,
} from './pricing-meter-form.types';

export * from './pricing-meter-form.types';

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
  const baseDefaults: PricingMeterFormState = {
    meterKey: '',
    displayName: '',
    mode: 'FLAT_UNIT',
    strategy: 'FIXED_POINTS',
    freeOnFailure: true,
    unitName: '次',
    unitStepText: '1',
    roundingMode: 'CEIL',
    unitCostYuan: '0.05',
    priceBasisText: '1',
    inputUncachedYuan: '2.00',
    inputCachedYuan: '0',
    outputYuan: '8.00',
    multiplierText: '2.5',
    pointsPerUnit: '20',
    inputUncachedPointsPerMillion: '500',
    inputCachedPointsPerMillion: '0',
    outputPointsPerMillion: '2000',
    offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
    cacheBenefitMode: 'PASS_THROUGH',
    offPeakEnabled: false,
    peakWindows: [],
    offPeakDiscountText: '',
    holidayDatesText: '',
    planDiscountTexts: { ...EMPTY_PLAN_DISCOUNTS },
    changeNote: '',
  };
  if (lockedConnectorTool) {
    return {
      ...baseDefaults,
      meterKey: lockedConnectorTool.meterKey,
      displayName: `${lockedConnectorTool.connectorName} · ${lockedConnectorTool.toolDisplayName}`.slice(0, 64),
      unitCostYuan: '',
      pointsPerUnit: '1',
      changeNote: '连接器工具原位配价',
    };
  }
  if (lockedModel) {
    const preset = resolveRecommendedPricingPreset(
      lockedModel.modelType ?? 'llm',
      lockedModel.protocol,
    );
    return {
      ...baseDefaults,
      meterKey: lockedModel.modelKey,
      displayName: lockedModel.displayName,
      mode: preset.mode,
      strategy: preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP',
      unitName: preset.unitName,
      unitCostYuan: '',
      inputUncachedYuan: '',
      outputYuan: '',
      pointsPerUnit: '1',
      changeNote: '模型网关原位配价',
    };
  }
  return baseDefaults;
}

function buildStateFromEditingMeter(m: PricingMeterEntity): PricingMeterFormState {
  const isFlat = m.costConfig.mode === 'FLAT_UNIT';
  const offPeak = m.costConfig.mode === 'LLM_TOKEN' ? m.costConfig.offPeakSchedule : undefined;
  const charge = m.chargeConfig;
  const offPeakBenefitMode =
    charge.strategy === 'COST_MARKUP'
      ? charge.offPeakBenefitMode
      : charge.strategy === 'FIXED_POINTS'
        ? (charge.offPeakBenefitMode ?? 'PLATFORM_ARBITRAGE')
        : 'PLATFORM_ARBITRAGE';
  const cacheBenefitMode =
    charge.strategy === 'COST_MARKUP'
      ? charge.cacheBenefitMode
      : charge.strategy === 'FIXED_POINTS'
        ? (charge.cacheBenefitMode ?? 'PASS_THROUGH')
        : 'PASS_THROUGH';

  return {
    meterKey: m.meterKey,
    displayName: m.displayName,
    mode: m.mode,
    strategy: charge.strategy,
    freeOnFailure: m.freeOnFailure,
    unitName: isFlat ? m.costConfig.unitName : '次',
    unitStepText: isFlat ? String(m.costConfig.unitStep) : '1',
    roundingMode: isFlat ? m.costConfig.roundingMode : 'CEIL',
    unitCostYuan: isFlat ? microsToYuanString(m.costConfig.unitCostMicros) : '0.05',
    priceBasisText: isFlat ? String(m.costConfig.priceBasisUnits ?? 1) : '1',
    inputUncachedYuan: isFlat ? '2.00' : microsToYuanString(m.costConfig.inputUncachedPricePerMillionMicros),
    inputCachedYuan: isFlat ? '0' : microsToYuanString(m.costConfig.inputCachedPricePerMillionMicros ?? 0),
    outputYuan: isFlat ? '8.00' : microsToYuanString(m.costConfig.outputPricePerMillionMicros),
    multiplierText:
      charge.strategy === 'COST_MARKUP' ? markupBpsToMultiplierText(charge.markupBps) : '2.5',
    pointsPerUnit:
      charge.strategy === 'FIXED_POINTS' && charge.pointsPerUnit !== undefined
        ? String(charge.pointsPerUnit)
        : '20',
    inputUncachedPointsPerMillion:
      charge.strategy === 'FIXED_POINTS' && charge.inputUncachedPointsPerMillion !== undefined
        ? String(charge.inputUncachedPointsPerMillion)
        : '500',
    inputCachedPointsPerMillion:
      charge.strategy === 'FIXED_POINTS' && charge.inputCachedPointsPerMillion !== undefined
        ? String(charge.inputCachedPointsPerMillion)
        : '0',
    outputPointsPerMillion:
      charge.strategy === 'FIXED_POINTS' && charge.outputPointsPerMillion !== undefined
        ? String(charge.outputPointsPerMillion)
        : '2000',
    offPeakBenefitMode,
    cacheBenefitMode,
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
