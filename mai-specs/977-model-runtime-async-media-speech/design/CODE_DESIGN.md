# 977 供评审的代码设计（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求来源：[spec/PRD.md](../spec/PRD.md) | 代码基线：`main@adac5d7` | 验证状态：**设计示意（尚未写入生产源码、未运行测试）**

本文档展开 Feature 977 跨模块核心架构、Schema、状态机不变量、万分比计量、SSRF 流式转存与协议驱动的代表性代码设计，供人工与 `my-review-design` 审查质量与边界处理。外围 DTO 组装与前端表单样板代码省略。

---

## 模块 1：共享契约与模型配置 Schema

- **对应文件**：`packages/shared/src/model-runtime.ts`（修改）、`packages/db/src/schema/model-runtime.ts`（修改）、`packages/db/src/repositories/model-async-job.repository.ts`（新增）
- **变更语义**：将 `MODEL_TYPES` 从 5 类扩展至 9 类、`MODEL_WIRE_PROTOCOLS` 从 13 类扩展至 23 类（均 1:1 锁定单一 `serviceType`），新增 5 类 `MODEL_CONFIG_SCHEMAS` 强校验模型级规格与音色真源；新增 `model_async_jobs` 多租户异步作业表与仓储。
- **审查重点**：
  1. 5 类 `config_json` 默认值与约束是否覆盖所有主流厂商边界（如 `voiceCatalog` 允许空数组以兼容 `cosyvoice-v3.5` 与私有化 TTS，`allowCustomVoiceId` 默认 `true`）；
  2. `modelAsyncJobRepository` 租户侧方法是否全部强制必填 `tenantId: TenantId` 并使用 `createTenantScope`，平台侧方法是否严格 `*Platform(tx: PlatformTx, ...)` 且带 CAS 状态更新防止并发覆盖。

```ts
// [拟议代码] packages/shared/src/model-runtime.ts — 新增 5 类 config_json 强校验 Schema

const BpsMultiplierSchema = z.number().int().min(1_000).max(500_000); // 0.1x ~ 50.0x

export const ImageGenModelConfigSchema = z
  .object({
    supportedSizes: z.array(z.string().trim().min(3).max(24)).min(1).max(16).default(['1024x1024']),
    supportedAspectRatios: z
      .array(z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']))
      .min(1)
      .max(5)
      .default(['1:1', '16:9', '9:16']),
    maxImagesPerCall: z.number().int().min(1).max(4).default(4),
    maxReferenceImages: z.number().int().min(0).max(8).default(0),
    supportsEdit: z.boolean().default(false),
    /** 画质档位倍率（整数万分比 bps，10000 = 1.0x） */
    qualityMultipliers: z
      .object({
        standard: BpsMultiplierSchema.default(10_000),
        hd: BpsMultiplierSchema.optional(),
        ultra: BpsMultiplierSchema.optional(),
      })
      .strict()
      .default({ standard: 10_000 }),
  })
  .strict();

export const VideoGenModelConfigSchema = z
  .object({
    supportedResolutions: z.array(z.enum(['480p', '720p', '1080p'])).min(1).max(3).default(['720p']),
    supportedDurations: z.array(z.number().int().min(1).max(30)).min(1).max(8).default([5]),
    supportedAspectRatios: z
      .array(z.enum(['16:9', '9:16', '1:1', '4:3', '3:4']))
      .min(1)
      .max(5)
      .default(['16:9', '9:16', '1:1']),
    supportsFirstFrame: z.boolean().default(true),
    supportsLastFrame: z.boolean().default(false),
    maxReferenceImages: z.number().int().min(0).max(4).default(0),
    supportsAudio: z.boolean().default(false),
    /** 分辨率倍率（bps）与原生音效倍率（bps） */
    resolutionMultipliers: z
      .object({
        '480p': BpsMultiplierSchema.optional(),
        '720p': BpsMultiplierSchema.default(10_000),
        '1080p': BpsMultiplierSchema.optional(),
      })
      .strict()
      .default({ '720p': 10_000 }),
    audioMultiplier: BpsMultiplierSchema.default(15_000),
  })
  .strict();

export const AsrModelConfigSchema = z
  .object({
    supportedFormats: z
      .array(z.enum(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'webm', 'mp4']))
      .min(1)
      .max(7)
      .default(['mp3', 'wav', 'm4a', 'mp4']),
    maxSyncDurationSeconds: z.number().int().min(10).max(60).default(60),
    maxSyncFileSizeBytes: z.number().int().min(1024 * 1024).max(25 * 1024 * 1024).default(25 * 1024 * 1024),
    maxAsyncDurationSeconds: z.number().int().min(60).max(7200).default(3600),
    supportsDiarization: z.boolean().default(false),
    supportsHotwords: z.boolean().default(true),
  })
  .strict();

export const TtsVoiceEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(96),
    label: z.string().trim().min(1).max(64),
    gender: z.enum(['female', 'male', 'neutral']).optional(),
    style: z.string().trim().max(32).optional(),
  })
  .strict();

export const TtsModelConfigSchema = z
  .object({
    voiceCatalog: z.array(TtsVoiceEntrySchema).max(64).default([]),
    defaultVoice: z.string().trim().max(96).default(''),
    allowCustomVoiceId: z.boolean().default(true),
    supportedFormats: z
      .array(z.enum(['mp3', 'wav', 'pcm', 'opus', 'aac', 'flac']))
      .min(1)
      .max(6)
      .default(['mp3', 'wav']),
    maxSyncChars: z.number().int().min(100).max(10_000).default(2_000),
    maxAsyncChars: z.number().int().min(1_000).max(100_000).default(50_000),
    charCountMode: z.enum(['unicode', 'cjk_double']).default('unicode'),
  })
  .strict();

export const RealtimeVoiceModelConfigSchema = z
  .object({
    note: z.string().trim().max(256).default('由独立语音网关承接运行时，当前仅资产预留'),
  })
  .strict();
```

```ts
// [拟议代码] packages/db/src/repositories/model-async-job.repository.ts — 租户隔离与 CAS 状态跃迁

export const modelAsyncJobRepository = {
  /** 租户侧：按幂等键查询（强制 tenantId + createTenantScope） */
  async findByIdempotencyKey(
    tx: AnyDbTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(modelAsyncJobs)
      .where(eq(modelAsyncJobs.idempotencyKey, idempotencyKey))
      .limit(1);
    return row ?? null;
  },

  /** 租户侧：两阶段提交第 1 步——先落 PENDING 占位，利用 uq_majob_tenant_idem 串行化并发（DR-02） */
  async createPendingPlaceholder(
    tx: AnyDbTx,
    tenantId: TenantId,
    values: typeof modelAsyncJobs.$inferInsert,
  ): Promise<ModelAsyncJobRow> {
    const [row] = await tx
      .insert(modelAsyncJobs)
      .values({ ...values, tenantId, status: 'PENDING' })
      .returning();
    return row!;
  },

  /** 租户侧：按 ID 查询（跨租户自动返回 null -> 上层抛 404） */
  async findById(tx: AnyDbTx, tenantId: TenantId, jobId: ModelAsyncJobId): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.selectFrom(modelAsyncJobs).where(eq(modelAsyncJobs.id, jobId)).limit(1);
    return row ?? null;
  },

  /** 平台/Worker 侧：CAS 条件状态跃迁，杜绝终态逆转与并发覆写（BR-02） */
  async transitionStatusPlatform(
    tx: PlatformTx,
    input: {
      readonly jobId: ModelAsyncJobId;
      readonly expectedStatuses: readonly ModelAsyncJobStatus[];
      readonly nextStatus: ModelAsyncJobStatus;
      readonly patch: Partial<typeof modelAsyncJobs.$inferInsert>;
    },
  ): Promise<ModelAsyncJobRow | null> {
    const [updated] = await tx
      .update(modelAsyncJobs)
      .set({ ...input.patch, status: input.nextStatus, updatedAt: new Date() })
      .where(
        and(
          eq(modelAsyncJobs.id, input.jobId),
          inArray(modelAsyncJobs.status, [...input.expectedStatuses]),
        ),
      )
      .returning();
    return updated ?? null;
  },
};
```

---

## 模块 2：规格倍率万分比换算与 TTS 双口径计数

- **对应文件**：`packages/model-runtime/src/domain/media-metering.ts`（新增，纯函数零 I/O）
- **变更语义**：实现 BR-07 零浮点误差的规格倍率换算与 TTS 精确字符统计，直接对接 985 `FLAT_UNIT` 计量，无需改 985 数据库表。
- **审查重点**：
  1. `ceilDivBigInt` 对边界值（`rawUnits = 0`、超大时长、高倍率）是否恒返回正整数且无精度丢失；
  2. `cjk_double` 正则 `[\u4e00-\u9fff\u3400-\u4dbf]` 与 SSML 标签剥离是否符合 AC-04（`"你好AI"` → 百炼 6 字符，OpenAI 4 字符）。

```ts
// [拟议代码] packages/model-runtime/src/domain/media-metering.ts

import type { ImageGenModelConfig, VideoGenModelConfig } from '@lingshu/shared';

const BPS_BASE = 10_000n;
const CJK_CHAR_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const SSML_TAG_REGEX = /<[^>]+>/g;

/** 精确 BigInt 向上取整换算等效基准单位，严禁浮点运算（BR-07） */
export function scaleUnitsByMultiplierBps(rawUnits: number, multiplierBps: number): number {
  const safeRaw = BigInt(Math.max(1, Math.ceil(rawUnits)));
  const safeBps = BigInt(Math.max(1, Math.trunc(multiplierBps)));
  const numerator = safeRaw * safeBps;
  const scaled = (numerator + BPS_BASE - 1n) / BPS_BASE;
  return Number(scaled < 1n ? 1n : scaled);
}

/** 图像生成倍率：读取 qualityMultipliers[quality]，缺省回退 10000 bps */
export function resolveImageMultiplierBps(
  config: ImageGenModelConfig,
  quality: 'standard' | 'hd' | 'ultra' = 'standard',
): number {
  return config.qualityMultipliers[quality] ?? config.qualityMultipliers.standard ?? 10_000;
}

/** 视频生成复合倍率：round(resolutionBps * (generateAudio ? audioBps : 10000) / 10000) */
export function resolveVideoMultiplierBps(
  config: VideoGenModelConfig,
  resolution: '480p' | '720p' | '1080p',
  generateAudio: boolean,
): number {
  const resBps = BigInt(config.resolutionMultipliers[resolution] ?? 10_000);
  const audioBps = generateAudio ? BigInt(config.audioMultiplier ?? 15_000) : BPS_BASE;
  // 四舍五入：(resBps * audioBps + 5000) / 10000
  const combined = (resBps * audioBps + 5_000n) / BPS_BASE;
  return Number(combined < 1_000n ? 1_000n : combined);
}

/** TTS 精确字符统计（剔除 SSML 标签；支持 unicode 1:1 与 cjk_double 汉字×2） */
export function countTtsChars(text: string, mode: 'unicode' | 'cjk_double'): number {
  const stripped = text.replace(SSML_TAG_REGEX, '');
  const codePoints = Array.from(stripped);
  if (mode === 'unicode') return codePoints.length;
  let total = 0;
  for (const ch of codePoints) {
    total += CJK_CHAR_REGEX.test(ch) ? 2 : 1;
  }
  return total;
}

/** TTS 千字符向上取整（985 FLAT_UNIT 单位「千字符」） */
export function toTtsKiloCharUnits(billedChars: number): number {
  return Math.max(1, Math.ceil(Math.max(1, billedChars) / 1000));
}
```

---

## 模块 3：范式 B 异步作业引擎与互斥轮询状态机

- **对应文件**：`packages/model-runtime/src/core/async-job-engine.ts`（新增）、`apps/api/src/modules/model-gateway/model-runtime-webhook.routes.ts`（新增）
- **变更语义**：统一编排 4 类异步作业的幂等提交、仅 Submit 阶段 Failover、互斥查单、`renewHold` 续约、转存复检结算、终态回调与三态取消。
- **审查重点**：
  1. 两阶段落库（`PENDING` 占位 → Submit Failover → CAS `PENDING → QUEUED` → 解耦入队 `attempts: 1`）是否在 DB 层彻底杜绝同幂等键并发双提上游与入队失败误释放 Hold（DR-02）；
  2. `planCode` 与 `actorRole` 在 Submit 时固化，Worker 侧 `rebuildJobTenantContext` 完整还原，确保付费套餐折扣一致且不触发误鉴权（DR-01）；
  3. 分布式锁是否使用 `DistributedLockPort.acquire(..., { waitTimeoutMs: 0, autoRenew: true })` + `handle.release()`，限流器是否调用 `rateLimiter.release`（DR-03 / DR-08）；
  4. `image_openai`（D2 方案 A）是否在执行前 CAS `QUEUED → RUNNING` 防读超时重跑，且仅在明确 `429/5xx`（非读超时）时执行 Worker 内单次候选 Failover（释放旧 Hold 并按新模型重新 Hold，DR-05）；
  5. 取消 `RUNNING` 且厂商不支持取消的作业时，置 `cancel_requested = true` 但不释放 Hold，后台继续追踪至终态结算防资损（BR-08）。

```ts
// [拟议代码] packages/model-runtime/src/core/async-job-engine.ts — 核心不变量与主流程骨架

export const ASYNC_MODALITY_MAX_LIFETIME_SEC = {
  'media.image_gen': 600,
  'media.video_gen': 1800,
  'speech.asr': 1800,
  'speech.tts': 600,
} as const;

const PURE_POLL_BACKOFF_MS = [2_000, 5_000, 10_000, 15_000, 30_000] as const;
const WEBHOOK_FALLBACK_POLL_MS = [30_000, 60_000] as const;
const INITIAL_HOLD_TTL_SEC = 180;
const MAX_TRANSFER_RETRIES = 3;

export function nextPollDelayMs(pollCount: number, webhookEnabled: boolean): number {
  const table = webhookEnabled ? WEBHOOK_FALLBACK_POLL_MS : PURE_POLL_BACKOFF_MS;
  return table[Math.min(pollCount, table.length - 1)]!;
}

/** 还原异步作业提交时的租户上下文（含固化套餐编码与发起人角色，DR-01） */
export function rebuildJobTenantContext(job: ModelAsyncJobRow): TenantContext {
  return {
    traceId: job.traceId as TraceId,
    tenantId: job.tenantId as TenantId,
    userId: job.userId as UserId,
    role: job.actorRole as UserRole,
    entitlements: job.planCode ? { planCode: job.planCode as PlanCode } : undefined,
  };
}

/** 1. 幂等提交（两阶段落库：先 PENDING 占位防并发双提，再 Hold+Submit，最后 CAS QUEUED + 解耦入队） */
export async function submitAsyncModelJob(
  deps: AsyncEngineDeps,
  input: SubmitAsyncJobInput,
): Promise<AsyncJobHandle> {
  // 1a. 先解析候选链（提前拦截无可用渠道或配置非法，避免写入无意义的 PENDING 占位）
  const plan = await resolveModalityCandidatePlan({
    ctx: input.ctx,
    target: input.target,
    requiredCapability: input.requiredCapability,
    forcePool: 'media_async',
    snapshot: await deps.configCache.getSnapshot(),
    circuitBreaker: deps.circuitBreaker,
  });

  const jobId = IdFactory.modelAsyncJob();
  const maxLifetimeSec = ASYNC_MODALITY_MAX_LIFETIME_SEC[input.capabilityFamily];
  const rawCallbackToken = randomBytes(32).toString('hex');
  const callbackTokenHash = createHash('sha256').update(rawCallbackToken).digest('hex');

  // 1b. 两阶段落库第 1 步：先写 PENDING 占位，利用 uq_majob_tenant_idem 在 DB 层彻底串行化同幂等键并发（DR-02）
  try {
    await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
      modelAsyncJobRepository.createPendingPlaceholder(tx, input.ctx.tenantId, {
        id: jobId,
        tenantId: input.ctx.tenantId,
        userId: input.ctx.userId,
        actorRole: input.ctx.role,
        planCode: input.ctx.entitlements?.planCode ?? null,
        traceId: input.ctx.traceId,
        idempotencyKey: input.idempotencyKey,
        capabilityFamily: input.capabilityFamily,
        callMode: input.target.mode,
        profileKey: input.target.mode === 'profile' ? input.target.profileKey : null,
        billingMode: input.billingMode,
        freeOnFailure: true,
        enableOutputModeration: plan.enableOutputModeration ?? false,
        billingMultiplierBps: 10_000,
        callbackTokenHash,
        expiresAt: new Date(Date.now() + maxLifetimeSec * 1000),
        inputSummaryJson: input.redactedInputSummary,
        workerPayloadJson: input.deferredWorkerPayload ?? null, // 仅延迟执行协议(image_openai)写入，终态清空置 NULL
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

  // 1c. 仅占位成功的请求占 media_async 并发槽位（leaseTtl = maxLifetime + 60s，终态主动归还）
  let slotAcquired = false;
  const attempts: ModelAttemptTrace[] = [];
  let activeHold: { holdId: string; modelKey: string; freeOnFailure: boolean } | null = null;
  let queuedRow: ModelAsyncJobRow | null = null;
  let queuedInitialDelayMs = 0;
  let queuedImmediateExec = false;

  try {
    await deps.rateLimiter.acquireOrThrow({
      tenantId: input.ctx.tenantId,
      pool: 'media_async',
      invocationId: jobId,
      limits: plan.rateLimits,
      leaseTtlMs: (maxLifetimeSec + 60) * 1000,
      estimatedTokens: 1,
    });
    slotAcquired = true;

    // 1d. 仅 Submit 阶段允许按候选链 Failover（BR-03）
    for (const candidate of plan.candidates) {
      input.validateCandidateConfig(candidate);
      const { multiplierBps, estimatedUnits } = input.estimateForCandidate(candidate);

      if (activeHold && activeHold.modelKey !== candidate.modelKey) {
        await deps.billingPort.releaseHold(input.ctx, {
          holdId: activeHold.holdId,
          failureReason: 'SUBMIT_FAILOVER_SWITCH',
          forceCancel: true,
        });
        activeHold = null;
      }

      if (!activeHold && !isPlatformOrAggregated(input)) {
        const policy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!policy.active) {
          attempts.push({ attempt: attempts.length + 1, modelKey: candidate.modelKey, status: 'SKIPPED_UNPRICED' });
          continue;
        }
        const held = await deps.billingPort.estimateAndHold(input.ctx, {
          meterKey: candidate.modelKey,
          idempotencyKey: `${input.idempotencyKey}:${candidate.modelKey}`,
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedUnits },
          ttlSeconds: INITIAL_HOLD_TTL_SEC,
          bizRefId: jobId,
        });
        activeHold = { holdId: held.holdId, modelKey: candidate.modelKey, freeOnFailure: policy.freeOnFailure };
      }

      const webhookUrl = buildWebhookUrlIfEnabled(deps.webhookBaseUrl, candidate.provider.providerCode, jobId, rawCallbackToken);

      try {
        // 同步型生图（image_openai）延迟至 Worker 执行（D2 方案 A），vendorTaskId = null 立即入队
        const submitRes = candidate.provider.protocol === 'image_openai'
          ? { vendorTaskId: null, immediateWorkerExec: true, supportsWebhook: false }
          : await input.submitToVendor(candidate, webhookUrl);

        queuedInitialDelayMs = submitRes.immediateWorkerExec
          ? 0
          : nextPollDelayMs(0, Boolean(webhookUrl && submitRes.supportsWebhook));
        queuedImmediateExec = Boolean(submitRes.immediateWorkerExec);

        // 1e. 两阶段落库第 2 步：CAS PENDING -> QUEUED 固化渠道/模型/vendorTaskId/Hold
        queuedRow = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.transitionStatusPlatform(tx, {
            jobId,
            expectedStatuses: ['PENDING'],
            nextStatus: 'QUEUED',
            patch: {
              providerId: candidate.provider.id,
              modelKey: candidate.modelKey,
              protocol: candidate.provider.protocol,
              vendorTaskId: submitRes.vendorTaskId,
              holdId: activeHold?.holdId ?? null,
              freeOnFailure: activeHold?.freeOnFailure ?? true,
              billingMultiplierBps: multiplierBps,
              nextPollAt: new Date(Date.now() + queuedInitialDelayMs),
              fallbackTraceJson: [...attempts, { attempt: attempts.length + 1, modelKey: candidate.modelKey, status: 'SUCCEEDED' }],
            },
          }),
        );
        break;
      } catch (err) {
        const classified = classifyProviderError(err);
        attempts.push({ attempt: attempts.length + 1, modelKey: candidate.modelKey, status: 'FAILED', errorCode: classified.code });
        if (!classified.retryable) throw err;
      }
    }

    if (!queuedRow) {
      throw AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 503, message: '所有候选模型提交均失败', retryable: true });
    }
  } catch (err) {
    // 仅在尚未固化 QUEUED 时清理 PENDING 状态、Hold 与并发槽位
    if (activeHold) await safeReleaseHold(deps, input.ctx, activeHold.holdId, 'ALL_SUBMIT_ATTEMPTS_FAILED');
    if (slotAcquired) await deps.rateLimiter.release(input.ctx.tenantId, 'media_async', jobId);
    await markPendingJobFailed(deps, jobId, err, attempts);
    throw err;
  }

  // 1f. 入队与提交解耦（DR-02）：QUEUED 已落库，入队失败绝不回滚 Hold，由 reconcile 自动补队自愈
  try {
    await deps.asyncQueuePort.enqueuePollJob({
      jobId: queuedRow.id as ModelAsyncJobId,
      tenantId: input.ctx.tenantId,
      traceId: input.ctx.traceId,
      delayMs: queuedInitialDelayMs,
      priority: queuedImmediateExec ? 2 : 5,
      attempts: 1, // DR-05：强制单次尝试，退避与重试完全由状态机驱动
    });
  } catch (enqueueErr) {
    deps.logger.warn(
      { err: enqueueErr, jobId: queuedRow.id, tenantId: input.ctx.tenantId, traceId: input.ctx.traceId },
      '异步模型作业 QUEUED 后入队失败，已保留作业与 Hold 等待 reconcile 自动补队',
    );
  }
  return toAsyncJobHandle(queuedRow);
}

/** 2. Worker 单次查单推进（Webhook 唤醒与定时轮询共用，DistributedLockPort + Watchdog 自动续期防重入） */
export async function processAsyncPollTick(
  deps: AsyncEngineDeps,
  jobId: ModelAsyncJobId,
): Promise<void> {
  // DR-03 / DR-08：复用 DistributedLockPort，开启 autoRenew 防止 300MB 转存耗时超 60s 导致锁过期
  const lockHandle = await deps.redisLock.acquire({
    target: { scope: 'system', resource: `model_async_poll:${jobId}` },
    ttlMs: 60_000,
    waitTimeoutMs: 0,
    autoRenew: true,
  });
  if (!lockHandle) return; // 另一 Worker 正在处理同一 jobId，直接静默退出

  try {
    const job = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, jobId),
    );
    if (!job || isTerminalAsyncStatus(job.status) || job.status === 'PENDING') return;

    const jobCtx = rebuildJobTenantContext(job);
    const maxLifetimeSec = ASYNC_MODALITY_MAX_LIFETIME_SEC[job.capabilityFamily];

    // 2a. 超时守卫
    if (Date.now() >= job.expiresAt.getTime()) {
      await finalizeJobAsTimeout(deps, job, jobCtx);
      return;
    }

    // 2b. Hold 心跳续约（受模态 maxLifetimeSec 保护）
    if (job.holdId) {
      await deps.billingPort.renewHold(jobCtx, {
        holdId: job.holdId,
        extendSeconds: INITIAL_HOLD_TTL_SEC,
        maxLifetimeSeconds: maxLifetimeSec,
      });
    }

    // 2c. 查单或执行 image_openai（D2 方案 A：CAS QUEUED->RUNNING 防重跑；仅明确 429/5xx 允许单次 Failover）
    const tickOutcome =
      job.protocol === 'image_openai' && job.vendorTaskId === null
        ? await executeSyncImageWithPlanAFailover(deps, job, jobCtx)
        : await executeLockedVendorPoll(deps, job);

    if (tickOutcome.state === 'RUNNING') {
      const nextCount = job.pollCount + 1;
      const delayMs = nextPollDelayMs(nextCount, Boolean(deps.webhookBaseUrl && tickOutcome.supportsWebhook));
      await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.transitionStatusPlatform(tx, {
          jobId,
          expectedStatuses: ['QUEUED', 'RUNNING'],
          nextStatus: 'RUNNING',
          patch: { pollCount: nextCount, nextPollAt: new Date(Date.now() + delayMs) },
        }),
      );
      await deps.asyncQueuePort.enqueuePollJob({
        jobId,
        tenantId: jobCtx.tenantId,
        traceId: jobCtx.traceId,
        delayMs,
        priority: 5,
        attempts: 1,
      });
      return;
    }

    if (tickOutcome.state === 'FAILED') {
      await finalizeJobAsFailed(deps, job, jobCtx, tickOutcome.errorCode, tickOutcome.errorMessage);
      return;
    }

    // 2d. 厂商成功 -> 进入 TRANSFERRING -> SSRF 防护流式转存 993 COS -> 可选安全复检 -> 倍率换算 Commit
    await transferModerateAndCommit(deps, tickOutcome.latestJob ?? job, jobCtx, tickOutcome);
  } finally {
    await lockHandle.release().catch(() => undefined);
  }
}

/**
 * 2e. image_openai Worker 执行器（D2 方案 A，DR-05）
 * - 先 CAS QUEUED -> RUNNING，一旦进入 RUNNING 若发生读超时严禁重跑
 * - 若首次同步请求返回明确 HTTP 429/5xx（非读超时/非网络中断），允许按策略剩余候选做一次 Failover：
 *   释放旧 Hold -> 按新候选模型重新估算并 Hold -> 更新作业绑定 -> 若新候选为异步协议则提交拿 vendorTaskId 转入轮询
 */
async function executeSyncImageWithPlanAFailover(
  deps: AsyncEngineDeps,
  job: ModelAsyncJobRow,
  jobCtx: TenantContext,
): Promise<PollTickOutcome> {
  // 仅允许从 QUEUED 进入首次执行；若已是 RUNNING 说明曾发出过请求，严禁重跑
  const claimed = await withPlatformAdminTransaction(deps.db, (tx) =>
    modelAsyncJobRepository.transitionStatusPlatform(tx, {
      jobId: job.id as ModelAsyncJobId,
      expectedStatuses: ['QUEUED'],
      nextStatus: 'RUNNING',
      patch: { pollCount: job.pollCount + 1 },
    }),
  );
  if (!claimed) {
    return { state: 'RUNNING', supportsWebhook: false }; // 等待 expiresAt 超期由 reconcile 置 TIMEOUT
  }

  try {
    return await deps.imageDriver.generateSync(claimed);
  } catch (err) {
    const classified = classifyProviderError(err);
    // 严格仅对明确 HTTP 429/5xx 触发方案 A 容灾；读超时/连接重置一律视为状态未知，直接失败不重提
    const isExplicitHttp429Or5xx =
      classified.httpStatus === 429 || (classified.httpStatus >= 500 && classified.httpStatus < 600 && !classified.isTimeout);
    if (!isExplicitHttp429Or5xx || claimed.callMode !== 'profile' || !claimed.profileKey) {
      return { state: 'FAILED', errorCode: classified.code, errorMessage: classified.message };
    }
    return await failoverImageOpenAiInWorker(deps, claimed, jobCtx, classified);
  }
}
```

---

## 模块 4：SSRF 防护与 993 COS 流式转存

- **对应文件**：`packages/model-runtime/src/domain/ssrf-guard.ts`（新增）、`packages/core-domains/src/file/file.service.ts`（修改）
- **变更语义**：拉取厂商临时成品 URL 前强制 DNS 解析拦截所有私网/回环/元数据 IP，禁用自动重定向（手控逐跳校验），以 Node `Transform` 字节限流流管道直传 993 `putObjectStream`，满足 NFR-03 300MB 视频转存堆内存增量 < 32MB 红线。
- **审查重点**：
  1. IPv6 URL 方括号剥离（`[::1]` → `::1`）、IPv4 映射 IPv6（`::ffff:127.0.0.1`）与完整 IPv6 链路本地/ULA（`fe80::/10`、`fc00::/7`）是否均被拦截（DR-04）；
  2. 是否通过 Node 原生 `node:https` / `node:http` 的自定义 `lookup` + `servername` 复用已校验的 `pinnedAddress`（零新增第三方依赖），彻底消除 DNS Rebinding TOCTOU 窗口，且手控重定向每跳二次校验（DR-04）；
  3. 字节限流流在超限时是否立即 `destroy` 中止底层 HTTP 响应，且 `FileService.ingestServerStream` 在 Multipart 上传异常时调用 `AbortMultipartUpload`、跳过前端用户 `requiredPermission` 并按 `majob:{jobId}:{index}` 幂等（DR-06）。

```ts
// [拟议代码] packages/model-runtime/src/domain/ssrf-guard.ts

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Transform, type Readable } from 'node:stream';
import { AppError } from '@lingshu/shared';

const IPV6_LINK_LOCAL_REGEX = /^fe[89ab][0-9a-f]:/i;

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.replace(/^\[|\]$/g, '');
  const ip = normalized.toLowerCase().startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
      (a === 169 && b === 254) ||           // Link-local / 云元数据 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224                              // 组播与保留段
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      IPV6_LINK_LOCAL_REGEX.test(lower) // 完整覆盖 RFC 4291 fe80::/10 (fe80 ~ febf)
    );
  }
  return true; // 无法识别格式一律 Fail-Close 拒绝
}

export interface SafeResolvedMediaUrl {
  readonly url: URL;
  readonly pinnedAddress: string;
  readonly family: 4 | 6;
}

export async function assertSafeRemoteMediaUrl(
  rawUrl: string,
  opts: { readonly allowHttpForLocalMock?: boolean } = {},
): Promise<SafeResolvedMediaUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '上游媒资地址格式非法' });
  }
  const allowedProtocols = opts.allowHttpForLocalMock ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '上游媒资协议不被允许' });
  }
  // DR-04：Node URL.hostname 对 IPv6 字面量保留方括号（如 '[::1]'），必须先剥离再送入 net.isIP
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(host);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isPrivateOrReservedIp(host)) {
      throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '拦截私网媒资地址（SSRF 防护）' });
    }
    return { url: parsed, pinnedAddress: host, family: ipVersion };
  }
  const records = await dns.lookup(host, { all: true });
  if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '拦截解析至私网的媒资域名（SSRF 防护）' });
  }
  const chosen = records[0]!;
  return { url: parsed, pinnedAddress: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

/**
 * 使用 Node 原生 http/https + 自定义 lookup 固定已校验 IP 发起请求（零新增第三方依赖）
 * - 彻底消除 DNS Rebinding TOCTOU 窗口（DR-04）
 * - 手控重定向，最多 3 跳，每跳重新执行 assertSafeRemoteMediaUrl
 * - 直接返回 Node IncomingMessage (Readable) 流直连 createByteLimitTransform 与 putObjectStream
 */
export async function fetchSafeRemoteMediaStream(
  rawUrl: string,
  opts: { readonly allowHttpForLocalMock?: boolean; readonly maxRedirects?: number; readonly timeoutMs?: number } = {},
): Promise<{ readonly stream: Readable; readonly contentType: string; readonly contentLength?: number }> {
  let currentUrl = rawUrl;
  const maxRedirects = opts.maxRedirects ?? 3;
  const timeoutMs = opts.timeoutMs ?? 60_000;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const resolved = await assertSafeRemoteMediaUrl(currentUrl, opts);
    const transport = resolved.url.protocol === 'https:' ? https : http;
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = transport.request(
        resolved.url,
        {
          method: 'GET',
          timeout: timeoutMs,
          servername: resolved.url.protocol === 'https:' ? resolved.url.hostname.replace(/^\[|\]$/g, '') : undefined,
          lookup(_hostname, _options, cb) {
            cb(null, resolved.pinnedAddress, resolved.family);
          },
        },
        resolve,
      );
      req.on('timeout', () => req.destroy(new Error('UPSTREAM_MEDIA_FETCH_TIMEOUT')));
      req.on('error', reject);
      req.end();
    });

    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const location = res.headers.location;
      res.resume();
      if (!location || hop === maxRedirects) {
        throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '上游媒资重定向异常或超出跳数限制' });
      }
      currentUrl = new URL(location, resolved.url).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: `上游媒资拉取失败（HTTP ${status}）` });
    }
    const rawLen = Number(res.headers['content-length']);
    return {
      stream: res,
      contentType: res.headers['content-type']?.split(';')[0]?.trim() || 'application/octet-stream',
      contentLength: Number.isFinite(rawLen) && rawLen > 0 ? rawLen : undefined,
    };
  }
  throw AppError.of({ code: 'MODEL_MEDIA_TRANSFER_FAILED', httpStatus: 502, message: '上游媒资重定向超出限制' });
}

/** 流式字节计数与上限守卫（零缓冲累积，超限立即 destroy 阻断 OOM） */
export function createByteLimitTransform(maxBytes: number): {
  readonly stream: Transform;
  readonly getBytesRead: () => number;
} {
  let bytesRead = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytesRead += chunk.byteLength;
      if (bytesRead > maxBytes) {
        cb(
          AppError.of({
            code: 'MODEL_MEDIA_TRANSFER_FAILED',
            httpStatus: 413,
            message: `上游成品体积超出上限（>${maxBytes} 字节）`,
          }),
        );
        return;
      }
      cb(null, chunk);
    },
  });
  return { stream, getBytesRead: () => bytesRead };
}
```

---

## 模块 5：协议驱动接口与语音同步通路

- **对应文件**：`packages/model-runtime/src/protocols/{image,video,asr,tts}-driver.ts`（新增）、`packages/model-runtime/src/capabilities/speech.ts`（新增）
- **变更语义**：统一 4 组驱动的窄 Port（可注入 Mock 便于真机集成测试）；`speech.transcribe` 与 `speech.synthesize` 复用 978 `executeModalityWithGovernance`，同时支持同步池自动分流（BR-10）与跨渠道音色保护（BR-09）。
- **审查重点**：
  1. `resolveTtsVoiceForCandidate` 在主渠道失败切至备渠道且 `allowVoiceFallback = false` 时，是否严格阻断跨厂商静默换音色；
  2. 短音频（> 60s 或 > 25MB）与短文本（> `maxSyncChars`）在同步入口是否前置拒绝并返回 `COPY-04`。

```ts
// [拟议代码] packages/model-runtime/src/capabilities/speech.ts — 音色保护与同步池分流关键分支

export function resolveTtsVoiceForCandidate(input: {
  readonly requestedVoiceId?: string;
  readonly candidate: ResolvedModelCandidate;
  readonly attemptIndex: number;
  readonly allowVoiceFallback: boolean;
}): { readonly voiceId: string; readonly voiceFallbackApplied: boolean } {
  const cfg = input.candidate.configJson as TtsModelConfig;
  if (!input.requestedVoiceId) {
    if (!cfg.defaultVoice) {
      throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: '该语音合成模型未配置默认音色，请显式指定 voiceId' });
    }
    return { voiceId: cfg.defaultVoice, voiceFallbackApplied: false };
  }

  // 主渠道（attemptIndex === 0）：检查是否在 catalog 或 allowCustomVoiceId=true
  const inCatalog = cfg.voiceCatalog.some((v) => v.id === input.requestedVoiceId);
  if (input.attemptIndex === 0) {
    if (!inCatalog && !cfg.allowCustomVoiceId) {
      throw AppError.of({
        code: 'MODEL_CAPABILITY_MISMATCH',
        httpStatus: 422,
        message: `目标语音模型不支持自定义音色：${input.requestedVoiceId}`,
      });
    }
    return { voiceId: input.requestedVoiceId, voiceFallbackApplied: false };
  }

  // 备渠道容灾（attemptIndex > 0，BR-09）
  if (inCatalog) {
    return { voiceId: input.requestedVoiceId, voiceFallbackApplied: false };
  }
  if (!input.allowVoiceFallback) {
    throw AppError.of({
      code: 'MODEL_CAPABILITY_MISMATCH',
      httpStatus: 503,
      message: '主语音渠道不可用，且路由策略禁止跨渠道静默切换音色',
      retryable: false,
    });
  }
  if (!cfg.defaultVoice) {
    throw AppError.of({ code: 'MODEL_CAPABILITY_MISMATCH', httpStatus: 503, message: '备语音模型未配置默认音色，无法回退' });
  }
  return { voiceId: cfg.defaultVoice, voiceFallbackApplied: true };
}
```
