import { claimDeferred, expireDispatch, recordLateOutcomeIfTimeout, recoverUnresolvedDispatch } from './async-dispatch.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type AgentTraceLink,
  type ExternalOperationReceiptEnvelope,
  type FileId,
  type ImageGenModelConfig,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobId,
  type ModelAttemptTrace,
  type ModelBillingMode,
  type ModelTarget,
  type ModelWireProtocol,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type TtsModelConfig,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import {
  modelAsyncJobRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ModelAsyncDispatchState,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import type {
  AsyncJobHandle,
  DecryptedProviderConfig,
  ModelAsyncJobSnapshot,
  ResolvedModelCandidate,
  SubCallBillingContext,
} from '../types.js';
import { resolveEffectiveProviderEndpoint } from '../protocols/presets.js';
import { resolveModalityCandidatePlan } from './candidate-planner.js';
import { classifyProviderError } from '../domain/error-classifier.js';
import {
  resolveImageMultiplierBps,
  scaleUnitsByMultiplierBps,
  toAsrBilledSeconds,
  toTtsKiloCharUnits,
  countTtsChars,
} from '../domain/media-metering.js';
import {
  ASYNC_MODALITY_MAX_LIFETIME_SEC,
  DEFAULT_RECEIPT_PERSIST_RETRY_DELAYS_MS,
  INITIAL_HOLD_TTL_SEC,
  MAX_TRANSFER_RETRIES,
  MEDIA_MAX_BYTES,
  RECEIPT_CACHE_EXTRA_TTL_SEC,
  buildWebhookUrlIfEnabled,
  finalizeJobAsTerminal,
  isAsyncJobIdemUniqueViolation,
  isTerminalAsyncStatus,
  nextPollDelayMs,
  rebuildJobTenantContext,
  safeReleaseHold,
  toAsyncJobHandle,
  toAsyncJobSnapshot,
  transferAssetsAndModerate,
  type AsyncEngineDeps,
  type ModelAsyncReceiptPayload,
  type RawTransferItem,
} from './async-job-helpers.js';
import type { ModelAsyncJobOutputFile } from '../types.js';

export interface SubmitAsyncJobInput {
  readonly ctx: TenantContext;
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly requiredCapability: 'image_gen' | 'image_edit' | 'video_gen' | 'asr' | 'tts';
  readonly billingContext?: SubCallBillingContext;
  readonly agentTrace?: AgentTraceLink;
  readonly bizType?: string;
  readonly bizRefId?: string;
  readonly retriedFromJobId?: ModelAsyncJobId;
  readonly redactedInputSummary: Record<string, unknown>;
  readonly deferredWorkerPayload?: Record<string, unknown>;
  readonly validateCandidateConfig: (candidate: ResolvedModelCandidate) => void;
  readonly estimateForCandidate: (candidate: ResolvedModelCandidate) => {
    readonly multiplierBps: number;
    readonly estimatedUnits: number;
  };
  readonly submitToVendor: (
    candidate: ResolvedModelCandidate,
    webhookUrl: string | undefined,
  ) => Promise<{ readonly vendorTaskId: string | null; readonly immediateWorkerExec?: boolean; readonly supportsWebhook: boolean }>;
}

function resolveBillingMode(ctx: TenantContext, billingContext?: SubCallBillingContext): ModelBillingMode {
  if (ctx.tenantId === PLATFORM_TENANT_ID) return 'COST_ONLY';
  if (billingContext?.mode === 'PLATFORM_WAIVED') return 'COST_ONLY';
  if (billingContext?.mode === 'AGGREGATE_TO_PARENT') return 'AGGREGATED_SUB_CALL';
  return 'CREDIT_HOLD_COMMIT';
}

/**
 * 937：上游已返回 vendorTaskId 后写 PG QUEUED/RUNNING 失败的暂存与短退避恢复。
 * 绝不切备、绝不计入上游熔断、绝不释放冻结；若并发已被巡检恢复则直接返回既有行避免误抛 409。
 */
async function persistAcceptedReceiptWithRecovery(
  deps: AsyncEngineDeps,
  input: {
    readonly jobId: ModelAsyncJobId;
    readonly tenantId: TenantId;
    readonly expectedStatuses: readonly ('PENDING' | 'RUNNING')[];
    readonly nextStatus: 'QUEUED' | 'RUNNING';
    readonly state: ModelAsyncDispatchState;
    readonly vendorTaskId: string;
    readonly maxLifetimeSec: number;
    readonly initialDelayMs: number;
    readonly payload: ModelAsyncReceiptPayload;
  },
): Promise<ModelAsyncJobRow | null> {
  const envelope: ExternalOperationReceiptEnvelope<ModelAsyncReceiptPayload> = {
    operationId: input.jobId,
    tenantId: input.tenantId,
    claimId: input.state.claimId,
    attempt: input.state.attempt,
    receiptRef: input.vendorTaskId,
    payload: input.payload,
    savedAt: new Date().toISOString(),
  };
  const receiptKey = RedisKeys.externalOperationReceipt(input.tenantId, input.jobId, input.state.claimId);
  const ttlSec = input.maxLifetimeSec + RECEIPT_CACHE_EXTRA_TTL_SEC;
  const retryDelays = deps.receiptPersistRetryDelaysMs ?? DEFAULT_RECEIPT_PERSIST_RETRY_DELAYS_MS;
  const p = input.payload;

  const tryPersistPg = () =>
    withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: input.jobId,
        expectedStatuses: input.expectedStatuses,
        expectedClaim: input.state.claimId,
        nextStatus: input.nextStatus,
        patch: {
          dispatchState: { ...input.state, phase: 'ACCEPTED', receiptRef: input.vendorTaskId },
          providerId: p.providerId,
          modelKey: p.modelKey,
          protocol: p.protocol as ModelWireProtocol,
          vendorTaskId: input.vendorTaskId,
          billingMode: p.billingMode as ModelBillingMode,
          holdId: p.holdId,
          freeOnFailure: p.freeOnFailure,
          billingMultiplierBps: p.billingMultiplierBps,
          nextPollAt: new Date(Date.now() + input.initialDelayMs),
          fallbackTraceJson: [
            ...((p.attempts as unknown as ModelAttemptTrace[]) ?? []),
            { attempt: input.state.attempt, modelKey: p.modelKey, protocol: p.protocol as ModelWireProtocol, status: 'SUCCEEDED' },
          ],
          ...(p.estimatedPoints !== undefined ? { billingSummaryJson: { estimatedPoints: p.estimatedPoints } } : {}),
        },
      }),
    );

  try {
    return await tryPersistPg();
  } catch (firstErr) {
    await deps.redis.set(receiptKey, JSON.stringify(envelope), 'EX', ttlSec).catch((redisErr) => {
      deps.logger.error({ err: redisErr, jobId: input.jobId, claimId: input.state.claimId }, '回执写入 Redis 暂存箱失败');
    });
    for (const delayMs of retryDelays) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        const recovered = await tryPersistPg();
        if (recovered) {
          await deps.redis.del(receiptKey).catch(() => undefined);
          return recovered;
        }
        const latest = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.findByIdPlatform(tx, input.jobId),
        );
        if (latest && latest.vendorTaskId === input.vendorTaskId && latest.status !== 'PENDING') {
          await deps.redis.del(receiptKey).catch(() => undefined);
          return latest;
        }
      } catch {
        // 继续下一次短重试
      }
    }
    throw firstErr;
  }
}

/** 937：独立结算并落库 SUCCEEDED（正常路径与 TRANSFERRING+TRANSFERRED 短路恢复共用） */
async function settleJobAndFinalize(
  deps: AsyncEngineDeps,
  input: {
    readonly job: ModelAsyncJobRow;
    readonly jobCtx: TenantContext;
    readonly outputFiles: readonly ModelAsyncJobOutputFile[];
    readonly resultJson: Record<string, unknown> | null;
    readonly usageJson: Record<string, unknown> | null;
    readonly billedUnits: number;
    readonly checkpoint: () => Promise<void>;
  },
): Promise<void> {
  const { job, jobCtx } = input;
  const existingSettlement = job.dispatchState?.settlement;
  let billingSummary: {
    ledgerId?: string;
    chargedPoints: number;
    computedPoints?: number | null;
    costCnyMicros: number;
    costUnpriced?: boolean;
  };

  if (existingSettlement?.status === 'COMMITTED') {
    billingSummary = {
      ledgerId: existingSettlement.ledgerId ?? undefined,
      chargedPoints: existingSettlement.chargedPoints ?? 0,
      computedPoints: existingSettlement.computedPoints,
      costCnyMicros: existingSettlement.costCnyMicros ?? 0,
      costUnpriced: existingSettlement.costUnpriced,
    };
  } else {
    const actualUsage = { mode: 'FLAT_UNIT' as const, quantity: input.billedUnits };
    if (job.billingMode === 'CREDIT_HOLD_COMMIT' && job.holdId) {
      await input.checkpoint();
      const committed = await deps.billingPort.settleCommit(jobCtx, {
        holdId: job.holdId,
        actualUsage,
      });
      billingSummary = {
        ledgerId: committed.ledgerId,
        chargedPoints: committed.actualPoints,
        costCnyMicros: committed.costCnyMicros,
      };
    } else if (job.billingMode === 'AGGREGATED_SUB_CALL' && job.modelKey) {
      const calc = await deps.billingPort.calculateSubCallMetering(jobCtx, {
        meterKey: job.modelKey,
        actualUsage,
      });
      billingSummary = {
        chargedPoints: 0,
        computedPoints: calc.points,
        costCnyMicros: calc.costCnyMicros,
      };
    } else if (job.modelKey) {
      const cost = await deps.billingPort.calculatePlatformCost({
        meterKey: job.modelKey,
        actualUsage,
      });
      billingSummary = {
        chargedPoints: 0,
        costCnyMicros: cost?.costCnyMicros ?? 0,
        costUnpriced: cost === null,
      };
    } else {
      billingSummary = { chargedPoints: 0, costCnyMicros: 0 };
    }

    // 独立持久化已结算凭据，与 SUCCEEDED 终态解耦（防写终态失败后重复结算）
    const baseState: ModelAsyncDispatchState = job.dispatchState ?? {
      phase: 'ACCEPTED',
      attempt: 1,
      claimId: IdFactory.modelAsyncJob(),
      claimedAt: new Date().toISOString(),
      receiptRef: job.vendorTaskId,
      completedSteps: ['TRANSFERRED'],
    };
    const nextState: ModelAsyncDispatchState = {
      ...baseState,
      settlement: {
        status: 'COMMITTED',
        ledgerId: billingSummary.ledgerId ?? null,
        chargedPoints: billingSummary.chargedPoints,
        computedPoints: billingSummary.computedPoints,
        costCnyMicros: billingSummary.costCnyMicros,
        costUnpriced: billingSummary.costUnpriced,
        settledAt: new Date().toISOString(),
      },
    };
    const persistedSettlement = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.saveProgressPatchPlatform(tx, {
        jobId: job.id as ModelAsyncJobId,
        expectedStatuses: ['TRANSFERRING'],
        expectedClaim: job.dispatchState?.claimId,
        patch: { dispatchState: nextState, billingSummaryJson: billingSummary },
      }),
    );
    if (!persistedSettlement) return;

    await finalizeJobAsTerminal(deps, {
      job: persistedSettlement,
      jobCtx,
      nextStatus: 'SUCCEEDED',
      expectedStatuses: ['TRANSFERRING', 'RUNNING', 'QUEUED'],
      outputFiles: input.outputFiles,
      result: input.resultJson,
      usage: input.usageJson,
      billingSummary,
      dispatchPhase: 'COMPLETED',
    });
    return;
  }

  await finalizeJobAsTerminal(deps, {
    job,
    jobCtx,
    nextStatus: 'SUCCEEDED',
    expectedStatuses: ['TRANSFERRING', 'RUNNING', 'QUEUED'],
    outputFiles: input.outputFiles,
    result: input.resultJson,
    usage: input.usageJson,
    billingSummary,
    dispatchPhase: 'COMPLETED',
  });
}

/** 1. 范式 B 异步作业幂等提交（两阶段 PENDING 占位 -> 占槽 -> Hold -> Submit Failover -> CAS QUEUED -> 解耦入队） */
export async function submitAsyncModelJob(
  deps: AsyncEngineDeps,
  input: SubmitAsyncJobInput,
): Promise<AsyncJobHandle> {
  const snapshot = await deps.configCache.getSnapshot();
  const plan = await resolveModalityCandidatePlan({
    ctx: input.ctx,
    target: input.target,
    requiredCapability: input.requiredCapability,
    forcePool: 'media_async',
    snapshot,
    circuitBreaker: deps.circuitBreaker,
  });

  const jobId = IdFactory.modelAsyncJob();
  const maxLifetimeSec = ASYNC_MODALITY_MAX_LIFETIME_SEC[input.capabilityFamily];
  const rawCallbackToken = randomBytes(32).toString('hex');
  const callbackTokenHash = createHash('sha256').update(rawCallbackToken).digest('hex');
  const billingMode = resolveBillingMode(input.ctx, input.billingContext);

  // 两阶段落库第 1 步：写 PENDING 占位，借 uq_majob_tenant_idem 彻底串行化同幂等键并发（DR-02）
  try {
    await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
      modelAsyncJobRepository.createPendingPlaceholder(tx, input.ctx.tenantId, {
        id: jobId,
        dispatchState: { phase: 'READY', attempt: 0, claimId: randomUUID(),
          claimedAt: new Date().toISOString(), receiptRef: null, completedSteps: [] },
        tenantId: input.ctx.tenantId,
        userId: input.ctx.userId,
        actorRole: input.ctx.role,
        originStoreId:input.ctx.storeId??null,
        planCode: input.ctx.entitlements?.planCode ?? null,
        traceId: input.ctx.traceId,
        idempotencyKey: input.idempotencyKey,
        capabilityFamily: input.capabilityFamily,
        callMode: input.target.mode,
        profileKey: input.target.mode === 'profile' ? input.target.profileKey : null,
        billingMode,
        parentBizKey:
          input.billingContext?.mode === 'AGGREGATE_TO_PARENT'
            ? input.billingContext.parentBizKey
            : input.billingContext?.mode === 'PLATFORM_WAIVED'
              ? input.billingContext.reason
              : null,
        parentHoldId: input.billingContext?.mode === 'AGGREGATE_TO_PARENT' ? input.billingContext.parentHoldId : null,
        freeOnFailure: true,
        enableOutputModeration: plan.enableOutputModeration ?? false,
        billingMultiplierBps: 10_000,
        callbackTokenHash,
        bizType: input.bizType ?? null,
        bizRefId: input.bizRefId ?? null,
        retriedFromJobId: input.retriedFromJobId ?? null,
        expiresAt: new Date(Date.now() + maxLifetimeSec * 1000),
        inputSummaryJson: input.agentTrace
          ? { ...input.redactedInputSummary, agentTrace: input.agentTrace }
          : input.redactedInputSummary,
        workerPayloadJson: input.deferredWorkerPayload ?? null,
      }),
    );
  } catch (err) {
    if (isAsyncJobIdemUniqueViolation(err)) {
      const existing = await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
        modelAsyncJobRepository.findByIdempotencyKey(tx, input.ctx.tenantId, input.idempotencyKey),
      );
      if (existing) return toAsyncJobHandle(existing);
    }
    throw err;
  }

  let slotAcquired = false;
  let dispatchUnresolved = false;
  const attempts: ModelAttemptTrace[] = [];
  let activeHold: { holdId: string; modelKey: string; freeOnFailure: boolean; estimatedPoints?: number } | null = null;
  let queuedRow: ModelAsyncJobRow | null = null;
  let queuedInitialDelayMs = 0;
  let queuedImmediateExec = false;

  try {
    await deps.rateLimiter.acquireOrThrow({
      persistent: true,
      tenantId: input.ctx.tenantId,
      pool: 'media_async',
      invocationId: jobId,
      limits: plan.rateLimits,
      leaseTtlMs: (maxLifetimeSec + 60) * 1000,
      estimatedTokens: 1,
    });
    slotAcquired = true;

    for (const candidate of plan.candidates) {
      input.validateCandidateConfig(candidate);
      const { multiplierBps, estimatedUnits } = input.estimateForCandidate(candidate);

      // 候选级计费模式（不覆写外层 billingMode，防平台承担主候选失败切回收费备候选时漏建 Hold）
      let candidateBillingMode: ModelBillingMode = billingMode;
      if (billingMode === 'CREDIT_HOLD_COMMIT') {
        const policy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!policy.active) {
          attempts.push({ attempt: attempts.length + 1, modelKey: candidate.modelKey, status: 'SKIPPED_UNPRICED' });
          continue;
        }
        if (policy.chargeStrategy === 'PLATFORM_ABSORBED') {
          candidateBillingMode = 'COST_ONLY';
        } else {
          const held = await deps.billingPort.estimateAndHold(input.ctx, {
            meterKey: candidate.modelKey,
            idempotencyKey: `${jobId}:${attempts.length + 1}:${candidate.modelKey}`,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedUnits },
            ttlSeconds: INITIAL_HOLD_TTL_SEC,
            bizRefId: jobId,
          });
          activeHold = {
            holdId: held.holdId,
            modelKey: candidate.modelKey,
            freeOnFailure: policy.freeOnFailure,
            estimatedPoints: held.estimatedPoints,
          };
        }
      }

      const webhookUrl = buildWebhookUrlIfEnabled(
        deps.webhookBaseUrl,
        candidate.provider.providerCode,
        jobId,
        rawCallbackToken,
      );

      const attempt = attempts.length + 1;
      const deferred = candidate.provider.protocol === 'image_openai' || input.capabilityFamily === 'speech.tts';
      const state: ModelAsyncDispatchState = {
        phase: deferred ? 'READY' : 'SENDING',
        attempt,
        claimId: randomUUID(),
        claimedAt: new Date().toISOString(),
        receiptRef: null,
        completedSteps: [],
      };
      const holdId = activeHold?.holdId ?? null;
      await withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        const claimed = await modelAsyncJobRepository.claimDispatch(tx, input.ctx.tenantId, jobId, {
          dispatchState: state, providerId: candidate.provider.id, protocol: candidate.provider.protocol,
          modelKey: candidate.modelKey, holdId, billingMode: candidateBillingMode,
        });
        if (!claimed) throw AppError.conflict('异步任务已取消或已被认领');
        if (!deferred && holdId && !await deps.billingPort.bindModelDispatch?.(input.ctx,
          { holdId, actionId: `${jobId}:${attempt}` }, tx)) throw AppError.conflict('冻结已失效');
      });

      // 937：deferred 同步协议（image_openai / speech.tts）此时尚未外调，PG 写失败按本地失败释冻，不进入 Redis 暂存箱也不转 UNKNOWN
      if (deferred) {
        const submitRes = await input.submitToVendor(candidate, webhookUrl);
        queuedInitialDelayMs = 0;
        queuedImmediateExec = Boolean(submitRes.immediateWorkerExec);
        queuedRow = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.transitionStatusPlatform(tx, {
            jobId,
            expectedStatuses: ['PENDING'],
            nextStatus: 'QUEUED',
            expectedClaim: state.claimId,
            patch: {
              dispatchState: { ...state, phase: 'READY', receiptRef: null },
              providerId: candidate.provider.id,
              modelKey: candidate.modelKey,
              protocol: candidate.provider.protocol,
              vendorTaskId: null,
              billingMode: candidateBillingMode,
              holdId,
              freeOnFailure: activeHold?.freeOnFailure ?? true,
              billingMultiplierBps: multiplierBps,
              nextPollAt: new Date(Date.now() + queuedInitialDelayMs),
              fallbackTraceJson: [
                ...attempts,
                { attempt, modelKey: candidate.modelKey, protocol: candidate.provider.protocol, status: 'SUCCEEDED' },
              ],
              billingSummaryJson: activeHold?.estimatedPoints !== undefined ? { estimatedPoints: activeHold.estimatedPoints } : null,
            },
          }),
        );
        if (!queuedRow) throw AppError.conflict('异步任务排队状态更新失败');
        break;
      }

      // 标准异步协议发出后默认保留账证，只有供应商明确拒绝才可切换候选。
      dispatchUnresolved = true;
      let received = false;
      try {
        const submitRes = await input.submitToVendor(candidate, webhookUrl);
        received = true;
        queuedInitialDelayMs = submitRes.immediateWorkerExec
          ? 0
          : nextPollDelayMs(0, Boolean(webhookUrl && submitRes.supportsWebhook));
        queuedImmediateExec = Boolean(submitRes.immediateWorkerExec);

        if (submitRes.vendorTaskId) {
          queuedRow = await persistAcceptedReceiptWithRecovery(deps, {
            jobId,
            tenantId: input.ctx.tenantId,
            expectedStatuses: ['PENDING'],
            nextStatus: 'QUEUED',
            state,
            vendorTaskId: submitRes.vendorTaskId,
            maxLifetimeSec,
            initialDelayMs: queuedInitialDelayMs,
            payload: {
              providerId: candidate.provider.id,
              modelKey: candidate.modelKey,
              protocol: candidate.provider.protocol,
              billingMode: candidateBillingMode,
              holdId,
              freeOnFailure: activeHold?.freeOnFailure ?? true,
              billingMultiplierBps: multiplierBps,
              supportsWebhook: Boolean(submitRes.supportsWebhook),
              estimatedPoints: activeHold?.estimatedPoints,
              attempts: attempts as unknown as readonly Record<string, unknown>[],
            },
          });
        } else {
          queuedRow = await withPlatformAdminTransaction(deps.db, (tx) =>
            modelAsyncJobRepository.transitionStatusPlatform(tx, {
              jobId,
              expectedStatuses: ['PENDING'],
              nextStatus: 'QUEUED',
              expectedClaim: state.claimId,
              patch: {
                dispatchState: { ...state, phase: 'ACCEPTED', receiptRef: null },
                providerId: candidate.provider.id,
                modelKey: candidate.modelKey,
                protocol: candidate.provider.protocol,
                vendorTaskId: null,
                billingMode: candidateBillingMode,
                holdId,
                freeOnFailure: activeHold?.freeOnFailure ?? true,
                billingMultiplierBps: multiplierBps,
                nextPollAt: new Date(Date.now() + queuedInitialDelayMs),
                fallbackTraceJson: [
                  ...attempts,
                  { attempt, modelKey: candidate.modelKey, protocol: candidate.provider.protocol, status: 'SUCCEEDED' },
                ],
                billingSummaryJson: activeHold?.estimatedPoints !== undefined ? { estimatedPoints: activeHold.estimatedPoints } : null,
              },
            }),
          );
        }
        if (!queuedRow) throw AppError.conflict('受理回执待核实');
        break;
      } catch (err) {
        if (received) throw err;
        const classified = classifyProviderError(err, undefined, 'DISPATCH');
        const rejected = classified.dispatchCategory === 'UPSTREAM_REJECTED';
        const saved = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.transitionStatusPlatform(tx, {
            jobId, expectedClaim: state.claimId, expectedStatuses: ['PENDING'], nextStatus: 'PENDING',
            patch: { dispatchState: { ...state, phase: rejected ? 'REJECTED' : 'UNKNOWN' } },
          }),
        );
        if (!saved || !rejected) throw err;
        dispatchUnresolved = false;
        // 937：已绑定 modelDispatch 的 Hold 必须走 releaseConfirmedFailure（防 995 pendingFee 静默拦截）
        if (activeHold) {
          if (deps.billingPort.releaseConfirmedFailure) {
            await deps.billingPort.releaseConfirmedFailure(
              input.ctx,
              activeHold.holdId,
              `${jobId}:${attempt}`,
              'SUBMIT_REJECTED',
            );
          } else {
            await safeReleaseHold(deps, input.ctx, activeHold.holdId, 'SUBMIT_REJECTED', true);
          }
        }
        activeHold = null;
        attempts.push({
          attempt,
          modelKey: candidate.modelKey,
          protocol: candidate.provider.protocol,
          status: 'FAILED',
          errorCode: classified.code,
        });
        if (classified.countsAsCircuitFailure) {
          await deps.circuitBreaker.recordFailure(candidate.modelKey, plan.circuitPolicy);
        }
        if (!classified.retryable) throw classified.appError;
      }
    }

    if (!queuedRow) {
      throw AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: '所有候选模型提交均失败，请稍后重试',
        retryable: true,
      });
    }
  } catch (err) {
    if (dispatchUnresolved) {
      deps.logger.warn({ tenantId: input.ctx.tenantId, traceId: input.ctx.traceId, jobId },
        '异步派发待人工核实，保留冻结与渠道信息');
      throw AppError.conflict('供应商受理状态待核实，请勿重复派发');
    }
    if (activeHold) await safeReleaseHold(deps, input.ctx, activeHold.holdId, 'ALL_SUBMIT_ATTEMPTS_FAILED', true);
    if (slotAcquired) await deps.rateLimiter.release(input.ctx.tenantId, 'media_async', jobId).catch(() => undefined);
    const classified = classifyProviderError(err);
    await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId,
        expectedStatuses: ['PENDING'],
        nextStatus: 'FAILED',
        patch: {
          errorCode: classified.code,
          errorMessage: classified.appError.message,
          fallbackTraceJson: attempts,
          finishedAt: new Date(),
          workerPayloadJson: null,
        },
      }),
    ).catch(() => undefined);
    throw err;
  }

  // 入队与提交解耦（DR-02）：QUEUED 已落库，入队失败不回滚 Hold，等待 reconcile 补队自愈
  if (deps.asyncQueuePort) {
    try {
      await deps.asyncQueuePort.enqueuePollJob({
        jobId: queuedRow.id as ModelAsyncJobId,
        tenantId: input.ctx.tenantId,
        traceId: input.ctx.traceId,
        delayMs: queuedInitialDelayMs,
        priority: queuedImmediateExec ? 2 : 5,
        attempts: 1,
      });
    } catch (enqueueErr) {
      deps.logger.warn(
        { err: enqueueErr, jobId: queuedRow.id, tenantId: input.ctx.tenantId, traceId: input.ctx.traceId },
        '异步作业 QUEUED 后入队失败，已保留作业与 Hold 等待 reconcile 自动补队',
      );
    }
  }

  return toAsyncJobHandle(queuedRow, activeHold?.estimatedPoints);
}

type PollOutcome =
  | { readonly state: 'RUNNING'; readonly supportsWebhook: boolean }
  | { readonly state: 'FAILED'; readonly errorCode: string; readonly errorMessage: string }
  | {
      readonly state: 'SUCCEEDED';
      readonly latestJob?: ModelAsyncJobRow;
      readonly transferItems: readonly RawTransferItem[];
      readonly rawUnits: number;
      readonly resultJson?: Record<string, unknown> | null;
      readonly usageJson?: Record<string, unknown>;
    };

/** 2. Worker 单次查单推进（Webhook 唤醒与定时轮询共用，DistributedLockPort + Watchdog 自动续期） */
export async function processAsyncPollTick(
  deps: AsyncEngineDeps,
  jobId: ModelAsyncJobId,
): Promise<void> {
  const lockHandle = await deps.redisLock.acquire({
    target: { scope: 'system', resource: `model_async_poll:${jobId}` },
    ttlMs: 60_000,
    waitTimeoutMs: 0,
    autoRenew: true,
    maxDurationMs: 900_000,
  });
  if (!lockHandle) return;

  try {
    let job = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, jobId),
    );
    if (!job) return;
    // 937：TIMEOUT 后收到迟到回调时只读回查留证（不逆转 TIMEOUT 终态）
    if (job.status === 'TIMEOUT') {
      await recordLateOutcomeIfTimeout(deps, job, () => lockHandle.checkpoint('remote'));
      return;
    }
    if (isTerminalAsyncStatus(job.status)) return;
    if (job.status === 'PENDING') {
      if (!await recoverUnresolvedDispatch(deps, job)) return;
      job = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId));
      if (!job || job.status === 'PENDING' || isTerminalAsyncStatus(job.status)) return;
    }

    const jobCtx = rebuildJobTenantContext(job);
    const maxLifetimeSec = ASYNC_MODALITY_MAX_LIFETIME_SEC[job.capabilityFamily];

    // 937：TRANSFERRING + 已落 TRANSFERRED 短路（直接跳过外调与转存，杜绝 deferred 死循环与二次查单）
    if (job.status === 'TRANSFERRING' && job.dispatchState?.completedSteps?.includes('TRANSFERRED')) {
      const savedUsage = (job.usageJson ?? {}) as Record<string, unknown>;
      const billedUnits =
        typeof savedUsage.billedUnits === 'number' && Number.isFinite(savedUsage.billedUnits)
          ? savedUsage.billedUnits
          : 1;
      await settleJobAndFinalize(deps, {
        job,
        jobCtx,
        outputFiles: (job.outputFilesJson ?? []) as unknown as ModelAsyncJobOutputFile[],
        resultJson: job.resultJson ?? null,
        usageJson: job.usageJson ?? null,
        billedUnits,
        checkpoint: () => lockHandle.checkpoint('remote'),
      });
      return;
    }

    if (Date.now() >= job.expiresAt.getTime()) {
      await lockHandle.checkpoint('remote');
      await expireDispatch(deps, job);
      return;
    }

    // 同步执行崩溃或异步回执丢失均可能已计费。没有任务号时先尝试从 Redis 暂存回执恢复，否则置 UNKNOWN 保冻。
    if (job.status === 'RUNNING' && !job.vendorTaskId &&
        (job.dispatchState?.phase === 'SENDING' || job.dispatchState?.phase === 'UNKNOWN')) {
      await lockHandle.checkpoint('remote');
      await recoverUnresolvedDispatch(deps, job);
      return;
    }
    if (job.holdId) {
      await deps.billingPort.renewHold(jobCtx, {
        holdId: job.holdId,
        extendSeconds: INITIAL_HOLD_TTL_SEC,
        maxLifetimeSeconds: maxLifetimeSec,
      });
    }

    let outcome: PollOutcome;
    try {
      await lockHandle.checkpoint('remote');
      outcome = await executePollOrDeferredWorkerTask(deps, job, jobCtx, () => lockHandle.checkpoint('remote'));
    } catch (err) {
      if (job.vendorTaskId === null) throw err;
      // 查单网络抖动：严禁向备渠道重提（BR-03），仅对当前锁定渠道做退避重试查单（显式传 POLL 防误杀）
      const classified = classifyProviderError(err, undefined, 'POLL');
      if (classified.retryable && job.vendorTaskId !== null) {
        outcome = { state: 'RUNNING', supportsWebhook: false };
      } else {
        outcome = { state: 'FAILED', errorCode: classified.code, errorMessage: classified.appError.message };
      }
    }

    await lockHandle.checkpoint('remote');
    if (job.vendorTaskId === null) {
      const refreshed = await withPlatformAdminTransaction(deps.db, tx =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId));
      if (!refreshed || isTerminalAsyncStatus(refreshed.status)) return;
      job = refreshed;
    }
    if (outcome.state === 'RUNNING') {
      const nextCount = job.pollCount + 1;
      const delayMs = nextPollDelayMs(nextCount, Boolean(deps.webhookBaseUrl && outcome.supportsWebhook));
      await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.transitionStatusPlatform(tx, {
          jobId,
          expectedStatuses: ['QUEUED', 'RUNNING'],
          nextStatus: 'RUNNING',
          patch: { pollCount: nextCount, nextPollAt: new Date(Date.now() + delayMs) },
        }),
      );
      if (deps.asyncQueuePort) {
        await deps.asyncQueuePort.enqueuePollJob({
          jobId,
          tenantId: jobCtx.tenantId,
          traceId: jobCtx.traceId,
          delayMs,
          priority: 5,
          attempts: 1,
        });
      }
      return;
    }

    if (outcome.state === 'FAILED') {
      const failed = await finalizeJobAsTerminal(deps, {
        job,
        jobCtx,
        nextStatus: 'FAILED',
        expectedStatuses: ['QUEUED', 'RUNNING', 'TRANSFERRING'],
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });
      if (failed) await safeReleaseHold(deps, jobCtx, failed.holdId, outcome.errorCode, failed.freeOnFailure);
      return;
    }

    const activeJob = outcome.latestJob ?? job;
    const transferring = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId,
        expectedStatuses: ['QUEUED', 'RUNNING', 'TRANSFERRING'],
        nextStatus: 'TRANSFERRING',
        expectedClaim: job.dispatchState?.claimId,
      }),
    );
    if (!transferring) return;

    let transferRes: Awaited<ReturnType<typeof transferAssetsAndModerate>> | undefined;
    const isDeferredSyncProtocol = activeJob.vendorTaskId === null;
    const maxInlineAttempts = isDeferredSyncProtocol ? MAX_TRANSFER_RETRIES : 1;

    for (let inlineAttempt = 1; inlineAttempt <= maxInlineAttempts; inlineAttempt += 1) {
      try {
        transferRes = await transferAssetsAndModerate(deps, activeJob, jobCtx, outcome.transferItems);
        break;
      } catch (err) {
        const classified = classifyProviderError(err);
        if (classified.code === 'MODEL_OUTPUT_BLOCKED') {
          const done = await finalizeJobAsTerminal(deps, {
            job: activeJob,
            jobCtx,
            nextStatus: 'FAILED',
            expectedStatuses: ['TRANSFERRING', 'RUNNING', 'QUEUED'],
            errorCode: 'MODEL_OUTPUT_BLOCKED',
            errorMessage: classified.appError.message,
          });
          if (done) {
            await safeReleaseHold(deps, jobCtx, done.holdId, 'MODEL_OUTPUT_BLOCKED', done.freeOnFailure);
          }
          return;
        }

        // 无 vendorTaskId 的延迟同步协议（image_openai / speech.tts）成品仅驻留当次 Worker 内存，
        // 严禁回落 TRANSFERRING 重入轮询导致死循环；在当次锁内执行有限短退避重试，耗尽即失败释放 Hold。
        if (isDeferredSyncProtocol) {
          if (classified.retryable && inlineAttempt < MAX_TRANSFER_RETRIES) {
            await withPlatformAdminTransaction(deps.db, (tx) =>
              modelAsyncJobRepository.transitionStatusPlatform(tx, {
                jobId,
                expectedStatuses: ['TRANSFERRING'],
                nextStatus: 'TRANSFERRING',
                patch: { transferAttempts: inlineAttempt },
              }),
            );
            await new Promise((resolve) => setTimeout(resolve, inlineAttempt * 1_000));
            continue;
          }
        } else {
          const nextTransferAttempts = activeJob.transferAttempts + 1;
          if (nextTransferAttempts < MAX_TRANSFER_RETRIES && deps.asyncQueuePort && classified.retryable) {
            await withPlatformAdminTransaction(deps.db, (tx) =>
              modelAsyncJobRepository.transitionStatusPlatform(tx, {
                jobId,
                expectedStatuses: ['TRANSFERRING'],
                nextStatus: 'TRANSFERRING',
                patch: { transferAttempts: nextTransferAttempts, nextPollAt: new Date(Date.now() + 5_000) },
              }),
            );
            await deps.asyncQueuePort.enqueuePollJob({
              jobId,
              tenantId: jobCtx.tenantId,
              traceId: jobCtx.traceId,
              delayMs: 5_000,
              priority: 3,
              attempts: 1,
            });
            return;
          }
        }

        const done = await finalizeJobAsTerminal(deps, {
          job: activeJob,
          jobCtx,
          nextStatus: 'FAILED',
          expectedStatuses: ['TRANSFERRING', 'RUNNING', 'QUEUED'],
          errorCode: 'MODEL_MEDIA_TRANSFER_FAILED',
          errorMessage: classified.appError.message,
        });
        if (done) {
          await safeReleaseHold(deps, jobCtx, done.holdId, 'MODEL_MEDIA_TRANSFER_FAILED', true);
        }
        return;
      }
    }
    if (!transferRes) return;

    // 按规格倍率万分比换算等效基准单位并先原子落库 TRANSFERRED 产物与用量，再执行独立结算（BR-07 & 937）
    const billedUnits = scaleUnitsByMultiplierBps(outcome.rawUnits, activeJob.billingMultiplierBps);
    const finalResult =
      transferRes.moderationDecision !== undefined
        ? { ...(outcome.resultJson ?? {}), moderationDecision: transferRes.moderationDecision }
        : outcome.resultJson ?? null;
    const finalUsage = {
      ...(outcome.usageJson ?? {}),
      rawUnits: outcome.rawUnits,
      billedUnits,
      multiplierBps: activeJob.billingMultiplierBps,
    };

    const transferredState: ModelAsyncDispatchState = activeJob.dispatchState
      ? {
          ...activeJob.dispatchState,
          completedSteps: activeJob.dispatchState.completedSteps.includes('TRANSFERRED')
            ? activeJob.dispatchState.completedSteps
            : [...activeJob.dispatchState.completedSteps, 'TRANSFERRED'],
        }
      : {
          phase: 'ACCEPTED',
          attempt: 1,
          claimId: IdFactory.modelAsyncJob(),
          claimedAt: new Date().toISOString(),
          receiptRef: activeJob.vendorTaskId,
          completedSteps: ['TRANSFERRED'],
        };

    await lockHandle.checkpoint('remote');
    const persistedTransfer = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.saveProgressPatchPlatform(tx, {
        jobId,
        expectedStatuses: ['TRANSFERRING'],
        expectedClaim: activeJob.dispatchState?.claimId,
        patch: {
          outputFilesJson: transferRes.outputFiles as unknown as Array<Record<string, unknown>>,
          resultJson: finalResult,
          usageJson: finalUsage,
          dispatchState: transferredState,
        },
      }),
    );
    if (!persistedTransfer) return;

    await settleJobAndFinalize(deps, {
      job: persistedTransfer,
      jobCtx,
      outputFiles: transferRes.outputFiles,
      resultJson: finalResult,
      usageJson: finalUsage,
      billedUnits,
      checkpoint: () => lockHandle.checkpoint('remote'),
    });
  } finally {
    await lockHandle.release().catch(() => undefined);
  }
}

async function executePollOrDeferredWorkerTask(
  deps: AsyncEngineDeps,
  job: ModelAsyncJobRow,
  jobCtx: TenantContext,
  check: () => Promise<void>,
): Promise<PollOutcome> {
  const snapshot = await deps.configCache.getSnapshot();
  const asset = job.modelKey ? snapshot.assetsByKey.get(job.modelKey) : undefined;
  const account = job.providerId ? snapshot.providersById.get(job.providerId) : undefined;
  if (!asset || !account) {
    return { state: 'FAILED', errorCode: 'MODEL_NOT_FOUND', errorMessage: '锁定模型或渠道已失效' };
  }
  let provider: DecryptedProviderConfig;
  try {
    provider = resolveEffectiveProviderEndpoint(account, asset.modelType, job.protocol ?? asset.protocolOverride);
  } catch (err) {
    return {
      state: 'FAILED',
      errorCode: 'PROVIDER_MISCONFIGURED',
      errorMessage: err instanceof Error ? err.message : '厂商能力域端点解析失败',
    };
  }

  // D2 方案 A：image_openai 与延迟异步 TTS 在 Worker 内先 CAS QUEUED->RUNNING 防重跑
  if (job.protocol === 'image_openai' && job.vendorTaskId === null) {
    return executeSyncImageWithPlanAFailover(deps, job, jobCtx, provider, asset.providerModelId, check);
  }

  if (job.capabilityFamily === 'speech.tts' && job.vendorTaskId === null) {
    const claimed = await claimDeferred(deps, jobCtx, job);
    if (!claimed) return { state: 'RUNNING', supportsWebhook: false };
    const payload = (claimed.workerPayloadJson ?? {}) as {
      text: string;
      voiceId?: string;
      speed: number;
      format: 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac';
      sampleRate?: number;
      vendorExtras?: Record<string, unknown>;
    };
    const ttsCfg = asset.configJson as TtsModelConfig;
    const charCountMode = ttsCfg.charCountMode ?? 'unicode';
    const effectiveVoiceId = payload.voiceId?.trim() || ttsCfg.defaultVoice || '';
    if (!effectiveVoiceId) {
      return {
        state: 'FAILED',
        errorCode: 'VALIDATION_FAILED',
        errorMessage: '该语音合成模型未配置默认音色，请显式指定 voiceId',
      };
    }
    const res = await deps.ttsDriver.synthesize({
      provider,
      providerModelId: asset.providerModelId,
      text: payload.text,
      voiceId: effectiveVoiceId,
      speed: payload.speed,
      format: payload.format,
      sampleRate: payload.sampleRate,
      vendorExtras: payload.vendorExtras,
      signal: AbortSignal.timeout(120_000),
    });
    const billedChars = res.upstreamBilledChars ?? countTtsChars(payload.text, charCountMode);
    return {
      state: 'SUCCEEDED',
      latestJob: claimed,
      transferItems: [
        {
          base64: res.audioBuffer.toString('base64'),
          mimeType: res.mimeType,
          fileName: `${claimed.id}.${payload.format}`,
          bizScene: 'generated_audio',
          maxSizeBytes: MEDIA_MAX_BYTES.audio,
          durationSeconds: res.durationMs ? Math.ceil(res.durationMs / 1000) : undefined,
          role: 'primary',
        },
      ],
      rawUnits: toTtsKiloCharUnits(billedChars),
      resultJson: { voiceId: effectiveVoiceId, billedChars, charCountMode },
      usageJson: { billedChars, charCountMode },
    };
  }

  // 标准异步协议查单（锁定单渠道，严禁切换）
  if (!job.vendorTaskId) {
    return { state: 'FAILED', errorCode: 'MODEL_PROVIDER_UNAVAILABLE', errorMessage: '缺少上游任务号' };
  }
  const signal = AbortSignal.timeout(30_000);

  if (job.capabilityFamily === 'media.image_gen') {
    const res = await deps.imageDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
    if (res.state === 'RUNNING') return { state: 'RUNNING', supportsWebhook: false };
    if (res.state === 'FAILED') return res;
    return {
      state: 'SUCCEEDED',
      transferItems: res.images.map((img, i) => ({
        url: img.url,
        base64: img.base64,
        mimeType: img.mimeType ?? 'image/png',
        fileName: `${job.id}_${i}.png`,
        bizScene: 'generated_media' as const,
        maxSizeBytes: MEDIA_MAX_BYTES.image,
        width: img.width,
        height: img.height,
        role: 'primary' as const,
      })),
      rawUnits: Math.max(1, res.images.length),
      resultJson: { imageCount: res.images.length },
      usageJson: { imageCount: res.images.length },
    };
  }

  if (job.capabilityFamily === 'media.video_gen') {
    const res = await deps.videoDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
    if (res.state === 'RUNNING') {
      return { state: 'RUNNING', supportsWebhook: job.protocol === 'ark_video_async' };
    }
    if (res.state === 'FAILED') return res;
    const declaredDuration = Number((job.inputSummaryJson as { durationSeconds?: number }).durationSeconds ?? 5);
    const actualDuration = res.durationSeconds && res.durationSeconds > 0 ? res.durationSeconds : declaredDuration;
    const transferItems: RawTransferItem[] = [
      {
        url: res.videoUrl,
        mimeType: 'video/mp4',
        fileName: `${job.id}.mp4`,
        bizScene: 'generated_media',
        maxSizeBytes: MEDIA_MAX_BYTES.video,
        width: res.width,
        height: res.height,
        durationSeconds: actualDuration,
        hasAudio: res.hasAudio,
        role: 'primary',
      },
    ];
    if (res.coverUrl) {
      transferItems.push({
        url: res.coverUrl,
        mimeType: 'image/jpeg',
        fileName: `${job.id}_cover.jpg`,
        bizScene: 'generated_media',
        maxSizeBytes: MEDIA_MAX_BYTES.image,
        role: 'cover',
      });
    }
    return {
      state: 'SUCCEEDED',
      transferItems,
      rawUnits: Math.max(1, Math.ceil(actualDuration)),
      resultJson: {
        durationSeconds: actualDuration,
        width: res.width,
        height: res.height,
        hasAudio: res.hasAudio ?? Boolean((job.inputSummaryJson as { generateAudio?: boolean }).generateAudio),
      },
      usageJson: { durationSeconds: actualDuration },
    };
  }

  // speech.asr 异步查单
  const res = await deps.asrDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
  if (res.state === 'RUNNING') return { state: 'RUNNING', supportsWebhook: false };
  if (res.state === 'FAILED') return res;
  return {
    state: 'SUCCEEDED',
    transferItems: [],
    rawUnits: toAsrBilledSeconds(res.durationMs),
    resultJson: {
      text: res.text,
      segments: res.segments,
      language: res.language,
      durationMs: res.durationMs,
    },
    usageJson: { durationMs: res.durationMs },
  };
}

export interface DeferredImageRefPayload {
  readonly referenceImages?: ReadonlyArray<{ readonly cosFileId?: FileId; readonly imageUrl?: string; readonly signedUrl?: string }>;
  readonly maskImage?: { readonly cosFileId?: FileId; readonly imageUrl?: string; readonly signedUrl?: string };
  readonly referenceImageUrls?: readonly string[];
  readonly maskImageUrl?: string;
}

/** 解析延迟生图参考图/遮罩图引用：cosFileId 实时现签，外部直链兼容 imageUrl 与历史 signedUrl 字段。 */
export async function resolveDeferredImageRefs(
  rawPayload: DeferredImageRefPayload,
  liveCtx: TenantContext,
  fileResolver: AsyncEngineDeps['fileResolver'],
): Promise<{ readonly referenceImageUrls?: string[]; readonly maskImageUrl?: string }> {
  const resolveOne = async (ref: { readonly cosFileId?: FileId; readonly imageUrl?: string; readonly signedUrl?: string }): Promise<string> => {
    if (ref.cosFileId) {
      if (!fileResolver) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 500, message: '未配置文件解析适配器' });
      }
      const resolved = await fileResolver.resolveFileForInference(liveCtx, ref.cosFileId);
      return resolved.signedUrl;
    }
    const directUrl = ref.imageUrl ?? ref.signedUrl;
    if (!directUrl) {
      throw AppError.validation({ referenceImages: ['参考图缺少有效文件引用'] });
    }
    return directUrl;
  };
  const referenceImageUrls = rawPayload.referenceImages?.length
    ? await Promise.all(rawPayload.referenceImages.map(resolveOne))
    : rawPayload.referenceImageUrls
      ? [...rawPayload.referenceImageUrls]
      : undefined;
  const maskImageUrl = rawPayload.maskImage
    ? await resolveOne(rawPayload.maskImage)
    : rawPayload.maskImageUrl;
  return { referenceImageUrls, maskImageUrl };
}

/** D2 方案 A：image_openai Worker 执行器（CAS QUEUED->RUNNING 防超时重跑；仅明确 HTTP 429/5xx 允许单次 Failover） */
async function executeSyncImageWithPlanAFailover(
  deps: AsyncEngineDeps,
  job: ModelAsyncJobRow,
  jobCtx: TenantContext,
  provider: DecryptedProviderConfig,
  providerModelId: string,
  check: () => Promise<void>,
): Promise<PollOutcome> {
  // 派发前先在 claimDeferred 之前回查发起人实时状态并现签参考图；鉴权失败或源释放直接收口 FAILED 释放 Hold，禁止卡死 SENDING。
  const liveUser = await withTenantTransaction(deps.db, jobCtx.tenantId, (tx) =>
    userRepository.findById(tx, jobCtx.tenantId, jobCtx.userId),
  );
  if (!liveUser || liveUser.status !== 'ACTIVE') {
    return {
      state: 'FAILED',
      errorCode: 'AUTH_FORBIDDEN',
      errorMessage: '发起人账号已停用或不存在，无法继续执行延迟生图任务',
    };
  }
  const liveCtx: TenantContext = {
    ...jobCtx,
    role: liveUser.role as UserRole,
    storeId: (liveUser.storeId as StoreId | null) ?? undefined,
  };

  const rawPayload = (job.workerPayloadJson ?? {}) as unknown as DeferredImageRefPayload & {
    prompt: string;
    negativePrompt?: string;
    size?: string;
    aspectRatio?: string;
    quality?: 'standard' | 'hd' | 'ultra';
    n?: number;
    seed?: number;
    watermark?: boolean;
  };

  let resolvedReferenceUrls: string[] | undefined;
  let resolvedMaskUrl: string | undefined;
  try {
    const resolved = await resolveDeferredImageRefs(rawPayload, liveCtx, deps.fileResolver);
    resolvedReferenceUrls = resolved.referenceImageUrls;
    resolvedMaskUrl = resolved.maskImageUrl;
  } catch (err) {
    return {
      state: 'FAILED',
      errorCode: err instanceof AppError ? err.code : 'FILE_NOT_FOUND',
      errorMessage: err instanceof AppError ? err.message : '参考图已失效或当前账号无权访问',
    };
  }

  const claimed = await claimDeferred(deps, liveCtx, job);
  if (!claimed) {
    return { state: 'RUNNING', supportsWebhook: false };
  }
  const payload = (claimed.workerPayloadJson ?? rawPayload) as typeof rawPayload;

  await check();
  try {
    const res = await deps.imageDriver.generateSync({
      provider,
      providerModelId,
      prompt: payload.prompt,
      negativePrompt: payload.negativePrompt,
      referenceImageUrls: resolvedReferenceUrls,
      maskImageUrl: resolvedMaskUrl,
      size: payload.size,
      aspectRatio: payload.aspectRatio,
      quality: payload.quality,
      n: payload.n ?? 1,
      seed: payload.seed,
      watermark: payload.watermark,
      signal: AbortSignal.timeout(90_000),
    });
    return {
      state: 'SUCCEEDED',
      latestJob: claimed,
      transferItems: res.images.map((img, i) => ({
        url: img.url,
        base64: img.base64,
        mimeType: img.mimeType ?? 'image/png',
        fileName: `${claimed.id}_${i}.png`,
        bizScene: 'generated_media' as const,
        maxSizeBytes: MEDIA_MAX_BYTES.image,
        width: img.width,
        height: img.height,
        role: 'primary' as const,
      })),
      rawUnits: Math.max(1, res.images.length),
      resultJson: { imageCount: res.images.length },
      usageJson: { imageCount: res.images.length },
    };
  } catch (err) {
    const classified = classifyProviderError(err);
    // 网关 5xx 不能证明未受理，保留原认领及冻结待核对。
    if (classified.isTimeout || ![400, 401, 403, 422, 429].includes(classified.httpStatus ?? 0)) throw err;
    await check();
    const previous = claimed.dispatchState;
    if (!previous) throw AppError.conflict('缺少原派发记录');
    if (claimed.holdId) {
      if (!deps.billingPort.releaseConfirmedFailure) throw AppError.conflict('缺少确认拒绝结算能力');
      await deps.billingPort.releaseConfirmedFailure(jobCtx, claimed.holdId,
        `${claimed.id}:${previous.attempt}`, 'PRIMARY_REJECTED');
    }
    if (classified.httpStatus !== 429 || claimed.callMode !== 'profile' || !claimed.profileKey) {
      return { state: 'FAILED', errorCode: classified.code, errorMessage: classified.appError.message };
    }

    // 方案 A 单次备候选容灾
    const snapshot = await deps.configCache.getSnapshot();
    const plan = await resolveModalityCandidatePlan({
      ctx: jobCtx,
      target: { mode: 'profile', profileKey: claimed.profileKey },
      requiredCapability: 'image_gen',
      forcePool: 'media_async',
      snapshot,
      circuitBreaker: deps.circuitBreaker,
    });
    const backup = plan.candidates.find((c) => c.modelKey !== claimed.modelKey);
    if (!backup) {
      return { state: 'FAILED', errorCode: classified.code, errorMessage: classified.appError.message };
    }

    const n = payload.n ?? 1;
    const backupBps = resolveImageMultiplierBps(backup.configJson as ImageGenModelConfig, payload.quality);
    const isPlatformTenant = jobCtx.tenantId === PLATFORM_TENANT_ID;
    let backupPolicy: { readonly active: boolean; readonly freeOnFailure: boolean; readonly chargeStrategy?: string } = {
      active: true,
      freeOnFailure: claimed.freeOnFailure,
    };
    if (!isPlatformTenant) {
      backupPolicy = await deps.billingPort.getActiveMeterPolicy(backup.modelKey);
      if (!backupPolicy.active) {
        return { state: 'FAILED', errorCode: 'MODEL_METER_INACTIVE', errorMessage: `备选模型 ${backup.modelKey} 尚未配置生效计价规则` };
      }
    }
    const isBackupCostOnly = isPlatformTenant || backupPolicy.chargeStrategy === 'PLATFORM_ABSORBED';
    let nextHoldId: string | null = null;
    let nextBillingMode: ModelBillingMode = claimed.billingMode;
    await check();
    if (claimed.billingMode === 'AGGREGATED_SUB_CALL') {
      nextBillingMode = 'AGGREGATED_SUB_CALL';
    } else if (isBackupCostOnly) {
      nextBillingMode = 'COST_ONLY';
    } else {
      const held = await deps.billingPort.estimateAndHold(jobCtx, {
        meterKey: backup.modelKey,
        idempotencyKey: `${claimed.idempotencyKey}:failover:${backup.modelKey}`,
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: scaleUnitsByMultiplierBps(n, backupBps) },
        ttlSeconds: INITIAL_HOLD_TTL_SEC,
        bizRefId: claimed.id,
      });
      nextHoldId = held.holdId;
      nextBillingMode = 'CREDIT_HOLD_COMMIT';
    }

    const state = { ...previous, attempt: previous.attempt + 1, claimId: randomUUID(),
      claimedAt: new Date().toISOString(), phase: 'SENDING' as const, receiptRef: null };
    const updatedJob = await withTenantTransaction(deps.db, jobCtx.tenantId, async tx => {
      const row = await modelAsyncJobRepository.claimBackup(tx, jobCtx.tenantId, claimed.id as ModelAsyncJobId,
        previous.claimId, {
          dispatchState: state, providerId: backup.provider.id, modelKey: backup.modelKey,
          protocol: backup.provider.protocol, billingMode: nextBillingMode, holdId: nextHoldId,
          freeOnFailure: backupPolicy.freeOnFailure, billingMultiplierBps: backupBps,
        });
      if (!row) throw AppError.conflict('备渠道派发资格已失效');
      if (nextHoldId && !await deps.billingPort.bindModelDispatch?.(jobCtx,
        { holdId: nextHoldId, actionId: `${claimed.id}:${state.attempt}` }, tx)) {
        throw AppError.conflict('备渠道冻结已失效');
      }
      return row;
    });
    await check();
    try {
      if (backup.provider.protocol === 'dashscope_image_async') {
        const sub = await deps.imageDriver.submitAsync({
          provider: backup.provider,
          providerModelId: backup.providerModelId,
          prompt: payload.prompt,
          negativePrompt: payload.negativePrompt,
          referenceImageUrls: resolvedReferenceUrls,
          size: payload.size,
          quality: payload.quality,
          n,
          seed: payload.seed,
          watermark: payload.watermark,
          signal: AbortSignal.timeout(30_000),
        });
        await check();
        const accepted = await persistAcceptedReceiptWithRecovery(deps, {
          jobId: claimed.id as ModelAsyncJobId,
          tenantId: jobCtx.tenantId,
          expectedStatuses: ['RUNNING'],
          nextStatus: 'RUNNING',
          state,
          vendorTaskId: sub.vendorTaskId,
          maxLifetimeSec: ASYNC_MODALITY_MAX_LIFETIME_SEC['media.image_gen'],
          initialDelayMs: 0,
          payload: {
            providerId: backup.provider.id,
            modelKey: backup.modelKey,
            protocol: backup.provider.protocol,
            billingMode: nextBillingMode,
            holdId: nextHoldId,
            freeOnFailure: backupPolicy.freeOnFailure,
            billingMultiplierBps: backupBps,
            supportsWebhook: false,
            attempts: (claimed.fallbackTraceJson ?? []) as unknown as readonly Record<string, unknown>[],
          },
        });
        if (!accepted) throw AppError.conflict('备渠道回执已失去写入资格');
        return { state: 'RUNNING', supportsWebhook: false };
      }

      const res = await deps.imageDriver.generateSync({
        provider: backup.provider,
        providerModelId: backup.providerModelId,
        prompt: payload.prompt,
        negativePrompt: payload.negativePrompt,
        referenceImageUrls: resolvedReferenceUrls,
        maskImageUrl: resolvedMaskUrl,
        size: payload.size,
        aspectRatio: payload.aspectRatio,
        quality: payload.quality,
        n,
        seed: payload.seed,
        watermark: payload.watermark,
        signal: AbortSignal.timeout(90_000),
      });
      return {
        state: 'SUCCEEDED',
        latestJob: updatedJob,
        transferItems: res.images.map((img, i) => ({
          url: img.url,
          base64: img.base64,
          mimeType: img.mimeType ?? 'image/png',
          fileName: `${claimed.id}_${i}.png`,
          bizScene: 'generated_media' as const,
          maxSizeBytes: MEDIA_MAX_BYTES.image,
          width: img.width,
          height: img.height,
          role: 'primary' as const,
        })),
        rawUnits: Math.max(1, res.images.length),
        resultJson: { imageCount: res.images.length },
        usageJson: { imageCount: res.images.length },
      };
    } catch (backupErr) {
      const failure = classifyProviderError(backupErr);
      if (failure.isTimeout || ![400, 401, 403, 422, 429].includes(failure.httpStatus ?? 0)) throw backupErr;
      await check();
      // 备模型执行失败时必须立即释放新创建的 nextHoldId，防止资金泄漏直至 TTL 过期
      if (nextHoldId && nextHoldId !== claimed.holdId) {
        if (!deps.billingPort.releaseConfirmedFailure) throw AppError.conflict('缺少确认拒绝结算能力');
        await deps.billingPort.releaseConfirmedFailure(jobCtx, nextHoldId,
          `${claimed.id}:${state.attempt}`, 'BACKUP_REJECTED');
      }
      const backupClassified = classifyProviderError(backupErr);
      return {
        state: 'FAILED',
        errorCode: backupClassified.code,
        errorMessage: backupClassified.appError.message,
      };
    }
  }
}

/** 3. 5 分钟巡检守护任务：超时置 TIMEOUT + 清理滞留 PENDING + 失联补队（严禁重跑 image_openai RUNNING） */
export async function reconcileStaleAsyncJobs(
  deps: AsyncEngineDeps,
  batchSize = 100,
): Promise<{ readonly timedOut: number; readonly cleanedPending: number; readonly reEnqueued: number }> {
  const lock = await deps.redisLock.acquire({
    target: { scope: 'system', resource: 'model_async_reconcile' },
    ttlMs: 120_000, autoRenew: true, maxDurationMs: 900_000,
    waitTimeoutMs: 0,
  });
  if (!lock) return { timedOut: 0, cleanedPending: 0, reEnqueued: 0 };

  let timedOut = 0;
  let cleanedPending = 0;
  let reEnqueued = 0;

  try {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 2 * 60_000);

    // 分支 1：已超期活跃作业 -> 先 DB CAS 抢占 TIMEOUT 终态权，再释放 Hold（防并发误放正在结算的 Hold）
    const expired = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.listExpiredActiveJobsPlatform(tx, now, batchSize),
    );
    for (const job of expired) {
      await lock.checkpoint('remote');
      const poll = await deps.redisLock.acquire({
        target: { scope: 'system', resource: `model_async_poll:${job.id}` },
        ttlMs: 60_000, autoRenew: true,
      });
      if (!poll) continue;
      try {
        const current = await withPlatformAdminTransaction(deps.db, tx =>
          modelAsyncJobRepository.findByIdPlatform(tx, job.id as ModelAsyncJobId));
        if (!current || isTerminalAsyncStatus(current.status) || current.expiresAt > now) continue;
        await Promise.all([lock.checkpoint('remote'), poll.checkpoint('remote')]);
        if (await expireDispatch(deps, current)) timedOut++;
      } finally {
        await poll.release();
      }
    }

    // 分支 2a：未知派发只查证，强制按严格锁序 model_async_reconcile -> model_async_poll:${job.id} 加锁重读并隔离单条异常
    const unresolved = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.listUnresolvedDispatchJobsPlatform(tx, staleBefore, batchSize),
    );
    for (const job of unresolved) {
      await lock.checkpoint('remote');
      const poll = await deps.redisLock.acquire({
        target: { scope: 'system', resource: `model_async_poll:${job.id}` },
        ttlMs: 60_000,
        autoRenew: true,
        waitTimeoutMs: 0,
      });
      if (!poll) continue;
      try {
        const current = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.findByIdPlatform(tx, job.id as ModelAsyncJobId),
        );
        if (!current || (current.status !== 'PENDING' && current.status !== 'RUNNING')) continue;
        await Promise.all([lock.checkpoint('remote'), poll.checkpoint('remote')]);
        await recoverUnresolvedDispatch(deps, current);
      } catch (err) {
        deps.logger.warn({ err, jobId: job.id, tenantId: job.tenantId }, '单条未知派发恢复异常，已隔离继续批次');
      } finally {
        await poll.release().catch(() => undefined);
      }
    }

    // 分支 2：滞留 PENDING 占位（提交中断）-> 先 CAS 抢占 FAILED 终态权，再释放 Hold
    const stalePending = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.listStalePendingJobsPlatform(tx, staleBefore, batchSize),
    );
    for (const job of stalePending) {
      await lock.checkpoint('remote');
      const jobCtx = rebuildJobTenantContext(job);
      const done = await finalizeJobAsTerminal(deps, {
        job,
        jobCtx,
        nextStatus: 'FAILED',
        expectedStatuses: ['PENDING'],
        errorCode: 'MODEL_PROVIDER_UNAVAILABLE',
        errorMessage: '异步作业提交过程异常中断，已自动清理并释放资源',
      });
      if (done) {
        await safeReleaseHold(deps, jobCtx, done.holdId, 'SUBMIT_INTERRUPTED', true);
        cleanedPending += 1;
      }
    }

    // 分支 3：未超期但失联作业 -> 补投轮询任务（无 vendorTaskId 的延迟同步协议进入 RUNNING 后严禁重跑）
    const staleActive = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.listStaleActiveJobsPlatform(tx, now, staleBefore, batchSize),
    );
    for (const job of staleActive) {
      if (job.status === 'RUNNING' && job.vendorTaskId === null) {
        continue;
      }
      if (!deps.asyncQueuePort) continue;
      await lock.checkpoint('remote');
      await deps.asyncQueuePort.enqueuePollJob({
        jobId: job.id as ModelAsyncJobId,
        tenantId: job.tenantId as TenantId,
        traceId: job.traceId as TraceId,
        delayMs: 0,
        priority: 3,
        attempts: 1,
      });
      await lock.checkpoint('remote');
      await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.transitionStatusPlatform(tx, {
          jobId: job.id as ModelAsyncJobId,
          expectedStatuses: [job.status],
          nextStatus: job.status,
          patch: { nextPollAt: new Date(Date.now() + 60_000) },
        }),
      );
      reEnqueued += 1;
    }

    return { timedOut, cleanedPending, reEnqueued };
  } finally {
    await lock.release().catch(() => undefined);
  }
}

/** 4. 租户侧取消作业（BR-08 三态取消口径） */
export async function cancelAsyncModelJob(
  deps: AsyncEngineDeps,
  ctx: TenantContext,
  jobId: ModelAsyncJobId,
): Promise<ModelAsyncJobSnapshot> {
  const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    modelAsyncJobRepository.findById(tx, ctx.tenantId, jobId),
  );
  if (!existing) {
    throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
  }
  if (isTerminalAsyncStatus(existing.status)) {
    return toAsyncJobSnapshot(existing);
  }

  // PENDING / QUEUED 且尚未拿到上游任务号 -> 先 DB CAS 抢占取消终态，赢得终态权后再 100% 释放 Hold
  if ((existing.status === 'PENDING' || existing.status === 'QUEUED') && existing.vendorTaskId === null &&
      ['READY', 'REJECTED'].includes(existing.dispatchState?.phase ?? '')) {
    const done = await finalizeJobAsTerminal(deps, {
      job: existing,
      jobCtx: ctx,
      nextStatus: 'CANCELLED',
      expectedStatuses: ['PENDING', 'QUEUED'],
      errorCode: 'MODEL_ABORTED',
      errorMessage: '作业已在排队阶段取消，预扣积分已全额退回',
    });
    if (done) {
      await safeReleaseHold(deps, ctx, done.holdId, 'USER_CANCELLED', true);
      return toAsyncJobSnapshot(done);
    }
  }

  // 上游已受理运行中且厂商不支持取消：仅标记 cancelRequested = true 静默停止对外推送，后台继续追踪至终态防白嫖资损
  const marked = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    modelAsyncJobRepository.markCancelRequested(tx, ctx.tenantId, jobId),
  );
  return toAsyncJobSnapshot(marked ?? existing);
}

/** 5. 管理端人工释放卡死预扣（加分布式锁 + 校验未派发上游 + 先释放 Hold 再置 CANCELLED） */
export async function releaseStuckHoldPlatform(
  deps: AsyncEngineDeps,
  jobId: ModelAsyncJobId,
  actor: { readonly userId: UserId; readonly traceId: TraceId; readonly reason?: string },
): Promise<ModelAsyncJobSnapshot> {
  const lockHandle = await deps.redisLock.acquire({
    target: { scope: 'system', resource: `model_async_poll:${jobId}` },
    ttlMs: 15_000,
    waitTimeoutMs: 5_000,
    autoRenew: true,
  });
  if (!lockHandle) {
    throw AppError.conflict('该异步作业正在执行轮询或恢复，请稍后重试');
  }
  try {
    const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, jobId),
    );
    if (!existing) {
      throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
    }
    if (isTerminalAsyncStatus(existing.status)) {
      throw AppError.conflict('该异步作业已进入终态，无法重复释放预扣', 'RESOURCE_CONFLICT');
    }
    const dispatchState = existing.dispatchState;
    if (
      existing.vendorTaskId ||
      dispatchState?.phase === 'SENDING' ||
      dispatchState?.phase === 'UNKNOWN' ||
      dispatchState?.phase === 'ACCEPTED'
    ) {
      throw AppError.conflict(
        '该异步作业已向上游派发或处于未知派发态，请通过 resolveUnknownDispatch 流程核实后再处理',
        'RESOURCE_CONFLICT',
      );
    }

    const jobCtx = rebuildJobTenantContext(existing);
    const releaseReason = actor.reason || 'ADMIN_MANUAL_RELEASE_HOLD';
    // 先确保冻结单经确认失败路径释放成功，再将作业落为 CANCELLED 终态，严禁裸调 releaseHold 或吞错
    if (existing.holdId) {
      if (!deps.billingPort.releaseConfirmedFailure) {
        throw AppError.internal();
      }
      const actionId =
        dispatchState?.attempt && dispatchState.attempt > 0
          ? `${existing.id}:${dispatchState.attempt}`
          : existing.id;
      await deps.billingPort.releaseConfirmedFailure(jobCtx, existing.holdId, actionId, releaseReason);
    }

    const done = await finalizeJobAsTerminal(deps, {
      job: existing,
      jobCtx,
      nextStatus: 'CANCELLED',
      expectedStatuses: ['PENDING', 'QUEUED'],
      errorCode: 'MODEL_ABORTED',
      errorMessage: actor.reason || '管理员已人工释放预扣积分并取消该任务',
    });
    if (!done) {
      throw AppError.conflict('该异步作业已进入终态或正在运行，无法重复释放预扣', 'RESOURCE_CONFLICT');
    }
    return toAsyncJobSnapshot(done);
  } finally {
    await lockHandle.release();
  }
}
