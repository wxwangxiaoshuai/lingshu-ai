# Feature 956 供评审的代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（已按 Design Review F-01~F-09 修订，复评通过；**未写入生产源码、未运行测试**）
> 省略边界：仅展示决定架构正确性、权限/租户隔离、并发/幂等与失败恢复的核心类型、接口签名和代表性逻辑；常规样式 class、日志样板与 Zod 样板字段已省略。

---

## 1. 能力自省引擎

**拟新增文件**：`packages/model-runtime/src/core/capability-introspector.ts`
**审查重点**：熔断器降级判定、策略指纹 `bridgeStrategyVersion` 计算稳定性、2s 微缓存与 `configCache` 版本号的联动。

```ts
// [拟议代码] packages/model-runtime/src/core/capability-introspector.ts
import { createHash } from 'node:crypto';
import {
  AppError,
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_TO_NATIVE_CAPABILITY,
  type EffectiveCapabilities,
  type EffectiveModalityDetail,
  type ModalityKey,
  type ThinkingPolicy,
  type WorkbenchThinkingControl,
} from '@lingshu/shared';
import type { ModelConfigCache, ModelRuntimeSnapshot, RoutingProfileRecord } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';

const MICRO_CACHE_TTL_MS = 2_000;
const FALLBACK_CONTEXT_WINDOW = 32_000;
const DEFAULT_CIRCUIT_COOLDOWN_SECONDS = 60;

/** 对 ModelConfigJson 联合类型做安全收窄，提取 contextWindowTokens（修正 F-09） */
function readContextWindowTokens(configJson: unknown): number {
  if (
    configJson &&
    typeof configJson === 'object' &&
    'contextWindowTokens' in configJson &&
    typeof (configJson as { contextWindowTokens?: unknown }).contextWindowTokens === 'number'
  ) {
    return (configJson as { contextWindowTokens: number }).contextWindowTokens;
  }
  return 128_000;
}

export function mapThinkingPolicyToControl(policy: ThinkingPolicy): WorkbenchThinkingControl {
  if (policy === 'always_on') return 'LOCKED_ON';
  if (policy === 'user_controlled') return 'TOGGLEABLE';
  return 'HIDDEN';
}

/** 根据桥接目标策略链与模型配置计算稳定版本指纹（策略升级/换模型自动触发缓存重算） */
function computeBridgeStrategyVersion(
  bridgeProfile: RoutingProfileRecord,
  snapshot: ModelRuntimeSnapshot,
): string {
  const chainKeys = [...bridgeProfile.fixedChainJson, ...bridgeProfile.fastChainJson, ...bridgeProfile.proChainJson];
  const digestInput = JSON.stringify({
    profileKey: bridgeProfile.profileKey,
    updatedAt: bridgeProfile.updatedAt.toISOString(),
    chains: chainKeys.map((k) => {
      const a = snapshot.assetsByKey.get(k);
      return a ? { k, cfg: a.configJson } : { k, missing: true };
    }),
  });
  return createHash('sha256').update(digestInput, 'utf8').digest('hex').slice(0, 12);
}

export function createCapabilityIntrospector(deps: {
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
}) {
  const microCache = new Map<string, { readonly expiresAt: number; readonly value: EffectiveCapabilities }>();

  async function hasHealthyNode(modelKeys: readonly string[], snapshot: ModelRuntimeSnapshot): Promise<boolean> {
    const activeKeys = modelKeys.filter((k) => snapshot.assetsByKey.has(k));
    if (activeKeys.length === 0) return false;
    // 严格传入 cooldownSeconds 匹配 ModelCircuitBreaker 真实签名（修正 F-03 #4）
    const states = await Promise.all(
      activeKeys.map((k) => deps.circuitBreaker.isAllowingTraffic(k, DEFAULT_CIRCUIT_COOLDOWN_SECONDS)),
    );
    return states.some(Boolean);
  }

  async function resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities> {
    const snapshot = await deps.configCache.getSnapshot();
    const cacheKey = `${snapshot.version}:${profileKey}`;
    const hit = microCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const profile = snapshot.profilesByKey.get(profileKey);
    if (!profile) {
      throw AppError.of({
        code: 'MODEL_PROFILE_NOT_FOUND',
        httpStatus: 404,
        message: '未找到有效的模型路由策略',
        details: { profileKey },
      });
    }

    const mainChainKeys = [...new Set([
      ...profile.fixedChainJson,
      ...profile.fastChainJson,
      ...profile.proChainJson,
    ])];
    const activeMainAssets = mainChainKeys
      .map((k) => snapshot.assetsByKey.get(k))
      .filter((a): a is NonNullable<typeof a> => Boolean(a));

    const effectiveContextWindowTokens =
      activeMainAssets.length > 0
        ? Math.min(...activeMainAssets.map((a) => readContextWindowTokens(a.configJson)))
        : FALLBACK_CONTEXT_WINDOW;

    const mp = profile.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON;
    const resolveOneModality = async (mod: ModalityKey): Promise<EffectiveModalityDetail> => {
      const entry = mp[mod];
      const defaults = CHAT_ATTACHMENT_MODALITY_DEFAULTS[mod];
      if (entry.mode === 'OFF') {
        return { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 };
      }
      if (entry.mode === 'NATIVE') {
        const reqCap = MODALITY_TO_NATIVE_CAPABILITY[mod];
        const capableKeys = activeMainAssets
          .filter((a) => a.capabilities.includes(reqCap))
          .map((a) => a.modelKey);
        const healthy = await hasHealthyNode(capableKeys, snapshot);
        return healthy
          ? {
              status: 'NATIVE',
              allowedMimeTypes: defaults.allowedMimeTypes,
              maxSizeBytes: defaults.maxSizeBytes,
              ...(defaults.maxDurationSeconds ? { maxDurationSeconds: defaults.maxDurationSeconds } : {}),
            }
          : {
              status: 'DEGRADED',
              allowedMimeTypes: defaults.allowedMimeTypes,
              maxSizeBytes: defaults.maxSizeBytes,
              degradedReason: `${defaults.label}识别暂时繁忙，请稍后再试`,
            };
      }
      // BRIDGE 模式：检查所绑辅助策略的启用态与熔断器健康态
      const bridgeProfile = entry.bridgeProfileKey
        ? snapshot.profilesByKey.get(entry.bridgeProfileKey)
        : undefined;
      if (!bridgeProfile) {
        return {
          status: 'DEGRADED',
          allowedMimeTypes: defaults.allowedMimeTypes,
          maxSizeBytes: defaults.maxSizeBytes,
          degradedReason: `${defaults.label}识别服务暂不可用，请稍后再试`,
        };
      }
      const bridgeChain = [...new Set([
        ...bridgeProfile.fixedChainJson,
        ...bridgeProfile.fastChainJson,
        ...bridgeProfile.proChainJson,
      ])];
      const healthy = await hasHealthyNode(bridgeChain, snapshot);
      if (!healthy) {
        return {
          status: 'DEGRADED',
          allowedMimeTypes: defaults.allowedMimeTypes,
          maxSizeBytes: defaults.maxSizeBytes,
          degradedReason: `${defaults.label}识别暂时繁忙，请稍后再试`,
        };
      }
      return {
        status: 'BRIDGE',
        bridgeProfileKey: bridgeProfile.profileKey,
        bridgeStrategyVersion: computeBridgeStrategyVersion(bridgeProfile, snapshot),
        allowedMimeTypes: defaults.allowedMimeTypes,
        maxSizeBytes: defaults.maxSizeBytes,
        ...(defaults.maxDurationSeconds ? { maxDurationSeconds: defaults.maxDurationSeconds } : {}),
      };
    };

    const [image, audio, video, document] = await Promise.all([
      resolveOneModality('image'),
      resolveOneModality('audio'),
      resolveOneModality('video'),
      resolveOneModality('document'),
    ]);

    const result: EffectiveCapabilities = {
      profileKey,
      policyFingerprint: createHash('sha256')
        .update(JSON.stringify({ v: snapshot.version, image, audio, video, document, tp: profile.thinkingPolicy }))
        .digest('hex')
        .slice(0, 12),
      thinkingPolicy: profile.thinkingPolicy,
      thinkingControl: mapThinkingPolicyToControl(profile.thinkingPolicy),
      defaultThinkingEnabled: profile.thinkingPolicy === 'always_on',
      effectiveContextWindowTokens,
      maxAttachmentsPerMessage: CHAT_ATTACHMENT_MODALITY_DEFAULTS.maxAttachmentsPerMessage,
      modalities: { image, audio, video, document },
    };

    microCache.set(cacheKey, { expiresAt: Date.now() + MICRO_CACHE_TTL_MS, value: result });
    return result;
  }

  return { resolveEffectiveCapabilities };
}
```

---

## 2. 解析缓存表与仓储

**拟修改/新增文件**：
- `packages/db/src/schema/storage.ts`（新增 `storageFileParseCaches`）
- `packages/db/src/repositories/file-parse-cache.repo.ts`（新增）

**审查重点**：无物理外键 DDL、全中文注释、租户复合唯一索引、强制 `createTenantScope(tx, tenantId)` 隔离与并发写入幂等。

```ts
// [拟议代码] packages/db/src/schema/storage.ts 增量片段
export const storageFileParseCaches = pgTable(
  'storage_file_parse_caches',
  {
    id: text('id').primaryKey(), // 主键：带前缀 fpc_ 的 ULID
    tenantId: text('tenant_id').notNull(), // 租户 ID（逻辑外键）
    fileId: text('file_id').notNull(), // 关联 storage_files.id（逻辑外键）
    modality: text('modality').notNull(), // 解析模态：image | audio | document
    bridgeStrategyVersion: text('bridge_strategy_version').notNull(), // 桥接策略版本指纹（本地提取固定为 'local_v1'）
    parseSource: text('parse_source').notNull(), // 解析来源：local_extract | bridge_asr | bridge_ocr | bridge_vision
    parsedText: text('parsed_text').notNull(), // 解析正文（直存 PG TOAST，安全截断上限 2MB，采纳 F-08 延后 COS 旁路）
    charCount: integer('char_count').notNull(), // 解析正文原文总字符数（超 2MB 截断时保留原值）
    durationMs: integer('duration_ms'), // 音频实际时长（毫秒）
    pageCount: integer('page_count'), // 文档总页数
    summaryPreview: text('summary_preview').notNull(), // 前段摘要（<=600字，供超长文档指针注入）
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_file_parse_cache_tenant_file_ver').on(
      table.tenantId,
      table.fileId,
      table.bridgeStrategyVersion,
    ),
    index('idx_file_parse_cache_tenant_file').on(table.tenantId, table.fileId),
  ],
);
```

```ts
// [拟议代码] packages/db/src/repositories/file-parse-cache.repo.ts
export const fileParseCacheRepository = {
  async findByFileAndVersion(
    tx: AnyDbTx,
    tenantId: TenantId,
    fileId: FileId,
    bridgeStrategyVersion: string,
  ): Promise<FileParseCacheRecord | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(storageFileParseCaches)
      .where(
        and(
          eq(storageFileParseCaches.fileId, fileId),
          eq(storageFileParseCaches.bridgeStrategyVersion, bridgeStrategyVersion),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findLatestByFile(
    tx: AnyDbTx,
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<FileParseCacheRecord | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(storageFileParseCaches)
      .where(eq(storageFileParseCaches.fileId, fileId))
      .orderBy(desc(storageFileParseCaches.updatedAt))
      .limit(1);
    return row ?? null;
  },

  async upsertCache(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: UpsertFileParseCacheInput,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    // createTenantScope.insert(table, values) 已自动注入并锁定 tenantId（修正 F-03 #3）
    await scope
      .insert(storageFileParseCaches, input)
      .onConflictDoUpdate({
        target: [
          storageFileParseCaches.tenantId,
          storageFileParseCaches.fileId,
          storageFileParseCaches.bridgeStrategyVersion,
        ],
        set: {
          parsedText: input.parsedText,
          charCount: input.charCount,
          durationMs: input.durationMs,
          pageCount: input.pageCount,
          summaryPreview: input.summaryPreview,
          updatedAt: new Date(),
        },
      });
  },
};
```

---

## 3. 共享契约与脱敏校验

**拟新增文件**：`packages/shared/src/multimodal-capabilities.ts`
**审查重点**：脱敏白名单构造（绝不透出 `profileKey/modelKey/bridgeProfileKey`）、前后端共享附件校验纯函数。

```ts
// [拟议代码] packages/shared/src/multimodal-capabilities.ts 核心片段
export function toAgentCapabilitiesDto(
  agentCode: string,
  effective: EffectiveCapabilities,
): AgentCapabilitiesDto {
  const strip = (m: EffectiveModalityDetail): AgentModalityCapabilityDto => ({
    status: m.status,
    allowedMimeTypes: [...m.allowedMimeTypes],
    maxSizeBytes: m.maxSizeBytes,
    ...(m.maxDurationSeconds !== undefined ? { maxDurationSeconds: m.maxDurationSeconds } : {}),
    ...(m.degradedReason ? { degradedReason: m.degradedReason } : {}),
  });
  return {
    agentCode,
    policyFingerprint: effective.policyFingerprint,
    maxAttachmentsPerMessage: effective.maxAttachmentsPerMessage,
    thinkingControl: effective.thinkingControl,
    defaultThinkingEnabled: effective.defaultThinkingEnabled,
    modalities: {
      image: strip(effective.modalities.image),
      audio: strip(effective.modalities.audio),
      video: strip(effective.modalities.video),
      document: strip(effective.modalities.document),
    },
  };
}

/** 归一化主 LLM enableThinking 布尔值（前后端与 agent-runtime 共用唯一口径） */
export function resolveEffectiveEnableThinking(
  thinkingPolicy: ThinkingPolicy,
  requestedMode: AgentThinkingMode | undefined,
): boolean {
  if (thinkingPolicy === 'off') return false;
  if (thinkingPolicy === 'always_on') return true;
  return requestedMode === 'DEEP';
}

/** 校验单个附件是否满足当前能力契约（前端草稿防呆 + 后端 POST /messages 共用） */
export function validateAttachmentAgainstCapabilities(
  file: {
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly durationSeconds?: number;
  },
  capabilities: Pick<AgentCapabilitiesDto, 'modalities'>,
): { readonly ok: true; readonly modality: ModalityKey } | { readonly ok: false; readonly reason: string } {
  const modality = inferModalityFromMime(file.mimeType);
  if (!modality) {
    return { ok: false, reason: `暂不支持文件「${file.fileName}」的格式` };
  }
  const rule = capabilities.modalities[modality];
  const label = MODALITY_DISPLAY_LABELS[modality];
  if (rule.status === 'OFF') {
    return { ok: false, reason: `当前数字员工暂不支持上传${label}文件` };
  }
  if (rule.status === 'DEGRADED') {
    return { ok: false, reason: rule.degradedReason ?? `${label}识别暂时繁忙，请稍后再试` };
  }
  if (!rule.allowedMimeTypes.includes(file.mimeType)) {
    return { ok: false, reason: `${label}「${file.fileName}」格式不在当前允许范围内` };
  }
  if (file.sizeBytes > rule.maxSizeBytes) {
    return {
      ok: false,
      reason: `${label}「${file.fileName}」超过 ${Math.round(rule.maxSizeBytes / (1024 * 1024))}MB 限制`,
    };
  }
  if (
    rule.maxDurationSeconds !== undefined &&
    file.durationSeconds !== undefined &&
    file.durationSeconds > rule.maxDurationSeconds
  ) {
    const mins = Math.ceil(rule.maxDurationSeconds / 60);
    return { ok: false, reason: `${label}「${file.fileName}」超过 ${mins} 分钟时长限制` };
  }
  return { ok: true, modality };
}
```

---

## 4. 消息入口门禁、排队编辑校验与失败 Turn 原位重试

**拟修改文件**：
- `apps/api/src/modules/agent/agent.service.ts`
- `apps/api/src/modules/agent/agent-turn-control.service.ts`
- `packages/db/src/repositories/agent-turn-control.repo.ts`

**审查重点**：积分余额只读预检严格最前置、批量查 `fileIds` 防 N+1、跨租户返回 `404`、`PATCH /turns/:turnId` 补齐模态强校验（F-04）、原位重试完整重置状态与 `activeTurnId` 且不产生新用户气泡（F-01 / F-03 #2）。

```ts
// [拟议代码] apps/api/src/modules/agent/agent.service.ts sendMessage 门禁关键段
// ① 鉴权、幂等与会话可写/熔断检查（保持现有顺序）
// ② 最前置门禁：积分余额只读预检（BR-04 铁律，严格早于附件查询与契约校验）
const balance = await deps.creditQueryPort.getAccountSummary(ctx);
if (balance.status === 'FROZEN') throw AppError.creditAccountFrozen();
if (balance.signedNetAvailablePoints <= 0) throw AppError.insufficientCredits();

// ③ 解析当前数字员工策略有效能力 + 批量校验 fileIds（单次 IN 查询，无 N+1）
const preset = await deps.presetResolver.resolve(ctx, session.agentCode, {
  pinnedVersion: session.pinnedPresetVersion ?? undefined,
});
const capabilities = await deps.modelRuntime.resolveEffectiveCapabilities(preset.modelProfileKey);
const fileIds = input.fileIds ?? [];
if (fileIds.length > capabilities.maxAttachmentsPerMessage) {
  throw AppError.badRequest(`单条消息最多附带 ${capabilities.maxAttachmentsPerMessage} 个附件`);
}
if (fileIds.length > 0) {
  const confirmedFiles = await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, fileIds);
  if (confirmedFiles.length !== fileIds.length) {
    // 任一文件不存在、未确认或属其他租户一律 404（NFR-03）
    throw AppError.notFound('FILE_NOT_FOUND', '附件不存在或尚未完成上传');
  }
  const metaById = new Map((input.attachmentMetas ?? []).map((m) => [m.fileId, m]));
  for (const file of confirmedFiles) {
    const verdict = validateAttachmentAgainstCapabilities(
      {
        fileName: file.fileName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        durationSeconds: metaById.get(file.fileId)?.declaredDurationSeconds,
      },
      capabilities,
    );
    if (!verdict.ok) {
      throw AppError.of({
        code: 'MODEL_CAPABILITY_MISMATCH',
        httpStatus: 400,
        message: verdict.reason,
      });
    }
  }
}

// ④ 归一化 thinkingMode（策略 off 强制 AUTO，always_on 强制 DEEP）
const normalizedThinkingMode: AgentThinkingMode = resolveEffectiveEnableThinking(
  capabilities.thinkingPolicy,
  input.thinkingMode,
)
  ? 'DEEP'
  : 'AUTO';
```

```ts
// [拟议代码] apps/api/src/modules/agent/agent-turn-control.service.ts editQueuedTurn 门禁补齐（修正 F-04）
async function assertQueuedEditAttachmentsValid(
  ctx: TenantContext,
  session: { readonly agentCode: string; readonly pinnedPresetVersion: number | null },
  input: { readonly text: string; readonly fileIds?: readonly FileId[] },
): Promise<void> {
  const fileIds = input.fileIds ?? [];
  if (input.text.trim().length === 0 && fileIds.length === 0) {
    throw AppError.badRequest('编辑后的消息内容与附件不能同时为空');
  }
  if (fileIds.length === 0) return;

  const preset = await deps.presetResolver.resolve(ctx, session.agentCode, {
    pinnedVersion: session.pinnedPresetVersion ?? undefined,
  });
  const capabilities = await deps.modelRuntime.resolveEffectiveCapabilities(preset.modelProfileKey);
  if (fileIds.length > capabilities.maxAttachmentsPerMessage) {
    throw AppError.badRequest(`单条消息最多附带 ${capabilities.maxAttachmentsPerMessage} 个附件`);
  }
  const confirmedFiles = await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, fileIds);
  if (confirmedFiles.length !== fileIds.length) {
    throw AppError.notFound('FILE_NOT_FOUND', '附件不存在或尚未完成上传');
  }
  for (const file of confirmedFiles) {
    const verdict = validateAttachmentAgainstCapabilities(
      { fileName: file.fileName, mimeType: file.mimeType, sizeBytes: file.sizeBytes },
      capabilities,
    );
    if (!verdict.ok) {
      throw AppError.of({ code: 'MODEL_CAPABILITY_MISMATCH', httpStatus: 400, message: verdict.reason });
    }
  }
}

// [拟议代码] apps/api/src/modules/agent/agent-turn-control.service.ts retryFailedTurn（修正 F-01 / F-03 #2）
async function retryFailedTurn(ctx: TenantContext, turnId: AgentTurnId): Promise<{ turnId: AgentTurnId; status: 'QUEUED' }> {
  // ① 最前置积分余额只读预检
  const balance = await deps.creditQueryPort.getAccountSummary(ctx);
  if (balance.status === 'FROZEN') throw AppError.creditAccountFrozen();
  if (balance.signedNetAvailablePoints <= 0) throw AppError.insufficientCredits();

  // ② 读取 Turn 并校验状态与模态契约（从真实字段 inputSegmentsJson 提取去重 fileIds）
  const turn = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    agentTurnRepository.findById(tx, ctx.tenantId, turnId),
  );
  if (!turn) throw AppError.notFound('TURN_NOT_FOUND', '未找到对应的对话轮次');
  if (turn.status !== 'FAILED') {
    throw AppError.conflict('TURN_NOT_RETRYABLE', '仅失败状态的轮次支持原位重试');
  }
  const fileIds = [...new Set(turn.inputSegmentsJson.flatMap((seg) => seg.fileIds))] as FileId[];
  if (fileIds.length > 0) {
    // 复检当前策略能力（防降级期间盲目重试）
    await assertTurnFilesCompatibleWithCurrentPolicy(ctx, turn.sessionId as SessionId, fileIds);
  }

  // ③ 单租户事务内锁 Thread 并原位重置为 QUEUED（复用原 turnId 与 user/message，不产生重复气泡）
  const now = new Date();
  const eventSeq = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const thread = await agentThreadRepository.lockByIdForUpdate(
      tx,
      ctx.tenantId,
      turn.threadId as AgentThreadId,
      turn.sessionId as SessionId,
    );
    if (!thread) throw AppError.notFound('THREAD_NOT_FOUND', '对话线程不存在');
    if (thread.activeTurnId) {
      throw AppError.conflict('THREAD_BUSY', '当前会话有正在执行的任务，请稍后重试');
    }
    // 完整清空失败态与毒丸计数，并同步维护 agent_threads.activeTurnId
    await agentTurnRepository.resetFailedTurnToQueued(tx, ctx.tenantId, {
      turnId,
      threadId: turn.threadId as AgentThreadId,
      now,
    });
    return agentEventRepository.appendCommitted(tx, ctx.tenantId, {
      sessionId: turn.sessionId as SessionId,
      threadId: turn.threadId as AgentThreadId,
      turnId,
      type: 'turn/state_changed',
      payload: { turnId, status: 'QUEUED', reason: 'USER_RETRY' },
    });
  });

  await deps.coordinator.publishSessionCommitted(ctx.tenantId, turn.sessionId as SessionId, eventSeq);
  await deps.coordinator.publishTurnWake(turnId);
  return { turnId, status: 'QUEUED' };
}

// [拟议代码] packages/db/src/repositories/agent-turn-control.repo.ts resetFailedTurnToQueued（修正 F-01）
async function resetFailedTurnToQueued(
  tx: TenantTx,
  tenantId: TenantId,
  input: { readonly turnId: AgentTurnId; readonly threadId: AgentThreadId; readonly now: Date },
): Promise<void> {
  const scope = createTenantScope(tx, tenantId);
  const [updated] = await scope
    .update(
      agentTurns,
      {
        status: 'QUEUED',
        errorCode: null,
        finishedAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        retryCount: 0, // 用户手动重试清除自动接管毒丸计数，确保 claimNextRunnableTurnPlatform 正常认领
        scheduledAt: input.now,
        updatedAt: input.now,
      },
      eq(agentTurns.id, input.turnId),
      eq(agentTurns.status, 'FAILED'),
    )
    .returning();
  if (!updated) throw AppError.conflict('TURN_NOT_RETRYABLE', '该轮次状态已变化，无法重试');

  await scope.update(
    agentThreads,
    { activeTurnId: input.turnId, updatedAt: input.now },
    eq(agentThreads.id, input.threadId),
    isNull(agentThreads.activeTurnId),
  );
}
```

---

## 5. 输入物化管线与多轮分级保留

**拟新增/修改文件**：
- `packages/agent-runtime/src/adapters/input-materializer.ts`（新增）
- `packages/agent-runtime/src/core/session-format.ts`、`compaction.ts`、`context.ts`、`engine-prepare.ts`、`engine.ts`、`step-loop.ts`、`plugin.ts`、`types.ts`（修改）

**审查重点**：有界并发=3 + `AbortSignal` 联动止损、单附件完成即刻记账 `billingSummary.points`（F-03 #1）、重试内存排除当前 `turnId` 已落库 `user/message` 防双 `user`（F-01）、`attachment/materialized` 落账与 `session-format.ts` 历史投影合并（F-02）、物化业务错误经 SSE 透出（F-06）、`step-loop` `reasoning-delta` 放行修复。

```ts
// [拟议代码] packages/agent-runtime/src/adapters/input-materializer.ts 核心骨架
const INLINE_TEXT_CHAR_LIMIT = 8_000;
const SUMMARY_PREVIEW_CHAR_LIMIT = 600;
const MATERIALIZE_CONCURRENCY = 3;
const PDF_TEXT_MIN_CHARS = 80;
const PDF_TEXT_MIN_CHARS_PER_PAGE = 20;

export interface MaterializedAttachmentsResult {
  /** 直接内联到本轮 userText 的短文本/转写/识别块 */
  readonly inlineBlocks: readonly { readonly fileId: FileId; readonly fileName: string; readonly text: string }[];
  /** 超长文档/识别结果或待按需翻页的 read_attachment 指针 */
  readonly pointerAttachments: readonly {
    readonly fileId: FileId;
    readonly fileName: string;
    readonly mimeType: string;
    readonly summaryPreview?: string;
    readonly charCount?: number;
  }[];
  /** NATIVE 模态直通 Content Parts（image / audio / video / file） */
  readonly nativeParts: readonly CoreChatContentPart[];
  /**
   * 需落账的物化记录（写入内部事件 attachment/materialized，供次轮历史投影零重复扣费，修正 F-02）；
   * 注：单附件桥接完成时通过 onAttachmentBilling(billingSummary.points) 即刻调用 guard.recordStepCredits(points, false)（修正 F-03 #1）
   */
  readonly materializedRecords: readonly {
    readonly fileId: FileId;
    readonly fileName: string;
    readonly modality: ModalityKey;
    readonly mode: 'INLINE' | 'POINTER' | 'NATIVE';
    readonly inlineText?: string;
    readonly summaryPreview?: string;
    readonly charCount?: number;
  }[];
}

/** 动态计算历史消息 Compaction 触发阈值（BR-09） */
export function computeDynamicCompactionBudget(effectiveContextWindowTokens: number): number {
  const raw = Math.floor(effectiveContextWindowTokens * 0.65);
  return Math.min(160_000, Math.max(16_000, raw));
}

/** 扫描版 PDF 判定：有效非空白字符不足则走 doc.ocr 桥接（BR-05） */
export function isScannedPdf(extractedText: string, pageCount: number): boolean {
  const nonWsChars = extractedText.replace(/\s+/g, '').length;
  const safePages = Math.max(1, pageCount);
  return nonWsChars < PDF_TEXT_MIN_CHARS || nonWsChars / safePages < PDF_TEXT_MIN_CHARS_PER_PAGE;
}

/** 有界并发执行多附件物化，任一失败或外部取消立即中止同批未完成任务（BR-07） */
export async function runBoundedMaterialization<T, R>(
  items: readonly T[],
  concurrency: number,
  parentSignal: AbortSignal,
  worker: (item: T, index: number, batchSignal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  const batchAbort = new AbortController();
  const onParentAbort = () => batchAbort.abort(parentSignal.reason);
  if (parentSignal.aborted) batchAbort.abort(parentSignal.reason);
  else parentSignal.addEventListener('abort', onParentAbort, { once: true });

  const results = new Array<R>(items.length);
  let cursor = 0;

  async function consume(): Promise<void> {
    while (cursor < items.length) {
      if (batchAbort.signal.aborted) return;
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx]!, idx, batchAbort.signal);
      } catch (err) {
        batchAbort.abort(err);
        throw err;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => consume()));
    return results;
  } finally {
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}
```

```ts
// [拟议代码] packages/agent-runtime/src/core/engine-prepare.ts 重试防双 user 与物化落账（修正 F-01 & F-02）
const rawSequencedHistory = projectHistoryWithSeqs(deps.loadedEvents);
// F-01：当 alreadyHasUserMessage === true（失败 Turn 原位重试 / 崩溃接管）时，
// 仅在内存中排除当前 turnId 已落库的 user/message，避免 historyMessages 与当前轮 userText 拼出两条连续 user 消息
const sequencedHistory =
  alreadyHasUserMessage && deps.durableCtx
    ? rawSequencedHistory.filter((item) => !(item.message.role === 'user' && item.turnId === deps.durableCtx!.turnId))
    : rawSequencedHistory;

// F-02：物化完成后、首次调主 LLM 前写入轻量内部事件 attachment/materialized（ignorable: true，UI 忽略不渲染），
// 使第 2 轮追问通过 projectHistoryWithSeqs 直接获得第 1 轮转写/识别结果或 read_attachment 指针，零重复扣费
if (materialized.materializedRecords.length > 0 && deps.durableCtx) {
  const matPayload = { turnId: deps.durableCtx.turnId, items: materialized.materializedRecords };
  pushEvent('attachment/materialized', matPayload, { ignorable: true });
  await deps.durableCtx.durableStore.commitMilestone(input.ctx, {
    sessionId: input.sessionId,
    threadId: deps.durableCtx.threadId,
    turnId: deps.durableCtx.turnId,
    runId: input.runId,
    fencingToken: deps.durableCtx.fencingToken,
    events: [{ type: 'attachment/materialized', payload: matPayload, ignorable: true }],
    ledgerMutations: [],
  });
}

// [拟议代码] packages/agent-runtime/src/core/session-format.ts 历史投影扩展（修正 F-02）
// 1. 预索引全部 attachment/materialized 事件：Map<turnId, MaterializedRecord[]>
// 2. 投影 user/message 时，保留 turnId 与 fileIds 元信息，并将对应 turnId 的 INLINE 文本 / POINTER 提示合并进 message.content；
// 3. 返回的 SequencedChatMessage 携带 turnId 与 fileIds，供 context.ts applyMultimodalHistoryRetention 执行 NATIVE 多轮分级保留。
```

```ts
// [拟议代码] packages/agent-runtime/src/core/step-loop.ts 局部 diff 示意
-        enableThinking: scope.policy.thinkingMode === 'DEEP',
-        ...(scope.policy.thinkingMode === 'DEEP' ? { reasoningEffort: 'high' as const } : {}),
+        enableThinking: pluginCtx.effectiveEnableThinking,
+        ...(pluginCtx.effectiveEnableThinking ? { reasoningEffort: 'high' as const } : {}),
+        affinityKey: input.sessionId, // 955 粘滞路由接口预留透传
...
       for await (const chunk of stream) {
         if (chunk.type === 'reasoning-delta') {
-          // AUTO 档（未开启深度思考）禁用思考：丢弃模型思考增量
-          if (scope.policy.thinkingMode !== 'DEEP') continue;
+          // 仅在归一化后禁用深度思考时丢弃；修复 thinkingPolicy=always_on 丢弃思考流问题
+          if (!pluginCtx.effectiveEnableThinking) continue;
```

---

## 6. 前端能力 Hook、录音组件与 `StepRail` 契约

**拟新增/修改文件**：
- `packages/ui/src/ai/audio-recorder-bar.tsx`（新增）
- `packages/ui/src/surfaces.tsx`（修改：`StepRailItem` 扩展可展开 `details` 子项，修正 F-07）
- `apps/web-merchant/src/hooks/use-agent-capabilities.ts`（新增）
- `apps/web-merchant/src/hooks/use-audio-recorder.ts`（新增）
- `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx`（修改：`UploadedAttachmentItem` 补齐 `sizeBytes` / `durationSeconds`，修正 F-07）
- `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（修改：放行纯附件直发、SSE `error` 保留 `streaming.turnId`、`QUEUED` 清历史错误，修正 F-07）
- `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`（修改：乐观去重同步比对 `fileIds`，修正 F-09）

**审查重点**：零硬编码、失败不阻断纯文本、草稿不兼容附件标红防呆、麦克风轨道零泄漏、`StepRail` 多附件折叠展开与原位重试 `turnId` 保留。

```ts
// [拟议代码] packages/ui/src/ai/audio-recorder-bar.tsx Props 契约
export interface AudioRecorderBarProps {
  /** 已录制秒数（等宽 tabular-nums 渲染为 mm:ss） */
  readonly elapsedSeconds: number;
  /** 最大允许秒数（最后 10 秒柔切暖橙语义色） */
  readonly maxSeconds: number;
  /** 剩余警戒秒数，默认 10 */
  readonly warningThresholdSeconds?: number;
  /** 上传提交中状态 */
  readonly uploading?: boolean;
  readonly onCancel: () => void;
  /** 停止录制并挂入草稿附件胶囊（支持试听与补充文字） */
  readonly onAttach: () => void;
  /** 停止录制、上传并直接发送（一步直发） */
  readonly onSend: () => void;
}
```

```ts
// [拟议代码] apps/web-merchant/src/hooks/use-agent-capabilities.ts 状态与草稿防呆纯函数
export interface UseAgentCapabilitiesResult {
  readonly capabilities: AgentCapabilitiesDto | null;
  readonly status: 'loading' | 'ready' | 'error';
  readonly refresh: () => Promise<void>;
}

/** 复检草稿附件与最新能力契约的兼容性，返回不兼容 fileId 集合与对应中文原因 */
export function evaluateDraftAttachmentCompatibility(
  attachments: readonly UploadedAttachmentItem[],
  capabilities: AgentCapabilitiesDto | null,
): ReadonlyMap<FileId, string> {
  const incompatible = new Map<FileId, string>();
  if (!capabilities) return incompatible;
  for (const item of attachments) {
    const verdict = validateAttachmentAgainstCapabilities(
      {
        fileName: item.fileName,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        durationSeconds: item.durationSeconds,
      },
      capabilities,
    );
    if (!verdict.ok) {
      incompatible.set(item.fileId, verdict.reason);
    }
  }
  return incompatible;
}

/** packages/ui/src/surfaces.tsx StepRailItem 增量字段（修正 F-07） */
export interface StepRailDetailItem {
  readonly id: string;
  readonly label: string;
  readonly status: 'running' | 'done' | 'failed';
  readonly summary?: string;
}

/** apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx 扩展（修正 F-07） */
export interface UploadedAttachmentItem {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationSeconds?: number;
}
```
