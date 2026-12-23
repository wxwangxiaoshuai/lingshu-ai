# 931 一键追爆内容工厂 — 供评审代码设计附录（CODE_DESIGN）

> 本文件为 [TECH_DESIGN.md](TECH_DESIGN.md)（v1.2）的代码设计附录（for review check）。所有代码片段均为**设计示意（未写入生产源码、未运行）**，用于评审模块职责、状态机不变量、事务并发、932/944/946/977/978 精确契约与 1:1 原型 UI 组件契约。
>
> 代码基线：`main @ 8508a78` | 风险分级：**L4**

---

## 1. 共享枚举、套餐权益、946 巡检与 A2UI 契约

- **拟新增**：`packages/shared/src/viral.ts`
- **拟修改**：`packages/billing/src/domain/plans.ts`、`packages/shared/src/proactive-routine.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/system-capability-pack.ts`、`packages/shared/src/subscription.ts`
- **审查重点**：四档套餐配额是否与 BR-01 一致；946 `VIRAL_BENCHMARK_SWEEP` 是否正确归类为 `SCHEDULED` 且豁免 50 积分准入门槛；`/growth → /geo` 与 `/viral` 白名单是否无冲突；A2UI 动作名是否避开 `publish*` 黑名单前缀且 `INSPECT_NAV` 仅传 `routePath`/`modalKind`。

```ts
// [设计示意] packages/shared/src/viral.ts
import { z } from 'zod';

export const VIRAL_SOURCE_TYPES = [
  'MANUAL_LINK', 'MANUAL_IMAGE', 'MANUAL_TEXT',
  'RADAR_KEYWORD', 'RADAR_BENCHMARK', 'GENE_REUSE',
] as const;

export const VIRAL_CONTENT_FORMATS = ['IMAGE_NOTE', 'LIGHT_VIDEO', 'SPOKEN_SCRIPT'] as const;
export const LIGHT_VIDEO_PATHS = ['PHOTO_KEN_BURNS', 'CLIPS_MONTAGE', 'TALKING_HEAD_WRAP'] as const;
export const VIRAL_SENSITIVITIES = ['LOOSE', 'STANDARD', 'STRICT'] as const;

export const VIRAL_BGM_IDS = [
  'bgm_none', 'bgm_rhythm', 'bgm_warm',
  'bgm_knowledge', 'bgm_store_lively', 'bgm_fresh_seed',
] as const;

export const VIRAL_SUBTITLE_STYLES = [
  'sub_clean_stroke', 'sub_warm_highlight', 'sub_white_capsule',
] as const;

export const ViralDraftSectionsSchema = z.object({
  opening: z.string().max(1000),
  body: z.string().max(5000),
  cta: z.string().max(1000),
}).strict();
export type ViralDraftSections = z.infer<typeof ViralDraftSectionsSchema>;

export const ViralPlanEntitlementsSchema = z.object({
  maxKeywords: z.number().int().min(0),
  maxBenchmarkAccounts: z.number().int().min(0),
  sweepCadence: z.enum(['WEEKLY_2', 'DAILY_1', 'DAILY_2']),
  allowAutoMatrixSchedule: z.boolean(),
  /** null 表示不限次；TRIAL 固定为 3（按当前体验订阅区间 [periodStart, periodEnd) 计算） */
  trialManualPublishLimit: z.number().int().positive().nullable(),
}).strict();
export type ViralPlanEntitlements = z.infer<typeof ViralPlanEntitlementsSchema>;

export const VIRAL_APPROVAL_STATUSES = [
  'PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED', 'CANCELLED',
] as const;

export const VIRAL_PUBLISH_ITEM_STATUSES = [
  'SCHEDULED', 'DISPATCHING', 'PUBLISHING',
  'NEED_HUMAN', 'NEEDS_RECONCILE', 'PUBLISHED', 'FAILED', 'CANCELLED',
] as const;
```

```ts
// [局部 diff 示意] packages/shared/src/proactive-routine.ts & proactive-routine.executor.ts (P0-7)
export function getRoutineKindByType(type: RoutineType): RoutineKind {
  return type === 'BUSINESS_BRIEF'
    || type === 'CUSTOM_ROUTINE'
    || type === 'GEO_PERIODIC_PROBE'
    || type === 'VIRAL_BENCHMARK_SWEEP'
    ? 'SCHEDULED'
    : 'THRESHOLD';
}

// packages/core-domains/src/agent-ops/proactive-routine.executor.ts:
const skipCreditGate = routine.routineType === 'GEO_PERIODIC_PROBE'
  || routine.routineType === 'VIRAL_BENCHMARK_SWEEP';
```

```ts
// [局部 diff 示意] packages/shared/src/a2ui-actions.ts & a2ui-catalog.ts (P1-1 + 导航重构)
// ALLOWED_MERCHANT_ROUTE_PREFIXES: 替换 '/growth' -> '/geo'，新增 '/viral'
// A2UI_DIRECT_API_KEYS: 新增 'viral.retry_publish' | 'viral.reconcile_publish' | 'viral.refresh_metrics'
// LIQUID_INSPECT_MODAL_KINDS: 新增 'viral_storyboard_editor'
// A2UI_BUSINESS_COMPONENTS (a2ui-catalog.ts): 新增 'viral_deconstruct_card' | 'viral_draft_card' | 'viral_publish_card'
// 严格禁止 actionName 以 'publish' 开头（会被 A2UI_FORBIDDEN_ACTION_DOMAIN_RE 拦截），使用 'viral.request_publish'
```

---

## 2. 领域纯函数（高潜整数判定 / 跨平台差异化相似度 / 回采宽限合并）

- **拟新增**：`packages/core-domains/src/viral/domain/radar-scoring.ts`、`differentiation.ts`、`metrics-window.ts`
- **审查重点**：AC-24（近 7 天过滤、排除匿名、样本 <5、均值 ≤0、整数乘法防浮点误差）、AC-31（含 `keywordMatched`）、AC-33（先小写再剥离 + bigram Jaccard 相似度 ≤0.85 防 1 字绕过）、AC-32（宽限 24h 左闭右开与积压合并）。

```ts
// [设计示意] packages/core-domains/src/viral/domain/radar-scoring.ts (P1-9 修正)
/** 放大 10 倍的灵敏度整数系数：1.5x -> 15, 2.0x -> 20, 3.0x -> 30（消除浮点误差） */
export const SENSITIVITY_MULTIPLIER_X10 = { LOOSE: 15, STANDARD: 20, STRICT: 30 } as const;
const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;

export interface EngagementSample {
  workId: string;
  authorId: string | null;
  publishedAtMs: number;
  likes: number | null;
  collects: number | null;
  comments: number | null;
}

export function isCompleteNonAnonymous(s: EngagementSample): boolean {
  return Boolean(s.authorId && s.authorId.trim())
    && s.likes !== null && s.likes >= 0
    && s.collects !== null && s.collects >= 0
    && s.comments !== null && s.comments >= 0;
}

/** BR-13：精准对标账号高潜判定（候选发布前 7 天内同账号其他非匿名完整样本 ≥5 条、和 >0、整数乘法比较） */
export function evaluateBenchmarkHighPotential(
  candidate: EngagementSample,
  peers: readonly EngagementSample[],
  sensitivity: keyof typeof SENSITIVITY_MULTIPLIER_X10,
): { isHighPotential: boolean; ratio: number | null; reason: string } {
  if (!isCompleteNonAnonymous(candidate)) {
    return { isHighPotential: false, ratio: null, reason: '候选作品匿名或指标缺失' };
  }
  const windowStartMs = candidate.publishedAtMs - SEVEN_DAYS_MS;
  const validPeers = peers.filter((p) =>
    p.workId !== candidate.workId
    && p.authorId === candidate.authorId
    && p.publishedAtMs >= windowStartMs
    && p.publishedAtMs < candidate.publishedAtMs
    && isCompleteNonAnonymous(p),
  );
  if (validPeers.length < 5) {
    return { isHighPotential: false, ratio: null, reason: '近 7 天完整样本不足 5 条' };
  }
  const sum = validPeers.reduce((acc, p) => acc + p.likes! + p.collects! + p.comments!, 0);
  if (sum <= 0) {
    return { isHighPotential: false, ratio: null, reason: '基线均值为零' };
  }
  const candScore = candidate.likes! + candidate.collects! + candidate.comments!;
  const mulX10 = SENSITIVITY_MULTIPLIER_X10[sensitivity];
  const passed = candScore * validPeers.length * 10 >= sum * mulX10;
  const ratio = Number(((candScore * validPeers.length) / sum).toFixed(2));
  return passed
    ? { isHighPotential: true, ratio, reason: `互动达均值 ${ratio} 倍` }
    : { isHighPotential: false, ratio, reason: `未达 ${mulX10 / 10} 倍阈值` };
}

/** BR-17：行业词高潜判定（近 7 天可核验 + 行业匹配 + 关键词命中 + 热榜或 ≥2 独立来源） */
export function evaluateKeywordHighPotential(input: {
  hasVerifiableUrlAndTime: boolean;
  publishedWithin7d: boolean;
  industryMatched: boolean;
  keywordMatched: boolean;
  onPublicHotList: boolean;
  distinctIndependentOrigins: number;
}): { isHighPotential: boolean; reason: string } {
  if (!input.hasVerifiableUrlAndTime || !input.publishedWithin7d || !input.industryMatched || !input.keywordMatched) {
    return { isHighPotential: false, reason: '不满足近 7 天可核验、行业及关键词匹配条件' };
  }
  if (input.onPublicHotList) return { isHighPotential: true, reason: '近 7 天平台公开热榜在榜' };
  if (input.distinctIndependentOrigins >= 2) {
    return { isHighPotential: true, reason: `${input.distinctIndependentOrigins} 家独立来源印证` };
  }
  return { isHighPotential: false, reason: '仅单一来源或同源转载' };
}
```

```ts
// [设计示意] packages/core-domains/src/viral/domain/differentiation.ts (P0-6 修正)
export interface ComparableDraft {
  draftId: string;
  platform: string;
  sections: { opening: string; body: string; cta: string };
  stripTokens: readonly string[]; // 平台名、账号称谓、标签、引流暗号
}

const SECTION_SIMILARITY_MAX = 0.85; // 超过 0.85 视为无实质变化，防 1 字语气词绕过

function normalizeForCompare(raw: string, stripTokens: readonly string[]): string {
  // 先统一小写再剥离 stripTokens，避免大小写暗号漏剥
  let out = raw.toLowerCase();
  for (const tk of stripTokens) {
    const clean = tk.trim().toLowerCase();
    if (clean) out = out.split(clean).join('');
  }
  return out.replace(/[\s\p{P}\p{S}]+/gu, '');
}

function bigramJaccard(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const setA = new Set<string>();
  const setB = new Set<string>();
  for (let i = 0; i < a.length - 1; i++) setA.add(a.slice(i, i + 2));
  for (let i = 0; i < b.length - 1; i++) setB.add(b.slice(i, i + 2));
  let inter = 0;
  for (const g of setA) if (setB.has(g)) inter++;
  return inter / (setA.size + setB.size - inter);
}

/** BR-16：剥离平台与暗号后正文完全相同拦截；开场/主体/引导三段至少两项实质变化（bigram 相似度 ≤ 0.85） */
export function checkCrossPlatformDifferentiation(
  drafts: readonly ComparableDraft[],
): { ok: true } | { ok: false; conflicts: Array<{ a: string; b: string; changedSections: number; reason: string }> } {
  const conflicts: Array<{ a: string; b: string; changedSections: number; reason: string }> = [];
  for (let i = 0; i < drafts.length; i++) {
    for (let j = i + 1; j < drafts.length; j++) {
      const a = drafts[i]!;
      const b = drafts[j]!;
      const fullA = normalizeForCompare(a.sections.opening + a.sections.body + a.sections.cta, a.stripTokens);
      const fullB = normalizeForCompare(b.sections.opening + b.sections.body + b.sections.cta, b.stripTokens);
      if (fullA === fullB) {
        conflicts.push({ a: a.draftId, b: b.draftId, changedSections: 0, reason: '剥离平台与暗号后正文完全相同' });
        continue;
      }
      const pairs: Array<[string, string]> = [
        [normalizeForCompare(a.sections.opening, a.stripTokens), normalizeForCompare(b.sections.opening, b.stripTokens)],
        [normalizeForCompare(a.sections.body, a.stripTokens), normalizeForCompare(b.sections.body, b.stripTokens)],
        [normalizeForCompare(a.sections.cta, a.stripTokens), normalizeForCompare(b.sections.cta, b.stripTokens)],
      ];
      const changed = pairs.filter(([x, y]) => bigramJaccard(x, y) <= SECTION_SIMILARITY_MAX).length;
      if (changed < 2) {
        conflicts.push({ a: a.draftId, b: b.draftId, changedSections: changed, reason: '开场、主体、行动引导实质变化不足两项' });
      }
    }
  }
  return conflicts.length === 0 ? { ok: true } : { ok: false, conflicts };
}
```

```ts
// [设计示意] packages/core-domains/src/viral/domain/metrics-window.ts
export type MetricsWindow = '24H' | '72H' | '168H';
const WINDOWS: ReadonlyArray<{ key: MetricsWindow; dueHours: number; graceEndHours: number }> = [
  { key: '24H',  dueHours: 24,  graceEndHours: 48 },
  { key: '72H',  dueHours: 72,  graceEndHours: 96 },
  { key: '168H', dueHours: 168, graceEndHours: 192 },
];

/** BR-17：离线恢复仅补最新到期且在 24h 宽限内（左闭右开）的一次，更早过期标 SKIPPED */
export function resolveRecoveryWindows(
  publishedAtMs: number,
  nowMs: number,
  completedOrSkipped: ReadonlySet<MetricsWindow>,
): { toCollect: MetricsWindow | null; toSkip: MetricsWindow[] } {
  const elapsedHours = (nowMs - publishedAtMs) / 3_600_000;
  const dueInGrace: MetricsWindow[] = [];
  const toSkip: MetricsWindow[] = [];
  for (const w of WINDOWS) {
    if (completedOrSkipped.has(w.key)) continue;
    if (elapsedHours >= w.graceEndHours) toSkip.push(w.key);
    else if (elapsedHours >= w.dueHours && elapsedHours < w.graceEndHours) dueInGrace.push(w.key);
  }
  if (dueInGrace.length === 0) return { toCollect: null, toSkip };
  const latest = dueInGrace[dueInGrace.length - 1]!;
  for (const older of dueInGrace.slice(0, -1)) toSkip.push(older);
  return { toCollect: latest, toSkip };
}
```

---

## 3. 两层快照审批互斥、935 校验、素材原子占位与保守防重发状态机

- **拟新增**：`packages/core-domains/src/viral/services/publish-orchestrator.service.ts`、`approval.service.ts`
- **审查重点**：P0-2（932 `.strict()` `AssetReferenceSchema` 字段对齐）、P0-4（两层哈希 + 固定锁序 + 禁直通 `APPROVED_WITH_EDITS`）、P0-5（935 `accountSlotId` 跨店校验 + `pre-submit-check` + 超时保守转 `NEEDS_RECONCILE`）、P0-6（拦截 `diffCheckStatus === 'BLOCKED'`）、P1-2（`pg_advisory_xact_lock` + TRIAL 周期/单条校验 + 先建 `publishItemId` 再写预占流水）。

```ts
// [设计示意] packages/core-domains/src/viral/services/publish-orchestrator.service.ts
export function computeTargetSnapshotHash(input: {
  contentSnapshotHash: string;
  platform: string;
  accountSlotId: DesktopSlotId;
  scheduledAt: Date | null;
}): string {
  return sha256(`${input.contentSnapshotHash}|${input.platform}|${input.accountSlotId}|${input.scheduledAt?.toISOString() ?? 'NOW'}`);
}

/** 固定锁序（先锁 viral_drafts，再原子转出 viral_approvals），禁用原位直通 APPROVED_WITH_EDITS (P0-4 / R2-P1-1 / R2-P1-4) */
export async function decideViralApproval(
  deps: ViralApprovalDeps,
  ctx: TenantContext,
  input: { approvalId: ViralApprovalId; decision: 'APPROVED' | 'REJECTED'; note?: string },
): Promise<{ status: 'APPROVED' | 'REJECTED'; publishItemId?: ViralPublishItemId }> {
  assertTenantWritable(ctx);
  assertPermission(ctx, 'content.publish');
  assertPermission(ctx, 'desktop.operate');

  return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const approval = await deps.approvalRepo.findById(tx, ctx.tenantId, input.approvalId);
    if (!approval) throw AppError.notFound('审批单不存在');
    assertStoreScope(ctx, approval.storeId);

    // 0. 显式 DB 级实时复核操作者 ACTIVE/双权限/门店与租户非冻结，不依赖 932 附带校验 (R2-P1-4)
    await assertActorAndTenantActiveInTx(deps, tx, ctx, approval.storeId, ['content.publish', 'desktop.operate']);

    // 1. 固定锁序：先锁草稿，防止与 PUT /drafts/:id 并发分裂
    const draft = await deps.draftRepo.lockForUpdate(tx, ctx.tenantId, approval.draftId);
    // 2. 条件 UPDATE 保证原子单次转出
    const transitioned = await deps.approvalRepo.transitionIfPending(tx, ctx.tenantId, approval.id, {
      nextStatus: input.decision,
      decidedBy: ctx.userId,
      decisionNote: input.note ?? null,
    });
    if (!transitioned) throw AppError.conflict('审批单已处理或已失效，请刷新查看');
    if (input.decision === 'REJECTED') return { status: 'REJECTED' };

    // 3. 强验版本与 targetSnapshotHash
    const currentTargetHash = computeTargetSnapshotHash({
      contentSnapshotHash: draft.contentSnapshotHash,
      platform: approval.platform,
      accountSlotId: approval.accountSlotId,
      scheduledAt: approval.scheduledAt,
    });
    if (draft.version !== approval.draftVersion || currentTargetHash !== approval.targetSnapshotHash) {
      throw AppError.conflict('内容或发布目标已变更，原审批已失效');
    }

    const item = await reserveAndEnqueuePublishItemInTx(deps, tx, ctx, {
      draft,
      approvalId: approval.id,
      expectedVersion: draft.version,
      targetSnapshotHash: currentTargetHash,
      accountSlotId: approval.accountSlotId,
      scheduledAt: approval.scheduledAt,
      authorizerUserId: ctx.userId,
      idempotencyKey: `vapp_pub:${approval.id}`,
      batchSize: 1,
    });
    return { status: 'APPROVED', publishItemId: item.id };
  });
}

export async function reserveAndEnqueuePublishItemInTx(
  deps: ViralPublishDeps,
  tx: TenantTx,
  ctx: TenantContext,
  input: {
    draft: LockedViralDraft;
    approvalId?: ViralApprovalId;
    expectedVersion: number;
    targetSnapshotHash: string;
    accountSlotId: DesktopSlotId;
    scheduledAt: Date | null;
    authorizerUserId: UserId;
    idempotencyKey: string;
    batchSize: number;
  },
): Promise<ViralPublishItemDto> {
  // 0. 显式 DB 级实时复核操作者 ACTIVE/双权限/门店与租户非冻结，防止空素材路径跳过 932 校验 (R2-P1-4)
  await assertActorAndTenantActiveInTx(deps, tx, ctx, input.draft.storeId, ['content.publish', 'desktop.operate']);

  // 1. 幂等重放
  const existing = await deps.publishRepo.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
  if (existing) return existing;

  // 2. 强制经 935 Port 校验 accountSlotId 归属 (tenantId, draft.storeId, draft.platform) 与授权 (P0-5)
  await deps.handsPort.assertSlotAuthorizedForPublish(tx, ctx.tenantId, {
    slotId: input.accountSlotId,
    storeId: input.draft.storeId,
    platform: input.draft.platform,
    actorUserId: input.authorizerUserId,
  });

  // 3. 复核合规、跨平台差异化与视频版本就绪 (P0-6)
  if (input.draft.complianceStatus === 'BLOCKED') throw AppError.complianceBlocked('存在高危合规风险，禁止外发');
  if (input.draft.diffCheckStatus === 'BLOCKED') throw AppError.conflict('跨平台内容差异不足，请先按提示调整');
  if (input.draft.contentFormat === 'LIGHT_VIDEO' && input.draft.renderedForVersion !== input.draft.version) {
    throw AppError.conflict('当前版本尚未完成视频合成，禁止发布旧成片');
  }

  // 4. 先建 publishItem 拿到 publishItemId，再做 TRIAL 咨询锁预占 (P1-2)
  const publishItem = await deps.publishRepo.insert(tx, ctx.tenantId, {
    storeId: input.draft.storeId,
    taskId: input.draft.taskId,
    draftId: input.draft.id,
    draftVersion: input.draft.version,
    targetSnapshotHash: input.targetSnapshotHash,
    approvalId: input.approvalId ?? null,
    platform: input.draft.platform,
    accountSlotId: input.accountSlotId,
    scheduledAt: input.scheduledAt,
    authorizerUserId: input.authorizerUserId,
    status: input.scheduledAt ? 'SCHEDULED' : 'DISPATCHING',
    idempotencyKey: input.idempotencyKey,
  });

  const entitlements = await deps.entitlementResolver.resolve(tx, ctx.tenantId);
  if (entitlements.viral.trialManualPublishLimit !== null) {
    if (input.scheduledAt !== null || input.batchSize > 1) {
      throw AppError.forbidden('体验版仅支持单条手动确认发布，不支持自动矩阵或批量排期');
    }
    const now = deps.clock.now();
    if (now < entitlements.currentPeriodStart || now >= entitlements.currentPeriodEnd) {
      throw AppError.forbidden('当前不在有效体验周期内');
    }
    // PG 事务咨询锁串行防幻读并发超占
    await deps.trialLedgerRepo.acquireTenantTrialLock(tx, ctx.tenantId);
    await deps.trialLedgerRepo.reserveSlotOrThrow(tx, ctx.tenantId, {
      storeId: input.draft.storeId,
      publishItemId: publishItem.id,
      periodStart: entitlements.currentPeriodStart,
      periodEnd: entitlements.currentPeriodEnd,
      limit: entitlements.viral.trialManualPublishLimit,
    });
  }

  // 5. 原子占位全部关联 932 素材（部分唯一索引防并发撞车，任一冲突整笔回滚）
  await deps.reservationRepo.reserveAllOrThrowConflict(tx, ctx.tenantId, {
    storeId: input.draft.storeId,
    publishItemId: publishItem.id,
    platform: input.draft.platform,
    accountSlotId: input.accountSlotId,
    assetIds: input.draft.referencedAssetIds,
  });

  // 6. 严格对齐 932 .strict() AssetReferenceSchema 登记活跃引用 (P0-2)
  await deps.assetDistribution.syncAssetReferencesInTx(
    tx,
    ctx.tenantId,
    ctx,
    input.draft.referencedAssetIds.map((assetId) => ({
      idempotencyKey: `vpub_ref:${publishItem.id}:${assetId}:1`,
      assetId,
      refType: 'VIRAL_PUBLISH',
      refId: publishItem.id,
      displayName: input.draft.title.slice(0, 60),
      active: true,
      sequence: 1,
    })),
    { targetStoreId: input.draft.storeId },
  );

  return publishItem;
}
```

**保守超时、断网与 `pre-submit-check` 收敛规则（P0-5）**：
- **桌面端点击发布前同步 `POST /api/v1/viral/desktop/pre-submit-check`**：校验 `publishItem.status === 'PUBLISHING'`、`draft.version === publishItem.draftVersion`、`targetSnapshotHash` 一致、`authorizerUserId` 仍具 `content.publish + desktop.operate` 与 935 账号授权、租户非冻结；不通过立即中止并回传 `PRE_SUBMIT_ABORTED`。
- **超时/断网默认保守转 `NEEDS_RECONCILE`**：`NEED_HUMAN` 超过 `stage_started_at + 15m` 或 `PUBLISHING` 超过 `stage_started_at + 30m` 时，先下发 `cancelExecution` 并直接转 `NEEDS_RECONCILE`（保留占位与预占）；**仅当收到桌面端明确 `PRE_SUBMIT_ABORTED` / `PLATFORM_REJECTED` 结构化回执**，或人工查证提交证据后，才置 `FAILED(failure_confirmed_unsubmitted = true)` 并以 932 系统上下文释放引用（`sequence: 2, active: false`）、素材占位与体验预占。

---

## 4. 977/978 聚合计费、音频缓存防污染、产物落库结算解耦与 FFmpeg 沙箱

- **拟新增**：`apps/job-worker/src/handlers/viral-video-render.handler.ts`、`viral-settlement-recovery.handler.ts`
- **审查重点**：P0-1（透传 `billingContext: AGGREGATE_TO_PARENT`、复用 `tts.fileId`、精确 `SettleAggregatedCommitInput` 与 `failureReason`、产物落库与结算解耦）、P1-4（前置预估时长 + 尾帧补齐 15s + 批量查缓存 + 有界并发 3 + 轻量 `ffprobe` + 独立队列 + 取消/版本复核）、P1-7（容灾音色禁写缓存 + `ON CONFLICT DO NOTHING` + 全命中 0 分 `RELEASED_ZERO_USAGE`）。

```ts
// [设计示意] apps/job-worker/src/handlers/viral-video-render.handler.ts (P0-1 / P1-4 / P1-7 修正)
export async function executeViralVideoRenderJob(deps: ViralRenderDeps, job: ViralVideoRenderPayload): Promise<void> {
  const workDir = path.join(os.tmpdir(), 'lingshu-viral', job.renderJobId);
  await fs.mkdir(workDir, { recursive: true });
  let holdId: HoldId | null = job.holdId;
  let persistedForSettlement = false;

  try {
    const draft = await deps.draftRepo.findById(job.tenantId, job.draftId);
    const renderJob = await deps.renderJobRepo.findById(job.tenantId, job.renderJobId);
    if (!draft || !renderJob || renderJob.status === 'CANCELLED' || draft.version !== job.draftVersion) {
      if (holdId) await deps.metering.releaseHold(job.ctx, { holdId, failureReason: 'DRAFT_SUPERSEDED_OR_CANCELLED', forceCancel: true });
      return;
    }

    // 1. 单次批量查 audioHash 缓存，未命中分镜以有界并发(3)调 977 TTS 并透传 AGGREGATE_TO_PARENT
    const hashes = draft.storyboard.map((seg) => ({
      seg,
      audioHash: sha256(`${normalizeSpokenText(seg.spokenText)}|${draft.videoPack.voiceId}`),
    }));
    const cachedMap = await deps.audioTrackRepo.findByHashes(job.tenantId, hashes.map((h) => h.audioHash));
    const breakdown: AggregatedSubCallBreakdownItem[] = [];
    let reusedTtsCount = 0;
    let synthesizedTtsCount = 0;

    const audioFiles = await mapWithConcurrency(hashes, 3, async ({ seg, audioHash }) => {
      // 分镜间隙复核取消态
      if (await deps.renderJobRepo.isCancelled(job.tenantId, job.renderJobId)) {
        throw new RenderCancelledError();
      }
      const cached = cachedMap.get(audioHash);
      if (cached) {
        reusedTtsCount++;
        const localPath = await deps.cos.downloadToFile(cached.cosFileId, path.join(workDir, `${seg.segmentId}.mp3`));
        return { segmentId: seg.segmentId, localPath, durationMs: cached.durationMs };
      }

      synthesizedTtsCount++;
      const tts = await deps.modelRuntime.client.speech.synthesize(job.ctx, {
        target: { mode: 'profile', profileKey: 'speech.tts' },
        idempotencyKey: `viral_tts:${job.renderJobId}:${seg.segmentId}`,
        text: seg.spokenText,
        voiceId: draft.videoPack.voiceId,
        saveToCos: true, // 默认落 COS，直接复用 tts.fileId 免二次上传
        billingContext: {
          mode: 'AGGREGATE_TO_PARENT',
          parentBizKey: `viral_render:${job.renderJobId}`,
          parentHoldId: holdId!,
        },
      });
      if (!tts.fileId) throw new Error('TTS_FILE_ID_MISSING');

      const localPath = await deps.cos.downloadToFile(tts.fileId, path.join(workDir, `${seg.segmentId}.mp3`));
      const durationMs = tts.durationMs ?? (await ffprobeLocalFile(localPath)).durationMs;

      // 容灾音色禁写缓存防污染；ON CONFLICT DO NOTHING 防并发孤儿 (P1-7)
      if (!tts.voiceFallbackApplied) {
        const inserted = await deps.audioTrackRepo.insertIfAbsent(job.tenantId, {
          audioHash, voiceId: draft.videoPack.voiceId, cosFileId: tts.fileId, durationMs,
        });
        if (!inserted) {
          const winner = await deps.audioTrackRepo.findByHash(job.tenantId, audioHash);
          if (winner) void deps.cos.deleteBestEffort(job.tenantId, tts.fileId);
        }
      }
      if (tts.billingSummary) {
        breakdown.push({
          invocationId: tts.meta.invocationId,
          modelKey: tts.meta.modelKey,
          capabilityFamily: 'speech.tts',
          points: tts.billingSummary.points,
          costCnyMicros: tts.billingSummary.costCnyMicros,
        });
      }
      return { segmentId: seg.segmentId, localPath, durationMs };
    });

    // 2. 沙箱化 FFmpeg 渲染（<15s 尾帧安全定格补齐至 15s；180s 硬超时）
    const outputMp4 = path.join(workDir, 'output.mp4');
    await runSandboxedFfmpeg(buildTemplateArgs({ draft, audioFiles, workDir, outputMp4, minDurationSec: 15 }), { timeoutMs: 180_000 });

    // 3. 轻量 ffprobe 路径探测校验 1080x1920 与 15–60s，上传 COS 并登记 932 工作流产物
    const probe = await ffprobeLocalFile(outputMp4);
    if (probe.width !== 1080 || probe.height !== 1920 || probe.durationSec < 15 || probe.durationSec > 60) {
      throw new Error(`RENDER_SPEC_MISMATCH:${probe.width}x${probe.height}@${probe.durationSec}s`);
    }
    const videoFileId = await deps.cos.uploadVideoStream(job.tenantId, outputMp4);
    const actualPoints = breakdown.reduce((s, b) => s + b.points, 0);
    const costCnyMicros = breakdown.reduce((s, b) => s + b.costCnyMicros, 0);
    const settlementPayload: SettleAggregatedCommitInput = {
      holdId: holdId!,
      actualPoints,       // 全命中缓存无子调用时为 0 -> 走 978 RELEASED_ZERO_USAGE 零扣分
      costCnyMicros,
      breakdown,
      meta: { renderJobId: job.renderJobId, reusedTtsCount, synthesizedTtsCount },
    };

    // 4. 先持久化产物与待结算载荷（乐观锁 WHERE version = draftVersion），与结算解耦 (P0-1)
    await withTenantTransaction(deps.db, job.tenantId, async (tx) => {
      await deps.renderJobRepo.markOutputPersisted(tx, job.tenantId, job.renderJobId, {
        outputVideoFileId: videoFileId,
        reusedTtsCount,
        synthesizedTtsCount,
        settlementStatus: 'PENDING',
        settlementPayloadJson: settlementPayload,
      });
      await deps.draftRepo.markRenderSucceededIfVersionMatches(tx, job.tenantId, draft.id, job.draftVersion, {
        videoFileId,
      });
    });
    persistedForSettlement = true;

    // 5. 产物已落库后执行幂等聚合结算；若此处超时失败，绝不回滚产物或误 releaseHold，留待补结扫表
    if (holdId) {
      await deps.metering.settleAggregatedCommit(job.ctx, settlementPayload);
      await deps.renderJobRepo.markSettlementSettled(job.tenantId, job.renderJobId);
      holdId = null;
    }
  } catch (err) {
    if (!persistedForSettlement && holdId) {
      await deps.metering.releaseHold(job.ctx, {
        holdId,
        failureReason: err instanceof RenderCancelledError ? 'RENDER_CANCELLED' : 'RENDER_FAILED',
        forceCancel: err instanceof RenderCancelledError,
      });
      await deps.renderJobRepo.markFailedOrCancelled(job.tenantId, job.renderJobId, err);
    }
    throw err;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
```

---

## 5. 944 作品归因扩展（PAGE_PARAM/迟到冲正）与 932 同事务绝对贡献回流

- **拟修改**：`packages/core-domains/src/lead/ports.ts`、`lead-attribution-rule-sync.service.ts`、`lead-attribution-query.service.ts`、`lead-ingest.service.ts`、`packages/core-domains/src/assets/distribution.ts`
- **审查重点**：P0-2（严禁嵌套事务，932 新增同事务 `syncWorkAttributionContributionInTx` 绝对贡献 UPSERT；系统级释放豁免 `verifyActor`；`batchKey` 哈希修复）、P0-3（944 支持 `PAGE_PARAM`、`VIRAL_WORK`、冲突抛 `409`、`touchedAt`、迟到归因变更事件触发 931 冲正）。

```ts
// [局部 diff 示意] packages/core-domains/src/lead/ports.ts (P0-3)
export type SoftAttributionSourceChannel = 'GEO_PAGE' | 'GEO_CONTENT' | 'VIRAL_CONTENT';

export interface UpsertSoftAttributionRuleInput {
  readonly storeId?: StoreId | null;
  readonly sourceChannel: SoftAttributionSourceChannel;
  readonly sourceObjectId: string;
  readonly sourceObjectName?: string | null;
  readonly keywordCode?: string;     // SECRET_CODE
  readonly wecomStateTag?: string;   // QRCODE
  readonly pageParamToken?: string;  // 新增：PAGE_PARAM（托管页追踪参数）
  readonly intentTag?: string;
  readonly actorUserId?: UserId;
}

export interface ViralAttributionSummary {
  sourceObjectId: string;
  leadCount: number;             // 30d 左闭右开、同店、合并后线索去重、成交前末次有效触达
  qualifiedCount: number;        // 保留既有语义（QUALIFIED 或 WON）
  intentACount: number;          // 新增：当前 intentLevel = 'A' 独立去重计数
  wonDealCount: number;          // 窗口内首次 WON 计一次
  wonAmountCents: number | null; // 944 有效成交额（分），缺失返回 null
  historyIncomplete: boolean;
}
```

```ts
// [设计示意] packages/core-domains/src/assets/distribution.ts (P0-2 同事务绝对贡献 UPSERT)
/** 在调用方已有 TenantTx 内按 (tenant_id, asset_id, source_type, source_object_id) 替换单作品绝对贡献，
 *  并用 (new - old) 原子差额更新 assets 汇总列。天然幂等、无嵌套事务死锁、无重放 409、无截底漂移。 */
export async function syncWorkAttributionContributionInTx(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly assetIds: readonly AssetId[];
    readonly sourceType: 'VIRAL_CONTENT';
    readonly sourceObjectId: string; // ViralPublishItemId
    readonly impressions: number;    // >= 0 整数
    readonly leads: number;          // >= 0 整数（DEAL 仅归 931 基因库）
  },
): Promise<void> {
  const uniqueAssetIds = [...new Set(input.assetIds)].sort();
  if (uniqueAssetIds.length === 0) return;

  // 按排序 ID 固定锁序锁定受影响 media_assets 行，批量读取并 UPSERT，避免循环单条 I/O（宪章第 11 条）
  await lockAssets(tx, tenantId, uniqueAssetIds);
  const prevMap = await findWorkContributionsBatch(tx, tenantId, uniqueAssetIds, input.sourceType, input.sourceObjectId);
  await upsertWorkContributionsBatch(tx, tenantId, uniqueAssetIds.map((assetId) => ({
    assetId,
    sourceType: input.sourceType,
    sourceObjectId: input.sourceObjectId,
    impressions: input.impressions,
    leads: input.leads,
  })));
  const deltas = uniqueAssetIds
    .map((assetId) => {
      const prev = prevMap.get(assetId);
      return {
        assetId,
        deltaImpressions: input.impressions - (prev?.impressions ?? 0),
        deltaLeads: input.leads - (prev?.leads ?? 0),
      };
    })
    .filter((d) => d.deltaImpressions !== 0 || d.deltaLeads !== 0);
  if (deltas.length > 0) {
    // 批量更新 media_assets 汇总列（GREATEST(0, ...) 兜底防负值）
    await applyAssetMetricsDeltaBatch(tx, tenantId, deltas);
  }
}
```

---

## 6. 1:1 复刻原型 UI 组件契约与 A2UI 卡片骨架

- **拟新增**：`packages/ui/src/viral/`（全部导出至 `packages/ui/src/index.tsx` 并登记 `apps/web-admin/src/gallery/registry.ts`）、`packages/ui/src/ai/a2ui-viral-cards.tsx`
- **审查重点**：原型硬编码色值 100% 映射 `tokens.css` 语义层（U1–U3）；`apps/web-merchant` 业务层零颜色/字阶/圆角/阴影类（U4）、零裸原生控件、零 Drawer；3 张 A2UI 卡严格遵守 U7/U8 契约（`INSPECT_NAV` 仅传 `routePath`/`modalKind`、避开 `publish*` 黑名单、支持 4 态与 `resolvedState`）。

```tsx
// [设计示意] packages/ui/src/viral/types.ts — 1:1 对应原型核心组件契约
export interface ViralRadarCardProps {
  platformLabel: string;          // 「抖音」「小红书」「视频号」
  mediaBadge: string;             // 「00:30」「6 张」
  coverUrl: string;
  evidenceText: string;           // 「互动达均值 2.4 倍」「近 7 天上榜」
  metricText: string;             // 「18.6 万播放」「4,180 赞藏」
  title: string;
  sourceMeta: string;             // 「对标号 · 沪上轻医美严选」
  insightText: string;
  formatLabel: string;            // 「短视频」|「图文笔记」|「口播脚本」
  onInspect: () => void;
  onIgnore: () => void;
  onStartChase: () => void;
  chaseDisabled?: boolean;
}

export interface ViralPhoneStageProps {
  formatLabel: string;
  durationText: string;
  coverUrl?: string;
  videoUrl?: string;
  subtitleText: string;
  subtitleStyle: 'sub_clean_stroke' | 'sub_warm_highlight' | 'sub_white_capsule';
  bgmLabel: string;
  hasAttributionHook: boolean;
}

export interface ViralStoryboardCardProps {
  index: number;                  // 分镜 1..6
  timeRangeLabel: string;
  assetName: string;
  assetThumbUrl?: string;
  spokenText: string;
  showAiHookToggle?: boolean;     // 仅分镜 1 为 true
  aiHookEnabled?: boolean;
  complianceNote?: { status: 'PASS' | 'WARNING' | 'BLOCKED'; replacedFrom?: string; replacedTo?: string };
  onChangeAsset: () => void;
  onChangeSpokenText: (next: string) => void;
  onToggleAiHook?: (checked: boolean) => void;
}
```

```tsx
// [设计示意] packages/ui/src/ai/a2ui-viral-cards.tsx — 3 张 A2UI 卡片（严守 U7/U8 与 P1-1）
// 1. viral_deconstruct_card (4 态: active/loading/resolved/error + resolvedState):
//    allowedActionKinds: ['INSPECT_NAV', 'AGENT_CONTINUE']
//    footerActions: [
//      { kind: 'INSPECT_NAV', target: { routePath: buildMerchantDeepLink('viral_center') } },
//      { kind: 'AGENT_CONTINUE', actionName: 'viral.generate_from_gene', label: '按此基因生成本品牌内容' }
//    ]
//
// 2. viral_draft_card (4 态 + resolvedState):
//    allowedActionKinds: ['INSPECT_NAV', 'HITL_DECISION', 'AGENT_CONTINUE']
//    body: 4 帧胶片缩略图条 + 平台摘要 + 合规 StatusBadge + 差异化提示
//    footerActions: [
//      { kind: 'INSPECT_NAV', target: { modalKind: 'viral_storyboard_editor', refId: draftId } },
//      { kind: 'HITL_DECISION', approvalId, decision: 'APPROVED' | 'REJECTED', idempotencyKey } // 后端 agent-hitl 按 vapp_ 路由分发；或 AGENT_CONTINUE('viral.request_publish')
//    ]
//
// 3. viral_publish_card (4 态 + resolvedState):
//    allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV']
//    body: 汇总态计数 + 逐行「平台 · 账号可读名」+ 单行 DIRECT_API('viral.retry_publish' | 'viral.reconcile_publish')
//    footerActions: [
//      { kind: 'INSPECT_NAV', target: { routePath: buildMerchantDeepLink('viral_roi') } }
//    ]
```
