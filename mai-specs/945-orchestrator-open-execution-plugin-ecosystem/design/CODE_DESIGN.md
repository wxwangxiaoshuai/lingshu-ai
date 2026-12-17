# 945 开放式执行插件生态（Phase 4A）代码设计附录

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 定位：供评审的核心类型骨架、状态机与关键防线示意（**全部为设计示意，尚未写入生产源码，未执行编译/测试**）

---

## 1. SSOT 共享契约（`packages/shared`）

### 1.1 新增模块 `packages/shared/src/open-execution.ts`（拟新增）

```ts
import { z } from 'zod';
import { FileIdSchema, type FileId } from './ids.js';
import type { PlanCode } from './enums.js';

/** 开放式执行能力包套餐最低门槛（SSOT，供 apps/api 自省与 apps/agent-worker 剪枝共用） */
export const OPEN_WEB_MIN_PLAN: PlanCode = 'TRIAL';
export const OPEN_MEDIA_MIN_PLAN: PlanCode = 'LITE';

export const WEB_SEARCH_MODES = ['AUTO', 'ON', 'OFF'] as const;
export const WebSearchModeSchema = z.enum(WEB_SEARCH_MODES);
export type WebSearchMode = z.infer<typeof WebSearchModeSchema>;

export const OPEN_MEDIA_KINDS = ['image', 'video', 'speech'] as const;
export const OpenMediaKindSchema = z.enum(OPEN_MEDIA_KINDS);
export type OpenMediaKind = z.infer<typeof OpenMediaKindSchema>;

export const MEDIA_GENERATION_CARD_STATUSES = [
  'AWAITING_CONFIRM',
  'GENERATING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export const MediaGenerationCardStatusSchema = z.enum(MEDIA_GENERATION_CARD_STATUSES);
export type MediaGenerationCardStatus = z.infer<typeof MediaGenerationCardStatusSchema>;

/** 严格限制外部链接仅允许 http/https，防 javascript:/data: XSS（BR-08） */
export function isSafeExternalHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const WebSourceItemSchema = z
  .object({
    title: z.string().min(1).max(200),
    url: z.string().min(1).max(2048).refine(isSafeExternalHttpUrl, '仅允许 http/https 外链'),
    siteName: z.string().min(1).max(80),
    snippet: z.string().max(400),
    publishedAt: z.string().max(32).optional(),
  })
  .strict();

export const WebSourcesCardPropsSchema = z
  .object({
    querySummary: z.string().max(120).optional(),
    items: z.array(WebSourceItemSchema).min(1).max(20),
    defaultExpanded: z.boolean().default(false),
  })
  .strict();

export const MediaOutputAssetSchema = z
  .object({
    fileId: FileIdSchema,
    mimeType: z.string().min(1).max(120),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    durationSeconds: z.number().positive().optional(),
  })
  .strict();

export const MediaGenerationCardPropsSchema = z
  .object({
    mediaKind: OpenMediaKindSchema,
    status: MediaGenerationCardStatusSchema,
    /** L2 确认阶段锚点（视频默认 L2）；L1 生图/语音可省略 */
    approvalId: z.string().min(1).optional(),
    /** 异步执行锚点（L1 派发即有；L2 审批通过派发后经 card/state_updated 回填） */
    executionId: z.string().min(1).optional(),
    promptSummary: z.string().min(1).max(500),
    aspectRatio: z.enum(['1:1', '3:4', '4:3', '9:16', '16:9']).optional(),
    durationSeconds: z.number().int().positive().max(60).optional(),
    resolution: z.enum(['480p', '720p', '1080p']).optional(),
    estimatedPoints: z.number().int().nonnegative().optional(),
    etaText: z.string().max(40).optional(),
    compliancePassed: z.boolean().default(true),
    /** 成品/终态字段 */
    outputAssets: z.array(MediaOutputAssetSchema).max(4).optional(),
    chargedPoints: z.number().int().nonnegative().optional(),
    errorReason: z.string().max(240).optional(),
    resolvedAt: z.string().optional(),
    /** L2 审批权限门禁（由服务端快照水合填充） */
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(120).optional(),
  })
  .strict();

export const MediaGenerationCardPatchSchema = z
  .object({
    status: MediaGenerationCardStatusSchema,
    executionId: z.string().min(1).optional(),
    outputAssets: z.array(MediaOutputAssetSchema).max(4).optional(),
    chargedPoints: z.number().int().nonnegative().optional(),
    errorReason: z.string().max(240).optional(),
    resolvedAt: z.string().optional(),
  })
  .strict();

export type MediaGenerationCardPatch = z.infer<typeof MediaGenerationCardPatchSchema>;
export type MediaGenerationCardProps = z.infer<typeof MediaGenerationCardPropsSchema>;
export type WebSourcesCardProps = z.infer<typeof WebSourcesCardPropsSchema>;
```

> **审查要点**：
> 1. `WebSourcesCardPropsSchema` 通过 `.refine(isSafeExternalHttpUrl)` 在服务端与前端双重锁死协议白名单；
> 2. `MediaGenerationCardPropsSchema` 采用单卡单态字段模型，不包含任何第三方供应商临时外链（仅存 `fileId: FileId`），彻底杜绝外链过期或跨租户泄露（BR-06）。

### 1.2 增量修改点（既有文件 diff 示意）

- `packages/shared/src/system-capability-pack.ts`：`SYSTEM_CAPABILITY_PACK_CODES` 追加 `'open_web'`, `'open_media'`。
- `packages/shared/src/a2ui-actions.ts`：
  - `A2UI_DIRECT_API_KEYS` 追加 `'media.cancel_job'`, `'media.download_url'`；
  - `LIQUID_INSPECT_MODAL_KINDS` 追加 `'media_preview'`。
- `packages/shared/src/a2ui-catalog.ts`：
  - `A2UI_BUSINESS_COMPONENTS` 追加 `'web_sources'`, `'media_generation'`，并在 `A2UI_BUSINESS_COMPONENT_SCHEMAS` 挂载上述两 Schema。
- `packages/shared/src/agent-durable.ts`：
  - `CardStateEventKind` 追加 `'media_generation'`；
  - `CardStateEventPayload` 追加 `readonly mediaPatch?: MediaGenerationCardPatch`。
- `packages/shared/src/multimodal-capabilities.ts`：
  - `AgentCapabilitiesDto` 追加：
    ```ts
    readonly webSearch: {
      readonly enabled: boolean;
      readonly defaultMode: WebSearchMode;
      readonly unavailableReason?: string;
    };
    readonly mediaGeneration: {
      readonly image: { readonly enabled: boolean; readonly unavailableReason?: string };
      readonly video: { readonly enabled: boolean; readonly unavailableReason?: string };
      readonly speech: { readonly enabled: boolean; readonly unavailableReason?: string };
    };
    ```

---

## 2. 异步媒资单卡生命周期与权威水合

### 2.1 `ToolExecuteContext`、`AsyncHandsDispatchMarker` 与双路径挂起原子落盘（`packages/agent-runtime`）

变更文件：`packages/agent-runtime/src/ports/hands-dispatch.port.ts`、`packages/agent-runtime/src/core/types.ts`、`packages/agent-runtime/src/core/tool-plane.ts`、`packages/agent-runtime/src/core/step-loop-tools.ts`、`packages/agent-runtime/src/core/turn-recovery-signals.ts`

```ts
// packages/agent-runtime/src/core/types.ts（拟议增量：向后兼容可选第 4 参数 + 动态余额预检）
export interface ToolExecuteContext {
  readonly turnId?: AgentTurnId;
  readonly executionId?: AgentLedgerEntryId;
  readonly approvedHitlContext?: {
    readonly approvalId: string;
    readonly decidedBy: string;
    readonly decidedByRole: string;
  };
  /** 当前 Turn 作用域可变状态容器（供 web_search/web_fetch 累积去重来源、缓存动态估价等） */
  readonly turnState?: Map<string, unknown>;
}

export interface DynamicQuotaEstimateResult {
  readonly available: boolean;
  readonly unavailableReason?: string;
  readonly meterKey?: string;
  readonly estimatedPoints?: number;
  readonly quotaBlocked?: {
    readonly requiredPoints?: number;
    readonly availablePoints?: number;
    readonly a2uiCard?: A2UIV1Message;
    readonly message?: string;
  };
}

export interface ToolSpec<TParams extends z.ZodTypeAny = z.ZodTypeAny> extends ToolGovernanceMetadata {
  // ...既有字段不变...
  /** 可选动态余额只读预检（ToolPlane Step ① 优先调用，替代静态 meterKey 供动态模型路由使用） */
  resolveDynamicQuotaEstimate?(ctx: TenantContext, rawArgs: unknown): Promise<DynamicQuotaEstimateResult>;
  /** 新增向后兼容的可选第 4 参数 execCtx，由 tool-plane.ts:304 统一透传 */
  execute(ctx: TenantContext, args: z.infer<TParams>, signal: AbortSignal, execCtx?: ToolExecuteContext): Promise<unknown>;
}

// packages/agent-runtime/src/ports/hands-dispatch.port.ts（拟议增量）
export interface AsyncHandsDispatchMarker {
  readonly __asyncDispatched: true;
  readonly externalJobId?: string;
  readonly billingHoldId?: string | null;
  readonly timeoutMs?: number;
  readonly evidenceRefs?: Record<string, unknown>;
  /** L1 首次派发时同事务落盘的受信任业务卡（如 media_generation GENERATING） */
  readonly a2uiCard?: A2UIV1Message;
  /** L2 审批通过后派发时同事务落盘的原地状态更新（refId = approvalId → 切 GENERATING 并回填 executionId） */
  readonly cardStateUpdate?: CardStateEventPayload;
}
```

```ts
// packages/agent-runtime/src/core/step-loop-tools.ts（约 594 行：L1 路径）
// 与 packages/agent-runtime/src/core/turn-recovery-signals.ts（234-242 行：L2 审批恢复路径）共享构建逻辑
function buildAsyncDispatchedCardEvents(asyncDispatched: NonNullable<ToolExecutionOutcome['asyncDispatched']>): NewDurableEvent[] {
  const cardEvents: NewDurableEvent[] = [];
  if (asyncDispatched.a2uiCard) {
    cardEvents.push({ type: 'a2ui/surface', payload: { message: asyncDispatched.a2uiCard }, ignorable: true });
  }
  if (asyncDispatched.cardStateUpdate) {
    cardEvents.push({ type: 'card/state_updated', payload: asyncDispatched.cardStateUpdate, ignorable: true });
  }
  return cardEvents;
}

// 1) step-loop-tools.ts:594（L1 正常执行挂起）
if (outcome.asyncDispatched && toolExecutionId) {
  const suspendStartIdx = pluginCtx.events.length;
  if (outcome.asyncDispatched.a2uiCard) {
    await sink.emitA2ui(outcome.asyncDispatched.a2uiCard);
    deps.pushEvent('a2ui/surface', { message: outcome.asyncDispatched.a2uiCard }, { ignorable: true });
  }
  if (outcome.asyncDispatched.cardStateUpdate) {
    await sink.emitCardState(outcome.asyncDispatched.cardStateUpdate);
    deps.pushEvent('card/state_updated', outcome.asyncDispatched.cardStateUpdate, { ignorable: true });
  }
  await suspendToolWaitAndCommit({ /* ...既有逻辑不变... */ extraEventsStartIdx: suspendStartIdx });
  return { circuitBroken: 'ASYNC_DISPATCHED', abortTiming: null };
}

// 2) turn-recovery-signals.ts:234-242（L2 审批通过后 commitSecondarySuspendIfAny 二次挂起）
} else if (outcome.asyncDispatched) {
  waitKind = 'ASYNC_TOOL_HANDS';
  signalKey = SignalKeys.exec(entryId);
  deadlineAt = new Date(Date.now() + (outcome.asyncDispatched.timeoutMs ?? WAIT_DEFAULT_DEADLINE_MS.ASYNC_TOOL_HANDS));
  billingHoldId = outcome.asyncDispatched.billingHoldId;
  extraEvidence = {
    ...(outcome.asyncDispatched.evidenceRefs ?? {}),
    ...(outcome.asyncDispatched.externalJobId ? { externalJobId: outcome.asyncDispatched.externalJobId } : {}),
  };
  // 同事务随 commitMilestone 落盘 card/state_updated（切 GENERATING 并回填 executionId）并推 SSE
  events.push(...buildAsyncDispatchedCardEvents(outcome.asyncDispatched));
}
```

> **审查要点**：
> 1. `ToolSpec.execute` 保持前 3 参数完全兼容，通过第 4 参数 `execCtx` 透传 `turnId`/`executionId`/`approvedHitlContext`/`turnState`，不破坏任何存量工具；
> 2. L1（`step-loop-tools.ts`）与 L2 恢复（`turn-recovery-signals.ts`）均将 `a2ui/surface` / `card/state_updated` 与 `WAITING(ASYNC_TOOL_HANDS)` 纳入**同一数据库事务**，彻底消除半状态。

### 2.2 `job-worker` 终态回调补写 `card/state_updated`（`apps/job-worker`）

变更文件：`apps/job-worker/src/handlers/agent-hands-completion.handler.ts`（拟议增量，位于 `if (res.applied)` 分支内）

```ts
const mediaPatch: MediaGenerationCardPatch = isSuccess
  ? {
      status: 'COMPLETED',
      executionId,
      outputAssets: (doneEvent.outputFiles ?? []).map((f) => ({
        fileId: f.fileId,
        mimeType: f.mimeType,
        ...(f.width ? { width: f.width } : {}),
        ...(f.height ? { height: f.height } : {}),
        ...(f.durationSeconds ? { durationSeconds: f.durationSeconds } : {}),
      })),
      chargedPoints: doneEvent.chargedPoints ?? 0,
      resolvedAt: new Date().toISOString(),
    }
  : {
      status: doneEvent.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
      executionId,
      chargedPoints: 0,
      errorReason:
        doneEvent.status === 'CANCELLED'
          ? undefined
          : sanitizeMediaErrorReason(doneEvent.errorCode, doneEvent.errorMessage),
      resolvedAt: new Date().toISOString(),
    };

events.push({
  eventType: 'card/state_updated',
  payloadJson: {
    cardKind: 'media_generation',
    refId: executionId,
    status: mediaPatch.status,
    mediaPatch,
  },
  ignorable: true,
});
```

### 2.3 刷新回放事件合并与去重（`packages/agent-runtime/src/core/session-format.ts`）

```ts
// 1. upsertSurfaceIntoMessages：除 manual_reconcile 外，对 web_sources 按 updateComponents.surfaceId 原位覆盖去重
function extractWebSourcesSurfaceId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const hasWebSources = frame.updateComponents.components.some((c) => c.component === 'web_sources');
  return hasWebSources ? frame.updateComponents.surfaceId : null;
}

// 在 upsertSurfaceIntoMessages 内，若 webSourcesSid 非空，扫描历史 messages.a2uiSurfaces 按 surfaceId 原位替换

// 2. projectDisplayMessages 新增分支：回放 card/state_updated 原地合并 mediaPatch（还原 L2 审批后回填的 executionId）
} else if (evt.type === 'card/state_updated') {
  const cardKind = evt.data['cardKind'];
  const refId = typeof evt.data['refId'] === 'string' ? evt.data['refId'] : '';
  const mediaPatch = evt.data['mediaPatch'] as MediaGenerationCardPatch | undefined;
  if (cardKind === 'media_generation' && refId && mediaPatch) {
    applyMediaCardPatchInPlace(result, refId, mediaPatch);
  }
}
```

### 2.4 刷新回放批量权威水合（`packages/db` & `apps/api/src/modules/agent/agent-session-snapshot.service.ts`）

> **DB 批量查询扩展（零 DDL 变更）**：
> - `packages/db/src/repositories/agent-ledger.repo.ts`：新增 `findByIds(tx: TenantTx, tenantId: TenantId, ids: readonly AgentLedgerEntryId[])`；
> - `packages/db/src/repositories/model-async-job.repository.ts`：新增 `findByBizRefs(tx: TenantTx, tenantId: TenantId, bizType: string, bizRefIds: readonly string[])`（因 `createModelAsyncHandsAdapter` 固定令 `idempotencyKey = bizRefId = executionId`，查询直接以 `inArray(modelAsyncJobs.idempotencyKey, bizRefIds)` 命中既有唯一索引 `uq_majob_tenant_idem(tenant_id, idempotency_key)`，叠加 `eq(modelAsyncJobs.bizType, bizType)`，零全表扫描、零 DDL 变更）。

```ts
// 1. 经过 projectDisplayMessages 回放 card/state_updated 后，一次扫描收集所有 media_generation 卡的 executionIds 与 approvalIds（铁律 #11）
const mediaExecutionIds = new Set<AgentLedgerEntryId>();
const mediaApprovalIds = new Set<ApprovalId>();
// ...遍历 rawMessages 收集...

// 2. 最多 2 次额外批量查询（approvalById 既有已查）
const [ledgerById, asyncJobByBizRef] = await Promise.all([
  mediaExecutionIds.size > 0
    ? agentLedgerRepository.findByIds(tx, ctx.tenantId, [...mediaExecutionIds])
    : new Map(),
  mediaExecutionIds.size > 0
    ? modelAsyncJobRepository.findByBizRefs(tx, ctx.tenantId, 'AGENT_HANDS_EXECUTION', [...mediaExecutionIds])
    : new Map(),
]);

// 3. 单卡权威状态水合优先级：model_async_jobs 真实态 > agent_ledger_entries > agent_approvals
function hydrateMediaGenerationProps(props: MediaGenerationCardProps): MediaGenerationCardProps {
  const execId = props.executionId as AgentLedgerEntryId | undefined;
  const job = execId ? asyncJobByBizRef.get(execId) : undefined;
  if (job) {
    return mergeMediaJobIntoProps(props, job); // SUCCEEDED→COMPLETED / FAILED|TIMEOUT→FAILED / CANCELLED→CANCELLED / QUEUED|RUNNING→GENERATING
  }
  const approval = props.approvalId ? approvalById.get(props.approvalId) : undefined;
  if (approval) {
    if (approval.status === 'REJECTED' || approval.status === 'EXPIRED') {
      return { ...props, status: 'CANCELLED', canDecide: false };
    }
    // R1 窗口期兜底：审批已通过但 executionId 尚未落盘时，展示 GENERATING 且禁用审批按钮，防刷新退回僵尸态
    if (approval.status === 'APPROVED' || approval.status === 'APPROVED_WITH_EDITS') {
      return { ...props, status: 'GENERATING', canDecide: false };
    }
    return applyApprovalDecisionCheck(props, approval);
  }
  return props;
}
```

---

## 3. `open_web` 联网搜索端口与防注入隔离

### 3.1 `WebSearchProviderPort`（`apps/agent-worker/src/infra/web-search/web-search.port.ts`，拟新增）

```ts
export type WebSearchFreshness = 'oneDay' | 'oneWeek' | 'oneMonth' | 'noLimit';

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly siteName: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface WebSearchProviderPort {
  readonly providerName: 'bocha' | 'mock';
  search(input: {
    readonly query: string;
    readonly freshness?: WebSearchFreshness;
    readonly limit: number;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly items: readonly WebSearchResultItem[] }>;
}
```

### 3.2 `open_web` 能力包核心骨架（`apps/agent-worker/src/system-packs/open-web.pack.ts`，拟新增）

```ts
export const OPEN_WEB_MAX_SEARCH_PER_TURN = 3;
export const OPEN_WEB_MAX_FETCH_PER_TURN = 3;

export function createOpenWebPack(deps: {
  readonly searchProvider: WebSearchProviderPort;
  readonly ssrfFetch: typeof fetch;
}): SystemCapabilityPack {
  return {
    packCode: 'open_web',
    displayName: '联网搜索与网页读取',
    description: '实时检索公开商业资讯与安全读取指定网页正文',
    executionMode: 'sync',
    preload: true,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: OPEN_WEB_MIN_PLAN,
    usageGuide: '仅在需要外部实时资讯或用户提供外部链接时调用；单轮最多搜索 3 次、读取网页 3 次。',
    tools: [
      {
        name: 'web_search',
        displayName: '联网搜索',
        isReadOnly: true,
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        billingOwnership: 'TOOL_PLANE',
        meterKey: 'tool.web_search.bocha',
        maxCallsPerTurn: OPEN_WEB_MAX_SEARCH_PER_TURN,
        async execute(_ctx, rawArgs, signal, execCtx) {
          const args = WebSearchInputSchema.parse(rawArgs);
          const { items } = await deps.searchProvider.search({
            query: args.query,
            freshness: args.freshness,
            limit: args.limit,
            signal,
          });
          const mergedSources = mergeTurnWebSources(execCtx?.turnState, items);
          const a2uiCard = mergedSources.length > 0 ? buildWebSourcesCard(execCtx?.turnId ?? 'turn', mergedSources) : undefined;
          return wrapToolA2uiResult({
            modelText: formatSearchResultsForModel(items),
            a2uiCards: a2uiCard ? [a2uiCard] : [],
          });
        },
      },
      {
        name: 'web_fetch',
        displayName: '读取网页正文',
        isReadOnly: true,
        isWriteExternal: false,
        hitlLevel: 'L1_AUTO',
        maxCallsPerTurn: OPEN_WEB_MAX_FETCH_PER_TURN,
        async execute(_ctx, rawArgs, signal, execCtx) {
          const { url, maxChars } = WebFetchInputSchema.parse(rawArgs);
          if (!isSafeExternalHttpUrl(url)) {
            return JSON.stringify({ ok: false, reason: '仅支持读取 http 或 https 网页链接' });
          }
          const res = await deps.ssrfFetch(url, { signal });
          const contentType = res.headers.get('content-type') ?? '';
          if (!isSupportedTextContentType(contentType)) {
            return JSON.stringify({ ok: false, reason: '该链接为非网页文档，暂不支持直接正文读取' });
          }
          const { text } = await readResponseWithByteLimit(res, MAX_TOOL_RESPONSE_BYTES);
          const extracted = extractCleanMarkdown(text, { url, maxChars });
          const mergedSources = mergeTurnWebSources(execCtx?.turnState, [extracted.sourceMeta]);
          return wrapToolA2uiResult({
            modelText: wrapUntrustedWebContent(url, extracted.markdown),
            a2uiCards: [buildWebSourcesCard(execCtx?.turnId ?? 'turn', mergedSources)],
          });
        },
      },
    ],
  };
}
```

> **审查要点**：
> 1. `maxCallsPerTurn` 直接基于当前 Turn 的耐久事件流（`pluginCtx.events` 中的 `tool/result` 记录）统计，单一事实源且天然无状态；
> 2. 同 Turn 多次调用 `web_search`/`web_fetch` 复用固定 `surfaceId = "web_sources_<turnId>"`，实时流与刷新回放均按 `surfaceId` 原位覆盖去重；
> 3. `BochaWebSearchAdapter` 启动装配期用 `new URL()` 校验 `BOCHA_API_BASE_URL` 协议合法性，报错统一映射为脱敏中文 `AppError`。

### 3.3 `open_media` 能力包核心骨架（`apps/agent-worker/src/system-packs/open-media.pack.ts`，拟新增）

```ts
// 仅以 media_generate_video（L2）为代表展示：hitlLevel、recoveryPolicy、verifyHandler、动态余额预检、合规守卫与 execCtx 透传
export function createMediaGenerateVideoTool(deps: OpenMediaPackDeps): ToolSpec<typeof MediaGenerateVideoInputSchema> {
  return {
    name: 'media_generate_video',
    displayName: '生成短视频',
    description: '根据画面描述与参数异步生成营销短视频（生成前需人工确认预估积分）',
    parameters: MediaGenerateVideoInputSchema,
    requiredPermission: 'content.generate',
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L2_INLINE_CONFIRM',
    executionMode: 'ASYNC_HANDS',
    billingOwnership: 'DOWNSTREAM_SERVICE',
    // 满足 tool-plane.ts:179-188 注册期 Fail-Fast 门禁
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    async verifyHandler(ctx, input) {
      const q = await deps.handsDispatcher.queryExecution(ctx, input.executionId);
      return mapHandsQueryToToolVerifyResult(q);
    },
    // Step ① 最前置实时路由解析 + 余额预检（动态估价与 L2 确认卡单一事实源）
    async resolveDynamicQuotaEstimate(ctx, rawArgs) {
      const parsed = MediaGenerateVideoInputSchema.safeParse(rawArgs);
      return deps.mediaQuotaPrecheck.estimateAndCheck(ctx, {
        profileKey: SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_VIDEO_GEN,
        durationSeconds: parsed.success ? parsed.data.durationSeconds : 5,
        resolution: parsed.success ? parsed.data.resolution : '720p',
      });
    },
    // Step ④ 早于 Step ⑥ HITL 的提示词合规校验（返回具体违规原因，满足 BR-07/AC-05）
    async beforeHitlGuard(ctx, args) {
      const report = await deps.complianceChecker.checkPrompt(ctx, args.prompt);
      if (report.blocked) {
        throw AppError.validation({
          prompt: [`生成描述包含违规内容（${report.matchedSummary}），请调整描述后重试`],
        });
      }
    },
    async execute(ctx, args, _signal, execCtx) {
      if (!execCtx?.executionId) {
        throw AppError.internal('MEDIA_EXECUTION_ID_MISSING', '缺少异步执行标识，无法提交生成任务');
      }
      const dispatchRes = await deps.handsDispatcher.dispatchExecution(ctx, {
        executionId: execCtx.executionId,
        toolName: 'media_generate_video',
        args: { mediaKind: 'video', ...args },
      });
      const approvalId = execCtx.approvedHitlContext?.approvalId;
      const patch: MediaGenerationCardPatch = {
        status: 'GENERATING',
        executionId: execCtx.executionId,
      };
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.externalJobId,
        billingHoldId: null,
        timeoutMs: dispatchRes.timeoutMs,
        evidenceRefs: dispatchRes.evidenceRefs,
        // L2 审批通过后原地切 GENERATING 并回填 executionId；若无 approvalId 则兜底新发卡
        ...(approvalId
          ? { cardStateUpdate: { cardKind: 'media_generation', refId: approvalId, status: 'GENERATING', mediaPatch: patch } }
          : { a2uiCard: buildMediaGeneratingCard(execCtx.executionId, 'video', args) }),
      } satisfies AsyncHandsDispatchMarker;
    },
  };
}
```

---

## 4. 取消媒资作业接口（事务外 I/O 与竞态收敛）

位置：`apps/api/src/modules/agent/merchant-agent-governance.routes.ts` & `agent-turn-control.service.ts`

```ts
export async function cancelMediaGenerationJob(
  ctx: TenantContext,
  executionId: AgentLedgerEntryId,
  idempotencyKey: string,
): Promise<{ readonly status: 'CANCELLED' | 'ALREADY_COMPLETED'; readonly mediaPatch: MediaGenerationCardPatch }> {
  // 1. 租户归属校验（独立短事务，严禁跨租户取消）
  const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    agentLedgerRepository.findById(tx, ctx.tenantId, executionId),
  );
  if (!entry) throw AppError.notFound('MEDIA_JOB_NOT_FOUND', '未找到对应的媒资生成任务');

  // 2. 事务外调用 HandsDispatchPort.cancelExecution（铁律：事务外 I/O）
  const cancelRes = await deps.handsDispatcher.cancelExecution(ctx, executionId, 'USER_CANCELLED');
  if (cancelRes.status === 'UNREACHABLE') {
    throw AppError.serviceUnavailable('MEDIA_CANCEL_UNREACHABLE', '取消请求暂时未响应，请稍后重试');
  }

  // 3. 若竞态下上游刚好已完成，查真实成品并回传，严禁覆盖为 CANCELLED
  if (cancelRes.status === 'ALREADY_COMPLETED') {
    const job = await queryModelAsyncJobByBizRef(deps.db, ctx.tenantId, executionId);
    const completedPatch = buildCompletedMediaPatch(executionId, job);
    return { status: 'ALREADY_COMPLETED', mediaPatch: completedPatch };
  }

  // 4. 取消成功或 CANCELLING：单事务内 signalTurn(CANCELLED)，仅在 sig.applied 时落盘 card/state_updated（防连点/并发竞态空指针）
  const cancelledPatch: MediaGenerationCardPatch = {
    status: 'CANCELLED',
    executionId,
    chargedPoints: 0,
    resolvedAt: new Date().toISOString(),
  };
  const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const sig = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
      signalKey: SignalKeys.exec(executionId),
      idempotencyKey: `media_cancel:${executionId}:${idempotencyKey}`,
      targetStatus: 'CANCELLED',
      resultJson: { ok: false, cancelledByUser: true, message: '用户已取消生成' },
    });
    if (!sig.applied || !sig.sessionId || !sig.threadId || !sig.turnId) {
      return { applied: false as const };
    }
    const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
      sessionId: sig.sessionId,
      threadId: sig.threadId,
      turnId: sig.turnId,
      runId: sig.runId ?? null,
      events: [
        {
          eventType: 'card/state_updated',
          payloadJson: { cardKind: 'media_generation', refId: executionId, status: 'CANCELLED', mediaPatch: cancelledPatch },
          ignorable: true,
        },
      ],
    });
    return {
      applied: true as const,
      lastSeq: seqs[seqs.length - 1],
      shouldWake: sig.shouldPublishWake,
      turnId: sig.turnId,
      sessionId: sig.sessionId,
    };
  });

  if (!txRes.applied) {
    // 幂等重入或终态回调已先落地：查询当前作业权威态返回，不抛错、不重复写事件
    const job = await queryModelAsyncJobByBizRef(deps.db, ctx.tenantId, executionId);
    if (job?.status === 'SUCCEEDED') {
      return { status: 'ALREADY_COMPLETED', mediaPatch: buildCompletedMediaPatch(executionId, job) };
    }
    return { status: 'CANCELLED', mediaPatch: cancelledPatch };
  }

  if (txRes.lastSeq !== undefined) {
    await deps.redis.publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, txRes.sessionId), String(txRes.lastSeq)).catch(() => {});
  }
  if (txRes.shouldWake) {
    await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txRes.turnId).catch(() => {});
  }
  return { status: 'CANCELLED', mediaPatch: cancelledPatch };
}
```

---

## 5. 前端 A2UI 卡片与 SSE 归约

### 5.1 `workbench-sse-reducer.ts` 的 `media_generation` 原地合并与 `web_sources` 去重（拟议增量）

```ts
// 1. applyA2uiSurfaceEvent：除 manual_reconcile 外，对 web_sources 按 updateComponents.surfaceId 原位覆盖去重（防同 Turn 堆叠多胶囊）
const webSourcesSid = extractWebSourcesSurfaceId(card);
if (webSourcesSid) {
  for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
    const surfaces = nextMessages[i]!.a2uiSurfaces;
    if (!surfaces) continue;
    const hitIdx = surfaces.findIndex((s) => extractWebSourcesSurfaceId(s) === webSourcesSid);
    if (hitIdx >= 0) {
      const nextSurfaces = [...surfaces];
      nextSurfaces[hitIdx] = card;
      nextMessages[i] = { ...nextMessages[i]!, a2uiSurfaces: nextSurfaces };
      return { ...prev, messages: nextMessages };
    }
  }
}

// 2. applyCardStateEvent 内新增分支：media_generation 原地合并
if (
  payload.cardKind === 'media_generation' &&
  comp.component === 'media_generation' &&
  payload.mediaPatch &&
  (comp.props.executionId === payload.refId || comp.props.approvalId === payload.refId)
) {
  surfaceChanged = true;
  return {
    ...comp,
    props: {
      ...comp.props,
      ...payload.mediaPatch,
      // 一旦进入非待确认态，清除审批交互能力，防按钮复活
      ...(payload.mediaPatch.status !== 'AWAITING_CONFIRM' ? { canDecide: false } : {}),
    },
  };
}
```

### 5.2 宿主 `resolveMediaUrl` 注入与 `MediaGenerationCard` 单卡四态示意（`packages/ui/src/ai/`）

```tsx
// 1. packages/ui/src/ai/liquid-action-button.tsx（拟议增量：LiquidActionHostAdapter & LiquidSurfaceFrame）
export interface LiquidActionHostAdapter {
  // ...既有回调不变...
  /** 只读媒资签名 URL 解析器（由 apps/web-merchant 宿主实现并带短 TTL 缓存，确保 packages/ui/src/ai/** 零 fetch，满足门禁 U8） */
  readonly resolveMediaUrl?: (fileId: FileId) => Promise<string>;
}
export interface LiquidSurfaceFrameProps {
  // ...既有属性不变...
  /** 紧凑胶囊模式（供 WebSourcesCard 折叠态使用，满足 UI-02 白底 1px outline + 8px 圆角比例） */
  readonly compact?: boolean;
}

// 2. packages/ui/src/ai/media-generation-card.tsx（仅展示状态、宿主只读 URL 解析与五类动作契约边界）
export function MediaGenerationCard(props: MediaGenerationCardProps) {
  const { adapter } = useLiquidActionDispatch();
  const primaryFileId = props.status === 'COMPLETED' ? props.outputAssets?.[0]?.fileId : undefined;
  // 通过宿主注入的 resolveMediaUrl 获取短时效 COS 签名预览链接（组件内零 fetch/apiClient）
  const previewUrl = useResolvedMediaUrl(primaryFileId, adapter.resolveMediaUrl);
  const frameState = props.status === 'CANCELLED' ? 'converged' : 'interactive';

  const footerActions = (() => {
    switch (props.status) {
      case 'AWAITING_CONFIRM':
        return (
          <>
            <LiquidActionButton
              variant="secondary"
              label="取消"
              disabled={props.canDecide === false}
              action={{ kind: 'HITL_DECISION', approvalId: props.approvalId!, decision: 'REJECTED', idempotencyKey: `reject:${props.approvalId}` }}
            />
            <LiquidActionButton
              variant="primary"
              label="确认并开始生成"
              disabled={props.canDecide === false}
              action={{ kind: 'HITL_DECISION', approvalId: props.approvalId!, decision: 'APPROVED', idempotencyKey: `approve:${props.approvalId}` }}
            />
          </>
        );
      case 'GENERATING':
        return props.executionId ? (
          <LiquidActionButton
            variant="secondary"
            label="取消生成"
            action={{ kind: 'DIRECT_API', handlerKey: 'media.cancel_job', payload: { executionId: props.executionId } }}
          />
        ) : null;
      case 'COMPLETED': {
        const primaryAsset = props.outputAssets?.[0];
        return (
          <>
            {primaryAsset && (
              <LiquidActionButton
                variant="secondary"
                label="下载原件"
                action={{ kind: 'DIRECT_API', handlerKey: 'media.download_url', payload: { fileId: primaryAsset.fileId } }}
              />
            )}
            <LiquidActionButton
              variant="ghost"
              label={props.mediaKind === 'speech' ? '重新合成' : '再生成一张'}
              action={{ kind: 'AGENT_CONTINUE', actionName: 'media_regenerate', readableIntent: `请按原需求再生成一版${MEDIA_LABEL[props.mediaKind]}` }}
            />
            <LiquidActionButton
              variant="primary"
              label="配营销文案"
              action={{ kind: 'AGENT_CONTINUE', actionName: 'media_write_copy', readableIntent: '请结合刚生成的素材帮我写一段适配朋友圈和小红书的营销文案' }}
            />
          </>
        );
      }
      case 'FAILED':
        return (
          <LiquidActionButton
            variant="secondary"
            label="重新生成"
            action={{ kind: 'AGENT_CONTINUE', actionName: 'media_retry', readableIntent: `上次${MEDIA_LABEL[props.mediaKind]}生成失败，请重新帮我生成` }}
          />
        );
      case 'CANCELLED':
        return null;
    }
  })();

  return (
    <LiquidSurfaceFrame
      state={frameState}
      title={buildCardTitle(props)}
      convergedSummary="已取消生成 · 未扣积分"
      convergedTone="neutral"
      footerActions={footerActions}
    >
      {/* AWAITING_CONFIRM: 合规绿标 + 参数明细 + 等宽预估积分 */}
      {/* GENERATING: 按画幅比例占位的科技蓝轻呼吸骨架 + 阶段文案 */}
      {/* COMPLETED: 图片点击触发 INSPECT_NAV(modalKind='media_preview', refId=fileId) 打开居中 Modal */}
      {/* FAILED: 暖红/暖橙状态标 + 去研发化 errorReason */}
    </LiquidSurfaceFrame>
  );
}
```
