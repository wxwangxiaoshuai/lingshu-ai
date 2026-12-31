import {recordAssetReceipt} from './asset-receipt.js';
import { LeaseError } from '@lingshu/shared';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type AgentTraceLink,
  type JevEngineTier,
  type JsonRepairLevel,
  type MeteringUsageInput,
  type ModelAttemptTrace,
  type ModelBillingMode,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type ModelTarget,
  type PricingMeterMode,
  type TenantContext,
} from '@lingshu/shared';
import {
  modelInvocationLogRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type {
  ChatMessage,
  ChatToolDefinition,
  ModalityBillingSummary,
  ModelBillingPort,
  ModelExecutionMeta,
  ModelFileResolverPort,
  ModelInputGuardPort,
  ResolvedModelCandidate,
  SubCallBillingContext,
} from '../types.js';
import type { ModelConfigCache } from '../infra/config-cache.js';
import type { ModelRateLimiter } from '../infra/redis-rate-limiter.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import type { ModelStickyStore } from '../infra/redis-sticky-store.js';
import type { ComplexityRouterPort } from '../domain/tier-router.js';
import { RUNTIME_HARD_CAPS } from '../domain/param-merger.js';
import { ZERO_TOKEN_USAGE, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { redactPayload } from '../domain/redactor.js';
import {
  classifyProviderError,
  StructuredOutputRepairError,
} from '../domain/error-classifier.js';
import { resolveCandidatePlan } from './candidate-planner.js';

const logger = createLogger('model-runtime:pipeline');

export interface PipelineDeps {
  readonly db: LingShuDb;
  readonly configCache: ModelConfigCache;
  readonly rateLimiter: ModelRateLimiter;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly stickyStore?: ModelStickyStore;
  readonly billingPort: ModelBillingPort;
  readonly fileResolver?: ModelFileResolverPort;
  readonly inputGuard?: ModelInputGuardPort;
  readonly customRouter?: ComplexityRouterPort;
}

export interface SyncAttemptOutcome<T> {
  readonly data: T;
  readonly usage: NormalizedTokenUsage;
  readonly flatUnits?: number;
  readonly outputChars: number;
  readonly responseSummary: string;
  readonly jsonRepairLevel?: JsonRepairLevel;
  readonly jevCalibrated?: boolean;
  readonly jevEngineTier?: JevEngineTier;
}

interface ActiveHoldState {
  readonly holdId: string;
  readonly modelKey: string;
  readonly meterMode?: PricingMeterMode;
  readonly freeOnFailure: boolean;
}

/** 容错写入模型调用观测日志（返回 Promise 供关键流式路径 await 落盘，DB 抖动绝不反向影响主推理） */
export async function recordObservationSafely(
  db: LingShuDb,
  record: Parameters<typeof modelInvocationLogRepository.insert>[1],
): Promise<void> {
  try {
    await withPlatformAdminTransaction(db, async (tx) => {
      await modelInvocationLogRepository.insert(tx, record);
    });
  } catch (err) {
    logger.warn({ traceId: record.traceId, invocationId: record.id, err }, '写入模型调用观测日志失败（已降级忽略）');
  }
}

function toDefaultLlmUsage(usage: NormalizedTokenUsage): MeteringUsageInput {
  return {
    mode: 'LLM_TOKEN',
    inputUncachedTokens: usage.inputUncachedTokens,
    inputCachedTokens: usage.inputCachedTokens,
    outputTokens: usage.outputTokens,
  };
}

async function settlePlatformCostOnly(
  billingPort: ModelBillingPort,
  modelKey: string,
  actualUsage: MeteringUsageInput,
): Promise<{ readonly ledgerId?: string; readonly actualPoints: number; readonly costCnyMicros: number; readonly costUnpriced: boolean }> {
  const res = await billingPort.calculatePlatformCost({
    meterKey: modelKey,
    actualUsage,
  });
  if (!res) {
    return { actualPoints: 0, costCnyMicros: 0, costUnpriced: true };
  }
  return { actualPoints: 0, costCnyMicros: res.costCnyMicros, costUnpriced: false };
}

export interface FallbackSettlementResult {
  readonly ledgerId: string | null;
  readonly actualPoints: number;
  readonly costCnyMicros: number;
  readonly costUnpriced: boolean;
}

const ZERO_SETTLEMENT: FallbackSettlementResult = {
  ledgerId: null,
  actualPoints: 0,
  costCnyMicros: 0,
  costUnpriced: false,
};

/** BR-06 兜底清理未结算 Hold 三分支，并返回实际结算结果供观测日志对账 */
export async function cleanupUnsettledHold(input: {
  readonly billingPort: ModelBillingPort;
  readonly ctx: TenantContext;
  readonly activeHold: ActiveHoldState | null;
  readonly producedOutputChars: number;
  readonly producedUsage: NormalizedTokenUsage | null;
  readonly estimatedInputTokens: number;
  readonly aborted: boolean;
  readonly modelKey?: string;
  readonly meterMode?: PricingMeterMode;
  /** 965：候选级仅记成本标识（含 PLATFORM_TENANT_ID 与 PLATFORM_ABSORBED） */
  readonly isCostOnly?: boolean;
}): Promise<FallbackSettlementResult> {
  const { activeHold } = input;
  const mode: PricingMeterMode = activeHold?.meterMode ?? input.meterMode ?? 'LLM_TOKEN';
  const buildActualFromUsage = (usage: NormalizedTokenUsage): MeteringUsageInput =>
    mode === 'FLAT_UNIT' ? { mode: 'FLAT_UNIT', quantity: 1 } : toDefaultLlmUsage(usage);

  if (!activeHold) {
    // 平台租户或 PLATFORM_ABSORBED（COST_ONLY）若已有真实用量仍需核算真实采购成本
    if ((input.isCostOnly || input.ctx.tenantId === PLATFORM_TENANT_ID) && input.producedUsage && input.modelKey) {
      const costRes = await settlePlatformCostOnly(
        input.billingPort,
        input.modelKey,
        buildActualFromUsage(input.producedUsage),
      ).catch(() => null);
      if (costRes) {
        return {
          ledgerId: null,
          actualPoints: 0,
          costCnyMicros: costRes.costCnyMicros,
          costUnpriced: costRes.costUnpriced,
        };
      }
    }
    return ZERO_SETTLEMENT;
  }

  // 分支 ①：无有效输出且无真实用量 → 强制释放 Hold 免扣费
  if (input.producedOutputChars === 0 && !input.producedUsage) {
    await input.billingPort
      .releaseHold(input.ctx, {
        holdId: activeHold.holdId,
        failureReason: input.aborted ? 'CLIENT_ABORTED_NO_OUTPUT' : 'ALL_ATTEMPTS_FAILED',
        forceCancel: true,
      })
      .catch((e) => logger.warn({ traceId: input.ctx.traceId, err: e }, '零输出兜底释放 Hold 失败'));
    return ZERO_SETTLEMENT;
  }

  // 分支 ②：有可信真实 usage → 不论错误中断还是主动停止，一律按真实用量实扣一次（BR-13：中断原因不改价格，freeOnFailure 不参与）
  if (input.producedUsage) {
    const settled = await input.billingPort
      .settleCommit(input.ctx, {
        holdId: activeHold.holdId,
        actualUsage: buildActualFromUsage(input.producedUsage),
      })
      .catch((e) => {
        logger.warn({ traceId: input.ctx.traceId, err: e }, '真实用量兜底结算失败');
        return null;
      });
    return settled
      ? {
          ledgerId: settled.ledgerId ?? null,
          actualPoints: settled.actualPoints,
          costCnyMicros: settled.costCnyMicros,
          costUnpriced: false,
        }
      : ZERO_SETTLEMENT;
  }

  // 分支 ③：有输出但无 usage → freeOnFailure 为 true 免扣，否则按已产出字符保守估算结算
  if (activeHold.freeOnFailure) {
    await input.billingPort
      .releaseHold(input.ctx, {
        holdId: activeHold.holdId,
        failureReason: 'FAILURE_FREE_POLICY',
        forceCancel: false,
      })
      .catch((e) => logger.warn({ traceId: input.ctx.traceId, err: e }, '免扣策略释放 Hold 失败'));
    return ZERO_SETTLEMENT;
  }

  const estOutputTokens = Math.max(1, Math.ceil(input.producedOutputChars / 2));
  const fallbackActualUsage: MeteringUsageInput =
    mode === 'FLAT_UNIT'
      ? { mode: 'FLAT_UNIT', quantity: 1 }
      : {
          mode: 'LLM_TOKEN',
          inputUncachedTokens: input.estimatedInputTokens,
          inputCachedTokens: 0,
          outputTokens: estOutputTokens,
        };
  const settled = await input.billingPort
    .settleCommit(input.ctx, {
      holdId: activeHold.holdId,
      actualUsage: fallbackActualUsage,
    })
    .catch((e) => {
      logger.warn({ traceId: input.ctx.traceId, err: e }, '保守字符估算兜底结算失败');
      return null;
    });
  return settled
    ? {
        ledgerId: settled.ledgerId ?? null,
        actualPoints: settled.actualPoints,
        costCnyMicros: settled.costCnyMicros,
        costUnpriced: false,
      }
    : ZERO_SETTLEMENT;
}

/**
 * 同步 6 层可靠性治理管线（供 chat.invoke 与 jev.* 共用）
 */
export async function executeSyncWithGovernance<T>(
  deps: PipelineDeps,
  params: {
    readonly ctx: TenantContext;
    readonly target: ModelTarget;
    readonly idempotencyKey: string;
    readonly capabilityFamily: string;
    readonly messages: readonly ChatMessage[];
    readonly tools?: readonly ChatToolDefinition[];
    readonly callerOverrides?: {
      readonly maxOutputTokens?: number;
      readonly timeoutMs?: number;
      readonly temperature?: number;
      readonly topP?: number;
      readonly enableThinking?: boolean;
      readonly reasoningEffort?: 'low' | 'medium' | 'high';
    };
    readonly hasOutputSchema?: boolean;
    readonly guardMode?: 'enforce' | 'bypass_for_compliance';
    readonly billingContext?: SubCallBillingContext;
    readonly affinityKey?: string;
    readonly agentTrace?: AgentTraceLink;
    readonly signal?: AbortSignal;
    /** 候选前置校验钩子（位于查计价/建 Hold 之前，返回 skip 时顺延且不计熔断） */
    readonly beforeCandidate?: (
      candidate: ResolvedModelCandidate,
    ) => { readonly skip: true; readonly status: 'SKIPPED_CAPABILITY_LIMIT'; readonly reason: string } | null;
    /** 计费模式自适应用量构造器（缺省回落 LLM_TOKEN，向后兼容 chat.invoke） */
    readonly resolveBillingUsage?: (input: {
      readonly meterMode: PricingMeterMode;
      readonly candidate: ResolvedModelCandidate;
      readonly phase: 'estimate' | 'actual';
      readonly outcome?: SyncAttemptOutcome<T>;
    }) => MeteringUsageInput;
    readonly executeAttempt: (
      candidate: ResolvedModelCandidate,
      attemptSignal: AbortSignal,
    ) => Promise<SyncAttemptOutcome<T>>;
  },
): Promise<{ readonly data: T; readonly meta: ModelExecutionMeta; readonly billingSummary: ModalityBillingSummary }> {
  const startMs = Date.now();
  const invocationId: ModelInvocationLogId = IdFactory.modelInvocation();
  const isPlatform = params.ctx.tenantId === PLATFORM_TENANT_ID;
  const isAggregated = !isPlatform && params.billingContext?.mode === 'AGGREGATE_TO_PARENT';
  const isPlatformWaived = !isPlatform && params.billingContext?.mode === 'PLATFORM_WAIVED';
  const snapshot = await deps.configCache.getSnapshot();

  const plan = await resolveCandidatePlan({
    ctx: params.ctx,
    target: params.target,
    messages: params.messages,
    tools: params.tools,
    callerOverrides: params.callerOverrides,
    hasOutputSchema: params.hasOutputSchema,
    affinityKey: params.affinityKey,
    snapshot,
    circuitBreaker: deps.circuitBreaker,
    stickyStore: deps.stickyStore,
    customRouter: deps.customRouter,
  });

  const deadlineMs = Date.now() + plan.totalTimeoutMs;
  const totalTimeoutSignal = AbortSignal.timeout(plan.totalTimeoutMs);
  const effectiveSignal = params.signal
    ? AbortSignal.any([params.signal, totalTimeoutSignal])
    : totalTimeoutSignal;

  const lease = await deps.rateLimiter.acquireOrThrow({
    tenantId: params.ctx.tenantId,
    pool: plan.pool,
    invocationId,
    limits: plan.rateLimits,
    leaseTtlMs: Math.max(plan.totalTimeoutMs + 15_000, 60_000),
    estimatedTokens: plan.estimatedInputTokens + plan.candidates[0]!.mergedParams.maxOutputTokens,
  });

  let activeHold: ActiveHoldState | null = null;
  let dispatchedHoldId: string | null = null;
  let unresolvedHoldId: string | null = null;
  let lastAttemptCostOnly = isPlatform;
  let lastCandidateMeterMode: PricingMeterMode = 'LLM_TOKEN';
  let producedOutputChars = 0;
  let producedUsage: NormalizedTokenUsage | null = null;
  let lastCandidate: ResolvedModelCandidate = plan.candidates[0]!;
  let lastRepairLevel: JsonRepairLevel | undefined;
  let lastJevCalibrated: boolean | undefined;
  let lastJevEngineTier: JevEngineTier | undefined;
  let lastErrorCode: string | null = null;
  let finalStatus: ModelInvocationStatus = 'FAILED';
  let inputGuardChecked = false;
  const attempts: ModelAttemptTrace[] = [];
  const plainReqJson = { messages: params.messages, ...(params.tools ? { tools: params.tools } : {}) };
  const redactedReq = redactPayload(JSON.stringify(plainReqJson));

  try {
    let lastError: AppError | null = null;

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
        lastErrorCode = lastError?.code ?? 'MODEL_PROVIDER_UNAVAILABLE';
        throw lastError ?? AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          message: '模型调用已超过总超时预算',
          retryable: true,
        });
      }

      // 候选前置校验（在查计价/建 Hold 之前，避免无意义 Redis/PG 往返；BR-05 全链跳过返回 422）
      const skipDecision = params.beforeCandidate?.(candidate) ?? null;
      if (skipDecision?.skip) {
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: skipDecision.status,
          reason: skipDecision.reason,
        });
        if (!lastError) {
          lastError = AppError.of({
            code: 'VALIDATION_FAILED',
            httpStatus: 422,
            message: skipDecision.reason,
          });
          lastErrorCode = 'VALIDATION_FAILED';
        }
        continue;
      }

      // 统一查询当前候选 meterPolicy（含 PLATFORM_TENANT_ID，用于准确识别 FLAT_UNIT 成本核算）
      const meterPolicy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
      const candidateMeterMode: PricingMeterMode = meterPolicy.mode ?? 'LLM_TOKEN';
      lastCandidateMeterMode = candidateMeterMode;

      let isCandidateCostOnly = isPlatform;
      if (!isPlatform) {
        if (!meterPolicy.active) {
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
            reason: '未配置 ACTIVE 计价规则',
          });
          continue;
        }
        isCandidateCostOnly = isPlatformWaived || meterPolicy.chargeStrategy === 'PLATFORM_ABSORBED';
        lastAttemptCostOnly = isCandidateCostOnly;

        // 平台承担策略：普通租户跳过独立 Hold，若前序收费候选曾建 Hold 则先强制释放
        if (isCandidateCostOnly && !isAggregated) {
          if (activeHold) {
            await deps.billingPort.releaseHold(params.ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
        } else if (!isAggregated) {
          // BR-03：切换不同模型前强制 forceCancel 释放旧 Hold，再以子幂等键重 Hold
          if (activeHold && activeHold.modelKey !== candidate.modelKey) {
            await deps.billingPort.releaseHold(params.ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
          if (!activeHold) {
            const subIdemKey = `${params.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`;
            const estimatedUsage: MeteringUsageInput = params.resolveBillingUsage
              ? params.resolveBillingUsage({
                  meterMode: candidateMeterMode,
                  candidate,
                  phase: 'estimate',
                })
              : {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: plan.estimatedInputTokens,
                  inputCachedTokens: 0,
                  outputTokens: Math.max(
                    RUNTIME_HARD_CAPS.minOutputTokensForHoldFloor,
                    candidate.mergedParams.maxOutputTokens,
                  ),
                };
            const held = await deps.billingPort.estimateAndHold(params.ctx, {
              meterKey: candidate.modelKey,
              idempotencyKey: subIdemKey,
              estimatedUsage,
              bizRefId: invocationId,
            });
            activeHold = {
              holdId: held.holdId,
              modelKey: candidate.modelKey,
              meterMode: candidateMeterMode,
              freeOnFailure: meterPolicy.freeOnFailure,
            };
          }
        }
      }

      // 独立标志保证 inputGuard 在余额预检后、首次外调前恰好执行一次（覆盖 PLATFORM_ABSORBED 与 AGGREGATED_SUB_CALL）
      if (!inputGuardChecked && params.guardMode !== 'bypass_for_compliance' && deps.inputGuard) {
        inputGuardChecked = true;
        const plainText = params.messages
          .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ')))
          .join('\n');
        await deps.inputGuard.checkInput(params.ctx, plainText);
      }

      lastAttemptCostOnly = isCandidateCostOnly;
      const attemptStartMs = Date.now();
      const attemptBudgetMs = Math.min(candidate.mergedParams.attemptTimeoutMs, remainingMs);
      const attemptSignal = AbortSignal.any([effectiveSignal, AbortSignal.timeout(attemptBudgetMs)]);

      producedUsage = null;
      producedOutputChars = 0;
      try {
        if (activeHold && deps.billingPort.bindModelDispatch &&
            !await deps.billingPort.bindModelDispatch(params.ctx, { holdId: activeHold.holdId, actionId: invocationId })) {
          throw AppError.conflict('模型请求已派发，等待原调用结果');
        }
        if (deps.billingPort.bindModelDispatch) dispatchedHoldId = activeHold?.holdId ?? null;
        await lease?.checkpoint('remote');
        const outcome = await params.executeAttempt(candidate, attemptSignal);
        producedOutputChars = outcome.outputChars;
        producedUsage = outcome.usage;
        lastRepairLevel = outcome.jsonRepairLevel;
        lastJevCalibrated = outcome.jevCalibrated;
        lastJevEngineTier = outcome.jevEngineTier;
        await deps.circuitBreaker.recordSuccess(candidate.modelKey);

        const holdIdForLog = activeHold?.holdId ?? null;
        const actualUsage: MeteringUsageInput = params.resolveBillingUsage
          ? params.resolveBillingUsage({
              meterMode: candidateMeterMode,
              candidate,
              phase: 'actual',
              outcome,
            })
          : toDefaultLlmUsage(outcome.usage);
        let billingRes: {
          readonly ledgerId?: string;
          readonly actualPoints: number;
          readonly costCnyMicros: number;
          readonly costUnpriced: boolean;
        };
        let billingSummary: ModalityBillingSummary;
        const attemptBillingMode: ModelBillingMode =
          isCandidateCostOnly && !isAggregated
            ? 'COST_ONLY'
            : isAggregated
              ? 'AGGREGATED_SUB_CALL'
              : 'CREDIT_HOLD_COMMIT';
        if (isCandidateCostOnly && !isAggregated) {
          billingRes = await settlePlatformCostOnly(deps.billingPort, candidate.modelKey, actualUsage);
          billingSummary = { billingMode: 'COST_ONLY', points: 0, costCnyMicros: billingRes.costCnyMicros };
        } else if (isAggregated) {
          const subCalc = await deps.billingPort.calculateSubCallMetering(params.ctx, {
            meterKey: candidate.modelKey,
            actualUsage,
          });
          billingRes = { actualPoints: 0, costCnyMicros: subCalc.costCnyMicros, costUnpriced: false };
          billingSummary = {
            billingMode: 'AGGREGATED_SUB_CALL',
            points: subCalc.points,
            costCnyMicros: subCalc.costCnyMicros,
          };
        } else {
          const committed = await deps.billingPort.settleCommit(params.ctx, {
            holdId: activeHold!.holdId,
            actualUsage,
          });
          billingRes = { ...committed, costUnpriced: false };
          billingSummary = {
            billingMode: 'CREDIT_HOLD_COMMIT',
            points: committed.actualPoints,
            costCnyMicros: committed.costCnyMicros,
          };
        }
        activeHold = null;
        finalStatus = 'SUCCEEDED';

        const totalLatencyMs = Date.now() - startMs;
        const canaryFallback =
          plan.trafficLane === 'canary' &&
          Boolean(plan.canaryModelKey) &&
          candidate.modelKey !== plan.canaryModelKey;
        // 955 FR-01：主链成功且启用粘滞时异步写入/续期粘滞键（fire-and-forget，不阻塞主响应）
        if (plan.trafficLane === 'primary' && plan.stickyConfig && deps.stickyStore) {
          void deps.stickyStore.setStickyModel({
            ...plan.stickyConfig,
            modelKey: candidate.modelKey,
          });
        }
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: 'SUCCEEDED',
          latencyMs: Date.now() - attemptStartMs,
        });

        const assetDigest=params.billingContext?.mode==='AGGREGATE_TO_PARENT'&&params.billingContext.parentBizKey==='asset.understand'
          ?await recordAssetReceipt(deps.db,params.ctx,params.billingContext.parentHoldId,params.idempotencyKey,
            outcome.data,{invocationId,modelKey:candidate.modelKey,points:billingSummary.points,costCnyMicros:billingSummary.costCnyMicros}):undefined;
        recordObservationSafely(deps.db, {
          id: invocationId,
          traceId: params.ctx.traceId,
          idempotencyKey: params.idempotencyKey,
          tenantId: params.ctx.tenantId,
          userId: params.ctx.userId,
          callMode: plan.callMode,
          profileKey: plan.profileKey,
          routingMode: plan.routingMode,
          resolvedTier: plan.resolvedTier,
          tierDecisionSource: plan.tierDecisionSource,
          capabilityFamily: params.capabilityFamily,
          resourcePool: plan.pool,
          providerId: candidate.provider.id,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          fallbackTraceJson: attempts,
          ...outcome.usage,
          totalLatencyMs,
          status: 'SUCCEEDED',
          billingMode: attemptBillingMode,
          parentBizKey: isAggregated
            ? params.billingContext?.mode === 'AGGREGATE_TO_PARENT'
              ? params.billingContext.parentBizKey
              : null
            : isPlatformWaived && params.billingContext?.mode === 'PLATFORM_WAIVED'
              ? params.billingContext.reason
              : null,
          parentHoldId:
            isAggregated && params.billingContext?.mode === 'AGGREGATE_TO_PARENT'
              ? params.billingContext.parentHoldId
              : null,
          holdId: holdIdForLog,
          ledgerId: billingRes.ledgerId ?? null,
          chargedPoints: billingRes.actualPoints,
          computedPoints:assetDigest?billingSummary.points:null,
          costCnyMicros: billingRes.costCnyMicros,
          costUnpriced: billingRes.costUnpriced,
          jsonRepairLevel: outcome.jsonRepairLevel ?? null,
          jevCalibrated: outcome.jevCalibrated ?? null,
          jevEngineTier: outcome.jevEngineTier ?? null,
          redactedRequestBody: redactedReq,
          redactedResponseBody: redactPayload(assetDigest ?? outcome.responseSummary),
          requestPayloadJson: plainReqJson as unknown as Record<string, unknown>,
          responsePayloadJson: assetDigest?null:(typeof outcome.data === 'object' && outcome.data !== null
            ? outcome.data
            : { text: outcome.responseSummary }) as Record<string, unknown>,
          agentTraceJson: params.agentTrace ?? null,
          trafficLane: plan.trafficLane,
          stickyHit: plan.stickyHit,
          canaryFallback,
          tierDecisionLatencyMs: plan.tierDecisionLatencyMs ?? null,
        });

        return {
          data: outcome.data,
          meta: {
            invocationId,
            modelKey: candidate.modelKey,
            protocol: candidate.provider.protocol,
            routingMode: plan.routingMode,
            resolvedTier: plan.resolvedTier,
            tierDecisionSource: plan.tierDecisionSource,
            usage: outcome.usage,
            latencyMs: totalLatencyMs,
            chargedPoints: billingRes.actualPoints,
            costCnyMicros: billingRes.costCnyMicros,
            jsonRepairLevel: outcome.jsonRepairLevel,
            ...(outcome.jevEngineTier ? { jevEngineTier: outcome.jevEngineTier } : {}),
            attempts,
          },
          billingSummary,
        };
      } catch (err) {
        if (err instanceof LeaseError) throw err;
        if (err instanceof StructuredOutputRepairError) {
          producedOutputChars = err.outputChars;
          producedUsage = err.accumulatedUsage;
          lastRepairLevel = 'FAILED';
        }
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
        if (activeHold && activeHold.holdId === dispatchedHoldId && !producedUsage) {
          if (classified.dispatchCategory === 'UPSTREAM_REJECTED' && deps.billingPort.releaseConfirmedFailure) {
            await deps.billingPort.releaseConfirmedFailure(
              params.ctx,
              activeHold.holdId,
              invocationId,
              `UPSTREAM_REJECTED:${classified.code}`,
            );
            activeHold = null;
            dispatchedHoldId = null;
          } else if (deps.billingPort.markInterrupted) {
            await deps.billingPort.markInterrupted(params.ctx, { holdId: activeHold.holdId, actionId: invocationId });
            unresolvedHoldId = activeHold.holdId;
            activeHold = null;
            dispatchedHoldId = null;
            // BR-02：UPSTREAM_UNKNOWN 严禁继续切备，防止双模型执行双扣或孤儿卡冻
            throw classified.appError;
          }
        }
        lastError = classified.appError;
        if (!classified.retryable || classified.code === 'MODEL_ABORTED') {
          throw classified.appError;
        }
      }
    }

    throw lastError ?? AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 503,
      message: '当前无可用模型通道，请稍后重试',
      retryable: true,
    });
  } finally {
    if (lease) await lease.release();
    else await deps.rateLimiter.release(params.ctx.tenantId, plan.pool, invocationId);
    if (finalStatus !== 'SUCCEEDED') {
      const holdIdBeforeCleanup = activeHold?.holdId ?? unresolvedHoldId;
      const pending = activeHold && activeHold.holdId === dispatchedHoldId && !producedUsage && deps.billingPort.markInterrupted
        ? await deps.billingPort.markInterrupted(params.ctx, { holdId: activeHold.holdId, actionId: invocationId })
        : false;
      const failedBillingMode: ModelBillingMode =
        lastAttemptCostOnly && !isAggregated
          ? 'COST_ONLY'
          : isAggregated
            ? 'AGGREGATED_SUB_CALL'
            : 'CREDIT_HOLD_COMMIT';
      const cleanupSettlement = await cleanupUnsettledHold({
        billingPort: deps.billingPort,
        ctx: params.ctx,
        activeHold: pending ? null : activeHold,
        producedOutputChars,
        producedUsage,
        estimatedInputTokens: plan.estimatedInputTokens,
        aborted: Boolean(params.signal?.aborted),
        modelKey: lastCandidate.modelKey,
        meterMode: lastCandidateMeterMode,
        isCostOnly: lastAttemptCostOnly && !isAggregated,
      });

      const usageForLog = producedUsage ?? ZERO_TOKEN_USAGE;
      // 终态发布前先记录未释放的冻结单，避免取消轮次被误判为免费。
      await recordObservationSafely(deps.db, {
        id: invocationId,
        traceId: params.ctx.traceId,
        idempotencyKey: params.idempotencyKey,
        tenantId: params.ctx.tenantId,
        userId: params.ctx.userId,
        callMode: plan.callMode,
        profileKey: plan.profileKey,
        routingMode: plan.routingMode,
        resolvedTier: plan.resolvedTier,
        tierDecisionSource: plan.tierDecisionSource,
        capabilityFamily: params.capabilityFamily,
        resourcePool: plan.pool,
        providerId: lastCandidate.provider.id,
        modelKey: lastCandidate.modelKey,
        protocol: lastCandidate.provider.protocol,
        fallbackTraceJson: attempts,
        ...usageForLog,
        totalLatencyMs: Date.now() - startMs,
        status: finalStatus,
        errorCode: lastErrorCode,
        billingMode: failedBillingMode,
        parentBizKey: isAggregated
          ? params.billingContext?.mode === 'AGGREGATE_TO_PARENT'
            ? params.billingContext.parentBizKey
            : null
          : isPlatformWaived && params.billingContext?.mode === 'PLATFORM_WAIVED'
            ? params.billingContext.reason
            : null,
        parentHoldId:
          isAggregated && params.billingContext?.mode === 'AGGREGATE_TO_PARENT'
            ? params.billingContext.parentHoldId
            : null,
        holdId: holdIdBeforeCleanup,
        ledgerId: cleanupSettlement.ledgerId,
        chargedPoints: cleanupSettlement.actualPoints,
        costCnyMicros: cleanupSettlement.costCnyMicros,
        costUnpriced: cleanupSettlement.costUnpriced,
        jsonRepairLevel: lastRepairLevel ?? null,
        jevCalibrated: lastJevCalibrated ?? null,
        jevEngineTier: lastJevEngineTier ?? null,
        redactedRequestBody: redactedReq,
        redactedResponseBody: null,
        agentTraceJson: params.agentTrace ?? null,
        trafficLane: plan.trafficLane,
        stickyHit: plan.stickyHit,
        canaryFallback: false,
        tierDecisionLatencyMs: plan.tierDecisionLatencyMs ?? null,
      });
    }
  }
}
