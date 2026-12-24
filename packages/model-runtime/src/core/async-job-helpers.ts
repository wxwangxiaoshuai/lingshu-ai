import { Readable } from 'node:stream';
import type { Redis } from 'ioredis';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SYSTEM_ROUTING_PROFILE_KEYS,StoreIdSchema,
  type AgentTraceLink,
  type FileId,
  type HoldId,
  type Logger,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobId,
  type ModelAsyncJobStatus,
  type ModelBillingMode,
  type ModelWireProtocol,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import {
  modelAsyncJobRepository,
  modelInvocationLogRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import type {
  AsyncJobHandle,
  ModelAsyncJobCompletionRegistry,
  ModelAsyncJobDoneEvent,
  ModelAsyncJobOutputFile,
  ModelAsyncJobSnapshot,
  ModelAsyncQueuePort,
  ModelBillingPort,
  ModelFileResolverPort,
  ModelMediaStoragePort,
  ModerationCheckRequest,
  ModerationCheckResult,
} from '../types.js';
import type { ModelConfigCache } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import type { ModelRateLimiter } from '../infra/redis-rate-limiter.js';
import type { ImageProtocolDriver } from '../protocols/image-driver.js';
import type { VideoProtocolDriver } from '../protocols/video-driver.js';
import type { AsrProtocolDriver } from '../protocols/asr-driver.js';
import type { TtsProtocolDriver } from '../protocols/tts-driver.js';
import { createByteLimitTransform, fetchSafeRemoteMediaStream, type SsrfGuardOptions } from '../domain/ssrf-guard.js';

export const ASYNC_MODALITY_MAX_LIFETIME_SEC: Record<ModelAsyncCapabilityFamily, number> = {
  'media.image_gen': 600,
  'media.video_gen': 1800,
  'speech.asr': 1800,
  'speech.tts': 600,
};

export const INITIAL_HOLD_TTL_SEC = 180;
export const MAX_TRANSFER_RETRIES = 3;
export const DEFAULT_RECEIPT_PERSIST_RETRY_DELAYS_MS: readonly number[] = [100, 300, 600];
export const RECEIPT_CACHE_EXTRA_TTL_SEC = 300;

/** 937：异步模型回执暂存载荷（置于 model-runtime，避免污染 @lingshu/shared） */
export interface ModelAsyncReceiptPayload {
  readonly providerId: string;
  readonly modelKey: string;
  readonly protocol: string;
  readonly billingMode: string;
  readonly holdId: string | null;
  readonly freeOnFailure: boolean;
  readonly billingMultiplierBps: number;
  readonly supportsWebhook: boolean;
  readonly estimatedPoints?: number;
  readonly attempts: readonly Record<string, unknown>[];
}

export const MEDIA_MAX_BYTES = {
  image: 20 * 1024 * 1024,
  audio: 100 * 1024 * 1024,
  video: 300 * 1024 * 1024,
} as const;

const PURE_POLL_BACKOFF_MS = [2_000, 5_000, 10_000, 15_000, 30_000] as const;
const WEBHOOK_FALLBACK_POLL_MS = [30_000, 60_000] as const;

export interface AsyncEngineDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly redisLock: DistributedLockPort;
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly rateLimiter: ModelRateLimiter;
  readonly billingPort: ModelBillingPort;
  readonly fileResolver?: ModelFileResolverPort;
  readonly mediaStoragePort?: ModelMediaStoragePort;
  readonly asyncQueuePort?: ModelAsyncQueuePort;
  readonly completionRegistry: ModelAsyncJobCompletionRegistry;
  readonly imageDriver: ImageProtocolDriver;
  readonly videoDriver: VideoProtocolDriver;
  readonly asrDriver: AsrProtocolDriver;
  readonly ttsDriver: TtsProtocolDriver;
  readonly moderationCheck?: (ctx: TenantContext, req: ModerationCheckRequest) => Promise<ModerationCheckResult>;
  readonly webhookBaseUrl?: string;
  readonly ssrfOptions?: SsrfGuardOptions;
  /** 937：回执写入 PG 失败时的短退避重试延迟（测试可注入短延迟） */
  readonly receiptPersistRetryDelaysMs?: readonly number[];
  readonly logger: Logger;
}

export function nextPollDelayMs(pollCount: number, webhookEnabled: boolean): number {
  const table = webhookEnabled ? WEBHOOK_FALLBACK_POLL_MS : PURE_POLL_BACKOFF_MS;
  return table[Math.min(Math.max(0, pollCount), table.length - 1)]!;
}

export function isTerminalAsyncStatus(status: ModelAsyncJobStatus): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'TIMEOUT' || status === 'CANCELLED';
}

/** 还原异步作业提交时的租户上下文（含固化套餐编码与发起人角色，DR-01） */
export function rebuildJobTenantContext(job: ModelAsyncJobRow): TenantContext {
  return {
    traceId: job.traceId as TraceId,
    tenantId: job.tenantId as TenantId,
    userId: job.userId as UserId,
    role: job.actorRole as UserRole,
    storeId:job.originStoreId?StoreIdSchema.parse(job.originStoreId):undefined,
    entitlements: job.planCode ? { planCode: job.planCode as PlanCode } : undefined,
  };
}

export function isAsyncJobIdemUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } };
  const code = rec.code ?? rec.cause?.code;
  const constraint = rec.constraint ?? rec.cause?.constraint;
  return code === '23505' && (constraint === 'uq_majob_tenant_idem' || String(constraint ?? '').includes('majob'));
}

export function buildWebhookUrlIfEnabled(
  baseUrl: string | undefined,
  providerCode: string,
  jobId: ModelAsyncJobId,
  rawToken: string,
): string | undefined {
  const trimmed = baseUrl?.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  return `${trimmed}/api/v1/webhooks/model-runtime/${encodeURIComponent(providerCode)}/${encodeURIComponent(jobId)}?token=${encodeURIComponent(rawToken)}`;
}

export function toAsyncJobHandle(row: ModelAsyncJobRow, estimatedPoints?: number): AsyncJobHandle {
  const billingSummary = row.billingSummaryJson as { estimatedPoints?: number } | null;
  return {
    jobId: row.id as ModelAsyncJobId,
    status: row.status,
    capabilityFamily: row.capabilityFamily,
    modelKey: row.modelKey,
    estimatedPoints: estimatedPoints ?? billingSummary?.estimatedPoints,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 将 DB 行映射为脱敏快照（严禁暴露 callbackTokenHash 与 workerPayloadJson） */
export function toAsyncJobSnapshot(row: ModelAsyncJobRow): ModelAsyncJobSnapshot {
  return {
    jobId: row.id as ModelAsyncJobId,
    tenantId: row.tenantId as TenantId,
    capabilityFamily: row.capabilityFamily,
    status: row.status,
    callMode: row.callMode,
    profileKey: row.profileKey,
    modelKey: row.modelKey,
    protocol: row.protocol,
    vendorTaskId: row.vendorTaskId,
    billingMode: row.billingMode,
    holdId: row.holdId as HoldId | null,
    billingMultiplierBps: row.billingMultiplierBps,
    cancelRequested: row.cancelRequested,
    bizType: row.bizType,
    bizRefId: row.bizRefId,
    retriedFromJobId: row.retriedFromJobId as ModelAsyncJobId | null,
    inputSummary: row.inputSummaryJson ?? {},
    outputFiles: (row.outputFilesJson ?? []) as unknown as ModelAsyncJobOutputFile[],
    result: row.resultJson ?? null,
    usage: row.usageJson ?? null,
    billingSummary: row.billingSummaryJson ?? null,
    fallbackTrace: row.fallbackTraceJson ?? [],
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    pollCount: row.pollCount,
    transferAttempts: row.transferAttempts,
    nextPollAt: row.nextPollAt ? row.nextPollAt.toISOString() : null,
    expiresAt: row.expiresAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function safeReleaseHold(
  deps: AsyncEngineDeps,
  ctx: TenantContext,
  holdId: string | null | undefined,
  failureReason: string,
  forceCancel = true,
): Promise<void> {
  if (!holdId) return;
  try {
    await deps.billingPort.releaseHold(ctx, { holdId, failureReason, forceCancel });
  } catch (err) {
    deps.logger.warn({ err, holdId, tenantId: ctx.tenantId, failureReason }, '异步作业释放预冻结单失败');
  }
}

export interface RawTransferItem {
  readonly url?: string;
  readonly base64?: string;
  readonly mimeType: string;
  readonly fileName: string;
  readonly bizScene: 'generated_media' | 'generated_audio';
  readonly maxSizeBytes: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly hasAudio?: boolean;
  readonly role?: 'primary' | 'cover';
}

/** 将厂商临时 URL 或 Base64 流式转存至 993 租户隔离 COS，并在开启时执行 978 成品安全复检 */
export async function transferAssetsAndModerate(
  deps: AsyncEngineDeps,
  job: ModelAsyncJobRow,
  jobCtx: TenantContext,
  items: readonly RawTransferItem[],
): Promise<{
  readonly outputFiles: ModelAsyncJobOutputFile[];
  readonly moderationDecision?: 'pass' | 'review' | 'block';
}> {
  if (items.length === 0) return { outputFiles: [] };
  if (!deps.mediaStoragePort) {
    throw AppError.of({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
      httpStatus: 500,
      message: '未装配成品媒资存储适配器（ModelMediaStoragePort）',
    });
  }

  const outputFiles: ModelAsyncJobOutputFile[] = [];
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!;
    let stream: Readable;
    let contentType = item.mimeType;
    let contentLength: number | undefined;

    if (item.url) {
      const fetched = await fetchSafeRemoteMediaStream(item.url, deps.ssrfOptions);
      const limiter = createByteLimitTransform(item.maxSizeBytes);
      fetched.stream.on('error', (err) => limiter.stream.destroy(err));
      stream = fetched.stream.pipe(limiter.stream);
      contentType = fetched.contentType !== 'application/octet-stream' ? fetched.contentType : item.mimeType;
      contentLength = fetched.contentLength;
    } else if (item.base64) {
      const buf = Buffer.from(item.base64, 'base64');
      if (buf.byteLength > item.maxSizeBytes) {
        throw AppError.of({
          code: 'MODEL_MEDIA_TRANSFER_FAILED',
          httpStatus: 413,
          message: `上游成品体积超出上限（>${item.maxSizeBytes} 字节）`,
        });
      }
      stream = Readable.from([buf]);
      contentLength = buf.byteLength;
    } else {
      continue;
    }

    const stored = await deps.mediaStoragePort.transferFromStream(jobCtx, {
      bizScene: item.bizScene,
      fileName: item.fileName,
      mimeType: contentType,
      stream,
      contentLength,
      maxSizeBytes: item.maxSizeBytes,
      idempotencyKey: `majob:${job.id}:${idx}`,
    });

    outputFiles.push({
      fileId: stored.fileId,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      width: item.width,
      height: item.height,
      durationSeconds: item.durationSeconds,
      hasAudio: item.hasAudio,
      role: item.role,
    });
  }

  // 可选 978 成品内容安全复检（BR-06：图像成品或视频首帧封面）
  let moderationDecision: 'pass' | 'review' | 'block' | undefined;
  if (job.enableOutputModeration && deps.moderationCheck) {
    const imageOutputs = outputFiles.filter((f) => f.mimeType.startsWith('image/'));
    if (imageOutputs.length > 0) {
      const platformCtx: TenantContext = {
        traceId: jobCtx.traceId,
        tenantId: PLATFORM_TENANT_ID,
        userId: jobCtx.userId,
        role: 'platform_admin',
      };
      for (let outputIndex = 0; outputIndex < imageOutputs.length; outputIndex += 1) {
        const f = imageOutputs[outputIndex]!;
        const signed = await deps.mediaStoragePort!.getSignedReadUrl(jobCtx.tenantId, f.fileId, 180, jobCtx);
        // 逐条送审并按输出序号区分幂等键，避免重试时后图命中前图结果或混批打满 30s 超时
        const modRes = await deps.moderationCheck(platformCtx, {
          target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
          idempotencyKey: `mod:${job.id}:${outputIndex}`,
          items: [{ type: 'image' as const, imageUrl: signed.url, mimeType: f.mimeType }],
        });
        moderationDecision = modRes.decision;
        if (modRes.decision === 'block') {
          for (const outFile of outputFiles) {
            await deps.mediaStoragePort.quarantineFile(jobCtx.tenantId, outFile.fileId).catch(() => undefined);
          }
          throw AppError.of({
            code: 'MODEL_OUTPUT_BLOCKED',
            httpStatus: 422,
            message: '生成内容未通过平台安全复检，已自动拦截并隔离，未向业务侧交付。',
            retryable: false,
          });
        }
      }
    }
  }

  return { outputFiles, moderationDecision };
}

/** 统一终态收尾：写 model_invocation_logs、归还 media_async 并发槽位、触发回调注册表与 Redis PubSub */
export async function finalizeJobAsTerminal(
  deps: AsyncEngineDeps,
  input: {
    readonly job: ModelAsyncJobRow;
    readonly jobCtx: TenantContext;
    readonly nextStatus: 'SUCCEEDED' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';
    readonly expectedStatuses: readonly ModelAsyncJobStatus[];
    readonly outputFiles?: readonly ModelAsyncJobOutputFile[];
    readonly result?: Record<string, unknown> | null;
    readonly usage?: Record<string, unknown> | null;
    readonly billingSummary?: {
      readonly ledgerId?: string;
      readonly chargedPoints: number;
      readonly computedPoints?: number | null;
      readonly costCnyMicros: number;
      readonly costUnpriced?: boolean;
    };
    readonly errorCode?: string | null;
    readonly errorMessage?: string | null;
    readonly dispatchPhase?: 'COMPLETED';
  },
): Promise<ModelAsyncJobRow | null> {
  const finishedAt = new Date();
  const nextDispatchState =
    input.dispatchPhase && input.job.dispatchState
      ? { ...input.job.dispatchState, phase: input.dispatchPhase }
      : input.dispatchPhase
        ? {
            phase: input.dispatchPhase,
            attempt: 1,
            claimId: IdFactory.modelAsyncJob(),
            claimedAt: finishedAt.toISOString(),
            receiptRef: input.job.vendorTaskId,
            completedSteps: [],
          }
        : undefined;
  const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
    modelAsyncJobRepository.transitionStatusPlatform(tx, {
      jobId: input.job.id as ModelAsyncJobId,
      expectedStatuses: input.expectedStatuses,
      expectedClaim: input.job.dispatchState?.claimId,
      nextStatus: input.nextStatus,
      patch: {
        finishedAt,
        workerPayloadJson: null, // 终态清空延迟执行内部载荷
        ...(nextDispatchState ? { dispatchState: nextDispatchState } : {}),
        ...(input.outputFiles !== undefined
          ? { outputFilesJson: input.outputFiles as unknown as Array<Record<string, unknown>> }
          : {}),
        ...(input.result !== undefined ? { resultJson: input.result } : {}),
        ...(input.usage !== undefined ? { usageJson: input.usage } : {}),
        ...(input.billingSummary !== undefined ? { billingSummaryJson: input.billingSummary } : {}),
        ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
        ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
      },
    }),
  );

  if (!updated) return null;

  // 归还 media_async 并发槽位
  await deps.rateLimiter.release(input.jobCtx.tenantId, 'media_async', updated.id).catch(() => undefined);

  // 写入 model_invocation_logs（用于 /llm-gateway 运行纵览与调用详情双向跳转）
  if (updated.modelKey && updated.protocol) {
    const totalLatencyMs = Math.max(0, finishedAt.getTime() - updated.createdAt.getTime());
    await withPlatformAdminTransaction(deps.db, (tx) =>
      modelInvocationLogRepository.insert(tx, {
        id: IdFactory.modelInvocation(),
        traceId: updated.traceId as TraceId,
        idempotencyKey: updated.idempotencyKey,
        tenantId: updated.tenantId as TenantId,
        userId: updated.userId as UserId,
        callMode: updated.callMode,
        profileKey: updated.profileKey,
        capabilityFamily: updated.capabilityFamily,
        resourcePool: 'media_async',
        providerId: updated.providerId,
        modelKey: updated.modelKey!,
        protocol: updated.protocol as ModelWireProtocol,
        fallbackTraceJson: updated.fallbackTraceJson ?? [],
        inputUncachedTokens: 0,
        inputCachedTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalLatencyMs,
        status: input.nextStatus === 'SUCCEEDED' ? 'SUCCEEDED' : input.nextStatus === 'CANCELLED' ? 'ABORTED' : 'FAILED',
        errorCode: input.errorCode ?? null,
        billingMode: updated.billingMode as ModelBillingMode,
        holdId: updated.holdId,
        ledgerId: input.billingSummary?.ledgerId ?? null,
        chargedPoints: input.billingSummary?.chargedPoints ?? 0,
        computedPoints: input.billingSummary?.computedPoints ?? null,
        parentBizKey: updated.parentBizKey,
        parentHoldId: updated.parentHoldId,
        asyncJobId: updated.id,
        billingMultiplierBps: updated.billingMultiplierBps,
        costCnyMicros: input.billingSummary?.costCnyMicros ?? 0,
        costUnpriced: input.billingSummary?.costUnpriced ?? false,
        agentTraceJson:
          updated.inputSummaryJson &&
          typeof updated.inputSummaryJson === 'object' &&
          'agentTrace' in updated.inputSummaryJson
            ? ((updated.inputSummaryJson as { agentTrace?: AgentTraceLink }).agentTrace ?? null)
            : null,
      }),
    ).catch((err) => {
      deps.logger.warn({ err, jobId: updated.id }, '异步作业写入 model_invocation_logs 失败');
    });
  }

  // 触发内部回调注册表与 Redis PubSub（若业务已请求取消则静默跳过对外推送，BR-08）
  if (!updated.cancelRequested) {
    const doneEvent: ModelAsyncJobDoneEvent = {
      jobId: updated.id as ModelAsyncJobId,
      tenantId: updated.tenantId as TenantId,
      traceId: updated.traceId as TraceId,
      capabilityFamily: updated.capabilityFamily,
      status: input.nextStatus,
      bizType: updated.bizType,
      bizRefId: updated.bizRefId,
      outputFiles: (updated.outputFilesJson ?? []) as unknown as ModelAsyncJobOutputFile[],
      result: updated.resultJson ?? null,
      errorCode: updated.errorCode,
      errorMessage: updated.errorMessage,
      chargedPoints: input.billingSummary?.chargedPoints ?? 0,
      finishedAt: finishedAt.toISOString(),
    };
    await deps.completionRegistry.dispatch(doneEvent);
    await deps.redis
      .publish(RedisKeys.modelAsyncJobDoneChannel(updated.tenantId as TenantId), JSON.stringify(doneEvent))
      .catch((err) => {
        deps.logger.warn({ err, jobId: updated.id }, '异步作业发布 Redis PubSub 终态事件失败');
      });
  }

  return updated;
}
