import { MerchantApiError } from '../../api-client';

export type SubmitFollowUp =
  | { readonly kind: 'busy' }
  | { readonly kind: 'credit'; readonly message: string }
  | { readonly kind: 'face' }
  | { readonly kind: 'payment' }
  | { readonly kind: 'manual' }
  | { readonly kind: 'message'; readonly message: string };

export function classifySubmitError(err: unknown): SubmitFollowUp {
  if (!(err instanceof MerchantApiError)) {
    return { kind: 'message', message: err instanceof Error ? err.message : '提交失败，请稍后重试' };
  }
  if (err.code === 'KYB_PROVIDER_UNAVAILABLE') return { kind: 'busy' };
  if (err.code === 'KYB_CREDIT_CODE_OCCUPIED') return { kind: 'credit', message: err.message };
  if (err.code === 'KYB_FACE_SESSION_INVALID') return { kind: 'face' };
  if (err.code === 'KYB_PAYMENT_REQUIRED') return { kind: 'payment' };
  if (err.code === 'KYB_ATTEMPTS_EXCEEDED') return { kind: 'manual' };
  return { kind: 'message', message: err.message };
}
