import type {
  BenefitAllocationMode,
  FlatUnitRoundingMode,
  ModelType,
  ModelWireProtocol,
  PlanCode,
  PricingMeterMode,
} from '@lingshu/shared';
import {
  BENEFIT_ALLOCATION_LABELS,
  CHARGING_STRATEGY_LABELS,
} from '../../pages/billing/billing-labels';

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

/** 计价规则表单完整状态（统一隐式前缀缓存口径，独立维护低谷/缓存红利与三维固定积分） */
export interface PricingMeterFormState {
  readonly meterKey: string;
  readonly displayName: string;
  readonly mode: PricingMeterMode;
  readonly strategy: 'COST_MARKUP' | 'FIXED_POINTS' | 'PLATFORM_ABSORBED';
  readonly freeOnFailure: boolean;
  readonly unitName: string;
  readonly unitStepText: string;
  readonly roundingMode: FlatUnitRoundingMode;
  readonly unitCostYuan: string;
  readonly priceBasisText: string;
  readonly inputUncachedYuan: string;
  readonly inputCachedYuan: string;
  readonly outputYuan: string;
  readonly multiplierText: string;
  readonly pointsPerUnit: string;
  readonly inputUncachedPointsPerMillion: string;
  readonly inputCachedPointsPerMillion: string;
  readonly outputPointsPerMillion: string;
  readonly offPeakBenefitMode: BenefitAllocationMode;
  readonly cacheBenefitMode: BenefitAllocationMode;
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

export const ROUNDING_MODE_OPTIONS = [
  { value: 'CEIL', label: '向上取整（不足 1 步长按 1 计）' },
  { value: 'EXACT', label: '向下整除（不足 1 步长舍弃）' },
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

export const EMPTY_PLAN_DISCOUNTS: Record<PlanCode, string> = {
  TRIAL: '',
  LITE: '',
  PRO: '',
  ENTERPRISE: '',
};
