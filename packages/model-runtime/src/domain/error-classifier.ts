import { AppError, type ErrorCode } from '@lingshu/shared';
import type { NormalizedTokenUsage } from './token-normalizer.js';

/**
 * 同步结构化输出触发 JSON L3 纠错后仍失败的专用异常：
 * 携带累计两次上游调用后的精确四维 Token 用量，供治理管线 finally 精确结算与落库观测。
 */
export class StructuredOutputRepairError extends Error {
  readonly outputChars: number;
  readonly accumulatedUsage: NormalizedTokenUsage;
  readonly reason: string;

  constructor(input: {
    readonly reason: string;
    readonly outputChars: number;
    readonly accumulatedUsage: NormalizedTokenUsage;
  }) {
    super(input.reason);
    this.name = 'StructuredOutputRepairError';
    this.reason = input.reason;
    this.outputChars = input.outputChars;
    this.accumulatedUsage = input.accumulatedUsage;
  }
}

export interface ClassifiedProviderError {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly countsAsCircuitFailure: boolean;
  readonly httpStatus: number | null;
  readonly isTimeout: boolean;
  readonly appError: AppError;
}

/**
 * BR-05：将上游协议异常精准分类为「可重试/计入熔断」与「不可重试（主动 Abort / 参数错误 / 余额不足 / 结构化失败）」
 */
export function classifyProviderError(err: unknown, callerSignal?: AbortSignal): ClassifiedProviderError {
  if (callerSignal?.aborted) {
    return {
      code: 'MODEL_ABORTED',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: 499,
      isTimeout: false,
      appError: AppError.of({
        code: 'MODEL_ABORTED',
        httpStatus: 499,
        message: '模型调用已主动中止',
        retryable: false,
      }),
    };
  }

  if (err instanceof StructuredOutputRepairError) {
    return {
      code: 'MODEL_STRUCTURED_OUTPUT_FAILED',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: 422,
      isTimeout: false,
      appError: AppError.of({
        code: 'MODEL_STRUCTURED_OUTPUT_FAILED',
        httpStatus: 422,
        message: `模型结构化输出校验失败（L3 纠错后仍不合规）：${err.reason}`,
        retryable: false,
      }),
    };
  }

  if (err instanceof AppError) {
    const circuitFailure =
      err.code === 'MODEL_PROVIDER_UNAVAILABLE' || err.code === 'MODEL_CIRCUIT_OPEN';
    return {
      code: err.code,
      retryable: err.retryable,
      countsAsCircuitFailure: circuitFailure,
      httpStatus: err.httpStatus,
      isTimeout: err.httpStatus === 504,
      appError: err,
    };
  }

  const statusCode = extractHttpStatus(err);
  const message = err instanceof Error ? err.message : String(err);
  const isTimeout =
    (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
    /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed/i.test(message);

  if (isTimeout) {
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: true,
      countsAsCircuitFailure: true,
      httpStatus: 504,
      isTimeout: true,
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 504,
        message: '上游模型响应超时（长时间未返回新内容），请稍后重试',
        retryable: true,
      }),
    };
  }

  // 429 限流 / 5xx 服务端故障 / 401/403 凭证失效 -> 计入熔断并允许切换备渠道
  if (statusCode === 429 || (statusCode !== null && statusCode >= 500) || statusCode === 401 || statusCode === 403) {
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: true,
      countsAsCircuitFailure: true,
      httpStatus: statusCode,
      isTimeout: false,
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: `上游模型通道暂不可用（HTTP ${statusCode}）`,
        retryable: true,
        detail: { statusCode, upstreamMessage: message.slice(0, 200) },
      }),
    };
  }

  // 400 / 422 等请求参数错误 -> 不可重试、不触发熔断
  if (statusCode !== null && statusCode >= 400 && statusCode < 500) {
    return {
      code: 'VALIDATION_FAILED',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: statusCode,
      isTimeout: false,
      appError: AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: `上游模型拒绝请求参数（HTTP ${statusCode}）`,
        retryable: false,
        detail: { statusCode, upstreamMessage: message.slice(0, 200) },
      }),
    };
  }

  return {
    code: 'MODEL_PROVIDER_UNAVAILABLE',
    retryable: true,
    countsAsCircuitFailure: true,
    httpStatus: statusCode,
    isTimeout: false,
    appError: AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 503,
      message: '上游模型调用异常，请稍后重试',
      retryable: true,
      detail: { upstreamMessage: message.slice(0, 200) },
    }),
  };
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as Record<string, unknown>;
  for (const key of ['statusCode', 'status']) {
    if (typeof rec[key] === 'number' && Number.isInteger(rec[key])) {
      return rec[key] as number;
    }
  }
  if (rec['cause'] && typeof rec['cause'] === 'object') {
    return extractHttpStatus(rec['cause']);
  }
  return null;
}
