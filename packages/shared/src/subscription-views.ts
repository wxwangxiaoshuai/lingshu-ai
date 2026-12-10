import type { BillingCycle, PlanCode, SubscriptionStatus } from './enums.js';
import type {
  SubscriptionCreditGrantType,
  SubscriptionCreditScheduleStatus,
  SubscriptionRefundMode,
  SubscriptionRefundRollbackStatus,
} from './subscription.js';

/** 浏览器安全常量：注册到 994 订单履约注册表的唯一业务域标识 */
export const SUBSCRIPTION_BIZ_DOMAIN_KEY = 'subscription' as const;

/** 浏览器安全常量：管理端可手动触发的订阅守护任务类型 */
export const SUBSCRIPTION_LIFECYCLE_JOB_LIST = [
  'monthly_grant',
  'credit_carryover',
  'downgrade_switch',
  'lifecycle_expiry',
] as const;

/** 11 位 AI 员工编码标准中文映射（双端 SSOT，PRD 第 8 节） */
export interface AiAgentDisplayInfo {
  readonly code: string;
  readonly name: string;
  readonly summary: string;
}

/** 11 位官方初始数字员工强类型字典（供 Seed 与 OfficialAiAgentCode 类型推导） */
export const OFFICIAL_AI_AGENT_CATALOG = {
  orchestrator: { name: 'AI 经营总管家', summary: '全局统筹与对话任务编排' },
  growth_trial: { name: '体验数字员工', summary: '跑通首条线索与追爆预览' },
  acquisition: { name: '获客官', summary: '多平台内容与获客发布' },
  geo: { name: 'GEO 专员', summary: '品牌全域搜索优化' },
  wecom_basic: { name: '企微基础客服', summary: '私域线索 24h 承接' },
  radar: { name: '评论截流雷达', summary: '全域意向评论捕捉' },
  voice_outbound: { name: 'AI 外呼专员', summary: '语音线索跟进' },
  legal: { name: 'AI 法务官', summary: '智能合同与合规审查' },
  live_host: { name: '数字人直播场控', summary: '直播间互动与场控' },
  multi_store_brain: { name: '多店经营大脑', summary: '跨店经营复盘与协同' },
  private_skill: { name: '销冠私有技能', summary: '沉淀专属销冠话术与连接器' },
} as const satisfies Readonly<Record<string, { readonly name: string; readonly summary: string }>>;

/** 兼容下游按 string 索引访问的只读员工展示字典 */
export const AI_AGENT_CATALOG: Readonly<Record<string, { readonly name: string; readonly summary: string }>> =
  OFFICIAL_AI_AGENT_CATALOG;

/** 未知编码兜底原样返回，避免后端扩展新员工时前端渲染异常 */
export function getAiAgentDisplay(code: string): AiAgentDisplayInfo {
  const entry = AI_AGENT_CATALOG[code];
  if (entry) return { code, name: entry.name, summary: entry.summary };
  return { code, name: code, summary: '' };
}

/** 租户订阅按月发分排期只读 DTO（管理端租户详情展示） */
export interface SubscriptionCreditScheduleDto {
  readonly id: string;
  readonly sourceOrderId: string;
  readonly periodIndex: number;
  readonly grantType: SubscriptionCreditGrantType;
  readonly grantPoints: number;
  readonly scheduledAt: string;
  readonly bucketExpiresAt: string;
  readonly status: SubscriptionCreditScheduleStatus;
  readonly grantedAt: string | null;
}

/** 租户商业退款记录只读 DTO（管理端租户详情展示） */
export interface SubscriptionRefundRecordDto {
  readonly id: string;
  readonly orderId: string;
  readonly refundOrderId: string | null;
  readonly refundMode: SubscriptionRefundMode;
  readonly amountMicros: number;
  readonly reason: string;
  readonly rollbackStatus: SubscriptionRefundRollbackStatus;
  readonly settledAt: string | null;
  readonly createdAt: string;
}

/** 双端共享的当前订阅与权益聚合视图 DTO */
export interface MerchantSubscriptionViewDto {
  readonly subscription: {
    readonly id: string | null;
    readonly status: SubscriptionStatus;
    readonly planCode: PlanCode;
    readonly billingCycle: BillingCycle;
    readonly skuCode: string | null;
    readonly skuVersion: number | null;
    readonly currentPeriodStart: string | null;
    readonly currentPeriodEnd: string | null;
    readonly gracePeriodEnd: string | null;
    readonly frozenAt: string | null;
    readonly pendingPlanCode: PlanCode | null;
    readonly pendingEffectiveAt: string | null;
    readonly pendingBillingCycle: BillingCycle | null;
    readonly hasEverSubscribedFormal: boolean;
  };
  readonly quota: {
    readonly maxStores: number;
    readonly maxSubAccounts: number;
    readonly maxDesktopNodes: number;
    readonly maxSocialAccounts: number;
    readonly freeStorageGb: number;
    readonly cloudConcurrencyLimit: number;
    readonly creditPackDiscountBps: number;
    readonly carryoverRateBps: number;
    readonly allowTempHire: boolean;
  };
  readonly enabledAgents: readonly string[];
  readonly monthlyGrantPoints: number;
  readonly usage: {
    readonly activeStores: number;
    readonly activeSubAccounts: number;
  };
  readonly nextCreditGrantAt: string | null;
  readonly pendingCreditScheduleCount: number;
}

/** 管理端租户订阅详情扩展视图 DTO（包含大客定制覆写标识、合同实收、发分排期与退款记录） */
export interface AdminSubscriptionDetailViewDto extends MerchantSubscriptionViewDto {
  readonly isCustomOverride: boolean;
  readonly currentPeriodPaidMicros: number | null;
  readonly creditSchedules: readonly SubscriptionCreditScheduleDto[];
  readonly refundRecords: readonly SubscriptionRefundRecordDto[];
}
