import { LeaseError } from '@lingshu/shared';
import { validateArgsByRawJsonSchema } from '@lingshu/shared';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  type JsonRepairLevel,
  type ModelAttemptTrace,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type TenantContext,
} from '@lingshu/shared';
import type {
  ChatStreamChunk,
  ChatStreamRequest,
  ChatToolCall,
  ProtocolExecutor,
  ResolvedModelCandidate,
} from '../types.js';
import { RUNTIME_HARD_CAPS } from '../domain/param-merger.js';
import { readAttachedStreamUsage, ZERO_TOKEN_USAGE, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { parseStructuredWithRepair, tryParsePartialObject } from '../domain/json-repair.js';
import { redactPayload } from '../domain/redactor.js';
import { classifyProviderError } from '../domain/error-classifier.js';
import { resolveCandidatePlan } from './candidate-planner.js';
import {
  cleanupUnsettledHold,
  recordObservationSafely,
  type PipelineDeps,
} from './runtime-pipeline.js';

/**
 * 流式 6 层可靠性治理管线（chat.stream）：
 * 硬不变量：
 * 1. 首字输出（hasYieldedOutput === true）前允许按 BR-03 换模型重 Hold；
 * 2. 一旦吐出首个内容分片，严禁 Fallback 切换备模型；
 * 3. 消费方 break / SSE 断开 / AbortSignal 均通过 try/finally 释放并发槽并按 BR-06 三分支结算/释放 Hold。
 */
export async function* executeStreamWithGovernance<T = string>(
  deps: PipelineDeps,
  executor: ProtocolExecutor,
  ctx: TenantContext,
  req: ChatStreamRequest<T>,
): AsyncIterable<ChatStreamChunk<T>> {
  const startMs = Date.now();
  const invocationId: ModelInvocationLogId = IdFactory.modelInvocation();
  const isPlatform = ctx.tenantId === PLATFORM_TENANT_ID;
  const snapshot = await deps.configCache.getSnapshot();

  const plan = await resolveCandidatePlan({
    ctx,
    target: req.target,
    messages: req.messages,
    tools: req.tools,
    callerOverrides: {
      maxOutputTokens: req.maxOutputTokens,
      timeoutMs: req.timeoutMs,
      temperature: req.temperature,
      topP: req.topP,
      enableThinking: req.enableThinking,
      reasoningEffort: req.reasoningEffort,
    },
    hasOutputSchema: Boolean(req.outputSchema),
    affinityKey: req.affinityKey,
    snapshot,
    circuitBreaker: deps.circuitBreaker,
    stickyStore: deps.stickyStore,
    customRouter: deps.customRouter,
  });

  const deadlineMs = Date.now() + plan.totalTimeoutMs;
  // 流式阶段采用「首字预算 + 分片空闲超时（45s）+ 10 分钟极端兜底」，正在持续输出分片绝不误杀
  const STREAM_CHUNK_IDLE_TIMEOUT_MS = 45_000;
  const STREAM_MAX_WALL_MS = 10 * 60 * 1000;
  const maxWallSignal = AbortSignal.timeout(Math.max(plan.totalTimeoutMs, STREAM_MAX_WALL_MS));
  const streamLifecycleSignal = req.signal
    ? AbortSignal.any([req.signal, maxWallSignal])
    : maxWallSignal;

  const lease = await deps.rateLimiter.acquireOrThrow({
    tenantId: ctx.tenantId,
    pool: plan.pool,
    invocationId,
    limits: plan.rateLimits,
    maxDurationMs: Math.max(plan.totalTimeoutMs, STREAM_MAX_WALL_MS),
    leaseTtlMs: Math.max(plan.totalTimeoutMs + 15_000, 60_000),
    estimatedTokens: plan.estimatedInputTokens + plan.candidates[0]!.mergedParams.maxOutputTokens,
  });

  let activeHold: { holdId: string; modelKey: string; freeOnFailure: boolean } | null = null;
  let dispatchedHoldId: string | null = null;
  let unresolvedHoldId: string | null = null;
  let producedOutputChars = 0;
  let producedUsage: NormalizedTokenUsage | null = null;
  let hasYieldedOutput = false;
  let ttftMs: number | undefined;
  let lastCandidate: ResolvedModelCandidate = plan.candidates[0]!;
  let finalStatus: ModelInvocationStatus = 'FAILED';
  let lastErrorCode: string | null = null;
  let lastAttemptCostOnly = isPlatform;
  let repairLevel: JsonRepairLevel | undefined;
  const attempts: ModelAttemptTrace[] = [];
  const plainReqJson = { messages: req.messages, ...(req.tools ? { tools: req.tools } : {}) };
  const redactedReq = redactPayload(JSON.stringify(plainReqJson));
  let fullText = '';
  let inputGuardChecked = false;

  try {
    let lastError: AppError | null = null;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      await lease?.checkpoint('remote');
      const candidate = plan.candidates[idx]!;
      lastCandidate = candidate;

      if (req.signal?.aborted) {
        finalStatus = 'ABORTED';
        lastErrorCode = 'MODEL_ABORTED';
        throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '流式调用已主动中止' });
      }
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 500) {
        lastErrorCode = lastError?.code ?? 'MODEL_PROVIDER_UNAVAILABLE';
        throw lastError ?? AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          message: '流式调用已超过总超时预算',
          retryable: true,
        });
      }

      let isCandidateCostOnly = isPlatform;
      if (!isPlatform) {
        const meterPolicy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!meterPolicy.active) {
          lastError = AppError.of({
            code: 'MODEL_METER_INACTIVE',
            httpStatus: 422,
            message: `模型 ${candidate.modelKey} 尚未配置生效计价规则`,
          });
          lastErrorCode = 'MODEL_METER_INACTIVE';
          attempts.push({ attempt: idx + 1, modelKey: candidate.modelKey, status: 'SKIPPED_UNPRICED' });
          continue;
        }
        isCandidateCostOnly = meterPolicy.chargeStrategy === 'PLATFORM_ABSORBED';
        lastAttemptCostOnly = isCandidateCostOnly;
        if (isCandidateCostOnly) {
          if (activeHold) {
            await deps.billingPort.releaseHold(ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
        } else {
          if (activeHold && activeHold.modelKey !== candidate.modelKey) {
            await deps.billingPort.releaseHold(ctx, {
              holdId: activeHold.holdId,
              failureReason: 'FALLBACK_MODEL_SWITCH',
              forceCancel: true,
            });
            activeHold = null;
          }
          if (!activeHold) {
            const held = await deps.billingPort.estimateAndHold(ctx, {
              meterKey: candidate.modelKey,
              idempotencyKey: `${req.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`,
              estimatedUsage: {
                mode: 'LLM_TOKEN',
                inputUncachedTokens: plan.estimatedInputTokens,
                inputCachedTokens: 0,
                outputTokens: Math.max(
                  RUNTIME_HARD_CAPS.minOutputTokensForHoldFloor,
                  candidate.mergedParams.maxOutputTokens,
                ),
              },
              bizRefId: invocationId,
            });
            activeHold = {
              holdId: held.holdId,
              modelKey: candidate.modelKey,
              freeOnFailure: meterPolicy.freeOnFailure,
            };
          }
        }
      }

      // 铁律 #8：逾额预检/预冻结最前置，通过后、首次外调上游前再执行输入合规门禁
      if (!inputGuardChecked && req.guardMode !== 'bypass_for_compliance' && deps.inputGuard) {
        inputGuardChecked = true;
        const plainText = req.messages
          .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ')))
          .join('\n');
        await deps.inputGuard.checkInput(ctx, plainText);
      }

      lastAttemptCostOnly = isCandidateCostOnly;
      const attemptStartMs = Date.now();
      const attemptBudgetMs = Math.min(candidate.mergedParams.attemptTimeoutMs, remainingMs);
      const idleAc = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const armIdleTimer = (ms: number) => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          idleAc.abort(new DOMException('上游流式输出空闲超时', 'TimeoutError'));
        }, ms);
      };
      armIdleTimer(attemptBudgetMs);
      const attemptSignal = AbortSignal.any([streamLifecycleSignal, idleAc.signal]);
      let reasoningText = '';
      const toolCalls: ChatToolCall[] = [];
      fullText = '';
      producedUsage = null;
      producedOutputChars = 0;

      try {
        if (activeHold && deps.billingPort.bindModelDispatch &&
            !await deps.billingPort.bindModelDispatch(ctx, { holdId: activeHold.holdId, actionId: invocationId })) {
          throw AppError.conflict('模型请求已派发，等待原调用结果');
        }
        if (deps.billingPort.bindModelDispatch) dispatchedHoldId = activeHold?.holdId ?? null;
        await lease?.checkpoint('remote');
        const stream = executor.streamText({
          provider: candidate.provider,
          providerModelId: candidate.providerModelId,
          messages: req.messages,
          tools: req.tools,
          params: candidate.mergedParams,
          signal: attemptSignal,
        });

        for await (const part of stream) {
          if (lease?.checkLocal() === 'paused') await lease.checkpoint('local');
          // 只要上游持续吐出分片，重置空闲超时计时器，避免健康长思考/长文本输出被误判超时
          armIdleTimer(STREAM_CHUNK_IDLE_TIMEOUT_MS);
          if (req.signal?.aborted) {
            finalStatus = 'ABORTED';
            lastErrorCode = 'MODEL_ABORTED';
            throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '流式调用已主动中止' });
          }

          if (part.type === 'reasoning-delta') {
            if (!hasYieldedOutput) {
              hasYieldedOutput = true;
              ttftMs = Date.now() - startMs;
            }
            reasoningText += part.delta;
            producedOutputChars += part.delta.length;
            yield { type: 'reasoning-delta', delta: part.delta };
          } else if (part.type === 'text-delta') {
            if (!hasYieldedOutput) {
              hasYieldedOutput = true;
              ttftMs = Date.now() - startMs;
            }
            fullText += part.delta;
            producedOutputChars += part.delta.length;
            const partialObject = req.outputSchema ? tryParsePartialObject<T>(fullText) : undefined;
            yield { type: 'text-delta', delta: part.delta, ...(partialObject ? { partialObject } : {}) };
          } else if (part.type === 'tool-call') {
            // 纯工具调用流没有 text-delta，首个 tool-call 同样视为首字到达
            if (!hasYieldedOutput) {
              hasYieldedOutput = true;
              ttftMs = Date.now() - startMs;
            }
            toolCalls.push(part.toolCall);
          } else if (part.type === 'finish') {
            producedUsage = part.usage;
          }
        }

        // 任一工具参数残缺都必须拦截整组，避免先执行同组中的写操作。
        if (attemptSignal.aborted) throw attemptSignal.reason;
        if (!producedUsage || (!fullText.trim() && !toolCalls.length)) throw new Error('模型流式输出未完整结束');
        const definitions = new Map(req.tools?.map(tool => [tool.name, tool]));
        const ids = new Set<string>();
        for (const call of toolCalls) {
          const def = definitions.get(call.toolName);
          if (!def || !call.toolCallId || ids.has(call.toolCallId)) {
            throw new Error(`工具调用无效或重复（${call.toolName || 'unknown'}）`);
          }
          ids.add(call.toolCallId);
          const valid = def.rawJsonSchema
            ? validateArgsByRawJsonSchema(def.rawJsonSchema, call.args).ok
            : def.parameters.safeParse(call.args).success;
          if (!valid) throw new Error(`工具参数未通过校验（${call.toolName}）`);
        }

        // 流尾结构化校验 + L1/L2 轻量修复（流式不做 L3 二次上游调用）
        let parsedObject: T | undefined;
        if (req.outputSchema) {
          const parsed = parseStructuredWithRepair(fullText, req.outputSchema);
          if (!parsed.ok) {
            repairLevel = 'FAILED';
            lastErrorCode = 'MODEL_STRUCTURED_OUTPUT_FAILED';
            throw AppError.of({
              code: 'MODEL_STRUCTURED_OUTPUT_FAILED',
              httpStatus: 422,
              message: `流式结构化输出校验失败：${parsed.errorSummary}`,
            });
          }
          parsedObject = parsed.data;
          repairLevel = parsed.repairLevel;
        }

        const finalUsage = producedUsage;
        await deps.circuitBreaker.recordSuccess(candidate.modelKey);

        const holdIdForLog = activeHold?.holdId ?? null;
        const billingRes = isCandidateCostOnly
          ? await (async () => {
              const cost = await deps.billingPort.calculatePlatformCost({
                meterKey: candidate.modelKey,
                actualUsage: {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: finalUsage.inputUncachedTokens,
                  inputCachedTokens: finalUsage.inputCachedTokens,
                  outputTokens: finalUsage.outputTokens,
                },
              });
              return { actualPoints: 0, costCnyMicros: cost?.costCnyMicros ?? 0, costUnpriced: !cost, ledgerId: undefined };
            })()
          : {
              ...(await deps.billingPort.settleCommit(ctx, {
                holdId: activeHold!.holdId,
                actualUsage: {
                  mode: 'LLM_TOKEN',
                  inputUncachedTokens: finalUsage.inputUncachedTokens,
                  inputCachedTokens: finalUsage.inputCachedTokens,
                  outputTokens: finalUsage.outputTokens,
                },
              })),
              costUnpriced: false,
            };
        activeHold = null;
        finalStatus = 'SUCCEEDED';

        const totalLatencyMs = Date.now() - startMs;
        const canaryFallback =
          plan.trafficLane === 'canary' &&
          Boolean(plan.canaryModelKey) &&
          candidate.modelKey !== plan.canaryModelKey;
        // 955 FR-01：主链流式成功且启用粘滞时异步写入/续期粘滞键（fire-and-forget）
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

        // D7 / P0-1：在 yield finish 前容错 await 写入完整明文结果（不脱敏），保障崩溃恢复步骤 3 零重复调模型
        await recordObservationSafely(deps.db, {
          id: invocationId,
          traceId: ctx.traceId,
          idempotencyKey: req.idempotencyKey,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          callMode: plan.callMode,
          profileKey: plan.profileKey,
          routingMode: plan.routingMode,
          resolvedTier: plan.resolvedTier,
          tierDecisionSource: plan.tierDecisionSource,
          capabilityFamily: 'chat.stream',
          resourcePool: plan.pool,
          providerId: candidate.provider.id,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          fallbackTraceJson: attempts,
          ...finalUsage,
          ttftMs: ttftMs ?? null,
          totalLatencyMs,
          status: 'SUCCEEDED',
          billingMode: isCandidateCostOnly ? 'COST_ONLY' : 'CREDIT_HOLD_COMMIT',
          holdId: holdIdForLog,
          ledgerId: billingRes.ledgerId ?? null,
          chargedPoints: billingRes.actualPoints,
          costCnyMicros: billingRes.costCnyMicros,
          costUnpriced: billingRes.costUnpriced,
          jsonRepairLevel: repairLevel ?? null,
          jevCalibrated: null,
          redactedRequestBody: redactedReq,
          redactedResponseBody: redactPayload(fullText),
          requestPayloadJson: plainReqJson as unknown as Record<string, unknown>,
          responsePayloadJson: {
            text: fullText,
            ...(reasoningText ? { reasoningText } : {}),
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
            ...(parsedObject !== undefined ? { object: parsedObject } : {}),
          },
          agentTraceJson: req.agentTrace ?? null,
          trafficLane: plan.trafficLane,
          stickyHit: plan.stickyHit,
          canaryFallback,
          tierDecisionLatencyMs: plan.tierDecisionLatencyMs ?? null,
        });

        for (const toolCall of toolCalls) yield { type: 'tool-call', toolCall };
        yield {
          type: 'finish',
          text: fullText,
          ...(reasoningText ? { reasoningText } : {}),
          ...(parsedObject !== undefined ? { object: parsedObject } : {}),
          toolCalls,
          meta: {
            invocationId,
            modelKey: candidate.modelKey,
            protocol: candidate.provider.protocol,
            routingMode: plan.routingMode,
            resolvedTier: plan.resolvedTier,
            tierDecisionSource: plan.tierDecisionSource,
            usage: finalUsage,
            latencyMs: totalLatencyMs,
            ttftMs,
            chargedPoints: billingRes.actualPoints,
            costCnyMicros: billingRes.costCnyMicros,
            jsonRepairLevel: repairLevel,
            attempts,
          },
        };
        return;
      } catch (err) {
        if (err instanceof LeaseError) throw err;
        // 驱动在中断/截断前透传的可信用量：有则视为已产出用量，后续统一按实扣一次
        const attachedUsage = producedUsage ? null : readAttachedStreamUsage(err);
        if (attachedUsage) producedUsage = attachedUsage;
        const classified = classifyProviderError(err, req.signal);
        lastErrorCode = classified.code;
        if (classified.code === 'MODEL_ABORTED') finalStatus = 'ABORTED';
        const detailRecord =
          classified.appError.detail && typeof classified.appError.detail === 'object'
            ? (classified.appError.detail as Record<string, unknown>)
            : null;
        const rawUpstream = detailRecord?.['upstreamMessage'];
        const upstreamDetail =
          typeof rawUpstream === 'string' && rawUpstream.trim().length > 0
            ? rawUpstream.trim()
            : null;
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: 'FAILED',
          latencyMs: Date.now() - attemptStartMs,
          errorCode: classified.code,
          reason:
            upstreamDetail && upstreamDetail !== classified.appError.message
              ? `${classified.appError.message}：${upstreamDetail}`
              : classified.appError.message,
        });
        if (classified.countsAsCircuitFailure) {
          await deps.circuitBreaker.recordFailure(candidate.modelKey, plan.circuitPolicy);
        }
        if (activeHold && activeHold.holdId === dispatchedHoldId && !producedUsage) {
          if (classified.dispatchCategory === 'UPSTREAM_REJECTED' && deps.billingPort.releaseConfirmedFailure) {
            await deps.billingPort.releaseConfirmedFailure(
              ctx,
              activeHold.holdId,
              invocationId,
              `UPSTREAM_REJECTED:${classified.code}`,
            );
            activeHold = null;
            dispatchedHoldId = null;
          } else if (deps.billingPort.markInterrupted) {
            await deps.billingPort.markInterrupted(ctx, { holdId: activeHold.holdId, actionId: invocationId });
            unresolvedHoldId = activeHold.holdId;
            activeHold = null;
            dispatchedHoldId = null;
            // BR-02：UPSTREAM_UNKNOWN 严禁继续切备
            throw classified.appError;
          }
        }
        lastError = classified.appError;
        // F-01 硬不变量：首字已吐出后严禁 Fallback 切换备模型，直接向上抛错
        if (hasYieldedOutput || !classified.retryable || classified.code === 'MODEL_ABORTED') {
          throw classified.appError;
        }
      } finally {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      }
    }

    throw lastError ?? AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 503,
      message: '当前无可用流式模型通道，请稍后重试',
      retryable: true,
    });
  } finally {
    if (lease) await lease.release();
    else await deps.rateLimiter.release(ctx.tenantId, plan.pool, invocationId);
    if (finalStatus !== 'SUCCEEDED') {
      const holdIdBeforeCleanup = activeHold?.holdId ?? unresolvedHoldId;
      const pending = activeHold && (hasYieldedOutput || activeHold.holdId === dispatchedHoldId) && !producedUsage && deps.billingPort.markInterrupted
        ? await deps.billingPort.markInterrupted(ctx, { holdId: activeHold.holdId, actionId: invocationId })
        : false;
      // 中断且没有可信用量时保留冻结，等待凭据或到期决议。
      const cleanupSettlement = await cleanupUnsettledHold({
        billingPort: deps.billingPort,
        ctx,
        activeHold: pending ? null : activeHold,
        producedOutputChars,
        producedUsage,
        estimatedInputTokens: plan.estimatedInputTokens,
        aborted: Boolean(req.signal?.aborted),
        modelKey: lastCandidate.modelKey,
        isCostOnly: lastAttemptCostOnly,
      });

      const usageForLog = producedUsage ?? ZERO_TOKEN_USAGE;
      // 终态发布前先记录未释放的冻结单，避免取消轮次被误判为免费。
      await recordObservationSafely(deps.db, {
        id: invocationId,
        traceId: ctx.traceId,
        idempotencyKey: req.idempotencyKey,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        callMode: plan.callMode,
        profileKey: plan.profileKey,
        routingMode: plan.routingMode,
        resolvedTier: plan.resolvedTier,
        tierDecisionSource: plan.tierDecisionSource,
        capabilityFamily: 'chat.stream',
        resourcePool: plan.pool,
        providerId: lastCandidate.provider.id,
        modelKey: lastCandidate.modelKey,
        protocol: lastCandidate.provider.protocol,
        fallbackTraceJson: attempts,
        ...usageForLog,
        ttftMs: ttftMs ?? null,
        totalLatencyMs: Date.now() - startMs,
        status: req.signal?.aborted ? 'ABORTED' : finalStatus,
        errorCode: lastErrorCode ?? (req.signal?.aborted ? 'MODEL_ABORTED' : 'STREAM_INTERRUPTED'),
        billingMode: lastAttemptCostOnly ? 'COST_ONLY' : 'CREDIT_HOLD_COMMIT',
        holdId: holdIdBeforeCleanup,
        ledgerId: cleanupSettlement.ledgerId,
        chargedPoints: cleanupSettlement.actualPoints,
        costCnyMicros: cleanupSettlement.costCnyMicros,
        costUnpriced: cleanupSettlement.costUnpriced,
        jsonRepairLevel: repairLevel ?? null,
        jevCalibrated: null,
        redactedRequestBody: redactedReq,
        redactedResponseBody: fullText ? redactPayload(fullText) : null,
        agentTraceJson: req.agentTrace ?? null,
        trafficLane: plan.trafficLane,
        stickyHit: plan.stickyHit,
        canaryFallback: false,
        tierDecisionLatencyMs: plan.tierDecisionLatencyMs ?? null,
      });
    }
  }
}
