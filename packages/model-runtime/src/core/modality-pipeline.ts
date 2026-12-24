import {recordAssetReceipt} from './asset-receipt.js';
import { LeaseError } from '@lingshu/shared';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type AgentTraceLink,
  type MeteringUsageInput,
  type ModelAttemptTrace,
  type ModelBillingMode,
  type ModelInvocationStatus,
  type ModelTarget,
  type PricingMeterMode,
  type TenantContext,
} from '@lingshu/shared';
import type {
  CandidateResolutionPlan,
  ModalityBillingSummary,
  ModalityExecutionMeta,
  ResolvedModelCandidate,
  SubCallBillingContext,
} from '../types.js';
import { ZERO_TOKEN_USAGE, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { redactPayload } from '../domain/redactor.js';
import { classifyProviderError } from '../domain/error-classifier.js';
import { resolveModalityCandidatePlan } from './candidate-planner.js';
import { recordObservationSafely, type PipelineDeps } from './runtime-pipeline.js';

const logger = createLogger('model-runtime:modality-pipeline');

export interface ModalityAttemptOutcome<T> {
  readonly data: T;
  readonly tokenUsage: NormalizedTokenUsage;
  /** FLAT_UNIT 计费时的实际物理量（如页数/次数/张数） */
  readonly flatUnits: number;
  readonly responseSummary: unknown;
}

export interface ModalityPartialProgress {
  readonly tokenUsage: NormalizedTokenUsage;
  readonly flatUnits: number;
}

interface ActiveModalityHold {
  readonly holdId: string;
  readonly modelKey: string;
  readonly freeOnFailure: boolean;
  readonly meterMode: PricingMeterMode;
}

function hasPositiveProgress(p: ModalityPartialProgress | null): boolean {
  return Boolean(
    p &&
      (p.flatUnits > 0 ||
        p.tokenUsage.inputUncachedTokens > 0 ||
        p.tokenUsage.inputCachedTokens > 0 ||
        p.tokenUsage.outputTokens > 0),
  );
}

function buildUsageInput(
  meterMode: PricingMeterMode,
  tokenUsage: NormalizedTokenUsage,
  flatUnits: number,
): MeteringUsageInput {
  if (meterMode === 'FLAT_UNIT') {
    return { mode: 'FLAT_UNIT', quantity: Math.max(1, flatUnits) };
  }
  return {
    mode: 'LLM_TOKEN',
    inputUncachedTokens: tokenUsage.inputUncachedTokens,
    inputCachedTokens: tokenUsage.inputCachedTokens,
    cacheWriteTokens: tokenUsage.cacheWriteTokens,
    outputTokens: tokenUsage.outputTokens,
  };
}

async function settlePartialOrReleaseOnFailure(
  deps: PipelineDeps,
  input: {
    readonly ctx: TenantContext;
    readonly invocationId: ReturnType<typeof IdFactory.modelInvocation>;
    readonly idempotencyKey: string;
    readonly plan: CandidateResolutionPlan;
    readonly capabilityFamily: string;
    readonly lastCandidate: ResolvedModelCandidate;
    readonly resolvedMeterMode: PricingMeterMode;
    readonly activeHold: ActiveModalityHold | null;
    readonly isPlatform: boolean;
    readonly isAggregated: boolean;
    readonly billingContext?: SubCallBillingContext;
    readonly agentTrace?: AgentTraceLink;
    readonly partialProgress: ModalityPartialProgress | null;
    readonly aborted: boolean;
    readonly finalStatus: ModelInvocationStatus;
    readonly lastErrorCode: string | null;
    readonly attempts: readonly ModelAttemptTrace[];
    readonly startMs: number;
    readonly redactedRequestSummary: unknown;
    /** 仅审核能力使用的候选过滤钩子：在估价与并发租约申请前过滤非同模态候选 */
    readonly candidateFilter?: (
      candidates: readonly ResolvedModelCandidate[],
    ) => readonly ResolvedModelCandidate[];
    readonly platformMeterMode?: (candidate: ResolvedModelCandidate) => PricingMeterMode | undefined;
  },
): Promise<{ readonly points: number; readonly costCnyMicros: number }> {
  const hasProgress = hasPositiveProgress(input.partialProgress);
  let billingMode: ModelBillingMode = input.isPlatform
    ? 'COST_ONLY'
    : input.isAggregated
      ? 'AGGREGATED_SUB_CALL'
      : 'CREDIT_HOLD_COMMIT';
  let chargedPoints = 0;
  let computedPoints: number | null = null;
  let costCnyMicros = 0;
  let costUnpriced = false;
  let ledgerId: string | null = null;
  const holdIdForLog = input.activeHold?.holdId ?? null;

  if (input.isPlatform) {
    if (hasProgress && input.partialProgress) {
      const actualUsage = buildUsageInput(
        input.resolvedMeterMode,
        input.partialProgress.tokenUsage,
        input.partialProgress.flatUnits,
      );
      const costRes = await deps.billingPort
        .calculatePlatformCost({ meterKey: input.lastCandidate.modelKey, actualUsage })
        .catch(() => null);
      costCnyMicros = costRes?.costCnyMicros ?? 0;
      costUnpriced = !costRes;
    }
  } else if (input.isAggregated) {
    if (hasProgress && input.partialProgress) {
      const actualUsage = buildUsageInput(
        input.resolvedMeterMode,
        input.partialProgress.tokenUsage,
        input.partialProgress.flatUnits,
      );
      const subRes = await deps.billingPort
        .calculateSubCallMetering(input.ctx, { meterKey: input.lastCandidate.modelKey, actualUsage })
        .catch((err) => {
          logger.warn({ traceId: input.ctx.traceId, err }, '聚合子调用部分进度核算失败');
          return null;
        });
      if (subRes) {
        computedPoints = subRes.points;
        costCnyMicros = subRes.costCnyMicros;
      }
    }
  } else if (input.activeHold) {
    if (hasProgress && input.partialProgress && (input.aborted || !input.activeHold.freeOnFailure)) {
      const actualUsage = buildUsageInput(
        input.activeHold.meterMode,
        input.partialProgress.tokenUsage,
        input.partialProgress.flatUnits,
      );
      const settled = await deps.billingPort
        .settleCommit(input.ctx, { holdId: input.activeHold.holdId, actualUsage })
        .catch((err) => {
          logger.warn({ traceId: input.ctx.traceId, err }, '多模态调用部分进度兜底结算失败');
          return null;
        });
      if (settled) {
        chargedPoints = settled.actualPoints;
        costCnyMicros = settled.costCnyMicros;
        ledgerId = settled.ledgerId ?? null;
      }
    } else {
      await deps.billingPort
        .releaseHold(input.ctx, {
          holdId: input.activeHold.holdId,
          failureReason: input.aborted ? 'CLIENT_ABORTED_NO_OUTPUT' : 'ALL_ATTEMPTS_FAILED',
          forceCancel: !hasProgress || input.aborted,
        })
        .catch((err) => {
          logger.warn({ traceId: input.ctx.traceId, err }, '多模态失败兜底释放 Hold 失败');
        });
    }
  }

  const usageForLog = input.partialProgress?.tokenUsage ?? ZERO_TOKEN_USAGE;
  recordObservationSafely(deps.db, {
    id: input.invocationId,
    traceId: input.ctx.traceId,
    idempotencyKey: input.idempotencyKey,
    tenantId: input.ctx.tenantId,
    userId: input.ctx.userId,
    callMode: input.plan.callMode,
    profileKey: input.plan.profileKey,
    routingMode: input.plan.routingMode,
    resolvedTier: null,
    tierDecisionSource: input.plan.tierDecisionSource,
    capabilityFamily: input.capabilityFamily,
    resourcePool: input.plan.pool,
    providerId: input.lastCandidate.provider.id,
    modelKey: input.lastCandidate.modelKey,
    protocol: input.lastCandidate.provider.protocol,
    fallbackTraceJson: input.attempts,
    ...usageForLog,
    totalLatencyMs: Date.now() - input.startMs,
    status: input.aborted ? 'ABORTED' : input.finalStatus,
    errorCode: input.lastErrorCode,
    billingMode,
    holdId: holdIdForLog,
    ledgerId,
    chargedPoints,
    computedPoints,
    parentBizKey:
      input.isAggregated && input.billingContext?.mode === 'AGGREGATE_TO_PARENT'
        ? input.billingContext.parentBizKey
        : input.billingContext?.mode === 'PLATFORM_WAIVED'
          ? input.billingContext.reason
          : null,
    parentHoldId:
      input.isAggregated && input.billingContext?.mode === 'AGGREGATE_TO_PARENT'
        ? input.billingContext.parentHoldId
        : null,
    costCnyMicros,
    costUnpriced,
    redactedRequestBody: redactPayload(input.redactedRequestSummary),
    redactedResponseBody: null,
    agentTraceJson: input.agentTrace ?? null,
  });

  return {
    points: input.isAggregated ? (computedPoints ?? 0) : chargedPoints,
    costCnyMicros,
  };
}

/**
 * 978 多模态统一治理管线（供 embedding / rerank / ocr / moderation 共用）：
 * 1. 路由解析（按 requiredCapability 过滤候选 + Embedding 维度强校验 + 套餐分档 kb_ingest 限流）；
 * 2. 三轨计费分发（COST_ONLY / AGGREGATED_SUB_CALL / CREDIT_HOLD_COMMIT）；
 * 3. 长程心跳续约（totalTimeoutMs > 60s 时每 60s 触发 renewHold Watchdog 并在 finally 清理）；
 * 4. 单候选部分消耗防串账与聚合异常 partialBillingSummary 回传。
 */
export async function executeModalityWithGovernance<T>(
  deps: PipelineDeps,
  params: {
    readonly ctx: TenantContext;
    readonly target: ModelTarget;
    readonly idempotencyKey: string;
    readonly requiredCapability: 'embedding' | 'rerank' | 'ocr' | 'moderation' | 'asr' | 'tts';
    readonly capabilityFamily:
      | 'embedding.embed'
      | 'embedding.embedBatch'
      | 'rerank.rerank'
      | 'ocr.parse'
      | 'moderation.check'
      | 'speech.asr'
      | 'speech.tts';
    readonly billingContext?: SubCallBillingContext;
    readonly agentTrace?: AgentTraceLink;
    readonly expectedEmbeddingDimensions?: number;
    readonly preferRealtimePoolForSync?: boolean;
    readonly redactedRequestSummary: unknown;
    /** 仅审核能力使用的候选过滤钩子：在估价与并发租约申请前过滤非同模态候选 */
    readonly candidateFilter?: (
      candidates: readonly ResolvedModelCandidate[],
    ) => readonly ResolvedModelCandidate[];
    readonly platformMeterMode?: (candidate: ResolvedModelCandidate) => PricingMeterMode | undefined;
    readonly estimateForMode: (
      meterMode: PricingMeterMode,
      candidate: ResolvedModelCandidate,
    ) => { readonly usage: MeteringUsageInput; readonly rateLimitEstimatedTokens: number };
    readonly signal?: AbortSignal;
    readonly executeAttempt: (
      candidate: ResolvedModelCandidate,
      attemptSignal: AbortSignal,
      reportPartialUsage: (partial: ModalityPartialProgress) => void,
      resolvedEmbeddingDimensions?: number,
      attemptMeta?: { readonly attemptIndex: number; readonly allowVoiceFallback: boolean },
    ) => Promise<ModalityAttemptOutcome<T>>;
  },
): Promise<{
  readonly data: T;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}> {
  const startMs = Date.now();
  const invocationId = IdFactory.modelInvocation();
  const isPlatform = params.ctx.tenantId === PLATFORM_TENANT_ID;
  const isAggregated = !isPlatform && params.billingContext?.mode === 'AGGREGATE_TO_PARENT';
  const snapshot = await deps.configCache.getSnapshot();

  let plan = await resolveModalityCandidatePlan({
    ctx: params.ctx,
    target: params.target,
    requiredCapability: params.requiredCapability,
    expectedEmbeddingDimensions: params.expectedEmbeddingDimensions,
    preferRealtimePoolForSync: params.preferRealtimePoolForSync,
    snapshot,
    circuitBreaker: deps.circuitBreaker,
  });

  if (params.candidateFilter) {
    const filtered = params.candidateFilter(plan.candidates);
    if (filtered.length === 0) {
      throw AppError.of({
        code: 'MODERATION_NO_CANDIDATE',
        httpStatus: 503,
        retryable: false,
        message: '没有可用的同模态审核模型',
      });
    }
    plan = {
      ...plan,
      candidates: [...filtered],
      totalTimeoutMs: filtered[0]!.mergedParams.totalTimeoutMs,
    };
  }

  const firstEst = params.estimateForMode('LLM_TOKEN', plan.candidates[0]!);
  const lease = await deps.rateLimiter.acquireOrThrow({
    tenantId: params.ctx.tenantId,
    pool: plan.pool,
    invocationId,
    limits: plan.rateLimits,
    leaseTtlMs: Math.max(plan.totalTimeoutMs + 15_000, 60_000),
    estimatedTokens: firstEst.rateLimitEstimatedTokens,
  });

  let activeHold: ActiveModalityHold | null = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  let lastAttemptPartialProgress: ModalityPartialProgress | null = null;
  let lastAttemptMeterMode: PricingMeterMode = 'LLM_TOKEN';
  let lastAttemptCostOnly = isPlatform;
  let finalStatus: ModelInvocationStatus = 'FAILED';
  let lastErrorCode: string | null = null;
  let lastCandidate = plan.candidates[0]!;
  let upstreamSucceeded = false;
  const attempts: ModelAttemptTrace[] = [];

  const stopRenewWatchdog = () => {
    if (renewTimer) {
      clearInterval(renewTimer);
      renewTimer = null;
    }
  };

  try {
    let lastError: AppError | null = null;
    const deadlineMs = Date.now() + plan.totalTimeoutMs;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      await lease?.checkpoint('remote');
      const candidate = plan.candidates[idx]!;
      lastCandidate = candidate;

      if (params.signal?.aborted) {
        finalStatus = 'ABORTED';
        lastErrorCode = 'MODEL_ABORTED';
        throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '模型调用已主动中止' });
      }
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 500) {
        throw (
          lastError ??
          AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            message: '超过总超时预算',
            retryable: true,
          })
        );
      }

      let resolvedMeterMode: PricingMeterMode = (isPlatform && params.platformMeterMode?.(candidate)) || 'LLM_TOKEN';
      let isCandidateCostOnly = isPlatform;
      if (!isPlatform) {
        const policy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!policy.active || !policy.mode) {
          lastError = AppError.of({
            code: 'MODEL_METER_INACTIVE',
            httpStatus: 422,
            message: `模型 ${candidate.modelKey} 尚未配置生效计价规则`,
          });
          lastErrorCode = 'MODEL_METER_INACTIVE';
          attempts.push({
            attempt: idx + 1,
            modelKey: candidate.modelKey,
            protocol: candidate.provider.protocol,
            status: 'SKIPPED_UNPRICED',
          });
          continue;
        }
        resolvedMeterMode = policy.mode;
        // 平台豁免请求及其回退候选只能记成本，不能为商家创建预冻结。
        isCandidateCostOnly = params.billingContext?.mode === 'PLATFORM_WAIVED' || policy.chargeStrategy === 'PLATFORM_ABSORBED';
        lastAttemptCostOnly = isCandidateCostOnly;

        if (isCandidateCostOnly && !isAggregated) {
          // 若前序收费候选已建 Hold，切入平台承担备候选前先强制释放旧 Hold
          if (activeHold) {
            stopRenewWatchdog();
            await deps.billingPort.releaseHold(params.ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
        } else if (!isAggregated) {
          if (activeHold && activeHold.modelKey !== candidate.modelKey) {
            stopRenewWatchdog();
            await deps.billingPort.releaseHold(params.ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
          if (!activeHold) {
            const est = params.estimateForMode(resolvedMeterMode, candidate);
            const held = await deps.billingPort.estimateAndHold(params.ctx, {
              meterKey: candidate.modelKey,
              idempotencyKey: `${params.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`,
              estimatedUsage: est.usage,
              ttlSeconds: 180,
              bizRefId: invocationId,
            });
            activeHold = {
              holdId: held.holdId,
              modelKey: candidate.modelKey,
              freeOnFailure: policy.freeOnFailure,
              meterMode: resolvedMeterMode,
            };
            if (plan.totalTimeoutMs > 60_000) {
              const holdIdToRenew = held.holdId;
              renewTimer = setInterval(() => {
                void deps.billingPort
                  .renewHold(params.ctx, { holdId: holdIdToRenew, extendSeconds: 120 })
                  .catch(() => undefined);
              }, 60_000);
              renewTimer.unref?.();
            }
          }
        }
      }

      const attemptStartMs = Date.now();
      const attemptBudgetMs = Math.min(candidate.mergedParams.attemptTimeoutMs, remainingMs);
      const attemptSignal = params.signal
        ? AbortSignal.any([params.signal, AbortSignal.timeout(attemptBudgetMs)])
        : AbortSignal.timeout(attemptBudgetMs);

      let attemptPartialProgress: ModalityPartialProgress | null = null;
      lastAttemptPartialProgress = null;
      lastAttemptMeterMode = resolvedMeterMode;
      lastAttemptCostOnly = isCandidateCostOnly;

      let outcome: ModalityAttemptOutcome<T>;
      try {
        await lease?.checkpoint('remote');
        outcome = await params.executeAttempt(
          candidate,
          attemptSignal,
          (p) => {
            attemptPartialProgress = p;
            lastAttemptPartialProgress = p;
          },
          plan.resolvedEmbeddingDimensions,
          { attemptIndex: idx, allowVoiceFallback: plan.allowVoiceFallback ?? false },
        );
      } catch (err) {
        if (err instanceof LeaseError) throw err;
        const classified = classifyProviderError(err, params.signal);
        lastErrorCode = classified.code;
        if (classified.code === 'MODEL_ABORTED') finalStatus = 'ABORTED';
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: 'FAILED',
          latencyMs: Date.now() - attemptStartMs,
          errorCode: classified.code,
          reason: classified.appError.message,
        });
        if (classified.countsAsCircuitFailure) {
          await deps.circuitBreaker.recordFailure(candidate.modelKey, plan.circuitPolicy);
        }
        lastError = classified.appError;
        // BR-04 / AC-05：若当前候选已产生真实部分消耗，严禁静默切备候选防串账
        if (!classified.retryable || classified.code === 'MODEL_ABORTED' || hasPositiveProgress(attemptPartialProgress)) {
          throw classified.appError;
        }
        continue;
      }

      // CR-02：上游已成功返回后立即脱离候选重试/熔断 try-catch，防止计费瞬态异常导致误切备重跑或免单释放 Hold
      upstreamSucceeded = true;
      await deps.circuitBreaker.recordSuccess(candidate.modelKey);
      stopRenewWatchdog();

      const actualUsage = buildUsageInput(resolvedMeterMode, outcome.tokenUsage, outcome.flatUnits);
      let billingMode: ModelBillingMode;
      let chargedPoints = 0;
      let computedPoints: number | null = null;
      let costCnyMicros = 0;
      let costUnpriced = false;
      let ledgerId: string | null = null;
      const holdIdForLog = activeHold?.holdId ?? null;

      if (isCandidateCostOnly && !isAggregated) {
        billingMode = 'COST_ONLY';
        const costRes = await deps.billingPort.calculatePlatformCost({
          meterKey: candidate.modelKey,
          actualUsage,
        });
        costCnyMicros = costRes?.costCnyMicros ?? 0;
        costUnpriced = !costRes;
      } else if (isAggregated) {
        billingMode = 'AGGREGATED_SUB_CALL';
        const subRes = await deps.billingPort.calculateSubCallMetering(params.ctx, {
          meterKey: candidate.modelKey,
          actualUsage,
        });
        computedPoints = subRes.points;
        costCnyMicros = subRes.costCnyMicros;
      } else {
        billingMode = 'CREDIT_HOLD_COMMIT';
        const commitRes = await deps.billingPort.settleCommit(params.ctx, {
          holdId: activeHold!.holdId,
          actualUsage,
        });
        chargedPoints = commitRes.actualPoints;
        costCnyMicros = commitRes.costCnyMicros;
        ledgerId = commitRes.ledgerId ?? null;
        activeHold = null;
      }

      finalStatus = 'SUCCEEDED';
      const totalLatencyMs = Date.now() - startMs;
      attempts.push({
        attempt: idx + 1,
        modelKey: candidate.modelKey,
        protocol: candidate.provider.protocol,
        status: 'SUCCEEDED',
        latencyMs: Date.now() - attemptStartMs,
      });

      const assetDigest=params.billingContext?.mode==='AGGREGATE_TO_PARENT'&&params.billingContext.parentBizKey==='asset.understand'
          ?await recordAssetReceipt(deps.db,params.ctx,params.billingContext.parentHoldId,params.idempotencyKey,
            outcome.data,{invocationId,modelKey:candidate.modelKey,points:computedPoints??0,costCnyMicros}):undefined;
      recordObservationSafely(deps.db, {
        id: invocationId,
        traceId: params.ctx.traceId,
        idempotencyKey: params.idempotencyKey,
        tenantId: params.ctx.tenantId,
        userId: params.ctx.userId,
        callMode: plan.callMode,
        profileKey: plan.profileKey,
        routingMode: plan.routingMode,
        resolvedTier: null,
        tierDecisionSource: plan.tierDecisionSource,
        capabilityFamily: params.capabilityFamily,
        resourcePool: plan.pool,
        providerId: candidate.provider.id,
        modelKey: candidate.modelKey,
        protocol: candidate.provider.protocol,
        fallbackTraceJson: attempts,
        ...outcome.tokenUsage,
        totalLatencyMs,
        status: 'SUCCEEDED',
        billingMode,
        holdId: holdIdForLog,
        ledgerId,
        chargedPoints,
        computedPoints,
        parentBizKey: params.billingContext?.mode==='AGGREGATE_TO_PARENT'?params.billingContext.parentBizKey:
          params.billingContext?.mode==='PLATFORM_WAIVED'?params.billingContext.reason:null,
        parentHoldId: params.billingContext?.mode==='AGGREGATE_TO_PARENT'?params.billingContext.parentHoldId:null,
        costCnyMicros,
        costUnpriced,
        redactedRequestBody: redactPayload(params.redactedRequestSummary),
        redactedResponseBody: assetDigest??redactPayload(outcome.responseSummary),
        agentTraceJson: params.agentTrace ?? null,
      });

      return {
        data: outcome.data,
        meta: {
          invocationId,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          usage: outcome.tokenUsage,
          latencyMs: totalLatencyMs,
          attempts,
        },
        billingSummary: {
          billingMode,
          points: isAggregated ? (computedPoints ?? 0) : chargedPoints,
          costCnyMicros,
        },
      };
    }

    throw (
      lastError ??
      AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: '当前无可用模型通道',
        retryable: true,
      })
    );
  } catch (err) {
    // CR-02：若上游已成功返回但结算阶段失败，严禁误调 releaseHold 免单释放
    if (upstreamSucceeded) {
      logger.error(
        { traceId: params.ctx.traceId, tenantId: params.ctx.tenantId, invocationId, err },
        '多模态上游调用已成功但结算阶段失败，保留原 Hold 状态待人工/补偿对账',
      );
      throw err;
    }
    const failureSettlement = await settlePartialOrReleaseOnFailure(deps, {
      ctx: params.ctx,
      invocationId,
      idempotencyKey: params.idempotencyKey,
      plan,
      capabilityFamily: params.capabilityFamily,
      lastCandidate,
      resolvedMeterMode: lastAttemptMeterMode,
      activeHold,
      isPlatform: lastAttemptCostOnly && !isAggregated,
      isAggregated,
      billingContext: params.billingContext,
      agentTrace: params.agentTrace,
      partialProgress: lastAttemptPartialProgress,
      aborted: Boolean(params.signal?.aborted),
      finalStatus,
      lastErrorCode,
      attempts,
      startMs,
      redactedRequestSummary: params.redactedRequestSummary,
    });
    if (isAggregated && (failureSettlement.points > 0 || failureSettlement.costCnyMicros > 0) && err instanceof AppError) {
      throw AppError.of({
        code: err.code,
        httpStatus: err.httpStatus,
        message: err.message,
        retryable: err.retryable,
        detail: {
          ...(err.detail && typeof err.detail === 'object' ? err.detail : {}),
          partialBillingSummary: {
            invocationId,
            modelKey: lastCandidate.modelKey,
            capabilityFamily: params.capabilityFamily,
            points: failureSettlement.points,
            costCnyMicros: failureSettlement.costCnyMicros,
          },
        },
      });
    }
    throw err;
  } finally {
    stopRenewWatchdog();
    if (lease) await lease.release();
    else await deps.rateLimiter.release(params.ctx.tenantId, plan.pool, invocationId);
  }
}
