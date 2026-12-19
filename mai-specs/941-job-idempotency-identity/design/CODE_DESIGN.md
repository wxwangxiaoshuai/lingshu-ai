# 统一幂等键与任务身份 · 供评审代码设计

[返回技术方案](TECH_DESIGN.md)

以下片段是设计示意，用来审查职责、不变量和失败分支。它们不是已实现代码，也不是测试通过的证据。外围装配、日志字段和类型导入从略。本修订把哈希放到 Redis 包，并补上坏信封入 DLQ、按 Hold 状态选键、带 fencing 的版本锁，以及入队事后按信封比对。

## 1. 四类身份

拟新增：`packages/shared/src/job-identity.ts`。这里只做长度校验和业务键 / 投递身份构造，不引入 `node:crypto`。`JobEnvelopeSchema` 增加必填 `deliveryId`。

```ts
export const JOB_IDENTITY_MAX_LEN = 128;

export function assertJobIdentityPart(value: string, field: 'idempotencyKey' | 'deliveryId'): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > JOB_IDENTITY_MAX_LEN) {
    throw AppError.validation({ [field]: [`${field} 长度必须在 1 到 128 之间`] });
  }
  return trimmed;
}

export function buildKbIngestBusinessKey(documentId: string, targetVersion: number): string {
  return assertJobIdentityPart(`kb.ingest:${documentId}:v${targetVersion}`, 'idempotencyKey');
}

export function buildFreshDeliveryId(): string {
  return assertJobIdentityPart(`dlv_${IdFactory.trace()}`, 'deliveryId');
}
```

拟新增：`packages/redis/src/bullmq/job-id.ts`，紧挨现有 `sanitizeBullMqJobId`。稳定投递身份也放这里，因为需要 SHA-256，且 `@lingshu/kb` 已依赖 `@lingshu/redis`。

```ts
export function buildStableDeliveryId(tenantId: string, scope: string, businessKey: string): string {
  return assertJobIdentityPart(`dlv_${sha256Hex(`${tenantId}\n${scope}\n${businessKey}`).slice(0, 32)}`, 'deliveryId');
}
```

```ts
export function buildBullMqJobId(input: {
  readonly tenantId: string;
  readonly jobName: string;
  readonly deliveryId: string;
}): string {
  const deliveryId = assertJobIdentityPart(input.deliveryId, 'deliveryId');
  return `j_${sha256Hex(`${input.tenantId}\n${input.jobName}\n${deliveryId}`).slice(0, 32)}`;
}

export function fingerprintJobPayload(jobName: string, businessKey: string, payload: unknown): string {
  return sha256Hex(stableStringify({ jobName, businessKey, payload }));
}
```

## 2. 入队：作用域去重与同键异参

修改：`packages/redis/src/bullmq/queue-registry.ts` 的 `enqueue`。

```ts
async function readExistingOrNull(queue: Queue, jobId: string) {
  return queue.getJob(jobId);
}

function assertSameDelivery(existingData: unknown, businessKey: string, fingerprint: string, jobName: string) {
  const existingEnvelope = JobEnvelopeSchema.parse(existingData);
  const existingFingerprint = fingerprintJobPayload(
    jobName,
    existingEnvelope.idempotencyKey,
    existingEnvelope.payload,
  );
  if (existingEnvelope.idempotencyKey !== businessKey || existingFingerprint !== fingerprint) {
    throw AppError.conflict('同一投递身份对应了不同的业务身份或关键参数', 'JOB_DELIVERY_CONFLICT');
  }
}

const existing = await readExistingOrNull(queue, jobId);
if (existing) {
  assertSameDelivery(existing.data, businessKey, fingerprint, jobName);
  return { jobId, queueName, deduplicated: true };
}

const added = await queue.add(jobName, parsed.data, { jobId, delay: enqueueOpts?.delayMs });
const stored = await readExistingOrNull(queue, jobId);
if (stored) {
  const storedEnvelope = JobEnvelopeSchema.parse(stored.data);
  if (storedEnvelope.enqueuedAt !== parsed.data.enqueuedAt || storedEnvelope.traceId !== parsed.data.traceId) {
    assertSameDelivery(stored.data, businessKey, fingerprint, jobName);
    return { jobId, queueName, deduplicated: true };
  }
}
return { jobId, queueName, deduplicated: false };
```

实现时以 BullMQ 实际返回字段为准，但事后比对是必做路径，不能只写在注释里。

## 3. Worker 拒绝坏信封

修改：`packages/redis/src/bullmq/worker-host.ts`。

```ts
function normalizeOrParseEnvelope(job: Job): JobEnvelope<Record<string, unknown>> {
  const parsed = JobEnvelopeSchema.safeParse(job.data);
  if (parsed.success) return parsed.data as JobEnvelope<Record<string, unknown>>;

  const raw = (job.data ?? {}) as { readonly __scheduled?: boolean; readonly payload?: unknown };
  if (raw.__scheduled === true) {
    return {
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: `sched_${job.name}_${String(job.id ?? IdFactory.trace())}`,
      deliveryId: buildFreshDeliveryId(),
      triggerSource: 'schedule',
      enqueuedAt: new Date(job.timestamp || Date.now()).toISOString(),
      payload: raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {},
    };
  }

  throw AppError.of({
    code: 'JOB_ENVELOPE_INVALID',
    httpStatus: 422,
    message: '任务信封缺少新身份字段，拒绝按旧规则消费',
    retryable: false,
  });
}

function buildDegradedEnvelope(job: Job): JobEnvelope<Record<string, unknown>> {
  const raw = (job.data ?? {}) as Record<string, unknown>;
  const fallbackId = `invalid_${String(job.id ?? IdFactory.trace())}`.slice(0, 128);
  const traceId = typeof raw.traceId === 'string' && raw.traceId.length >= 8 ? raw.traceId.slice(0, 128) : fallbackId.padEnd(8, '0');
  const tenantId =
    raw.tenantId === 'SYSTEM' || (typeof raw.tenantId === 'string' && raw.tenantId.length >= 8 && raw.tenantId.length <= 64)
      ? (raw.tenantId as TenantId | 'SYSTEM')
      : 'SYSTEM';
  return {
    traceId: traceId as TraceId,
    tenantId,
    idempotencyKey: typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.trim() ? raw.idempotencyKey.slice(0, 128) : fallbackId,
    deliveryId: typeof raw.deliveryId === 'string' && raw.deliveryId.trim() ? raw.deliveryId.slice(0, 128) : fallbackId,
    triggerSource: 'event',
    enqueuedAt: new Date(job.timestamp || Date.now()).toISOString(),
    payload: raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {},
  };
}

return async (job: Job): Promise<unknown> => {
  let envelope: JobEnvelope<Record<string, unknown>>;
  try {
    envelope = normalizeOrParseEnvelope(job);
  } catch (err) {
    const degraded = buildDegradedEnvelope(job);
    await moveToDlq({
      dlqQueue: deps.dlqQueue,
      sourceQueue: deps.queueName,
      job,
      envelope: degraded,
      err,
      retryable: false,
      logger: deps.logger,
    });
    throw new UnrecoverableError(err instanceof Error ? err.message : '任务信封无效');
  }
  // 其后沿用现有 handler 查找与 try/catch DLQ 路径。
};
```

`retryable: false` 使该任务进入 DLQ，禁止 `skipped: true`。解析失败不得发生在 `try` 之外。

## 4. 延迟再投不增长

```ts
if (err instanceof KbIngestConcurrencyLimitedError) {
  await touchQueuedDocument(ctx.envelope.tenantId, payload.documentId);
  await deps.jobQueue.enqueue(
    JOB_QUEUES.ASYNC_WORKLOAD,
    ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
    {
      traceId: ctx.envelope.traceId,
      tenantId: ctx.envelope.tenantId, // 禁止改用 payload.tenantId
      idempotencyKey: ctx.envelope.idempotencyKey,
      deliveryId: buildFreshDeliveryId(),
      triggerSource: 'event',
      triggeredBy: ctx.envelope.triggeredBy,
      payload,
    },
    { delayMs: 5_000 },
  );
  return { deferred: true, documentId: payload.documentId };
}
```

主动托管并发重入同样保持业务键，只更换 `deliveryId`。

## 5. 知识库重放、版本锁与 Hold 重跑

`executeIngestJob` 改为显式接收 `tenantCtx`、`envelope`、`jobId`。下面用这些名字，不再假设 `JobHandlerContext` 上有 `tenantId`。

```ts
if (payload.tenantId !== envelope.tenantId) {
  throw AppError.of({
    code: 'JOB_TENANT_MISMATCH',
    httpStatus: 409,
    message: '任务信封租户与载荷租户不一致',
    retryable: false,
  });
}

if (!kb || !doc || doc.activeVersion >= payload.targetVersion) return;

const isPlatform = tenantCtx.tenantId === PLATFORM_TENANT_ID;
const versionLock = await redisLock.acquire({
  target: {
    scope: 'tenant',
    tenantId: tenantCtx.tenantId,
    resource: `kb:ingest:${payload.documentId}:v${payload.targetVersion}`,
  },
  ttlMs: 600_000,
  autoRenew: true,
});
if (!versionLock) throw new KbIngestConcurrencyLimitedError(tenantCtx.tenantId, 0);

let slot: KbIngestSlotLease | undefined;
try {
  const latest = await reloadDocument(tenantCtx.tenantId, payload.documentId);
  if (!latest || latest.activeVersion >= payload.targetVersion) return;

  slot = isPlatform
    ? { limit: 10, release: async () => undefined }
    : await acquireKbIngestSlot(deps.redis, tenantCtx, jobId);
  const hydrated = await hydrateReplayInput(tenantCtx.tenantId, payload);
  if (missingReplayInput(hydrated)) {
    await assertLease(versionLock);
    await markFailedKeepActiveVersion(tenantCtx, payload, 'KB_DOCUMENT_SOURCE_MISSING', '找不到该版本提交时的原文');
    return;
  }

  const hold = isPlatform
    ? null
    : await resolveKbIngestHold(tenantCtx, latest, {
        targetVersion: payload.targetVersion,
        deliveryId: envelope.deliveryId,
      });
  if (hold) {
    await assertLease(versionLock);
    await persistActiveHoldId(tenantCtx.tenantId, payload.documentId, hold.holdId);
    startHoldRenewTimer(tenantCtx, hold.holdId); // 保持现有 60s 续期、每次 +120s
  }

  await assertLease(versionLock);
  await updateDocumentStatus(tenantCtx, payload.documentId, 'PARSING');
  // 审核、向量化、驳回、发布前都先 assertLease。切片写入保持在现有发布事务内。
  await assertLease(versionLock);
  const didPublish = await publishInExistingTransaction(tenantCtx, hydrated, hold);
  if (!didPublish) {
    const current = await reloadDocument(tenantCtx.tenantId, payload.documentId);
    if (current && current.activeVersion >= payload.targetVersion) return;
    await assertLease(versionLock);
    if (hold) await releaseOwnHold(tenantCtx, hold.holdId);
    return;
  }
} catch (err) {
  if (err instanceof KbIngestConcurrencyLimitedError) throw err;
  const current = await reloadDocument(tenantCtx.tenantId, payload.documentId);
  if (current && current.activeVersion >= payload.targetVersion) throw err;
  if (!(await versionLock.extend())) throw err; // 失权后不得 releaseHold，也不得清空 activeHoldId
  await markFailedAndReleaseOwnHold(tenantCtx, payload, describe(err));
  throw err;
} finally {
  await slot?.release();
  await versionLock.release();
}

async function assertLease(lock: LockHandle): Promise<void> {
  if (await lock.extend()) return;
  throw AppError.of({
    code: 'RESOURCE_CONFLICT',
    httpStatus: 409,
    message: '入库版本锁已失效',
    retryable: true,
  });
}

async function resolveKbIngestHold(
  ctx: TenantContext,
  latest: KbDocumentRow,
  ids: { readonly targetVersion: number; readonly deliveryId: string },
) {
  if (latest.activeHoldId) {
    const existing = await findHoldById(ctx.tenantId, latest.activeHoldId);
    if (
      existing?.status === 'HELD' &&
      (existing.idempotencyKey === `kb_ingest:${latest.id}:v${ids.targetVersion}` ||
        existing.idempotencyKey.startsWith(`kb_ingest:${latest.id}:v${ids.targetVersion}:`))
    ) {
      return existing;
    }
  }

  const deliveryDigest = sha256Hex(ids.deliveryId).slice(0, 16);
  for (let holdSeq = 1; holdSeq <= 20; holdSeq += 1) {
    const created = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      idempotencyKey: `kb_ingest:${latest.id}:v${ids.targetVersion}:${deliveryDigest}:${holdSeq}`,
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPages },
      ttlSeconds: 300,
      bizRefId: latest.id,
    });
    const stored = await findHoldById(ctx.tenantId, created.holdId);
    if (stored?.status === 'HELD') return stored;
    // 指纹冲突或非 HELD 都进入下一 holdSeq
  }
  throw AppError.conflict('无法为本次入库重新冻结积分', 'RESOURCE_CONFLICT');
}
```

`hydrateReplayInput` 必须发生在 `estimateAndHold` 之前。缺输入路径不得创建 Hold。Hold 选择不看文档 `FAILED`。`estimateAndHold` 若重放到非 `HELD` 单据，必须增加 `holdSeq` 再冻。停滞恢复不增加 BullMQ `attempt`，因此 Hold 键不使用 `attempt`。

失败重跑、管理端重跑、漏投补扫都从重放表或存储文件组装载荷，并使用新投递身份。纯文本覆盖未传 `plainText` 时直接拒绝。

## 6. 工作台重发与 intake 同键异参

```ts
const SNAPSHOT_KEY = 'ls.workbench.lastSubmit';

function persistSnapshot(sessionId: string | undefined, snap: LastSubmitSnapshot) {
  lastSubmittedRef.current = snap;
  const key = `${SNAPSHOT_KEY}:${sessionId ?? '__new__'}`;
  sessionStorage.setItem(key, JSON.stringify(snap));
}

function promoteSnapshot(sessionId: string) {
  const pending = sessionStorage.getItem(`${SNAPSHOT_KEY}:__new__`);
  if (!pending) return;
  sessionStorage.setItem(`${SNAPSHOT_KEY}:${sessionId}`, pending);
  sessionStorage.removeItem(`${SNAPSHOT_KEY}:__new__`);
}

retryLast: () => {
  const failedTurnId = streaming?.turnId;
  if (failedTurnId && failedTurnId.startsWith('atrn_') && activeSession?.id) {
    void merchantAgentApi.retryTurn(failedTurnId as AgentTurnId);
    return;
  }
  const snap = lastSubmittedRef.current ?? readSnapshot(activeSession?.id);
  if (!snap) return;
  void sendMessage({
    content: snap.content,
    fileIds: snap.fileIds,
    skillCodes: snap.skillCodes,
    a2uiAction: snap.a2uiAction,
    reuseClientRequestId: snap.clientRequestId,
    connectorIds: snap.connectorIds,
    thinkingMode: snap.thinkingMode,
    webSearchMode: snap.webSearchMode,
    attachmentMetas: snap.attachmentMetas,
    suppressOptimisticBubble: true,
  });
},
```

`sendMessage` 在收到 `reuseClientRequestId` 时必须使用该值，并使用覆盖参数中的连接器、模式和附件时长，不得回落到当前草稿，也不得再调用 `makeClientKey('msg')`。重试沿用首次省略规则：无技能不传技能字段，自动连接器不传连接器字段。自定义空选必须显式传空数组。

服务端 `agent.service.ts` 先锁定 Thread，再用 `findTurnByClientRequestId` 查找。查找发生在熔断、归档、积分、附件、A2UI 守卫和并发门禁之前。已受理 Turn 直接比较意图并返回原回执。`blocked` / `creditBlocked` 占位回执不算已受理：门禁恢复后把该占位提升为真正排队，不得返回占位成功，也不得因占位选项冲突。

```ts
if (existing) {
  if (isPlaceholderTurn(existing)) {
    // 占位回执不算已受理。调用方在门禁通过后提升该 Turn，不得在这里返回成功回执。
    return { kind: 'placeholder', turn: existing };
  }
  const hit = findMatchedSegment(existing, input.clientRequestId);
  const sameSegment = hit
    ? hit.content === input.content && sameFileIds(hit.fileIds, input.fileIds)
    : false;
  const isPrimary = existing.clientRequestId === input.clientRequestId;
  const normalized = normalizeModesLikeFirstAccept(input);
  const sameOptions = !isPrimary || sameStableExecutionOptions(existing.executionOptionsJson, normalized);
  // sameStableExecutionOptions 只比较 a2uiAction、selectedSkillCodes、selectedConnectorIds、thinkingMode、webSearchMode。
  // thinkingMode / webSearchMode 先按首次受理规则归一化。技能缺省与空数组等价。
  // 连接器缺省表示 AUTO，显式空数组表示 CUSTOM 空选，二者不同。忽略 traceparent、entitlements、blocked、creditBlocked。
  if (!hit || !sameSegment || !sameOptions) {
    throw AppError.conflict('同一请求身份对应了不同的发送内容', 'AGENT_TURN_REQUEST_CONFLICT');
  }
  return toReceipt(existing, existing.clientRequestId !== input.clientRequestId);
}
```

## 7. 生产者对照

| 现位置 | 现写法 | 本次改为 |
| ------ | ------ | -------- |
| `queue-registry.ts` `enqueue` | `jobId = sanitize(idempotencyKey)` | `jobId = buildBullMqJobId(tenant, jobName, deliveryId)` |
| `queue-registry.ts` 手动触发 / 死信重放 | 旧信封 | 补 `deliveryId`，每次新投递身份 |
| `worker-host.ts` | 校验失败回退 Cron 模板，解析在 `try` 外 | 仅 `__scheduled === true` 才补信封；坏信封入 DLQ |
| `kb-handlers.ts` 满槽 | `` `${idempotencyKey}:delay:${Date.now()}` `` | 业务键不变，新 `deliveryId`，租户取自信封 |
| `kb-handlers.ts` 漏投补扫 | 只带 `storageFileId` | 版本业务键，新投递身份，读重放表 |
| `proactive/sweep.handler.ts` | 窗口业务键 | 稳定投递身份 |
| `proactive/execute.handler.ts` | `` retryKey = `${idempotencyKey}_requeue_${Date.now()}` `` | 业务键不变，新 `deliveryId` |
| `kb-management.service.ts` 创建 / 问答 / 覆盖 / 重跑 | 多套键，重跑不带原文 | 版本业务键；首次稳定投递，重跑新投递并读重放表 |
| `kb-management.service.ts` / `kb-reindex.service.ts` 清理 | 三条不同清理键 | 保持三条业务身份；读不到成功状态就换新投递身份 |
| `kb-reindex.service.ts` 执行 | `FAILED` 直接返回；槽成员 `kb_reindex:{id}` | 同投递重试或新投递读到 `FAILED` 都先恢复可执行态；`executeReindexJob` 增加 `jobId` 参数；槽成员改为 `jobId` |
| `api/app.ts` / `job-worker/worker-app.ts` / `agent-worker/server.ts` 轮询 | 时间戳新键 | 业务键 `poll:{asyncJobId}`，每次新投递身份 |
| `model-runtime-webhook.routes.ts` | 唤醒键 | 业务键 `webhook:{asyncJobId}`，每次新投递身份 |
| Cron 模板 | Worker 补旧信封 | Worker 补 `deliveryId` |
| `useWorkbenchController.ts` 重试 | 无 `atrn_` 时转调 `sendMessage` 并换新键 | 复用快照中的 `clientRequestId` 和完整意图 |

审查时按上表核对全部生产者，不允许留下第三阶段迁移清单。
