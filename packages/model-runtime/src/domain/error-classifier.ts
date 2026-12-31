import { AppError, type ErrorCode, type ExternalDispatchErrorCategory } from '@lingshu/shared';
import type { NormalizedTokenUsage } from './token-normalizer.js';

/** 937：显式标记本地持久化/基础设施故障（PG/Redis/序列化等），绝不计入上游熔断 */
export class LocalPersistenceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LocalPersistenceError';
  }
}

export type ErrorClassificationPhase = 'DEFAULT' | 'DISPATCH' | 'POLL' | 'POST_RECEIPT_PERSIST';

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
  readonly dispatchCategory: ExternalDispatchErrorCategory;
  readonly appError: AppError;
}

const PG_LOCAL_SQLSTATE_RE = /^(08|23|40|53|57)\w{3}$/;

function isLocalInfrastructureError(err: unknown): boolean {
  if (err instanceof LocalPersistenceError) return true;
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown }; name?: unknown };
  const code = typeof rec.code === 'string' ? rec.code : typeof rec.cause?.code === 'string' ? rec.cause.code : '';
  if (code && PG_LOCAL_SQLSTATE_RE.test(code)) return true;
  const name = typeof rec.name === 'string' ? rec.name : '';
  if (/PostgresError|DrizzleQueryError|ReplyError/i.test(name)) return true;
  return false;
}

/**
 * BR-05 & 937：将异常按调用阶段精确分类：
 * - POST_RECEIPT_PERSIST 或命中本地 PG/Redis 特征 -> LOCAL_PERSISTENCE_FAILURE（绝不计熔断、不切备）
 * - DISPATCH 异步不可逆提交的未知普通异常 -> UPSTREAM_UNKNOWN（禁切备、禁误计熔断）
 * - POLL 只读查单的未知/瞬断异常 -> UPSTREAM_UNKNOWN（retryable: true，不误杀已受理作业）
 * - DEFAULT（同步/流式/多模态）保持既有语义零回归
 */
export function classifyProviderError(
  err: unknown,
  callerSignal?: AbortSignal,
  phase: ErrorClassificationPhase = 'DEFAULT',
): ClassifiedProviderError {
  if (callerSignal?.aborted) {
    return {
      code: 'MODEL_ABORTED',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: 499,
      isTimeout: false,
      dispatchCategory: 'LOCAL_PERSISTENCE_FAILURE',
      appError: AppError.of({
        code: 'MODEL_ABORTED',
        httpStatus: 499,
        message: '模型调用已主动中止',
        retryable: false,
      }),
    };
  }

  // 最前置：本地持久化/基础设施故障检测必须先于 isTimeout 正则（防 ECONNREFUSED/timeout 误判上游）
  if (phase === 'POST_RECEIPT_PERSIST' || isLocalInfrastructureError(err)) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      code: 'SYS_INTERNAL_ERROR',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: 503,
      isTimeout: false,
      dispatchCategory: 'LOCAL_PERSISTENCE_FAILURE',
      appError: AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 503,
        message: '本地状态持久化暂不可用，请稍后重试',
        retryable: false,
        detail: { upstreamMessage: message.slice(0, 200) },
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
      dispatchCategory: 'UPSTREAM_REJECTED',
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
    const dispatchCategory: ExternalDispatchErrorCategory =
      err.httpStatus === 504 || err.httpStatus >= 500
        ? 'UPSTREAM_UNKNOWN'
        : [400, 401, 403, 404, 422, 429].includes(err.httpStatus)
          ? 'UPSTREAM_REJECTED'
          : 'LOCAL_PERSISTENCE_FAILURE';
    return {
      code: err.code,
      retryable: err.retryable,
      countsAsCircuitFailure: circuitFailure,
      httpStatus: err.httpStatus,
      isTimeout: err.httpStatus === 504,
      dispatchCategory,
      appError: err,
    };
  }

  const statusCode = extractHttpStatus(err);
  const message = err instanceof Error ? err.message : String(err);
  const isTimeout =
    (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
    /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up|UND_ERR_|EPIPE|ENOTFOUND|EAI_AGAIN/i.test(message);

  if (isTimeout) {
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: true,
      countsAsCircuitFailure: true,
      httpStatus: 504,
      isTimeout: true,
      dispatchCategory: 'UPSTREAM_UNKNOWN',
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 504,
        message: '上游模型响应超时（长时间未返回新内容），请稍后重试',
        retryable: true,
      }),
    };
  }

  // 429 限流 / 5xx 服务端故障 / 401/403 凭证失效 -> 计入熔断；5xx 不可证明未受理，归为 UPSTREAM_UNKNOWN
  if (statusCode === 429 || (statusCode !== null && statusCode >= 500) || statusCode === 401 || statusCode === 403) {
    const isRejected = statusCode === 429 || statusCode === 401 || statusCode === 403;
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: true,
      countsAsCircuitFailure: true,
      httpStatus: statusCode,
      isTimeout: false,
      dispatchCategory: isRejected ? 'UPSTREAM_REJECTED' : 'UPSTREAM_UNKNOWN',
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: `上游模型通道暂不可用（HTTP ${statusCode}）`,
        retryable: true,
        detail: { statusCode, upstreamMessage: message.slice(0, 200) },
      }),
    };
  }

  // 400 / 422 等请求参数错误 -> 明确拒绝、不可重试、不触发熔断
  if (statusCode !== null && statusCode >= 400 && statusCode < 500) {
    return {
      code: 'VALIDATION_FAILED',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: statusCode,
      isTimeout: false,
      dispatchCategory: 'UPSTREAM_REJECTED',
      appError: AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: `上游模型拒绝请求参数（HTTP ${statusCode}）`,
        retryable: false,
        detail: { statusCode, upstreamMessage: message.slice(0, 200) },
      }),
    };
  }

  // 兜底未知普通异常：按 phase 分流
  if (phase === 'DISPATCH') {
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: false,
      countsAsCircuitFailure: false,
      httpStatus: statusCode,
      isTimeout: false,
      dispatchCategory: 'UPSTREAM_UNKNOWN',
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: '上游模型受理结果未知，请勿重复提交',
        retryable: false,
        detail: { upstreamMessage: message.slice(0, 200) },
      }),
    };
  }
  if (phase === 'POLL') {
    return {
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      retryable: true,
      countsAsCircuitFailure: false,
      httpStatus: statusCode,
      isTimeout: false,
      dispatchCategory: 'UPSTREAM_UNKNOWN',
      appError: AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: '上游任务状态查询暂异常，系统将继续退避重试',
        retryable: true,
        detail: { upstreamMessage: message.slice(0, 200) },
      }),
    };
  }

  return {
    code: 'MODEL_PROVIDER_UNAVAILABLE',
    retryable: true,
    countsAsCircuitFailure: true,
    httpStatus: statusCode,
    isTimeout: false,
    dispatchCategory: 'UPSTREAM_UNKNOWN',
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
