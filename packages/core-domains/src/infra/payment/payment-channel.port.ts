import type { PaymentChannelCode } from '@lingshu/shared';

/** 标准化渠道支付结果（支付回调验签解析与主动查单共用） */
export interface ChannelPaymentResult {
  readonly outTradeNo: string;
  readonly providerTransactionId: string;
  readonly paidAmountMicros: number;
  readonly paidAt: Date;
  readonly tradeState: 'PAID' | 'PENDING' | 'CLOSED' | 'FAILED';
  readonly rawSummary?: Record<string, unknown>;
}

/** 标准化渠道退款结果（退款发起、退款回调与主动查退共用） */
export interface ChannelRefundResult {
  readonly outRefundNo: string;
  readonly providerRefundId: string;
  readonly refundAmountMicros: number;
  readonly status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CLOSED' | 'NOT_FOUND';
  readonly refundedAt?: Date;
  readonly failReason?: string;
}

/** 渠道关单探测结果：关单前若渠道已扣款必须携带支付结果转入补单流 */
export type CloseTransactionResult =
  | { readonly status: 'CLOSED' }
  | { readonly status: 'ALREADY_PAID'; readonly paymentResult: ChannelPaymentResult };

export interface CreatePrepayInput {
  readonly outTradeNo: string;
  readonly amountMicros: number;
  readonly subject: string;
  readonly expiresAt: Date;
  readonly channelParams?: Record<string, unknown>;
}

export interface CreatePrepayOutput {
  readonly payParams: Record<string, unknown>;
  readonly immediatePaymentResult?: ChannelPaymentResult;
}

export interface CreateRefundInput {
  readonly outTradeNo: string;
  readonly outRefundNo: string;
  readonly totalAmountMicros: number;
  readonly refundAmountMicros: number;
  readonly reason: string;
}

export interface VerifyCallbackInput {
  readonly rawBody: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

/**
 * 统一多渠道支付网关端口（六边形基础设施端口，归位 apps/api/src/infra/payment/）：
 * 业务订单模块仅依赖本端口，严禁直接耦合微信/支付宝等任何外部网关 SDK 或协议细节。
 */
export interface PaymentChannelPort {
  readonly channelCode: PaymentChannelCode;
  /** 渠道大类（小写），用于公开回调大类归一化路由，如 'wechat' */
  readonly channelFamily: string;
  /** 渠道运行模式，决定是否允许挂载 mock 回调端点 */
  readonly mode: 'mock' | 'prod' | 'builtin';
  /** 渠道支持的最小金额单位（微元），微信为 10_000（1 分），ZERO_AMOUNT 为 0 */
  readonly minUnitMicros: number;
  readonly supportsRefund: boolean;

  createPrepay(input: CreatePrepayInput): Promise<CreatePrepayOutput>;
  queryTransaction(input: { readonly outTradeNo: string }): Promise<ChannelPaymentResult>;
  closeTransaction(input: { readonly outTradeNo: string }): Promise<CloseTransactionResult>;
  verifyAndParsePayCallback(input: VerifyCallbackInput): Promise<ChannelPaymentResult>;
  createRefund(input: CreateRefundInput): Promise<ChannelRefundResult>;
  queryRefund(input: { readonly outRefundNo: string }): Promise<ChannelRefundResult>;
  verifyAndParseRefundCallback(input: VerifyCallbackInput): Promise<ChannelRefundResult>;
}
