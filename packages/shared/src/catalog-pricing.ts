import { z } from 'zod';
import {
  BenefitAllocationModeSchema,
  BillingCycleSchema,
  CatalogPurchaseChannelSchema,
  CatalogSkuTypeSchema,
  CatalogStatusSchema,
  ChargingStrategySchema,
  FlatUnitRoundingModeSchema,
  PlanCodeSchema,
  PricingMeterModeSchema,
  PricingMeterStatusSchema,
  type CatalogPurchaseChannel,
  type PlanCode,
} from './enums.js';
import type {
  CatalogSkuId,
  CatalogSkuVersionId,
  PricingMeterId,
  PricingMeterVersionId,
} from './ids.js';

/**
 * 985 商品目录、计价引擎与用量计量中心共享契约（SSOT）
 * 所有跨端/跨模块 DTO、配置 Schema 与请求校验规则统一在此维护
 */

const HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const YYYY_MM_DD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SKU_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,63}$/;
const METER_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function parseHhMmMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h! * 60 + m!;
}

/** 校验合法 IANA 时区标识，防止非法时区在运行时触发 Intl RangeError 500（P1-2） */
export function isValidIanaTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** 校验 mode 与 chargeConfig 联动必填项，防止 FIXED_POINTS 空配导致按 0 费率扣 1 分资损（P1-3） */
export function getChargeConfigModeViolation(
  mode: z.infer<typeof PricingMeterModeSchema>,
  chargeConfig: PricingChargeConfig,
): string | null {
  if (chargeConfig.strategy !== 'FIXED_POINTS') return null;
  if (mode === 'FLAT_UNIT' && chargeConfig.pointsPerUnit === undefined) {
    return 'FLAT_UNIT 搭配 FIXED_POINTS 时必须配置 pointsPerUnit';
  }
  if (
    mode === 'LLM_TOKEN' &&
    (chargeConfig.inputUncachedPointsPerMillion === undefined ||
      chargeConfig.outputPointsPerMillion === undefined)
  ) {
    return 'LLM_TOKEN 搭配 FIXED_POINTS 时必须配置 inputUncachedPointsPerMillion 与 outputPointsPerMillion';
  }
  return null;
}

/** 声明式商品购买资格规则（BR-15：985 仅存声明与纯函数求值，不反查租户/订单表） */
export const SkuEligibilityRuleSchema = z.object({
  maxDaysSinceRegistration: z.number().int().min(1).max(3650).optional(),
  maxPurchasesPerTenant: z.number().int().min(1).max(1000).optional(),
  requireNeverPaid: z.boolean().optional(),
  requireKybApproved: z.boolean().optional(),
});
export type SkuEligibilityRule = z.infer<typeof SkuEligibilityRuleSchema>;

export type SkuEligibilityRejectReason =
  | 'REGISTRATION_WINDOW_EXPIRED'
  | 'PURCHASE_LIMIT_REACHED'
  | 'PAID_TENANT_EXCLUDED'
  | 'KYB_REQUIRED';

/** 商品周期折扣与首月特惠/年付赠分配置（适用于 PLAN） */
export const CatalogCycleDiscountsSchema = z.object({
  firstMonthPromoPriceMicros: z.number().int().min(0).optional(),
  quarterlyDiscountBps: z.number().int().min(1).max(10_000).optional(),
  yearlyDiscountBps: z.number().int().min(1).max(10_000).optional(),
  yearlyBonusMonths: z.number().int().min(0).max(12).optional(),
});
export type CatalogCycleDiscounts = z.infer<typeof CatalogCycleDiscountsSchema>;

/** 旧快照、热缓存中的组织人数及门店限制不再进入有效权益契约。 */
export function removeOrgPlanLimits<T extends Record<string, unknown>>(snapshot: T): T {
  const active = { ...snapshot };
  delete active['maxStores'];
  delete active['maxSubAccounts'];
  return active;
}

/** 商品权益/积分配置 Payload（按 skuType 区分，支持向后扩展） */
export const CatalogSkuPayloadSchema = z
  .object({
    maxDesktopNodes: z.number().int().min(0).optional(),
    maxSocialAccounts: z.number().int().min(0).optional(),
    freeStorageGb: z.number().int().min(0).optional(),
    cloudConcurrencyLimit: z.number().int().min(1).optional(),
    creditPackDiscountBps: z.number().int().min(1_000).max(10_000).optional(),
    carryoverRateBps: z.number().int().min(0).max(10_000).optional(),
    allowTempHire: z.boolean().optional(),
    /** 商业化套餐正向声明的内置数字员工编码列表 */
    enabledAgents: z.array(z.string().min(1).max(64)).optional(),
    /** 商业化套餐正向声明的允许按次临时雇佣员工编码列表 */
    tempHireableAgents: z.array(z.string().min(1).max(64)).optional(),
    monthlyGrantPoints: z.number().int().min(0).optional(),
    grantPoints: z.number().int().min(0).optional(),
    validDays: z.number().int().min(1).max(3650).optional(),
    features: z.array(z.string().min(1).max(64)).optional(),
  })
  .passthrough()
  .transform(removeOrgPlanLimits);
export type CatalogSkuPayload = z.infer<typeof CatalogSkuPayloadSchema>;

/** 高峰时间窗：ISO 星期 1=周一..7=周日，HH:mm 且 endTime > startTime */
export const OffPeakWindowSchema = z
  .object({
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    startTime: z.string().regex(HH_MM_PATTERN, '开始时间格式须为 HH:mm'),
    endTime: z.string().regex(HH_MM_PATTERN, '结束时间格式须为 HH:mm'),
  })
  .refine((w) => parseHhMmMinutes(w.endTime) > parseHhMmMinutes(w.startTime), {
    message: '高峰时段 endTime 必须严格大于 startTime',
    path: ['endTime'],
  });
export type OffPeakWindow = z.infer<typeof OffPeakWindowSchema>;

/** 峰谷时段规则 */
export const OffPeakScheduleRuleSchema = z.object({
  enabled: z.boolean(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default('Asia/Shanghai')
    .refine(isValidIanaTimezone, 'timezone 必须为合法 IANA 时区标识（如 Asia/Shanghai）'),
  peakWindows: z.array(OffPeakWindowSchema),
  offPeakDiscountBps: z.number().int().min(1).max(10_000),
  holidayDates: z.array(z.string().regex(YYYY_MM_DD_PATTERN, '节假日日期格式须为 YYYY-MM-DD')).optional(),
});
export type OffPeakScheduleRule = z.infer<typeof OffPeakScheduleRuleSchema>;

/** COGS 进价成本配置（按 mode 区分） */
export const PricingCostConfigSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('LLM_TOKEN'),
    inputUncachedPricePerMillionMicros: z.number().int().min(0),
    inputCachedPricePerMillionMicros: z.number().int().min(0),
    outputPricePerMillionMicros: z.number().int().min(0),
    offPeakSchedule: OffPeakScheduleRuleSchema.optional(),
  }),
  z.object({
    mode: z.literal('FLAT_UNIT'),
    unitName: z.string().trim().min(1).max(32),
    unitStep: z.number().int().min(1).max(1_000_000),
    roundingMode: FlatUnitRoundingModeSchema,
    /** 计价基数分母（每多少个计费步长块对应 unitCostMicros 微元，缺省 1；如 10 元/15 万次填 150000） */
    priceBasisUnits: z.number().int().min(1).max(10_000_000).optional(),
    unitCostMicros: z.number().int().min(0),
  }),
]);
export type PricingCostConfig = z.infer<typeof PricingCostConfigSchema>;

/** 对外扣分策略配置 */
export const PricingChargeConfigSchema = z.discriminatedUnion('strategy', [
  z.object({
    strategy: z.literal('COST_MARKUP'),
    markupBps: z.number().int().min(10_000).max(1_000_000),
    pointFaceValueMicros: z.number().int().min(1).max(10_000_000).default(10_000),
    offPeakBenefitMode: BenefitAllocationModeSchema,
    cacheBenefitMode: BenefitAllocationModeSchema,
  }),
  z.object({
    strategy: z.literal('FIXED_POINTS'),
    pointsPerUnit: z.number().int().min(0).optional(),
    inputUncachedPointsPerMillion: z.number().int().min(0).optional(),
    inputCachedPointsPerMillion: z.number().int().min(0).optional(),
    outputPointsPerMillion: z.number().int().min(0).optional(),
    offPeakBenefitMode: BenefitAllocationModeSchema.optional(),
    cacheBenefitMode: BenefitAllocationModeSchema.optional(),
  }),
  z.object({
    strategy: z.literal('PLATFORM_ABSORBED'),
  }),
]);
export type PricingChargeConfig = z.infer<typeof PricingChargeConfigSchema>;

/** 套餐折扣映射（缺省按 10000 bps 原价兜底） */
export const PlanDiscountBpsMapSchema = z.record(
  PlanCodeSchema,
  z.number().int().min(1).max(100_000),
);
export type PlanDiscountBpsMap = Partial<Record<PlanCode, number>>;

/** 物理用量入参（LLM 三维 Token 或通用按量整数） */
export const MeteringUsageInputSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('LLM_TOKEN'),
    inputUncachedTokens: z.number().int().min(0),
    inputCachedTokens: z.number().int().min(0).optional(),
    outputTokens: z.number().int().min(0),
  }),
  z.object({
    mode: z.literal('FLAT_UNIT'),
    quantity: z.number().int().min(0),
  }),
]);
export type MeteringUsageInput = z.infer<typeof MeteringUsageInputSchema>;

/** 管理端：创建商品 SKU 入参 */
export const CreateCatalogSkuInputSchema = z.object({
  skuCode: z.string().trim().regex(SKU_CODE_PATTERN, 'skuCode 仅允许大写字母、数字、下划线或短横线'),
  skuType: CatalogSkuTypeSchema,
  planCode: PlanCodeSchema.nullable().optional(),
  purchaseChannel: CatalogPurchaseChannelSchema.default('SELF_SERVE'),
  displayName: z.string().trim().min(1).max(64),
  description: z.string().trim().max(500).default(''),
  badgeText: z.string().trim().min(1).max(8, '角标文案最多 8 个字符').nullable().optional(),
  highlight: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(999_999).default(100),
  status: CatalogStatusSchema.default('DRAFT'),
  basePriceMicros: z.number().int().min(0),
  cycleDiscounts: CatalogCycleDiscountsSchema.default({}),
  payload: CatalogSkuPayloadSchema.default({}),
  eligibilityRule: SkuEligibilityRuleSchema.nullable().optional(),
  changeNote: z.string().trim().max(200).default(''),
});
export type CreateCatalogSkuInput = z.infer<typeof CreateCatalogSkuInputSchema>;

/** 管理端：更新商品 SKU 入参 */
export const UpdateCatalogSkuInputSchema = z.object({
  purchaseChannel: CatalogPurchaseChannelSchema.optional(),
  displayName: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(500).optional(),
  badgeText: z.string().trim().min(1).max(8, '角标文案最多 8 个字符').nullable().optional(),
  highlight: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999_999).optional(),
  basePriceMicros: z.number().int().min(0).optional(),
  cycleDiscounts: CatalogCycleDiscountsSchema.optional(),
  payload: CatalogSkuPayloadSchema.optional(),
  eligibilityRule: SkuEligibilityRuleSchema.nullable().optional(),
  changeNote: z.string().trim().max(200).default(''),
});
export type UpdateCatalogSkuInput = z.infer<typeof UpdateCatalogSkuInputSchema>;

/** 管理端：切换商品状态入参 */
export const UpdateCatalogStatusInputSchema = z.object({
  status: CatalogStatusSchema,
  changeNote: z.string().trim().max(200).default(''),
});
export type UpdateCatalogStatusInput = z.infer<typeof UpdateCatalogStatusInputSchema>;

/** 管理端：创建计量计价规则入参 */
export const CreatePricingMeterInputSchema = z
  .object({
    meterKey: z.string().trim().regex(METER_KEY_PATTERN, 'meterKey 仅允许小写字母、数字、点、下划线或短横线'),
    displayName: z.string().trim().min(1).max(64),
    mode: PricingMeterModeSchema,
    status: PricingMeterStatusSchema.default('DRAFT'),
    costConfig: PricingCostConfigSchema,
    chargeConfig: PricingChargeConfigSchema,
    freeOnFailure: z.boolean().default(true),
    planDiscountBps: PlanDiscountBpsMapSchema.default({}),
    changeNote: z.string().trim().max(200).default(''),
  })
  .superRefine((v, ctx) => {
    if (v.costConfig.mode !== v.mode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['costConfig', 'mode'],
        message: 'costConfig.mode 必须与顶层 mode 一致',
      });
    }
    const chargeViolation = getChargeConfigModeViolation(v.mode, v.chargeConfig);
    if (chargeViolation) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['chargeConfig'],
        message: chargeViolation,
      });
    }
  });
export type CreatePricingMeterInput = z.infer<typeof CreatePricingMeterInputSchema>;

/** 管理端：更新计量计价规则入参 */
export const UpdatePricingMeterInputSchema = z
  .object({
    displayName: z.string().trim().min(1).max(64).optional(),
    costConfig: PricingCostConfigSchema.optional(),
    chargeConfig: PricingChargeConfigSchema.optional(),
    freeOnFailure: z.boolean().optional(),
    planDiscountBps: PlanDiscountBpsMapSchema.optional(),
    changeNote: z.string().trim().max(200).default(''),
  })
  .superRefine((v, ctx) => {
    if (v.costConfig && v.chargeConfig) {
      const violation = getChargeConfigModeViolation(v.costConfig.mode, v.chargeConfig);
      if (violation) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['chargeConfig'],
          message: violation,
        });
      }
    }
  });
export type UpdatePricingMeterInput = z.infer<typeof UpdatePricingMeterInputSchema>;

/** 管理端：切换计量规则状态入参 */
export const UpdatePricingMeterStatusInputSchema = z.object({
  status: PricingMeterStatusSchema,
  changeNote: z.string().trim().max(200).default(''),
});
export type UpdatePricingMeterStatusInput = z.infer<typeof UpdatePricingMeterStatusInputSchema>;

/** 管理端：改价前毛利试算入参 */
export const SimulateMarginInputSchema = z
  .object({
    meterKey: z.string().trim().min(1).max(64).optional(),
    draftRule: z
      .object({
        meterKey: z.string().trim().min(1).max(64).default('draft.meter'),
        mode: PricingMeterModeSchema,
        costConfig: PricingCostConfigSchema,
        chargeConfig: PricingChargeConfigSchema,
        freeOnFailure: z.boolean().default(true),
        planDiscountBps: PlanDiscountBpsMapSchema.default({}),
      })
      .optional(),
    sampleUsage: MeteringUsageInputSchema,
    revenuePerPointMicros: z.number().int().min(1).max(10_000_000).default(10_000),
    minGrossMarginBps: z.number().int().min(0).max(10_000).default(5_000),
    planCode: PlanCodeSchema.optional(),
  })
  .refine((v) => Boolean(v.meterKey || v.draftRule), {
    message: 'meterKey 与 draftRule 至少提供一项',
    path: ['meterKey'],
  });
export type SimulateMarginInput = z.infer<typeof SimulateMarginInputSchema>;

/** 商家端：动态商品价格试算入参（商业模式 v2 零月付 Add-on） */
export const MerchantCatalogQuoteInputSchema = z
  .discriminatedUnion('quoteType', [
    z.object({
      quoteType: z.literal('CYCLE'),
      skuCode: z.string().trim().min(1).max(64),
      cycle: BillingCycleSchema.default('MONTHLY'),
    }),
    z.object({
      quoteType: z.literal('UPGRADE_PRORATION'),
      fromSkuCode: z.string().trim().min(1).max(64),
      toSkuCode: z.string().trim().min(1).max(64),
      cycle: BillingCycleSchema.default('MONTHLY'),
      remainingDays: z.number().int().min(0).max(366),
      totalDays: z.number().int().min(1).max(366),
    }),
  ])
  .superRefine((v, ctx) => {
    if (v.quoteType === 'UPGRADE_PRORATION' && v.remainingDays > v.totalDays) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['remainingDays'],
        message: 'remainingDays 不能大于 totalDays',
      });
    }
  });
export type MerchantCatalogQuoteInput = z.infer<typeof MerchantCatalogQuoteInputSchema>;

/** 完整商品 SKU 实体（管理端与内部服务使用） */
export interface CatalogSkuEntity {
  readonly id: CatalogSkuId;
  readonly skuCode: string;
  readonly skuType: z.infer<typeof CatalogSkuTypeSchema>;
  readonly planCode: PlanCode | null;
  readonly purchaseChannel: CatalogPurchaseChannel;
  readonly displayName: string;
  readonly description: string;
  readonly badgeText: string | null;
  readonly highlight: boolean;
  readonly sortOrder: number;
  readonly status: z.infer<typeof CatalogStatusSchema>;
  readonly version: number;
  readonly basePriceMicros: number;
  readonly cycleDiscounts: CatalogCycleDiscounts;
  readonly payload: CatalogSkuPayload;
  readonly eligibilityRule: SkuEligibilityRule | null;
  readonly updatedBy: string;
  readonly changeNote: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 商家端脱敏公开商品 DTO（CONTACT_SALES 时 basePriceMicros 必须置为 null，严禁泄露内部指导价与进价成本） */
export interface PublicCatalogSkuDto {
  readonly skuCode: string;
  readonly skuType: z.infer<typeof CatalogSkuTypeSchema>;
  readonly planCode: PlanCode | null;
  readonly purchaseChannel: CatalogPurchaseChannel;
  readonly displayName: string;
  readonly description: string;
  readonly badgeText: string | null;
  readonly highlight: boolean;
  readonly sortOrder: number;
  readonly version: number;
  readonly basePriceMicros: number | null;
  readonly cycleDiscounts: CatalogCycleDiscounts;
  readonly payload: CatalogSkuPayload;
  readonly eligibilityRule: SkuEligibilityRule | null;
}

export interface CatalogSkuVersionEntity {
  readonly id: CatalogSkuVersionId;
  readonly skuId: CatalogSkuId;
  readonly skuCode: string;
  readonly version: number;
  readonly snapshot: CatalogSkuEntity;
  readonly changeNote: string;
  readonly createdBy: string;
  readonly createdAt: Date;
}

/** 完整计量计价规则实体（仅管理端与内部计量引擎使用） */
export interface PricingMeterEntity {
  readonly id: PricingMeterId;
  readonly meterKey: string;
  readonly displayName: string;
  readonly mode: z.infer<typeof PricingMeterModeSchema>;
  readonly status: z.infer<typeof PricingMeterStatusSchema>;
  readonly version: number;
  readonly costConfig: PricingCostConfig;
  readonly chargeConfig: PricingChargeConfig;
  readonly freeOnFailure: boolean;
  readonly planDiscountBps: PlanDiscountBpsMap;
  readonly updatedBy: string;
  readonly changeNote: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 不可变计量规则快照（用于 credit_holds.meta 锁版本与纯函数算价） */
export interface PricingMeterRuleSnapshot {
  readonly meterKey: string;
  readonly version: number;
  readonly mode: z.infer<typeof PricingMeterModeSchema>;
  readonly costConfig: PricingCostConfig;
  readonly chargeConfig: PricingChargeConfig;
  readonly freeOnFailure: boolean;
  readonly planDiscountBps: PlanDiscountBpsMap;
}

export interface PricingMeterVersionEntity {
  readonly id: PricingMeterVersionId;
  readonly meterId: PricingMeterId;
  readonly meterKey: string;
  readonly version: number;
  readonly snapshot: PricingMeterEntity;
  readonly changeNote: string;
  readonly createdBy: string;
  readonly createdAt: Date;
}
