import { AppError, type TenantContext } from '@lingshu/shared';

export interface RealtimeVoiceCapability {
  /** 实时语音预留防误调占位：Phase 2/3 归属独立 voice-gateway 承接双工音频流（FR-07 / AC-09） */
  connect(ctx: TenantContext): Promise<never>;
}

export function createRealtimeVoiceCapability(): RealtimeVoiceCapability {
  return {
    async connect(_ctx: TenantContext): Promise<never> {
      throw AppError.of({
        code: 'MODEL_RUNTIME_CAPABILITY_RESERVED',
        httpStatus: 501,
        message: '实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。',
        retryable: false,
      });
    },
  };
}
