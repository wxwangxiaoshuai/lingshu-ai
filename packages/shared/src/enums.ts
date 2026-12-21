import { z } from 'zod';

/**
 * 灵枢 AI 全域领域枚举与 Zod Schema（SSOT 单一事实来源）
 * 所有跨包、跨端传输与落库枚举统一在此定义，严禁在 apps/* 或其他子包重复声明字面量联合类型
 */

/** 四档订阅套餐编码（商业模式 v2：雇佣 AI 增长小队） */
export const PLAN_CODES = ['TRIAL', 'LITE', 'PRO', 'ENTERPRISE'] as const;
export const PlanCodeSchema = z.enum(PLAN_CODES);
export type PlanCode = z.infer<typeof PlanCodeSchema>;

/** 套餐升降级权威业务等级序（严禁依赖前端展示 sortOrder） */
export const PLAN_CODE_RANKS: Readonly<Record<PlanCode, number>> = {
  TRIAL: 0,
  LITE: 1,
  PRO: 2,
  ENTERPRISE: 3,
};

/** 订阅计费周期 */
export const BILLING_CYCLES = ['MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export const BillingCycleSchema = z.enum(BILLING_CYCLES);
export type BillingCycle = z.infer<typeof BillingCycleSchema>;

/** 订阅生命周期状态机 */
export const SUBSCRIPTION_STATUSES = [
  'INACTIVE',
  'TRIAL',
  'ACTIVE',
  'PENDING_DOWNGRADE',
  'GRACE_PERIOD',
  'FROZEN_READONLY',
  'ARCHIVED',
] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

/** 商家租户生命周期状态 */
export const TENANT_STATUSES = [
  'INACTIVE',
  'TRIAL',
  'ACTIVE',
  'GRACE_PERIOD',
  'FROZEN_READONLY',
  'ARCHIVED',
] as const;
export const TenantStatusSchema = z.enum(TENANT_STATUSES);
export type TenantStatus = z.infer<typeof TenantStatusSchema>;

/** 门店状态 */
export const STORE_STATUSES = ['ACTIVE', 'FROZEN'] as const;
export const StoreStatusSchema = z.enum(STORE_STATUSES);
export type StoreStatus = z.infer<typeof StoreStatusSchema>;

/** 平台与商家用户角色 */
export const USER_ROLES = ['platform_admin', 'tenant_owner', 'store_manager', 'store_operator'] as const;
export const UserRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof UserRoleSchema>;

/** 商家端可创建/可邀请的子账号角色 */
export const MERCHANT_SUB_ROLES = ['store_manager', 'store_operator'] as const;
export const MerchantSubRoleSchema = z.enum(MERCHANT_SUB_ROLES);
export type MerchantSubRole = z.infer<typeof MerchantSubRoleSchema>;

/** 用户角色中文显示名映射 */
export const USER_ROLE_LABELS: Record<UserRole, string> = {
  platform_admin: '平台管理员',
  tenant_owner: '企业主理人',
  store_manager: '店长',
  store_operator: '门店运营',
};

/** 用户账号状态 */
export const USER_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/** 团队邀请链接状态（含动态计算的 EXPIRED） */
export const TEAM_INVITE_STATUSES = ['ACTIVE', 'REVOKED', 'EXPIRED'] as const;
export const TeamInviteStatusSchema = z.enum(TEAM_INVITE_STATUSES);
export type TeamInviteStatus = z.infer<typeof TeamInviteStatusSchema>;

/** 员工受邀加入申请状态 */
export const TEAM_JOIN_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export const TeamJoinRequestStatusSchema = z.enum(TEAM_JOIN_REQUEST_STATUSES);
export type TeamJoinRequestStatus = z.infer<typeof TeamJoinRequestStatusSchema>;

/** 企业实名认证（KYB）总状态（无主表 VERIFYING 瞬时态，防崩溃卡死） */
export const KYB_STATUSES = [
  'UNSUBMITTED',
  'MANUAL_REVIEW_PENDING',
  'WITHDRAWN',
  'APPROVED',
  'REJECTED',
  'REVOKED',
] as const;
export const KybStatusSchema = z.enum(KYB_STATUSES);
export type KybStatus = z.infer<typeof KybStatusSchema>;

/** 企业实名认证总状态标准展示文案（双端共用 SSOT，严禁界面暴露枚举裸值） */
export const KYB_STATUS_LABELS: Readonly<Record<KybStatus, string>> = {
  UNSUBMITTED: '未认证',
  MANUAL_REVIEW_PENDING: '人工复审中',
  WITHDRAWN: '已撤回',
  APPROVED: '已认证',
  REJECTED: '未通过',
  REVOKED: '已解除',
};

/** 第三方 KYB 单项核验状态 */
export const KYB_CHECK_STATUSES = ['PENDING', 'PASSED', 'FAILED', 'ERROR'] as const;
export const KybCheckStatusSchema = z.enum(KYB_CHECK_STATUSES);
export type KybCheckStatus = z.infer<typeof KybCheckStatusSchema>;

/** 企业实名认证主体类型 */
export const KYB_ENTITY_TYPES = ['ENTERPRISE', 'INDIVIDUAL_BUSINESS'] as const;
export const KybEntityTypeSchema = z.enum(KYB_ENTITY_TYPES);
export type KybEntityType = z.infer<typeof KybEntityTypeSchema>;

/** 企业实名认证 1:N 尝试与处置流水类型 */
export const KYB_ATTEMPT_TYPES = [
  'AUTO_VERIFY',
  'MANUAL_REVIEW',
  'MERCHANT_WITHDRAW',
  'MERCHANT_REVOKE',
  'ADMIN_APPROVE',
  'ADMIN_REJECT',
  'ADMIN_REVOKE',
] as const;
export const KybAttemptTypeSchema = z.enum(KYB_ATTEMPT_TYPES);
export type KybAttemptType = z.infer<typeof KybAttemptTypeSchema>;

/** 通用对象存储：文件生命周期状态 */
export const STORAGE_FILE_STATUSES = ['PENDING', 'CONFIRMED', 'EXPIRED', 'DELETED'] as const;
export const StorageFileStatusSchema = z.enum(STORAGE_FILE_STATUSES);
export type StorageFileStatus = z.infer<typeof StorageFileStatusSchema>;

/** 通用对象存储：对象访问级别 */
export const STORAGE_ACCESS_LEVELS = ['PRIVATE', 'PUBLIC_READ'] as const;
export const StorageAccessLevelSchema = z.enum(STORAGE_ACCESS_LEVELS);
export type StorageAccessLevel = z.infer<typeof StorageAccessLevelSchema>;

/** 通用对象存储：云厂商适配器编码 */
export const STORAGE_PROVIDER_CODES = ['TENCENT_COS'] as const;
export const StorageProviderCodeSchema = z.enum(STORAGE_PROVIDER_CODES);
export type StorageProviderCode = z.infer<typeof StorageProviderCodeSchema>;

/** 独立积分中心：租户积分账户状态 */
export const CREDIT_ACCOUNT_STATUSES = ['ACTIVE', 'FROZEN'] as const;
export const CreditAccountStatusSchema = z.enum(CREDIT_ACCOUNT_STATUSES);
export type CreditAccountStatus = z.infer<typeof CreditAccountStatusSchema>;

/** 独立积分中心：属性驱动积分桶分类（业务无关标签，扣减顺序由 priority 决定） */
export const CREDIT_BUCKET_CATEGORIES = [
  'GIFT',
  'SUBSCRIPTION',
  'TOPUP',
  'COMPENSATION',
  'CUSTOM',
] as const;
export const CreditBucketCategorySchema = z.enum(CREDIT_BUCKET_CATEGORIES);
export type CreditBucketCategory = z.infer<typeof CreditBucketCategorySchema>;

/** 独立积分中心：积分桶生命周期状态 */
export const CREDIT_BUCKET_STATUSES = ['ACTIVE', 'DEPLETED', 'EXPIRED', 'REVOKED'] as const;
export const CreditBucketStatusSchema = z.enum(CREDIT_BUCKET_STATUSES);
export type CreditBucketStatus = z.infer<typeof CreditBucketStatusSchema>;

/** 独立积分中心：持久化在途预冻结单状态 */
export const CREDIT_HOLD_STATUSES = ['HELD', 'COMMITTED', 'RELEASED', 'EXPIRED'] as const;
export const CreditHoldStatusSchema = z.enum(CREDIT_HOLD_STATUSES);
export type CreditHoldStatus = z.infer<typeof CreditHoldStatusSchema>;

/** 独立积分中心：复式流水账本记账类型（严格 append-only） */
export const CREDIT_LEDGER_ENTRY_TYPES = [
  'GRANT',
  'CONSUME',
  'REFUND',
  'REVOKE',
  'EXPIRE',
  'ADJUST',
  'OVERDRAFT_REPAY',
] as const;
export const CreditLedgerEntryTypeSchema = z.enum(CREDIT_LEDGER_ENTRY_TYPES);
export type CreditLedgerEntryType = z.infer<typeof CreditLedgerEntryTypeSchema>;

/** 独立积分中心：来源批次逆向回收模式 */
export const CREDIT_REVOKE_MODES = ['STRICT_FULL', 'REVOKE_REMAINING'] as const;
export const CreditRevokeModeSchema = z.enum(CREDIT_REVOKE_MODES);
export type CreditRevokeMode = z.infer<typeof CreditRevokeModeSchema>;

/** 独立通讯余额流水账本记账类型 */
export const TELECOM_LEDGER_ENTRY_TYPES = ['TOPUP', 'CONSUME', 'REFUND'] as const;
export const TelecomLedgerEntryTypeSchema = z.enum(TELECOM_LEDGER_ENTRY_TYPES);
export type TelecomLedgerEntryType = z.infer<typeof TelecomLedgerEntryTypeSchema>;

/** 免登录公开认证短信验证码场景（供 /auth/sms/send 收窄校验，禁止触发高敏业务场景） */
export const PUBLIC_AUTH_SMS_SCENES = ['register', 'login', 'reset_password', 'invite_join'] as const;
export const PublicAuthSmsSceneSchema = z.enum(PUBLIC_AUTH_SMS_SCENES);
export type PublicAuthSmsScene = z.infer<typeof PublicAuthSmsSceneSchema>;

/** 短信验证码业务场景（全量） */
export const SMS_SCENES = [...PUBLIC_AUTH_SMS_SCENES, 'kyb_revoke'] as const;
export const SmsSceneSchema = z.enum(SMS_SCENES);
export type SmsScene = z.infer<typeof SmsSceneSchema>;

/** 双端隔离会话命名空间 */
export const SESSION_SCOPES = ['merchant', 'admin'] as const;
export const SessionScopeSchema = z.enum(SESSION_SCOPES);
export type SessionScope = z.infer<typeof SessionScopeSchema>;

/** 商家所属行业枚举（注册表单必填） */
export const TENANT_INDUSTRIES = [
  'local_food',
  'beauty_health',
  'retail',
  'education',
  'home_service',
  'culture_tourism',
  'b2b_service',
  'general',
] as const;
export const TenantIndustrySchema = z.enum(TENANT_INDUSTRIES);
export type TenantIndustry = z.infer<typeof TenantIndustrySchema>;

/** 商家行业中文显示名映射 */
export const TENANT_INDUSTRY_LABELS: Record<TenantIndustry, string> = {
  local_food: '本地餐饮',
  beauty_health: '美业丽人',
  retail: '零售商超',
  education: '教育培训',
  home_service: '家居生活服务',
  culture_tourism: '文旅休闲',
  b2b_service: '企业服务',
  general: '其他行业',
};

/** 二级细分赛道按一级大类分组（8 大类 × 19 细分赛道，7 精调 + 12 大类兜底） */
export const TENANT_SUB_INDUSTRIES_BY_PARENT = {
  local_food: ['chinese_dining', 'hotpot_bbq', 'tea_bakery'],
  beauty_health: ['medical_beauty', 'dental', 'beauty_salon'],
  retail: ['brand_specialty', 'gift_tea_wine', 'mom_baby_pet'],
  education: ['vocational_exam', 'youth_quality', 'language_abroad'],
  home_service: ['home_decor', 'home_maintenance'],
  culture_tourism: ['hotel_homestay', 'scenic_camping', 'sports_fitness'],
  b2b_service: ['b2b_saas', 'legal_finance'],
  general: [],
} as const satisfies Record<TenantIndustry, readonly string[]>;

export type TenantSubIndustry =
  (typeof TENANT_SUB_INDUSTRIES_BY_PARENT)[TenantIndustry][number];

export const TENANT_SUB_INDUSTRIES = [
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.local_food,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.beauty_health,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.retail,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.education,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.home_service,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.culture_tourism,
  ...TENANT_SUB_INDUSTRIES_BY_PARENT.b2b_service,
] as const;

export const TenantSubIndustrySchema = z.enum(TENANT_SUB_INDUSTRIES);

/** 二级细分赛道中文显示名映射 */
export const TENANT_SUB_INDUSTRY_LABELS: Readonly<Record<TenantSubIndustry, string>> = {
  chinese_dining: '正餐美食',
  hotpot_bbq: '火锅烧烤',
  tea_bakery: '茶饮烘焙',
  medical_beauty: '医美护肤',
  dental: '口腔医疗',
  beauty_salon: '美业养生',
  brand_specialty: '品牌专卖',
  gift_tea_wine: '烟酒茶礼',
  mom_baby_pet: '母婴宠物',
  vocational_exam: '职业考证',
  youth_quality: '少儿素质',
  language_abroad: '语言留学',
  home_decor: '家装设计',
  home_maintenance: '家政维修与车服',
  hotel_homestay: '民宿酒店',
  scenic_camping: '景区露营',
  sports_fitness: '运动健身',
  b2b_saas: '企业软件与数字化',
  legal_finance: '律所与财税咨询',
};

/** 严格校验二级细分赛道是否归属于指定一级大类（跨类错配返回 false → 业务层抛 422） */
export function isValidSubIndustry(
  industry: TenantIndustry,
  subIndustry: string | null | undefined,
): subIndustry is TenantSubIndustry {
  if (!subIndustry) return false;
  return (TENANT_SUB_INDUSTRIES_BY_PARENT[industry] as readonly string[]).includes(subIndustry);
}

/** 存量旧 GEO 12 项行业编码归一化映射（与 0052 迁移 SQL 严格同源） */
export function normalizeLegacyGeoIndustryCode(raw: string): {
  readonly industry: TenantIndustry;
  readonly subIndustry: TenantSubIndustry | null;
} {
  const LEGACY_MAP: Readonly<Record<string, { industry: TenantIndustry; subIndustry: TenantSubIndustry | null }>> = {
    catering: { industry: 'local_food', subIndustry: null },
    dental: { industry: 'beauty_health', subIndustry: 'dental' },
    medical_beauty: { industry: 'beauty_health', subIndustry: 'medical_beauty' },
    home_decor: { industry: 'home_service', subIndustry: 'home_decor' },
    auto_service: { industry: 'home_service', subIndustry: 'home_maintenance' },
    pet_service: { industry: 'retail', subIndustry: 'mom_baby_pet' },
    fitness: { industry: 'culture_tourism', subIndustry: 'sports_fitness' },
    b2b_saas: { industry: 'b2b_service', subIndustry: 'b2b_saas' },
    legal: { industry: 'b2b_service', subIndustry: 'legal_finance' },
    finance: { industry: 'b2b_service', subIndustry: 'legal_finance' },
  };
  if (Object.hasOwn(LEGACY_MAP, raw)) return LEGACY_MAP[raw]!;
  if ((TENANT_INDUSTRIES as readonly string[]).includes(raw)) {
    return { industry: raw as TenantIndustry, subIndustry: null };
  }
  return { industry: 'general', subIndustry: null };
}

/** 业务订单支付状态（与履约状态严格正交） */
export const ORDER_PAYMENT_STATUSES = [
  'UNPAID',
  'PAID',
  'CLOSED',
  'PARTIAL_REFUNDED',
  'REFUNDED',
] as const;
export const OrderPaymentStatusSchema = z.enum(ORDER_PAYMENT_STATUSES);
export type OrderPaymentStatus = z.infer<typeof OrderPaymentStatusSchema>;

/** 业务订单履约状态（与支付状态严格正交） */
export const ORDER_FULFILLMENT_STATUSES = [
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'CONFLICT',
  'MANUAL_RESOLVED',
] as const;
export const OrderFulfillmentStatusSchema = z.enum(ORDER_FULFILLMENT_STATUSES);
export type OrderFulfillmentStatus = z.infer<typeof OrderFulfillmentStatusSchema>;

/** 1:N 支付尝试与交易流水状态 */
export const PAYMENT_TX_STATUSES = [
  'PENDING',
  'SUCCEEDED',
  'CLOSED',
  'FAILED',
  'DUPLICATE_PAID',
] as const;
export const PaymentTxStatusSchema = z.enum(PAYMENT_TX_STATUSES);
export type PaymentTxStatus = z.infer<typeof PaymentTxStatusSchema>;

/** 1:N 逆向退款单状态 */
export const REFUND_ORDER_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED', 'CLOSED'] as const;
export const RefundOrderStatusSchema = z.enum(REFUND_ORDER_STATUSES);
export type RefundOrderStatus = z.infer<typeof RefundOrderStatusSchema>;

/** 已内置支持的支付渠道编码（通过 PaymentChannelRegistry 开放扩展） */
export const PAYMENT_CHANNEL_CODES = ['WECHAT_NATIVE', 'WECHAT_JSAPI', 'ZERO_AMOUNT'] as const;
export const PaymentChannelCodeSchema = z.enum(PAYMENT_CHANNEL_CODES);
export type PaymentChannelCode = z.infer<typeof PaymentChannelCodeSchema>;

/** 商业化商品目录：SKU 分类（商业模式 v2 零月付 Add-on） */
export const CATALOG_SKU_TYPES = ['PLAN', 'TRIAL_PACK', 'CREDIT_PACK'] as const;
export const CatalogSkuTypeSchema = z.enum(CATALOG_SKU_TYPES);
export type CatalogSkuType = z.infer<typeof CatalogSkuTypeSchema>;

/** 商业化商品目录：SKU 销售渠道（SELF_SERVE 自助购买 / CONTACT_SALES 大客户联系销售线下签约） */
export const CATALOG_PURCHASE_CHANNELS = ['SELF_SERVE', 'CONTACT_SALES'] as const;
export const CatalogPurchaseChannelSchema = z.enum(CATALOG_PURCHASE_CHANNELS);
export type CatalogPurchaseChannel = z.infer<typeof CatalogPurchaseChannelSchema>;

/** 商业化商品目录：SKU 生命周期状态 */
export const CATALOG_STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED'] as const;
export const CatalogStatusSchema = z.enum(CATALOG_STATUSES);
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

/** 用量计量计价规则：生命周期状态 */
export const PRICING_METER_STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED'] as const;
export const PricingMeterStatusSchema = z.enum(PRICING_METER_STATUSES);
export type PricingMeterStatus = z.infer<typeof PricingMeterStatusSchema>;

/** 用量计量计价规则：计费形态 */
export const PRICING_METER_MODES = ['LLM_TOKEN', 'FLAT_UNIT'] as const;
export const PricingMeterModeSchema = z.enum(PRICING_METER_MODES);
export type PricingMeterMode = z.infer<typeof PricingMeterModeSchema>;

/** 用量计量计价规则：通用按量步长取整方式 */
export const FLAT_UNIT_ROUNDING_MODES = ['CEIL', 'EXACT'] as const;
export const FlatUnitRoundingModeSchema = z.enum(FLAT_UNIT_ROUNDING_MODES);
export type FlatUnitRoundingMode = z.infer<typeof FlatUnitRoundingModeSchema>;

/** 用量计量计价规则：对外扣分策略（PLATFORM_ABSORBED 表示平台承担、对商家 0 扣分仅记 COGS） */
export const CHARGING_STRATEGIES = ['COST_MARKUP', 'FIXED_POINTS', 'PLATFORM_ABSORBED'] as const;
export const ChargingStrategySchema = z.enum(CHARGING_STRATEGIES);
export type ChargingStrategy = z.infer<typeof ChargingStrategySchema>;

/** 用量计量计价规则：峰谷/缓存红利归属模式 */
export const BENEFIT_ALLOCATION_MODES = ['PASS_THROUGH', 'PLATFORM_ARBITRAGE'] as const;
export const BenefitAllocationModeSchema = z.enum(BENEFIT_ALLOCATION_MODES);
export type BenefitAllocationMode = z.infer<typeof BenefitAllocationModeSchema>;
