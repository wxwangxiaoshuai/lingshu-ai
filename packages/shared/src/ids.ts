import { randomBytes } from 'node:crypto';
import { z } from 'zod';

/** Branded ID 类型工具：在编译期防止不同业务主键互相混传 */
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TenantId = Brand<string, 'TenantId'>;
export type StoreId = Brand<string, 'StoreId'>;
export type UserId = Brand<string, 'UserId'>;
export type KybId = Brand<string, 'KybId'>;
export type KybAttemptId = Brand<string, 'KybAttemptId'>;
export type FileId = Brand<string, 'FileId'>;
export type SubscriptionId = Brand<string, 'SubscriptionId'>;
export type BucketId = Brand<string, 'BucketId'>;
export type LedgerId = Brand<string, 'LedgerId'>;
export type LedgerAllocationId = Brand<string, 'LedgerAllocationId'>;
export type HoldId = Brand<string, 'HoldId'>;
export type TraceId = Brand<string, 'TraceId'>;
export type TeamInviteId = Brand<string, 'TeamInviteId'>;
export type TeamJoinRequestId = Brand<string, 'TeamJoinRequestId'>;
export type OrderId = Brand<string, 'OrderId'>;
export type PaymentTransactionId = Brand<string, 'PaymentTransactionId'>;
export type RefundOrderId = Brand<string, 'RefundOrderId'>;

/** 无登录态系统支付/退款回调及定时关单任务专用审计操作人 ID */
export const SYSTEM_PAYMENT_ACTOR_ID = 'usr_system_payment' as UserId;

/** 独立积分中心后台守护扫表与对账自愈任务专用审计操作人 ID */
export const SYSTEM_CREDIT_ACTOR_ID = 'usr_system_credit' as UserId;

/**
 * 构造带前缀校验的 Zod Branded ID Schema：
 * 在入口校验阶段即完成类型收窄，杜绝业务层滥用 `as TenantId` 强转
 */
export function brandedIdSchema<T extends string>(prefix: string, label = '业务 ID') {
  return z
    .string()
    .trim()
    .min(prefix.length + 2, `${label}格式无效`)
    .startsWith(`${prefix}_`, `${label}必须以 ${prefix}_ 开头`)
    .transform((val) => val as T);
}

export const TenantIdSchema = brandedIdSchema<TenantId>('tn', '租户 ID');
export const StoreIdSchema = brandedIdSchema<StoreId>('st', '门店 ID');
export const UserIdSchema = brandedIdSchema<UserId>('usr', '用户 ID');
export const KybIdSchema = brandedIdSchema<KybId>('kyb', 'KYB 认证 ID');
export const KybAttemptIdSchema = brandedIdSchema<KybAttemptId>('kyba', 'KYB 尝试流水 ID');
export const FileIdSchema = brandedIdSchema<FileId>('file', '文件 ID');
export const SubscriptionIdSchema = brandedIdSchema<SubscriptionId>('sub', '订阅 ID');
export const BucketIdSchema = brandedIdSchema<BucketId>('bkt', '积分桶 ID');
export const LedgerIdSchema = brandedIdSchema<LedgerId>('ldg', '流水 ID');
export const LedgerAllocationIdSchema = brandedIdSchema<LedgerAllocationId>('alc', '流水分摊明细 ID');
export const HoldIdSchema = brandedIdSchema<HoldId>('hld', '预冻结 ID');
export const TraceIdSchema = brandedIdSchema<TraceId>('trc', '链路追踪 ID');
export const TeamInviteIdSchema = brandedIdSchema<TeamInviteId>('inv', '邀请链接 ID');
export const TeamJoinRequestIdSchema = brandedIdSchema<TeamJoinRequestId>('req', '加入申请 ID');
export const OrderIdSchema = brandedIdSchema<OrderId>('ord', '订单 ID');
export const PaymentTransactionIdSchema = brandedIdSchema<PaymentTransactionId>('pay', '支付交易 ID');
export const RefundOrderIdSchema = brandedIdSchema<RefundOrderId>('rfd', '退款单 ID');

/**
 * 生成带业务前缀的全局唯一 ID（时间有序前缀 + 随机熵）
 * 禁止向外暴露数据库自增整型主键
 */
export function createPrefixedId<T extends string>(prefix: string): T {
  const ts = Date.now().toString(36);
  const rand = randomBytes(8).toString('hex');
  return `${prefix}_${ts}${rand}` as T;
}

export const IdFactory = {
  tenant: () => createPrefixedId<TenantId>('tn'),
  store: () => createPrefixedId<StoreId>('st'),
  user: () => createPrefixedId<UserId>('usr'),
  kyb: () => createPrefixedId<KybId>('kyb'),
  kybAttempt: () => createPrefixedId<KybAttemptId>('kyba'),
  file: () => createPrefixedId<FileId>('file'),
  subscription: () => createPrefixedId<SubscriptionId>('sub'),
  bucket: () => createPrefixedId<BucketId>('bkt'),
  ledger: () => createPrefixedId<LedgerId>('ldg'),
  ledgerAllocation: () => createPrefixedId<LedgerAllocationId>('alc'),
  hold: () => createPrefixedId<HoldId>('hld'),
  trace: () => createPrefixedId<TraceId>('trc'),
  teamInvite: () => createPrefixedId<TeamInviteId>('inv'),
  teamJoinRequest: () => createPrefixedId<TeamJoinRequestId>('req'),
  order: () => createPrefixedId<OrderId>('ord'),
  paymentTx: () => createPrefixedId<PaymentTransactionId>('pay'),
  refundOrder: () => createPrefixedId<RefundOrderId>('rfd'),
} as const;
