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

/** AI 员工编码标准中文映射（双端 SSOT） */
export interface AiAgentDisplayInfo {
  readonly code: string;
  readonly name: string;
  readonly summary: string;
}

/** 8 位正式活跃数字员工字典（全套餐放开，双端活跃目录唯一真源） */
export const ACTIVE_OFFICIAL_AI_AGENT_CATALOG = {
  orchestrator: { name: 'AI 经营总管家', summary: '全局统筹与对话任务编排' },
  acquisition: { name: '获客官', summary: '同城追爆仿写、门店引流活动与多平台合规种草' },
  geo: { name: 'GEO 专员', summary: 'AI 搜店诊断、托管名片页与高权重信源获客' },
  wecom_basic: {
    name: '企微私域管家',
    summary: '承接微信客服 24 小时咨询、获客活码、客户群、沉默唤醒与朋友圈养熟',
  },
  radar: {
    name: '全域拓客雷达',
    summary: '扫描公域评论区高意向留言与官方地图商机，摸底周边同行并一键入线索池',
  },
  private_skill: {
    name: 'AI 销冠教练',
    summary: '萃取本店销冠成交话术、沉淀异议攻防手册、聊单 3 秒救急与新人实战对练',
  },
  multi_store_brain: {
    name: '经营分析大脑',
    summary: '实时体检门店线索漏斗与渠道转化，定位异常波动，多店自动对比标杆短板',
  },
  legal: { name: 'AI 法务官', summary: '智能合同与合规审查' },
} as const satisfies Readonly<Record<string, { readonly name: string; readonly summary: string }>>;

/** 8 位正式数字员工编码数组（套餐编制、种子与商家端默认目录真源） */
export const ACTIVE_OFFICIAL_AI_AGENT_CODES = Object.keys(ACTIVE_OFFICIAL_AI_AGENT_CATALOG) as [
  keyof typeof ACTIVE_OFFICIAL_AI_AGENT_CATALOG,
  ...(keyof typeof ACTIVE_OFFICIAL_AI_AGENT_CATALOG)[],
];
export type ActiveOfficialAiAgentCode = keyof typeof ACTIVE_OFFICIAL_AI_AGENT_CATALOG;

/** 2 位入口级隐藏官方数字员工字典（商家端隐藏，管理端停用态可见） */
export const HIDDEN_OFFICIAL_AI_AGENT_CATALOG = {
  voice_outbound: { name: 'AI 外呼专员', summary: '语音线索跟进' },
  live_host: { name: '数字人直播场控', summary: '直播间互动与场控' },
} as const satisfies Readonly<Record<string, { readonly name: string; readonly summary: string }>>;

export const HIDDEN_OFFICIAL_AI_AGENT_CODES = Object.keys(HIDDEN_OFFICIAL_AI_AGENT_CATALOG) as [
  keyof typeof HIDDEN_OFFICIAL_AI_AGENT_CATALOG,
  ...(keyof typeof HIDDEN_OFFICIAL_AI_AGENT_CATALOG)[],
];
export type HiddenOfficialAiAgentCode = keyof typeof HIDDEN_OFFICIAL_AI_AGENT_CATALOG;

/** 10 位官方数字员工全集字典（8 正式 + 2 隐藏，已彻底移除 growth_trial） */
export const OFFICIAL_AI_AGENT_CATALOG = {
  ...ACTIVE_OFFICIAL_AI_AGENT_CATALOG,
  ...HIDDEN_OFFICIAL_AI_AGENT_CATALOG,
} as const satisfies Readonly<Record<string, { readonly name: string; readonly summary: string }>>;

/** 已退役历史员工展示兜底（仅用于历史会话与审计只读回放宽容降级） */
export const RETIRED_AGENT_DISPLAY_FALLBACK: Readonly<
  Record<string, { readonly name: string; readonly summary: string }>
> = {
  growth_trial: { name: '历史体验员工', summary: '已退役的历史体验数字员工' },
};

/** 兼容下游按 string 索引访问的只读员工展示字典 */
export const AI_AGENT_CATALOG: Readonly<Record<string, { readonly name: string; readonly summary: string }>> =
  OFFICIAL_AI_AGENT_CATALOG;

/** 未知或已退役编码兜底返回友好展示名，避免历史会话回放或后端扩展新员工时渲染异常 */
export function getAiAgentDisplay(code: string): AiAgentDisplayInfo {
  const entry = AI_AGENT_CATALOG[code] ?? RETIRED_AGENT_DISPLAY_FALLBACK[code];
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
