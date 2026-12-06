import { AppError } from '@lingshu/shared';
import type {
  ChannelPaymentResult,
  ChannelRefundResult,
  CloseTransactionResult,
  CreatePrepayInput,
  CreatePrepayOutput,
  PaymentChannelPort,
} from './payment-channel.port.js';

/**
 * 内置零元抵扣单渠道适配器（ZERO_AMOUNT）：
 * 专用于 payableAmountMicros === 0 的全额抵扣订单，立即返回支付成功结果，且严格禁止原路退款。
 */
export function createZeroAmountAdapter(): PaymentChannelPort {
  const rejectRefund = (): never => {
    throw AppError.of({
      code: 'REFUND_NOT_ALLOWED',
      httpStatus: 400,
      message: '零元抵扣订单不支持发起原路退款',
    });
  };

  return {
    channelCode: 'ZERO_AMOUNT',
    channelFamily: 'zero_amount',
    mode: 'builtin',
    minUnitMicros: 0,
    supportsRefund: false,

    async createPrepay(input: CreatePrepayInput): Promise<CreatePrepayOutput> {
      if (input.amountMicros !== 0) {
        throw AppError.of({
          code: 'VALIDATION_FAILED',
          httpStatus: 400,
          message: 'ZERO_AMOUNT 渠道仅支持 0 元订单',
        });
      }
      const now = new Date();
      return {
        payParams: { mode: 'ZERO_AMOUNT', outTradeNo: input.outTradeNo },
        immediatePaymentResult: {
          outTradeNo: input.outTradeNo,
          providerTransactionId: `zero_${input.outTradeNo}`,
          paidAmountMicros: 0,
          paidAt: now,
          tradeState: 'PAID',
        },
      };
    },

    async queryTransaction(input): Promise<ChannelPaymentResult> {
      return {
        outTradeNo: input.outTradeNo,
        providerTransactionId: `zero_${input.outTradeNo}`,
        paidAmountMicros: 0,
        paidAt: new Date(),
        tradeState: 'PAID',
      };
    },

    async closeTransaction(): Promise<CloseTransactionResult> {
      return { status: 'CLOSED' };
    },

    async verifyAndParsePayCallback(): Promise<ChannelPaymentResult> {
      throw AppError.of({
        code: 'PAYMENT_CHANNEL_UNAVAILABLE',
        httpStatus: 400,
        message: 'ZERO_AMOUNT 渠道不接收外部异步支付回调',
      });
    },

    async createRefund(): Promise<ChannelRefundResult> {
      return rejectRefund();
    },

    async queryRefund(): Promise<ChannelRefundResult> {
      return rejectRefund();
    },

    async verifyAndParseRefundCallback(): Promise<ChannelRefundResult> {
      return rejectRefund();
    },
  };
}
