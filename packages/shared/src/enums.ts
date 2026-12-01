import { z } from 'zod';

/**
 * 灵枢 AI 全域领域枚举与 Zod Schema（SSOT 单一事实来源）
 * 所有跨包、跨端传输与落库枚举统一在此定义，严禁在 apps/* 或其他子包重复声明字面量联合类型
 */

/** 四档订阅套餐编码 */
export const PLAN_CODES = ['KYB_TRIAL', 'STARTER', 'GROWTH', 'FLAGSHIP'] as const;
export const PlanCodeSchema = z.enum(PLAN_CODES);
export type PlanCode = z.infer<typeof PlanCodeSchema>;

/** 订阅计费周期 */
export const BILLING_CYCLES = ['MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export const BillingCycleSchema = z.enum(BILLING_CYCLES);
export type BillingCycle = z.infer<typeof BillingCycleSchema>;

/** 订阅生命周期状态机 */
export const SUBSCRIPTION_STATUSES = [
  'UNVERIFIED',
  'KYB_TRIAL',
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
  'UNVERIFIED',
  'KYB_TRIAL',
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

/** 用户账号状态 */
export const USER_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/** 企业实名认证（KYB）总状态 */
export const KYB_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export const KybStatusSchema = z.enum(KYB_STATUSES);
export type KybStatus = z.infer<typeof KybStatusSchema>;

/** 第三方 KYB 单项核验状态 */
export const KYB_CHECK_STATUSES = ['PENDING', 'PASSED', 'FAILED'] as const;
export const KybCheckStatusSchema = z.enum(KYB_CHECK_STATUSES);
export type KybCheckStatus = z.infer<typeof KybCheckStatusSchema>;

/** 算力积分桶类型（对应扣减优先级 1~4） */
export const CREDIT_BUCKET_TYPES = ['TRIAL_GIFT', 'MONTHLY_GRANT', 'TOPUP_PACK', 'OVERDRAFT_BUFFER'] as const;
export const CreditBucketTypeSchema = z.enum(CREDIT_BUCKET_TYPES);
export type CreditBucketType = z.infer<typeof CreditBucketTypeSchema>;

/** 算力积分流水账本记账类型 */
export const CREDIT_LEDGER_ENTRY_TYPES = ['GRANT', 'CONSUME', 'REFUND', 'ADJUST'] as const;
export const CreditLedgerEntryTypeSchema = z.enum(CREDIT_LEDGER_ENTRY_TYPES);
export type CreditLedgerEntryType = z.infer<typeof CreditLedgerEntryTypeSchema>;

/** 独立通讯余额流水账本记账类型 */
export const TELECOM_LEDGER_ENTRY_TYPES = ['TOPUP', 'CONSUME', 'REFUND'] as const;
export const TelecomLedgerEntryTypeSchema = z.enum(TELECOM_LEDGER_ENTRY_TYPES);
export type TelecomLedgerEntryType = z.infer<typeof TelecomLedgerEntryTypeSchema>;
