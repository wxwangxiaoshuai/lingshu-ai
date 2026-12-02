import { AppError, type PaymentChannelCode } from '@lingshu/shared';
import type { PaymentChannelPort } from './payment-channel.port.js';

export interface PaymentChannelRegistry {
  register(adapter: PaymentChannelPort): void;
  getByCode(channelCode: PaymentChannelCode): PaymentChannelPort;
  resolveForCallback(channelParam: string): PaymentChannelPort;
  hasAnyMockChannel(): boolean;
  listCodes(): PaymentChannelCode[];
}

/**
 * 多渠道支付网关注册表：
 * 维护按具体 channelCode 与小写 channelFamily 的双索引，支撑公开回调路径归一化分发与未来渠道零改造扩展。
 */
export function createPaymentChannelRegistry(): PaymentChannelRegistry {
  const byCode = new Map<PaymentChannelCode, PaymentChannelPort>();
  const byLowerCode = new Map<string, PaymentChannelPort>();
  const byFamily = new Map<string, PaymentChannelPort>();

  return {
    register(adapter: PaymentChannelPort): void {
      if (byCode.has(adapter.channelCode)) {
        throw AppError.of({
          code: 'RESOURCE_CONFLICT',
          httpStatus: 500,
          message: `支付渠道 ${adapter.channelCode} 重复注册`,
        });
      }
      byCode.set(adapter.channelCode, adapter);
      byLowerCode.set(adapter.channelCode.toLowerCase(), adapter);
      const familyKey = adapter.channelFamily.trim().toLowerCase();
      if (!byFamily.has(familyKey)) {
        byFamily.set(familyKey, adapter);
      }
    },

    getByCode(channelCode: PaymentChannelCode): PaymentChannelPort {
      const adapter = byCode.get(channelCode);
      if (!adapter) {
        throw AppError.of({
          code: 'PAYMENT_CHANNEL_UNAVAILABLE',
          httpStatus: 400,
          message: `支付渠道 ${channelCode} 未启用或不支持`,
        });
      }
      return adapter;
    },

    resolveForCallback(channelParam: string): PaymentChannelPort {
      const normalized = channelParam.trim().toLowerCase();
      const adapter = byLowerCode.get(normalized) ?? byFamily.get(normalized);
      if (!adapter) {
        throw AppError.of({
          code: 'PAYMENT_CHANNEL_UNAVAILABLE',
          httpStatus: 400,
          message: `未知支付回调渠道: ${channelParam}`,
        });
      }
      return adapter;
    },

    hasAnyMockChannel(): boolean {
      for (const adapter of byCode.values()) {
        if (adapter.mode === 'mock') return true;
      }
      return false;
    },

    listCodes(): PaymentChannelCode[] {
      return [...byCode.keys()];
    },
  };
}
