import { z } from 'zod';
import { BillingCycleSchema, PlanCodeSchema } from './enums.js';
import { OrderIdSchema, type OrderId } from './ids.js';

/**
 * 984 订阅生命周期、商业履约与权益中心共享契约（SSOT）
 * 所有跨端/跨模块使用的订阅枚举、商业订单类型与请求校验 Schema 统一在此定义
 */

/** 注册到 994 订单履约注册表的唯一业务域标识 */
export const SUBSCRIPTION_BIZ_DOMAIN = 'subscription' as const;

/** 5 类商业订阅订单业务类型（商业模式 v2 零月付 Add-on） */
export const SUBSCRIPTION_ORDER_BIZ_TYPES = [
  'TRIAL_PACK_PURCHASE',
  'PLAN_PURCHASE',
  'PLAN_UPGRADE',
  'PLAN_RENEWAL',
  'CREDIT_PACK_PURCHASE',
] as const;
export const SubscriptionOrderBizTypeSchema = z.enum(SUBSCRIPTION_ORDER_BIZ_TYPES);
export type SubscriptionOrderBizType = z.infer<typeof SubscriptionOrderBizTypeSchema>;

/** 商业退款模式：标准撤销退款 / 客诉折让旁路（只退钱不回滚权益） */
export const SUBSCRIPTION_REFUND_MODES = ['STANDARD_REVOKE', 'GOODWILL_ALLOWANCE'] as const;
export const SubscriptionRefundModeSchema = z.enum(SUBSCRIPTION_REFUND_MODES);
export type SubscriptionRefundMode = z.infer<typeof SubscriptionRefundModeSchema>;

/** 月赠积分结转记录状态 */
export const SUBSCRIPTION_CARRYOVER_STATUSES = ['GRANTED', 'SKIPPED'] as const;
export const SubscriptionCarryoverStatusSchema = z.enum(SUBSCRIPTION_CARRYOVER_STATUSES);
export type SubscriptionCarryoverStatus = z.infer<typeof SubscriptionCarryoverStatusSchema>;

/** 按月发分计划发分类型：周期月赠 / 提前续费年付额外赠分 */
export const SUBSCRIPTION_CREDIT_GRANT_TYPES = ['MONTHLY_GRANT', 'YEARLY_BONUS'] as const;
export const SubscriptionCreditGrantTypeSchema = z.enum(SUBSCRIPTION_CREDIT_GRANT_TYPES);
export type SubscriptionCreditGrantType = z.infer<typeof SubscriptionCreditGrantTypeSchema>;

/** 按月发分计划状态 */
export const SUBSCRIPTION_CREDIT_SCHEDULE_STATUSES = ['PENDING', 'GRANTED', 'CANCELLED'] as const;
export const SubscriptionCreditScheduleStatusSchema = z.enum(SUBSCRIPTION_CREDIT_SCHEDULE_STATUSES);
export type SubscriptionCreditScheduleStatus = z.infer<typeof SubscriptionCreditScheduleStatusSchema>;

/** 商业退款回滚状态 */
export const SUBSCRIPTION_REFUND_ROLLBACK_STATUSES = [
  'PENDING',
  'ROLLED_BACK',
  'SKIPPED_GOODWILL',
  'FAILED',
] as const;
export const SubscriptionRefundRollbackStatusSchema = z.enum(SUBSCRIPTION_REFUND_ROLLBACK_STATUSES);
export type SubscriptionRefundRollbackStatus = z.infer<typeof SubscriptionRefundRollbackStatusSchema>;

/** 管理端人工开通与延期动作 */
export const MANUAL_SUBSCRIPTION_ACTIONS = ['MANUAL_ACTIVATE', 'MANUAL_EXTEND'] as const;
export const ManualSubscriptionActionSchema = z.enum(MANUAL_SUBSCRIPTION_ACTIONS);
export type ManualSubscriptionAction = z.infer<typeof ManualSubscriptionActionSchema>;

/** 管理端可手动触发的订阅守护任务类型 */
export const SUBSCRIPTION_LIFECYCLE_JOBS = [
  'monthly_grant',
  'credit_carryover',
  'downgrade_switch',
  'lifecycle_expiry',
] as const;
export const SubscriptionLifecycleJobSchema = z.enum(SUBSCRIPTION_LIFECYCLE_JOBS);
export type SubscriptionLifecycleJob = z.infer<typeof SubscriptionLifecycleJobSchema>;

/** 非空幂等键通用校验 */
const IdempotencyKeySchema = z.string().trim().min(4, '幂等键长度至少 4 位').max(128, '幂等键最长 128 位');

/** SKU 编码通用校验 */
const SkuCodeInputSchema = z.string().trim().min(2, '商品编码无效').max(64, '商品编码最长 64 位');

/** 商家端：新购主套餐 / 9.9 元体验包 / 加油包报价预览 */
export const SubscriptionPurchaseQuoteBodySchema = z.object({
  skuCode: SkuCodeInputSchema,
  billingCycle: BillingCycleSchema.optional(),
  quantity: z.number().int().min(1).max(100).default(1),
});
export type SubscriptionPurchaseQuoteBody = z.infer<typeof SubscriptionPurchaseQuoteBodySchema>;

/** 商家端：新购主套餐 / 9.9 元体验包 / 加油包建单 */
export const SubscriptionPurchaseOrderBodySchema = SubscriptionPurchaseQuoteBodySchema.extend({
  idempotencyKey: IdempotencyKeySchema,
});
export type SubscriptionPurchaseOrderBody = z.infer<typeof SubscriptionPurchaseOrderBodySchema>;

/** 商家端：途中升级报价预览 */
export const SubscriptionUpgradeQuoteBodySchema = z.object({
  targetSkuCode: SkuCodeInputSchema,
  targetBillingCycle: BillingCycleSchema.optional(),
});
export type SubscriptionUpgradeQuoteBody = z.infer<typeof SubscriptionUpgradeQuoteBodySchema>;

/** 商家端：途中升级建单 */
export const SubscriptionUpgradeOrderBodySchema = SubscriptionUpgradeQuoteBodySchema.extend({
  idempotencyKey: IdempotencyKeySchema,
});
export type SubscriptionUpgradeOrderBody = z.infer<typeof SubscriptionUpgradeOrderBodySchema>;

/** 商家端：续费报价预览 */
export const SubscriptionRenewalQuoteBodySchema = z.object({
  billingCycle: BillingCycleSchema.optional(),
  targetPlanCode: PlanCodeSchema.optional(),
});
export type SubscriptionRenewalQuoteBody = z.infer<typeof SubscriptionRenewalQuoteBodySchema>;

/** 商家端：合单续费建单 */
export const SubscriptionRenewalOrderBodySchema = SubscriptionRenewalQuoteBodySchema.extend({
  idempotencyKey: IdempotencyKeySchema,
});
export type SubscriptionRenewalOrderBody = z.infer<typeof SubscriptionRenewalOrderBodySchema>;

/** 商家端：预约下周期降级 */
export const SubscriptionDowngradeBodySchema = z.object({
  targetPlanCode: PlanCodeSchema,
});
export type SubscriptionDowngradeBody = z.infer<typeof SubscriptionDowngradeBodySchema>;

/** 管理端：商业退款试算预览 */
export interface AdminSubscriptionRefundPreviewBody {
  readonly orderId: OrderId;
  readonly refundMode: SubscriptionRefundMode;
  readonly targetLineItemIds?: string[];
}
export const AdminSubscriptionRefundPreviewBodySchema: z.ZodType<
  AdminSubscriptionRefundPreviewBody,
  z.ZodTypeDef,
  unknown
> = z.object({
  orderId: OrderIdSchema,
  refundMode: SubscriptionRefundModeSchema.default('STANDARD_REVOKE'),
  targetLineItemIds: z.array(z.string().trim().min(1)).optional(),
});

/** 管理端：发起商业退款 */
export interface AdminSubscriptionRefundCreateBody {
  readonly orderId: OrderId;
  readonly refundMode: SubscriptionRefundMode;
  readonly amountMicros: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly targetLineItemIds?: string[];
}
export const AdminSubscriptionRefundCreateBodySchema: z.ZodType<
  AdminSubscriptionRefundCreateBody,
  z.ZodTypeDef,
  unknown
> = z.object({
  orderId: OrderIdSchema,
  refundMode: SubscriptionRefundModeSchema.default('STANDARD_REVOKE'),
  amountMicros: z.number().int().positive('退款金额必须大于 0'),
  reason: z.string().trim().min(2, '退款原因至少 2 个字符').max(500, '退款原因最长 500 字符'),
  idempotencyKey: IdempotencyKeySchema,
  targetLineItemIds: z.array(z.string().trim().min(1)).optional(),
});

/** 管理端：人工开通按租户定制权益覆写 Schema（BR-02 严格边界校验，绝不污染全局 catalog_skus） */
export const CustomEntitlementsOverrideSchema = z.object({
  monthlyGrantPoints: z.number().int().min(0).max(100_000_000).optional(),
  freeStorageGb: z.number().int().min(1).max(100_000).optional(),
  cloudConcurrencyLimit: z.number().int().min(1).max(1_000).optional(),
  creditPackDiscountBps: z.number().int().min(1_000).max(10_000).optional(),
  carryoverRateBps: z.number().int().min(0).max(10_000).optional(),
  enabledAgents: z.array(z.string().trim().min(1).max(64)).min(1).max(64).optional(),
  maxStores: z.number().int().min(1).max(100_000).optional(),
  maxSubAccounts: z.number().int().min(1).max(100_000).optional(),
  maxDesktopNodes: z.number().int().min(1).max(100_000).optional(),
  maxSocialAccounts: z.number().int().min(1).max(100_000).optional(),
});
export type CustomEntitlementsOverride = z.infer<typeof CustomEntitlementsOverrideSchema>;

/** 管理端：B2B 线下对公/人工开通（支持 ENTERPRISE 与任意正式 PLAN 的合同价与权益定制覆写） */
export const AdminManualActivateBodySchema = z.object({
  skuCode: SkuCodeInputSchema,
  billingCycle: BillingCycleSchema,
  customContractAmountMicros: z.number().int().min(0).optional(),
  customEntitlementsOverride: CustomEntitlementsOverrideSchema.optional(),
  offlinePaymentRef: z.string().trim().min(1).max(128).optional(),
  reason: z.string().trim().min(2, '开通原因至少 2 个字符').max(500, '开通原因最长 500 字符'),
  idempotencyKey: IdempotencyKeySchema,
});
export type AdminManualActivateBody = z.infer<typeof AdminManualActivateBodySchema>;

/** 管理端：人工延期/赠期 */
export const AdminManualExtendBodySchema = z.object({
  extendDays: z.number().int().min(1, '延期天数至少 1 天').max(365, '单次延期最多 365 天'),
  offlinePaymentRef: z.string().trim().min(1).max(128).optional(),
  reason: z.string().trim().min(2, '延期原因至少 2 个字符').max(500, '延期原因最长 500 字符'),
  idempotencyKey: IdempotencyKeySchema,
});
export type AdminManualExtendBody = z.infer<typeof AdminManualExtendBodySchema>;

/** 管理端：手动触发订阅守护任务 */
export const AdminRunSubscriptionJobBodySchema = z.object({
  job: SubscriptionLifecycleJobSchema,
  /** 仅测试环境（NODE_ENV === 'test'）允许注入模拟时间 */
  now: z.string().datetime().optional(),
});
export type AdminRunSubscriptionJobBody = z.infer<typeof AdminRunSubscriptionJobBodySchema>;

export * from './subscription-views.js';
