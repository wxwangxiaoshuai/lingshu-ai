import { randomUUID } from 'node:crypto';
import {
  AppError,
  RedisKeys,
  type ExternalOperationReceiptEnvelope,
  type ModelAsyncJobId,
  type ModelAttemptTrace,
  type ModelBillingMode,
  type ModelWireProtocol,
  type ResolveUnknownDispatchCommand,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  modelAsyncJobRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import { resolveEffectiveProviderEndpoint } from '../protocols/presets.js';
import type { DecryptedProviderConfig, ModelAsyncJobSnapshot } from '../types.js';
import type { AsyncEngineDeps, ModelAsyncReceiptPayload } from './async-job-helpers.js';
import {
  finalizeJobAsTerminal,
  rebuildJobTenantContext,
  safeReleaseHold,
  toAsyncJobSnapshot,
} from './async-job-helpers.js';

/** 延迟执行只有在 Worker 即将发出请求时才绑定冻结，排队中仍允许取消。 */
export async function claimDeferred(deps: AsyncEngineDeps, ctx: TenantContext, job: ModelAsyncJobRow) {
  if (job.status !== 'QUEUED' || job.dispatchState?.phase !== 'READY') return null;
  const state = job.dispatchState;
  return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const claimed = await modelAsyncJobRepository.claimDeferred(
      tx,
      ctx.tenantId,
      job.id as ModelAsyncJobId,
      { ...state, phase: 'SENDING', claimId: randomUUID(), claimedAt: new Date().toISOString() },
      state.claimId,
    );
    if (
      claimed?.holdId &&
      !(await deps.billingPort.bindModelDispatch?.(
        ctx,
        { holdId: claimed.holdId, actionId: `${job.id}:${state.attempt}` },
        tx,
      ))
    ) {
      throw AppError.conflict('冻结已失效，禁止派发');
    }
    return claimed;
  });
}

/** 调用方持有同一查单锁。超时只能结束等待，已派发费用保留至证据裁决。 */
export async function expireDispatch(deps: AsyncEngineDeps, job: ModelAsyncJobRow) {
  const jobCtx = rebuildJobTenantContext(job);
  const done = await finalizeJobAsTerminal(deps, {
    job,
    jobCtx,
    nextStatus: 'TIMEOUT',
    expectedStatuses: [job.status],
    errorCode: 'MODEL_ASYNC_JOB_TIMEOUT',
    errorMessage: '异步模型作业超出最大等待时长',
  });
  if (!done) return false;
  if (done.holdId) {
    if (done.dispatchState?.phase === 'READY' || done.dispatchState?.phase === 'REJECTED') {
      await safeReleaseHold(deps, jobCtx, done.holdId, 'MODEL_ASYNC_JOB_TIMEOUT', true);
    } else {
      await deps.billingPort.markInterrupted?.(jobCtx, {
        holdId: done.holdId,
        actionId: `${done.id}:${done.dispatchState?.attempt ?? 0}`,
      });
    }
  }
  return true;
}

function parseCachedReceipt(
  raw: string,
  job: ModelAsyncJobRow,
  claimId: string,
): ExternalOperationReceiptEnvelope<ModelAsyncReceiptPayload> | null {
  try {
    const parsed = JSON.parse(raw) as ExternalOperationReceiptEnvelope<ModelAsyncReceiptPayload>;
    if (
      parsed &&
      parsed.operationId === job.id &&
      parsed.tenantId === job.tenantId &&
      parsed.claimId === claimId &&
      parsed.attempt === (job.dispatchState?.attempt ?? parsed.attempt) &&
      typeof parsed.receiptRef === 'string' &&
      parsed.receiptRef.length > 0 &&
      parsed.payload
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 937：崩溃/瞬断残留 SENDING / UNKNOWN 只查证恢复，禁止假定失败或自动解冻。
 * 调用方须持有 model_async_poll:${job.id} 分布式锁。
 * 优先读 PG 既有 receiptRef，其次读 Redis 同 claimId 暂存回执并完整回填字段。
 */
export async function recoverUnresolvedDispatch(deps: AsyncEngineDeps, job: ModelAsyncJobRow): Promise<boolean> {
  const state = job.dispatchState;
  const phase = state?.phase;
  const isResolvableStatus =
    job.status === 'PENDING' || (job.status === 'RUNNING' && job.vendorTaskId === null);
  if (!isResolvableStatus || (phase != null && phase !== 'SENDING' && phase !== 'UNKNOWN')) return false;

  let receipt = job.vendorTaskId ?? state?.receiptRef ?? null;
  let cached: ExternalOperationReceiptEnvelope<ModelAsyncReceiptPayload> | null = null;
  const receiptKey = state?.claimId
    ? RedisKeys.externalOperationReceipt(job.tenantId as TenantId, job.id, state.claimId)
    : null;

  if (!receipt && receiptKey) {
    const raw = await deps.redis.get(receiptKey).catch(() => null);
    if (raw) {
      cached = parseCachedReceipt(raw, job, state!.claimId);
      if (cached) {
        receipt = cached.receiptRef;
      } else {
        deps.logger.warn({ jobId: job.id, tenantId: job.tenantId, receiptKey }, 'Redis 暂存回执解析失败或代次不匹配，已忽略');
      }
    }
  }

  if (receipt && state) {
    const p = cached?.payload;
    const expectedStatus = job.status === 'RUNNING' ? 'RUNNING' : 'QUEUED';
    const promoted = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: job.id as ModelAsyncJobId,
        expectedStatuses: [job.status],
        expectedClaim: state.claimId,
        nextStatus: expectedStatus,
        patch: {
          vendorTaskId: receipt,
          ...(p
            ? {
                providerId: p.providerId,
                modelKey: p.modelKey,
                protocol: p.protocol as ModelWireProtocol,
                billingMode: p.billingMode as ModelBillingMode,
                holdId: p.holdId,
                freeOnFailure: p.freeOnFailure,
                billingMultiplierBps: p.billingMultiplierBps,
                fallbackTraceJson: [
                  ...((p.attempts as unknown as ModelAttemptTrace[]) ?? []),
                  { attempt: cached!.attempt, modelKey: p.modelKey, protocol: p.protocol as ModelWireProtocol, status: 'SUCCEEDED' },
                ],
                ...(p.estimatedPoints !== undefined
                  ? { billingSummaryJson: { estimatedPoints: p.estimatedPoints } }
                  : {}),
              }
            : {}),
          dispatchState: { ...state, phase: 'ACCEPTED', receiptRef: receipt },
          nextPollAt: new Date(),
        },
      }),
    );
    if (promoted) {
      if (receiptKey) await deps.redis.del(receiptKey).catch(() => undefined);
      if (deps.asyncQueuePort) {
        await deps.asyncQueuePort
          .enqueuePollJob({
            jobId: promoted.id as ModelAsyncJobId,
            tenantId: promoted.tenantId as TenantId,
            traceId: promoted.traceId as TraceId,
            delayMs: 0,
            priority: 3,
            attempts: 1,
          })
          .catch(() => undefined);
      }
      deps.logger.info(
        { jobId: promoted.id, tenantId: promoted.tenantId, traceId: promoted.traceId, fromRedis: Boolean(cached) },
        '已自动拾取外部受理回执并晋升 QUEUED 恢复轮询',
      );
      return true;
    }
    return false;
  }

  if (phase === 'SENDING' && state) {
    await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: job.id as ModelAsyncJobId,
        expectedStatuses: [job.status],
        expectedClaim: state.claimId,
        nextStatus: job.status,
        patch: { dispatchState: { ...state, phase: 'UNKNOWN' } },
      }),
    );
  }
  deps.logger.warn(
    { jobId: job.id, tenantId: job.tenantId, traceId: job.traceId, phase: phase ?? 'NULL' },
    '异步派发结果未知，保留冻结等待人工核对案件',
  );
  return false;
}

/** 937：TIMEOUT 后收到迟到回调时执行一次只读查证留证（不逆转 TIMEOUT 终态、不转存、不扣费） */
export async function recordLateOutcomeIfTimeout(
  deps: AsyncEngineDeps,
  job: ModelAsyncJobRow,
  checkpoint: () => Promise<void>,
): Promise<void> {
  if (job.status !== 'TIMEOUT' || !job.vendorTaskId || job.dispatchState?.lateOutcome) return;

  const snapshot = await deps.configCache.getSnapshot();
  const asset = job.modelKey ? snapshot.assetsByKey.get(job.modelKey) : undefined;
  const account = job.providerId ? snapshot.providersById.get(job.providerId) : undefined;
  if (!asset || !account) return;

  let provider: DecryptedProviderConfig;
  try {
    provider = resolveEffectiveProviderEndpoint(account, asset.modelType, job.protocol ?? asset.protocolOverride);
  } catch {
    return;
  }

  await checkpoint();
  const signal = AbortSignal.timeout(30_000);
  let upstreamStatus: 'SUCCEEDED' | 'FAILED' | null = null;
  let errorCode: string | undefined;
  let rawUnits: number | undefined;
  try {
    if (job.capabilityFamily === 'media.image_gen') {
      const res = await deps.imageDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
      if (res.state === 'SUCCEEDED') {
        upstreamStatus = 'SUCCEEDED';
        rawUnits = Math.max(1, res.images.length);
      } else if (res.state === 'FAILED') {
        upstreamStatus = 'FAILED';
        errorCode = res.errorCode;
      }
    } else if (job.capabilityFamily === 'media.video_gen') {
      const res = await deps.videoDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
      if (res.state === 'SUCCEEDED') {
        upstreamStatus = 'SUCCEEDED';
        rawUnits = Math.max(1, Math.ceil(res.durationSeconds ?? 5));
      } else if (res.state === 'FAILED') {
        upstreamStatus = 'FAILED';
        errorCode = res.errorCode;
      }
    } else if (job.capabilityFamily === 'speech.asr') {
      const res = await deps.asrDriver.pollAsync({ provider, vendorTaskId: job.vendorTaskId, signal });
      if (res.state === 'SUCCEEDED') upstreamStatus = 'SUCCEEDED';
      else if (res.state === 'FAILED') {
        upstreamStatus = 'FAILED';
        errorCode = res.errorCode;
      }
    }
  } catch (err) {
    deps.logger.warn({ err, jobId: job.id, tenantId: job.tenantId }, 'TIMEOUT 迟到回调只读回查失败，保留现场');
    return;
  }
  if (!upstreamStatus) return;

  await checkpoint();
  const tenantId = job.tenantId as TenantId;
  await withTenantTransaction(deps.db, tenantId, (tx) =>
    modelAsyncJobRepository.recordLateOutcome(tx, tenantId, job.id as ModelAsyncJobId, {
      observedAt: new Date().toISOString(),
      upstreamStatus,
      vendorTaskId: job.vendorTaskId,
      ...(rawUnits !== undefined ? { rawUnits } : {}),
      ...(errorCode ? { errorCode } : {}),
    }),
  );
  deps.logger.warn(
    { jobId: job.id, tenantId, traceId: job.traceId, upstreamStatus, vendorTaskId: job.vendorTaskId },
    '已记录 TIMEOUT 作业迟到终态证据（不逆转终态，交由 recovery-scan 统一登记核账案件）',
  );
}

/**
 * 937：平台管理员对 UNKNOWN / 迟到成功异步作业的三态带证据裁决。
 * 强制持 model_async_poll:${jobId} 分布式锁；释冻路径严格先释放 Hold（releaseConfirmedFailure）再落终态。
 */
export async function resolveUnknownDispatchPlatform(
  deps: AsyncEngineDeps,
  jobId: ModelAsyncJobId,
  actor: { readonly userId: UserId; readonly traceId: TraceId },
  command: ResolveUnknownDispatchCommand,
): Promise<ModelAsyncJobSnapshot> {
  const lockHandle = await deps.redisLock.acquire({
    target: { scope: 'system', resource: `model_async_poll:${jobId}` },
    ttlMs: 60_000,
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
    const ds = existing.dispatchState;
    if (ds?.manualResolution) {
      throw AppError.conflict('该异步作业已完成人工裁决，请勿重复操作');
    }
    const isUnknownOrSending = !ds || ds.phase === 'SENDING' || ds.phase === 'UNKNOWN';
    const hasLateOutcome = Boolean(ds?.lateOutcome);
    if (!isUnknownOrSending && !hasLateOutcome) {
      throw AppError.conflict('当前作业不处于待人工核对状态（UNKNOWN/SENDING 或迟到成功）');
    }

    const now = new Date();
    const baseState = ds ?? {
      phase: 'UNKNOWN' as const,
      attempt: 1,
      claimId: randomUUID(),
      claimedAt: now.toISOString(),
      receiptRef: existing.vendorTaskId,
      completedSteps: [],
    };
    const manualResolution = {
      action: command.action,
      actorUserId: actor.userId,
      evidenceRef: command.evidenceRef,
      reason: command.reason,
      resolvedAt: now.toISOString(),
      ...(command.action === 'MANUAL_CLOSE' ? { releaseHold: command.releaseHold } : {}),
    };
    const jobCtx = rebuildJobTenantContext(existing);
    const actionId = `${existing.id}:${baseState.attempt}`;

    if (command.action === 'ATTACH_RECEIPT') {
      if (!['PENDING', 'RUNNING'].includes(existing.status) || !isUnknownOrSending) {
        throw AppError.conflict('仅非终态 SENDING/UNKNOWN 作业支持补录上游任务号恢复轮询');
      }
      const minExpiresAt = new Date(now.getTime() + 300_000);
      const nextExpiresAt = existing.expiresAt < minExpiresAt ? minExpiresAt : existing.expiresAt;
      const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.resolveUnknownDispatchPlatform(tx, {
          jobId,
          expectedStatuses: ['PENDING', 'RUNNING'],
          nextStatus: 'QUEUED',
          patch: {
            vendorTaskId: command.vendorTaskId,
            expiresAt: nextExpiresAt,
            nextPollAt: now,
            dispatchState: {
              ...baseState,
              phase: 'ACCEPTED',
              receiptRef: command.vendorTaskId,
              manualResolution,
            },
          },
        }),
      );
      if (!updated) throw AppError.conflict('作业状态已变更，补录任务号失败');
      if (deps.asyncQueuePort) {
        await deps.asyncQueuePort
          .enqueuePollJob({
            jobId,
            tenantId: jobCtx.tenantId,
            traceId: actor.traceId,
            delayMs: 0,
            priority: 2,
            attempts: 1,
          })
          .catch(() => undefined);
      }
      return toAsyncJobSnapshot(updated);
    }

    if (command.action === 'CONFIRM_NOT_ACCEPTED') {
      if (!isUnknownOrSending || !['PENDING', 'RUNNING', 'TIMEOUT'].includes(existing.status)) {
        throw AppError.conflict('当前作业状态不支持“确认未受理”核销');
      }
      // 严格先释放 Hold 成功，再落 manualResolution 与终态，防先终态后释冻失败导致永久卡冻
      if (existing.holdId) {
        if (!deps.billingPort.releaseConfirmedFailure) {
          throw AppError.conflict('缺少确认未受理释冻能力');
        }
        await lockHandle.checkpoint('remote');
        await deps.billingPort.releaseConfirmedFailure(jobCtx, existing.holdId, actionId, command.evidenceRef);
      }
      await lockHandle.checkpoint('remote');
      const isAlreadyTimeout = existing.status === 'TIMEOUT';
      const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.resolveUnknownDispatchPlatform(tx, {
          jobId,
          expectedStatuses: ['PENDING', 'RUNNING', 'TIMEOUT'],
          nextStatus: isAlreadyTimeout ? 'TIMEOUT' : 'CANCELLED',
          patch: {
            ...(isAlreadyTimeout ? {} : { finishedAt: now, workerPayloadJson: null }),
            errorCode: existing.errorCode ?? 'MODEL_ABORTED',
            errorMessage: command.reason,
            dispatchState: {
              ...baseState,
              phase: 'REJECTED',
              manualResolution,
              settlement: {
                ...(baseState.settlement ?? {}),
                status: 'RELEASED',
                settledAt: now.toISOString(),
              },
            },
          },
        }),
      );
      if (!updated) throw AppError.conflict('作业状态已变更，核销失败');
      await deps.rateLimiter.release(jobCtx.tenantId, 'media_async', updated.id).catch(() => undefined);
      return toAsyncJobSnapshot(updated);
    }

    // MANUAL_CLOSE：允许 UNKNOWN 或 TIMEOUT + lateOutcome
    if (existing.holdId) {
      await lockHandle.checkpoint('remote');
      if (command.releaseHold) {
        if (!deps.billingPort.releaseConfirmedFailure) {
          throw AppError.conflict('缺少确认释放冻结能力');
        }
        await deps.billingPort.releaseConfirmedFailure(jobCtx, existing.holdId, actionId, command.evidenceRef);
      } else {
        await deps.billingPort.markInterrupted?.(jobCtx, { holdId: existing.holdId, actionId });
      }
    }
    await lockHandle.checkpoint('remote');
    const isAlreadyTimeout = existing.status === 'TIMEOUT';
    const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.resolveUnknownDispatchPlatform(tx, {
        jobId,
        expectedStatuses: ['PENDING', 'RUNNING', 'TIMEOUT'],
        nextStatus: isAlreadyTimeout ? 'TIMEOUT' : 'FAILED',
        patch: {
          ...(isAlreadyTimeout ? {} : { finishedAt: now, workerPayloadJson: null }),
          errorCode: existing.errorCode ?? 'MODEL_PROVIDER_UNAVAILABLE',
          errorMessage: command.reason,
          dispatchState: {
            ...baseState,
            phase: 'COMPLETED',
            manualResolution,
            settlement: {
              ...(baseState.settlement ?? {}),
              status: command.releaseHold ? 'RELEASED' : 'INTERRUPTED',
              settledAt: now.toISOString(),
            },
          },
        },
      }),
    );
    if (!updated) throw AppError.conflict('作业状态已变更，人工结案失败');
    await deps.rateLimiter.release(jobCtx.tenantId, 'media_async', updated.id).catch(() => undefined);
    return toAsyncJobSnapshot(updated);
  } finally {
    await lockHandle.release().catch(() => undefined);
  }
}
