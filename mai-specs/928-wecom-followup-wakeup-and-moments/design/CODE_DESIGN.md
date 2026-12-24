# Feature 928 供评审的代码设计附录（CODE_DESIGN）

> 所属主文：[TECH_DESIGN.md](TECH_DESIGN.md) | 风险分级：`L4` | 声明：本文代码均为**设计示意与关键骨架（尚未写入生产源码，未编译/运行）**，全部跨包/库签名已对照 `main @ a99c780` 真实源码核实（含首轮及第 2 轮 L4 复评全部 P0/P1 修正与 P0-01 方案 A），待审核心分支均已展开，不以 TODO 隐藏决策。

---

## 1. 数据模型、Branded ID 与 `RedisKeys` 骨架

- **目标文件**：`packages/shared/src/ids.ts`、`packages/shared/src/tenant.ts`、`packages/shared/src/errors.ts`（修改）、`packages/db/src/schema/wecom-nurture.ts`（新增）
- **核心不变量**：`INV-02`（DB 级单客互斥唯一索引 + 东八区跨月部分频控索引）、`INV-05`（全表显式 `tenantId`、零物理外键、FORCE RLS、统一 `RedisKeys` 注册）

```ts
// 1) packages/shared/src/ids.ts（拟新增 6 枚 Branded ID）
export const WecomContactSyncRunIdSchema = createBrandedIdSchema('wcsync');
export const WecomWakeupCampaignIdSchema = createBrandedIdSchema('wwcamp');
export const WecomWakeupDispatchIdSchema = createBrandedIdSchema('wwdisp');
export const WecomWakeupRecipientIdSchema = createBrandedIdSchema('wwrcpt');
export const WecomMomentsTaskIdSchema = createBrandedIdSchema('wmom');
export const WecomFeedbackInsightIdSchema = createBrandedIdSchema('wfbk');

// 2) packages/shared/src/tenant.ts（RedisKeys 统一注册新增键，禁止散落裸拼）
// wecomWelcomeMemory(tenantId: TenantId, unionid: string)
//   => RedisKeys.tenant(tenantId, 'wecom', `welcome-memory:${unionid}`)
// wecomFeedbackRefreshCooldown(tenantId: TenantId)
//   => RedisKeys.tenant(tenantId, 'wecom', 'feedback-refresh-cooldown')
// 既有复用：RedisKeys.externalOperationReceipt(tenantId, operationId, claimId)

// 3) packages/shared/src/errors.ts（P0-06：补齐错误码与 403 原位拦截白名单）
// ErrorCode 仅需新增（P2-R1：PLAN_QUOTA_EXCEEDED / WECOM_PLAN_REQUIRED / GEO_ANCHOR_NOT_FOUND 已存在于 ErrorCode，不重复定义）：
//   'WECOM_CONNECTION_INACTIVE' | 'WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED'
// PORTAL_FORBIDDEN_KEEP_CODES 增补（确认既有 ErrorCode 已入白名单，缺则补）：
//   'PLAN_QUOTA_EXCEEDED', 'WECOM_PLAN_REQUIRED'（确保 403 留在当前页展示升级引导，不跳 /forbidden）

// 4) packages/db/src/schema/wecom-nurture.ts（高风险约束表核心骨架）
export const wecomWakeupRecipients = pgTable(
  'wecom_wakeup_recipients',
  {
    id: text('id').$type<WecomWakeupRecipientId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    campaignId: text('campaign_id').$type<WecomWakeupCampaignId>().notNull(),
    dispatchId: text('dispatch_id').$type<WecomWakeupDispatchId>().notNull(),
    groupKey: text('group_key').notNull(),
    leadId: text('lead_id').$type<LeadId>().notNull(),
    externalUserId: text('external_userid').notNull(),
    wecomUserId: text('wecom_userid').notNull(),
    sentMonthKey: text('sent_month_key').notNull(), // 东八区 YYYY-MM
    sentDateKey: text('sent_date_key').notNull(),   // 东八区 YYYY-MM-DD
    receiptStatus: text('receipt_status').$type<WecomRecipientReceiptStatus>().notNull().default('QUEUED'),
    rejectReasonText: text('reject_reason_text'),
    touchedAt: timestamp('touched_at', { withTimezone: true }).notNull(),
    repliedWithin72h: boolean('replied_within_72h').notNull().default(false),
    progressedWithin72h: boolean('progressed_within_72h').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // INV-02 / BR-05：数据库级锁死同一唤醒批次内单客严格互斥归组
    uniqueIndex('uq_wecom_wakeup_recipients_camp_ext').on(t.tenantId, t.campaignId, t.externalUserId),
    // P1-03：部分频控索引 — 单次查 touched_at >= min(shanghaiMonthStart, now - 3d) 同步覆盖日1/月4/跨月3天冷却
    index('idx_wecom_wakeup_recipients_freq')
      .on(t.tenantId, t.externalUserId, t.touchedAt.desc())
      .where(sql`${t.receiptStatus} IN ('QUEUED', 'DELIVERED')`),
    index('idx_wecom_wakeup_recipients_dispatch').on(t.tenantId, t.dispatchId),
    index('idx_wecom_wakeup_recipients_72h').on(t.tenantId, t.leadId, t.touchedAt),
  ],
);
```

**已闭环的评审要点**：
- `wecom_wakeup_campaigns.groups_json` 仅存分组摘要（`groupKey`/`label`/`reasonBasis`/`text`/`assetIds`/`customerCount`），绝不冗余全量客户数组；
- `wecom_moments_tasks` 增补 `dispatched_date_key`（东八区实际下发日），列表投影排除 `staff_results_json`；
- `wecom_wakeup_dispatches` 与 `wecom_moments_tasks` 增补跨租户部分索引，支撑平台只读分页回采与滞留恢复。

---

## 2. 余额 ≥ 0 最前置预检与方案 A 绝对 0 透支硬隔离

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-credit-precheck.helper.ts`（新增）、`packages/core-domains/src/credit/credit-commit.service.ts`（增量修改 — P0-01 方案 A）
- **核心不变量**：`INV-03`（`-50` 透支仅限 930 客服实时回复；928 校验 `status === 'ACTIVE'` 且余额 ≥ 动态预冻基线；方案 A 平台吸收极端尾差实现物理绝对 0 透支）

```ts
// 1) packages/core-domains/src/wecom/services/wecom-credit-precheck.helper.ts
export interface WecomNurtureCreditPrecheckResult {
  readonly allowed: boolean;
  readonly frozen: boolean;
  readonly spendableNetAvailablePoints: number;
  readonly requiredPoints: number;
}

/**
 * 928 专用只读余额与账户状态最前置预检（P1-06 + P0-06）：
 * - 账户冻结（status !== 'ACTIVE'）立即拦截；
 * - 严禁借用 930 的 -50 点私域应急透支，余额 < 0 或 < requiredPoints 立即抛 AppError.insufficientCredits。
 */
export async function checkWecomNurtureCreditPrecheck(
  creditQuery: CreditQueryPort,
  ctx: TenantContext,
  estimatedPoints: number,
): Promise<WecomNurtureCreditPrecheckResult> {
  const requiredPoints = Math.max(1, Math.ceil(estimatedPoints));
  const summary = await creditQuery.getSpendableSummary(ctx);
  if (summary.status !== 'ACTIVE') {
    return {
      allowed: false,
      frozen: true,
      spendableNetAvailablePoints: summary.spendableNetAvailablePoints,
      requiredPoints,
    };
  }
  const spendable = summary.spendableNetAvailablePoints;
  return {
    allowed: spendable >= 0 && spendable >= requiredPoints,
    frozen: false,
    spendableNetAvailablePoints: spendable,
    requiredPoints,
  };
}

export async function assertWecomNurtureCreditOrThrow(
  creditQuery: CreditQueryPort,
  ctx: TenantContext,
  estimatedPoints: number,
): Promise<void> {
  const res = await checkWecomNurtureCreditPrecheck(creditQuery, ctx, estimatedPoints);
  if (res.frozen) {
    throw new AppError({
      code: 'CREDIT_ACCOUNT_FROZEN',
      httpStatus: 403,
      message: '当前算力账户已冻结，暂无法发起 AI 生成任务，请联系客服处理。',
    });
  }
  if (!res.allowed) {
    throw AppError.insufficientCredits(
      '当前算力余额不足，无法由 AI 起草唤醒话术或朋友圈，请先充值。不影响现有微信客服正常接待。',
      { spendableNetAvailablePoints: res.spendableNetAvailablePoints, requiredPoints: res.requiredPoints },
    );
  }
}

// 928 调用 MeteringService 的真实路径（P0-R1：统一收口 FLAT_UNIT 父单聚合 + settleAggregatedCommit）：
// 4 项 MeterKey 种子与 asset.understand 同构（catalog-seed-data.ts, mode: 'FLAT_UNIT', unitCostMicros: 0, pointsPerUnit: 1），
// 因此 estimatedUsage.mode 必须为 'FLAT_UNIT'，传 'LLM_TOKEN' 会因 rule.mode !== usage.mode 运行期直接报错。
// 点数估算：estimatedPoints = ceil(分组数/条数 × 单次基线点数)，预冻数量即 quantity。
//
// const hold = await deps.meteringService.estimateAndHold(ctx, {
//   meterKey: 'wecom.wakeup_draft',
//   estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPoints },
//   idempotencyKey,
//   allowOverdraft: false, // 硬编码禁止透支
// });
// // 子 LLM 调用（带硬 maxOutputTokens）一律以 AGGREGATE_TO_PARENT 挂到该父单 holdId 下，不单独预冻/结算
// const settle = await deps.meteringService.settleAggregatedCommit(ctx, {
//   holdId: hold.holdId,
//   actualPoints,               // 子调用汇总实耗点数
//   costCnyMicros,              // 子调用汇总成本（整数微元）
//   capOverdraftAtLimit: true,  // 方案 A：settleAggregatedCommit 会透传至 commitHold（metering.service.ts#L318-L335）
//   breakdown,                  // 子调用明细
// });
// 严禁使用 settleCommit（其不透传 capOverdraftAtLimit，会击穿 INV-03）。

// 2) packages/core-domains/src/credit/credit-commit.service.ts（P0-01 方案 A 增量 diff 示意）
// 原逻辑（第 92–100 行）：仅在 hold.allowOverdraft 为真时封顶
// 修订后（方案 A）：当 capOverdraftAtLimit === true 时，!hold.allowOverdraft 允许的额外透支上限为 0，尾差由平台吸收
let finalOverdraftDelta = plan.overdraftDelta;
let platformAbsorbedPoints = 0;
if (input.capOverdraftAtLimit && plan.overdraftDelta > 0) {
  const maxAdditionalOverdraft = hold.allowOverdraft
    ? Math.max(0, hold.overdraftLimitPoints - locked.overdraftPoints)
    : 0; // 方案 A：禁透支预冻在极端实耗略超预估时，严禁记入 overdraft_points，尾差由平台吸收
  if (plan.overdraftDelta > maxAdditionalOverdraft) {
    platformAbsorbedPoints = plan.overdraftDelta - maxAdditionalOverdraft;
    finalOverdraftDelta = maxAdditionalOverdraft;
  }
}
// 第三会计恒等式严格守恒：ledger.deltaPoints === -(bucketDeductedSum + finalOverdraftDelta)
```

---

## 3. 沉默唤醒互斥分桶、短锁占配额、撤权优先与回执补偿

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-wakeup.service.ts`（新增）、`packages/core-domains/src/wecom/services/wecom-connection.service.ts`（修改）
- **核心不变量**：`INV-02`、`INV-05`、规则 09（解绑最高优先不抢长锁 + 审批短锁占配额 + 外调移出长锁每批复核 PG 状态 + 24h 暂存箱补偿闭环）

```ts
/**
 * 1) 东八区频控与跨月 3 天冷却窗单次批量过滤（P1-03）
 * - 查询窗口：touched_at >= min(shanghaiMonthStart(now), now - 3 days)
 * - 利用部分索引 idx_wecom_wakeup_recipients_freq，一次覆盖当日1次 / 当月4次 / 跨月3天冷却
 */
const SHANGHAI_TZ = 'Asia/Shanghai';

export function evaluateFrequencyEligibility(
  now: Date,
  recentTouches: readonly { readonly sentMonthKey: string; readonly sentDateKey: string; readonly touchedAt: Date }[],
): { readonly eligible: true } | { readonly eligible: false; readonly reason: 'DAILY_LIMIT' | 'MONTHLY_LIMIT' | 'COOLDOWN_3D' } {
  const todayKey = formatDateInTz(now, SHANGHAI_TZ);      // YYYY-MM-DD
  const monthKey = formatYearMonthInTz(now, SHANGHAI_TZ); // YYYY-MM
  const cooldownCutoffMs = now.getTime() - 3 * 24 * 3600 * 1000;

  let monthCount = 0;
  for (const t of recentTouches) {
    if (t.sentDateKey === todayKey) return { eligible: false, reason: 'DAILY_LIMIT' };
    if (t.touchedAt.getTime() > cooldownCutoffMs) return { eligible: false, reason: 'COOLDOWN_3D' };
    if (t.sentMonthKey === monthKey) monthCount += 1;
  }
  if (monthCount >= 4) return { eligible: false, reason: 'MONTHLY_LIMIT' };
  return { eligible: true };
}

/**
 * 2) L2 审批批准并下发（P0-03 主审裁决 + P0-04 回执暂存箱 + P0-06 真实签名）
 */
async function approveAndDispatchWakeup(
  ctx: TenantContext,
  campaignId: WecomWakeupCampaignId,
  idempotencyKey: string,
): Promise<WecomWakeupCampaignDto> {
  assertPermission(ctx, 'content.publish');
  const now = new Date();
  const monthKey = formatYearMonthInTz(now, SHANGHAI_TZ);
  const preCamp = await loadCampaignOrThrow(ctx.tenantId, campaignId);

  // Step 1: 短连接锁（仅包毫秒级状态/配额事务，绝不包含外部网络 I/O）
  const prepared = await deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:conn-write:${preCamp.connectionId}` },
      ttlMs: 15_000,
      autoRenew: true,
      maxDurationMs: 30_000,
    },
    async () =>
      withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!conn || conn.id !== preCamp.connectionId || conn.status !== 'ACTIVE') {
          throw new AppError({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，已暂停新任务下发。' });
        }
        const camp = await wecomNurtureRepository.lockCampaignForUpdate(tx, ctx.tenantId, campaignId);
        if (camp.status !== 'PENDING_APPROVAL') return { alreadyHandled: true as const, camp };

        // 校验门店非 FROZEN + 套餐月度配额 + 审批锁内二次过滤东八区日/月/跨月3天冷却（P1-03）
        const entitlements = await resolveWecomEntitlementsInTx(tx, ctx.tenantId);
        const usedCount = await wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey);
        if (usedCount >= entitlements.monthlyWakeupCampaignLimit) {
          throw new AppError({ code: 'PLAN_QUOTA_EXCEEDED', httpStatus: 403, message: '本月沉默唤醒配额已用完，请升级套餐。' });
        }
        // 写入 DISPATCHING + quotaConsumed=true + dispatches(含确定性 claimId) + recipients(互斥唯一索引)
        return wecomNurtureRepository.markWakeupDispatchingInTx(tx, ctx.tenantId, camp, monthKey, now, ctx.userId);
      }),
  );

  if (prepared.alreadyHandled) return toCampaignDto(prepared.camp);

  // Step 2: 外调移出连接长锁，改持任务级托管锁（autoRenew: true），解绑可随时立即生效
  return deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:wakeup-exec:${campaignId}` },
      ttlMs: 30_000,
      autoRenew: true,
      maxDurationMs: 120_000,
    },
    async (handle) => {
      // 实时调用 932 resolveAssetsForWecomDispatch 校验全部 assetIds 为 PASS 并换取存储键（P0-05）
      const resolvedAssets = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
        ctx, ctx.tenantId, prepared.storeId, prepared.allAssetIds,
      );
      const mediaIdMap = await uploadUniqueAssetsViaObjectStorage(ctx, prepared.creds, resolvedAssets);

      let succeededCount = 0;
      for (const batch of chunk(prepared.staffDispatches, 3)) {
        await handle.checkpoint('remote');
        // P0-03：每批外调前轻量 PG 只读状态复核（连接 ACTIVE / 门店未冻结 / 目标员工在职）
        const activeState = await verifyConnectionAndStaffActiveReadOnly(deps.db, ctx.tenantId, prepared.connectionId, prepared.storeId, batch.map((b) => b.wecomUserId));
        if (!activeState.connectionActive) {
          // P1-R5：撤权时将「当前 batch 起的全部剩余未执行 dispatches 与 recipients」一并置 FAILED，
          // 避免后续批次滞留 PENDING 5 分钟后被误报 952 工单
          await markRemainingDispatchesFailed(
            ctx.tenantId, campaignId, remainingFrom(prepared.staffDispatches, batch), 'WECOM_CONNECTION_INACTIVE',
          );
          break;
        }
        await Promise.all(batch.map(async (item) => {
          if (!activeState.activeUserIds.has(item.wecomUserId)) {
            await markDispatchAndRecipientsFailed(ctx.tenantId, item.dispatchId, 'STAFF_RESIGNED');
            return;
          }
          try {
            const res = await deps.gateway.addMsgTemplate(ctx.tenantId, prepared.connectionId, prepared.creds, {
              senderWecomUserId: item.wecomUserId,
              externalUserIds: item.externalUserIds,
              text: item.text,
              attachments: item.assetIds.map((aid) => ({ msgtype: 'image', image: { media_id: mediaIdMap.get(aid)! } })),
            });
            succeededCount += 1;
            // P0-04：本地写库失败时写 RedisKeys.externalOperationReceipt(tid, dispatchId, claimId) TTL=24h，绝不重发
            await persistDispatchReceiptOrStageOutbox(deps.db, deps.redis, ctx.tenantId, item.dispatchId, item.claimId, res.msgId);
          } catch (err) {
            // P1-03：单 dispatch 失败同事务置关联 recipients.receipt_status = 'FAILED'，不误占官方频控
            await markDispatchAndRecipientsFailed(ctx.tenantId, item.dispatchId, err);
          }
        }));
      }

      // P1-R5：无论正常结束、撤权中断，均聚合全部 dispatch 终态收敛 campaign 主单（全败回滚 quotaConsumed=false）
      return finalizeCampaignStatus(ctx.tenantId, campaignId, succeededCount, prepared.staffDispatches.length);
    },
  );
}

/**
 * 3) wecom.nurture_receipt_poll 滞留回执补偿子步骤（P0-04 规则 09 闭环）
 * - 平台只读扫描 dispatch_status = 'PENDING' 且 updated_at < now - 2m（<= 200 条）
 * - 命中暂存箱则幂等回补 wecom_msgid 并删键；超 5m 真无回执置 UNKNOWN 并登记 952 recovery_cases
 */
/**
 * P1-R4：滞留恢复独立查询，不与 last_synced_at ASC 分页混用（PENDING/DISPATCHING 的 last_synced_at 为 NULL，
 * ASC 默认 NULLS LAST，活跃记录 > 200 条时会被饿死）：
 *   SELECT ... FROM wecom_wakeup_dispatches
 *   WHERE dispatch_status = 'PENDING' AND updated_at < now() - interval '2 minutes'
 *   ORDER BY updated_at ASC, id ASC LIMIT 200
 *   （两表列名不同：唤醒 dispatches 用 dispatch_status = 'PENDING'；朋友圈 moments_tasks 用 status = 'DISPATCHING'，分别查询，P2-N3）
 * 每次更新 dispatch 终态后，同事务聚合其 campaign 下全部 dispatch，自动收敛主单终态
 * （若主单卡 DISPATCHING 因外调崩溃/失锁，亦由本步骤收敛为 SENT / PARTIAL_FAILED / FAILED / UNKNOWN）。
 * 952 登记：recovery_cases.kind = 'WECOM_NURTURE_DISPATCH_UNKNOWN'，
 * recovery-audit.repository.ts#isAnomalyStillPresent 新增该 kind 分支：
 *   dispatch_status 仍为 'UNKNOWN'（或 campaign 仍 DISPATCHING）→ true；已回补/人工核销为终态 → false（工单 VERIFIED 关单）。
 */
async function recoverStuckDispatchReceipt(
  ctx: TenantContext,
  dispatch: { readonly id: WecomWakeupDispatchId; readonly claimId: string; readonly updatedAt: Date },
): Promise<void> {
  const key = RedisKeys.externalOperationReceipt(ctx.tenantId, dispatch.id, dispatch.claimId);
  const raw = await withRedisTimeout(deps.redis.get(key), 250, 'wecom.receipt_outbox_get');
  if (raw) {
    const { wecomMsgId } = JSON.parse(raw) as { wecomMsgId: string };
    await wecomNurtureRepository.backfillDispatchMsgIdIdempotently(deps.db, ctx.tenantId, dispatch.id, wecomMsgId);
    await deps.redis.del(key);
    return;
  }
  if (Date.now() - dispatch.updatedAt.getTime() > 5 * 60 * 1000) {
    await wecomNurtureRepository.markDispatchUnknownAndOpenRecoveryCase(deps.db, ctx.tenantId, dispatch.id);
  }
}
```

---

## 4. 朋友圈按员工实际下发日限 3 条与实时媒体复核

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-moments.service.ts`（新增）、`packages/core-domains/src/assets/distribution.ts`（新增 `resolveAssetsForWecomDispatch`）
- **核心不变量**：`INV-02`（按东八区**实际下发日 `dispatchedDateKey`** 统计员工日限 3 条 + 932 `resolveAssetsForWecomDispatch` 绕开硬拒 `assets` 的 `file-query.port.ts`）

```ts
/**
 * 事务内按东八区实际下发日校验目标员工官方朋友圈 3 条上限（P1-03 + P0-06）
 * - 统计 status IN ('DISPATCHING', 'SENT', 'PARTIAL_FAILED', 'UNKNOWN') 且 dispatched_date_key = todayKey；
 * - 跨日审批（周二审批周一草稿）按周二实际下发日统计，杜绝绕过官方限额。
 */
async function assertStaffDailyMomentsLimitInTx(
  tx: TenantTx,
  tenantId: TenantId,
  dispatchedDateKey: string, // 东八区实际下发日 YYYY-MM-DD
  targetWecomUserIds: readonly string[],
  memberNameMap: ReadonlyMap<string, string>,
): Promise<void> {
  const existingTasks = await wecomNurtureRepository.listActiveMomentsByDispatchedDateInTx(
    tx, tenantId, dispatchedDateKey,
  );
  const countByStaff = new Map<string, number>();
  for (const t of existingTasks) {
    for (const uid of t.targetWecomUserIdsJson) {
      countByStaff.set(uid, (countByStaff.get(uid) ?? 0) + 1);
    }
  }
  const exceededNames = targetWecomUserIds
    .filter((uid) => (countByStaff.get(uid) ?? 0) >= 3)
    .map((uid) => memberNameMap.get(uid) ?? uid);

  if (exceededNames.length > 0) {
    throw new AppError({
      code: 'WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED',
      httpStatus: 409,
      message: `${exceededNames.join('、')} 等员工今日已达企微朋友圈 3 条上限，建议顺延至明日发送。`,
      detail: { exceededStaffNames: exceededNames, suggestedNextDate: addDaysInTz(dispatchedDateKey, 1, SHANGHAI_TZ) },
    });
  }
}

// packages/core-domains/src/assets/distribution.ts（P0-05 新增端口方法）
// 一次批量校验 assetIds 归属当前租户/门店、状态为 ACTIVE 且 light === 'PASS'，
// 返回 { assetId, storageKey, mimeType, fileSize }[]，由 wecom 经 ObjectStoragePort 读取 Buffer 上传企微。
// 任意缺失或 light !== 'PASS'（含 BLOCKED / CHECKING）直接抛 AppError.complianceBlocked。
// P1-R9：storageKey 由 932 内部直接查 storage_files.object_key 返回「纯 COS 对象键」（严禁含 '::' 的 assets 复合键，
// 否则回落 worker-app.ts fileQueryPort 必 404）；wecom 经 ObjectStoragePort 以该纯键读 Buffer，不经 fileQueryPort。
```

---

## 5. 20 秒欢迎语窗冷查 `unionid`、零阻塞降级与落库一致

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-welcome-memory.service.ts`（新增）+ `wecom-welcome.service.ts`（增量修改）
- **核心不变量**：`INV-04`、`NFR-01`（P0-02：本地未命中时 800ms 硬超时冷查 `getExternalContactDetail` 取 `unionid`；250ms `getdel` 原子消费；持久化实发正文供 `executeIngestJob` 一致落库）

```ts
const WELCOME_MEMORY_TTL_SEC = 72 * 3600;
const WELCOME_COLD_LOOKUP_TIMEOUT_MS = 800; // NFR-01 冷查预算内
const WELCOME_MEMORY_READ_TIMEOUT_MS = 250;
const WELCOME_MIN_REMAINING_WINDOW_MS = 5_000;

/** 20s 欢迎语队列消费端（executeWelcomeJob）内嵌零阻塞探查（P0-02） */
async function resolveWelcomeTextWithinWindow(
  deps: { redis: RedisClient; db: LingShuDb; gateway: WecomGatewayPort; logger: Logger },
  input: {
    readonly tenantId: TenantId;
    readonly connectionId: WecomConnectionId;
    readonly creds: WecomCredentials;
    readonly allowDynamicMemoryWelcome: boolean;
    readonly contactExternalUserId: string;
    readonly frozenTemplateText: string;
    readonly expiresAt: Date;
  },
): Promise<{ readonly text: string; readonly source: 'DYNAMIC_MEMORY' | 'TEMPLATE_FALLBACK' }> {
  if (!input.allowDynamicMemoryWelcome) {
    return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
  }
  try {
    // 1. 优先查本地 wecomIdentityRepository（真实导出名，P0-06）
    const identity = await withTenantTransaction(deps.db, input.tenantId, (tx) =>
      wecomIdentityRepository.findByContactExternalUserId(tx, input.tenantId, input.connectionId, input.contactExternalUserId), // P1-R9/N1：真实签名 (tx, tenantId, connectionId, contactExternalUserId)
    );
    let unionid = identity?.unionid ?? null;

    // 2. P0-02：首次扫码高优 WELCOME 早于 INGEST，本地必为空；剩余窗口 > 5s 时 800ms 硬超时冷查一次
    if (!unionid && input.expiresAt.getTime() - Date.now() > WELCOME_MIN_REMAINING_WINDOW_MS) {
      const detail = await deps.gateway.getExternalContactDetail(
        input.tenantId,
        input.connectionId,
        input.creds,
        input.contactExternalUserId,
        { signal: AbortSignal.timeout(WELCOME_COLD_LOOKUP_TIMEOUT_MS) },
      );
      unionid = detail?.unionid ?? null;
    }
    if (!unionid) {
      return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
    }

    // 3. 250ms 硬超时（带第 3 参 operation，P0-06）+ 原子 GETDEL 消费
    const key = RedisKeys.wecomWelcomeMemory(input.tenantId, unionid);
    const raw = await withRedisTimeout(
      deps.redis.getdel(key),
      WELCOME_MEMORY_READ_TIMEOUT_MS,
      'wecom.welcome_memory_getdel',
    );
    if (!raw) return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };

    const parsed = WelcomeMemoryDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || !parsed.data.compliancePassed) {
      return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
    }
    return { text: parsed.data.text, source: 'DYNAMIC_MEMORY' };
  } catch (err) {
    deps.logger.warn({ tenantId: input.tenantId, err }, 'wecom welcome memory lookup failed, falling back to template');
    return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
  }
}
// P1-R6：WELCOME（800ms 冷查）与 INGEST 并发乱序的双向一致性（wecom_action_jobs 无独立结果列，故复用既有加密快照列）：
// 1) executeWelcomeJob 在 sendWelcomeMsg 成功后，于同一事务内
//    a. 将 { sentWelcomeText, welcomeSource } 写回该 job 的 snapshotCipher（加密，同时清除 welcomeCode）；
//    b. 若 welcomeSource === 'DYNAMIC_MEMORY'：按 wecom_msg_id（同 baseKey）幂等 UPDATE 已落库的
//       wecom_messages.content_text 与 wecom_sessions.last_message_preview（INGEST 先于 WELCOME 落库的场景）。
// 2) executeIngestJob 落库时先读同 baseKey WELCOME job 的 snapshotCipher.sentWelcomeText（WELCOME 先于 INGEST 的场景），
//    读不到则写模板正文；两条路径均按 wecom_msg_id 幂等，最终内容一致，并重置 isDeletedByCustomer = false。
```

---

## 6. 存量外部联系人逐页自续投与批量入池

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-contact-sync.service.ts`（新增）、`packages/core-domains/src/lead/lead-ingest.service.ts`（新增 `ingestLeadsBatch`）
- **核心不变量**：`INV-01`、`NFR-02`（P0-05 消除 5,000 人 N+1 事务风暴；P1-05 乐观条件更新防覆写 `CANCELLED` 与僵尸恢复）

```ts
const MAX_PAGES_PER_JOB_STEP = 2; // 单次 Job 最多处理 2 页（<= 200 人），落游标后自续投下一 Job

async function executeSyncStep(ctx: TenantContext, runId: WecomContactSyncRunId): Promise<void> {
  await deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:contact-sync:${runId}` },
      ttlMs: 30_000,
      autoRenew: true,
      maxDurationMs: 120_000,
    },
    async (handle) => {
      const run = await loadSyncRun(ctx.tenantId, runId);
      if (run.status !== 'RUNNING' && run.status !== 'PAUSED_RATE_LIMIT') return;

      let memberIdx = run.cursorMemberIdx;
      let nextCursor = run.cursorNextPage ?? undefined;
      let totalProcessed = run.syncedCount + run.mergedCount;
      let pagesDone = 0;

      while (pagesDone < MAX_PAGES_PER_JOB_STEP && memberIdx < run.memberUserIdsJson.length && totalProcessed < run.maxCap) {
        await handle.checkpoint('remote');
        // P0-03：每页外调前轻量 PG 复核连接仍 ACTIVE 且同步任务未被解绑取消
        const alive = await verifySyncRunAndConnectionActive(deps.db, ctx.tenantId, runId, run.connectionId);
        if (!alive) return;

        const batchUserIds = run.memberUserIdsJson.slice(memberIdx, memberIdx + 20);
        const page = await deps.gateway.batchGetExternalContactsByUser(ctx.tenantId, run.connectionId, creds, {
          userIds: batchUserIds,
          cursor: nextCursor,
          limit: Math.min(100, run.maxCap - totalProcessed),
        });

        // P0-05：单事务批量 upsert wecom_contact_identities（重置 isDeletedByCustomer=false）+ 944 ingestLeadsBatch
        const stats = await ingestContactPageBatchInTx(ctx, run, page.items);
        totalProcessed += stats.synced + stats.merged;
        pagesDone += 1;

        if (page.nextCursor) {
          nextCursor = page.nextCursor;
        } else {
          memberIdx += batchUserIds.length;
          nextCursor = undefined;
        }
        // P1-05：乐观条件更新 WHERE status IN ('RUNNING', 'PAUSED_RATE_LIMIT')，防止覆写已撤权的 CANCELLED
        const updated = await saveSyncCursorProgressIfActive(ctx.tenantId, runId, { memberIdx, nextCursor, stats });
        if (!updated) return;
      }

      if (memberIdx < run.memberUserIdsJson.length && totalProcessed < run.maxCap) {
        // P1-R9：jobQueue.enqueue 真实签名为 (queueName, jobName, envelope)，须带完整 JobEnvelope（jobs.ts#L630-L635）
        await deps.jobQueue.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          'wecom.contact_sync_step',
          {
            // P1-N2：JobEnvelope 全字面量（jobs.ts#L555-L564，shared 内无 buildJobEnvelope helper）；
            // idempotencyKey 为确定性游标键，保证同一游标重复续投只执行一次
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            idempotencyKey: `wcsync:${runId}:${memberIdx}:${nextCursor ?? 'start'}`,
            deliveryId: `wcsync:${runId}:${memberIdx}:${nextCursor ?? 'start'}`,
            triggerSource: 'event',
            payload: { runId },
          },
        );
        return;
      }
      const finalStatus = totalProcessed >= run.maxCap && memberIdx < run.memberUserIdsJson.length
        ? 'CAP_REACHED'
        : 'COMPLETED';
      await markSyncRunFinishedIfActive(ctx.tenantId, runId, finalStatus);
    },
  );
}
```

---

## 7. 私域盲区一键反哺幂等分发

- **目标文件**：`packages/core-domains/src/wecom/services/wecom-feedback.service.ts`（新增）、`packages/core-domains/src/wecom/ports.ts`（新增 `WecomKbFeedbackPort`）
- **核心不变量**：`INV-01`、`BR-09`（P0-06：通过 `WecomKbFeedbackPort` 注入 976、`sourceChannel: 'wecom_feedback'`、`WecomComplianceGuardPort` 真实签名；P1-07：934 无名片页抛 `GEO_ANCHOR_NOT_FOUND` 且保持 `PENDING`）

```ts
async function applyInsightFeedback(
  ctx: TenantContext,
  insightId: WecomFeedbackInsightId,
  input: { target: WecomFeedbackTarget; title: string; content: string; storeId?: StoreId; idempotencyKey: string },
): Promise<ApplyFeedbackResultDto> {
  await assertFeedbackApplyAllowed(ctx); // LITE 抛 WECOM_PLAN_REQUIRED (403, 不跳 /forbidden)
  assertPermission(ctx, input.target === 'KB_QA' ? 'kb.manage' : 'content.generate');

  const insight = await loadInsightOrThrow(ctx.tenantId, insightId);
  const existing = insight.appliedTargetsJson[input.target];
  if (existing) return { reused: true, ...existing };

  // P0-06：遵循 WecomComplianceGuardPort 真实签名
  const comp = await deps.complianceGuard.checkFields(ctx, {
    text: `${input.title}\n${input.content}`,
    channel: 'WECHAT_PRIVATE',
    scene: 'private_assist',
    aiDisclosureIncluded: true,
  });
  if (comp.decision === 'BLOCK') {
    throw AppError.complianceBlocked('反哺内容包含违禁词，请修改后再确认。');
  }

  let ref: { targetRefId: string; deepLink: string };
  if (input.target === 'KB_QA') {
    // P0-06：经 WecomKbFeedbackPort 注入，枚举使用小写 'wecom_feedback'
    // P1-R8：装配层按规则选库（kb-management.service.ts#submitQaBatch(ctx, kbId, body)，store_manager 禁写 TENANT_GLOBAL）：
    //   店长仅可选本店 STORE_SCOPED 库；老板优先该门店库，无则默认 TENANT_GLOBAL；
    //   无可用库抛 AppError(KB_NOT_FOUND)，原洞察保持 PENDING，不记 appliedTargets。
    const doc = await deps.kbFeedbackPort.submitQaBatch(ctx, {
      storeId: input.storeId ?? insight.storeId ?? undefined,
      items: [{ question: input.title, answer: input.content }],
      sourceChannel: 'wecom_feedback',
    });
    ref = { targetRefId: doc.id, deepLink: `/knowledge?docId=${doc.id}` };
  } else if (input.target === 'GEO_FAQ_DRAFT') {
    // P1-07：无活跃名片页抛 GEO_ANCHOR_NOT_FOUND(404)，原洞察保持 PENDING；内部校验非 FROZEN 与 snapshotVersion+1
    const page = await deps.geoAnchor.appendFaqDraft(ctx, {
      storeId: input.storeId ?? insight.storeId ?? undefined,
      question: input.title,
      answer: input.content,
      idempotencyKey: `wfbk:${insightId}:geo`,
    });
    ref = { targetRefId: page.id, deepLink: `/geo?anchorId=${page.id}` };
  } else {
    const item = await deps.viralRadar.createObjectionTopicDraft(ctx, {
      storeId: input.storeId ?? insight.storeId ?? undefined,
      title: input.title,
      objectionSummary: input.content,
      idempotencyKey: `wfbk:${insightId}:viral`,
    });
    ref = { targetRefId: item.id, deepLink: `/viral?radarId=${item.id}` };
  }

  await recordAppliedTarget(ctx.tenantId, insightId, input.target, {
    ...ref,
    idempotencyKey: input.idempotencyKey,
    appliedByUserId: ctx.userId,
  });
  return { reused: false, ...ref };
}
```

---

## 8. A2UI 业务卡契约、Props Schema 与宿主接线

- **目标文件**：`packages/shared/src/wecom.ts`（3 张卡 Props Schema 与 `WecomFeedbackKindSchema = z.enum(['KF_BLIND_SPOT','LOST_OBJECTION'])`，与 930 同构，`a2ui-catalog.ts` 仅引用并注册，避免循环引用；P2-N2）、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/ui/src/ai/wecom-cards.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`
- **核心不变量**：`INV-06`（P0-07：完整 `.strict()` Props Zod Schema 含 `canDecide`/`resolvedState`/可读业务名；工作台宿主 3 个 `modalKind` 复用 `/scrm` 弹窗 + 4 个 `DIRECT_API` handler；`sys_wecom` 补齐轻催工具）

```ts
// 1) packages/shared/src/wecom.ts（3 张新卡 .strict() Props Zod Schema，a2ui-catalog.ts 引用注册）
export const WecomWakeupConfirmCardPropsSchema = z.object({
  campaignId: WecomWakeupCampaignIdSchema,
  approvalId: z.string().startsWith('hitl_'),
  campaignTitle: z.string().min(1),      // 可读业务主题，不裸露内部 ID
  storeName: z.string().optional(),
  eligibleCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  groupSummaries: z.array(z.object({
    label: z.string().min(1),
    customerCount: z.number().int().nonnegative(),
    previewText: z.string().min(1),
    assetCount: z.number().int().min(0).max(9),
  })).max(5),
  quotaRemainingAfter: z.number().int().nonnegative(),
  canDecide: z.boolean(),                // store_operator 为 false 时置灰审批主按钮
  cannotDecideReason: z.string().max(200).optional(),
  complianceSummary: z.string().max(120).optional(), // 980 合规绿标摘要
  // P0-R2：与 a2ui-catalog.ts HITL 收敛协议一致，使用对象型 HitlApprovalResolvedState，严禁自定义字符串枚举
  resolvedState: HitlApprovalResolvedStateSchema.optional(),
}).strict();

export const WecomMomentsConfirmCardPropsSchema = z.object({
  taskId: WecomMomentsTaskIdSchema,
  approvalId: z.string().startsWith('hitl_'),
  taskTitle: z.string().min(1),
  storeName: z.string().optional(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rhythmLabel: z.string().min(1),
  contentPreview: z.string().min(1),
  assetCount: z.number().int().min(0).max(9),
  targetStaffNames: z.array(z.string().min(1)),
  canDecide: z.boolean(),
  cannotDecideReason: z.string().max(200).optional(),
  complianceSummary: z.string().max(120).optional(),
  resolvedState: HitlApprovalResolvedStateSchema.optional(), // P0-R2
}).strict();

export const WecomFeedbackDigestCardPropsSchema = z.object({
  windowDays: z.union([z.literal(7), z.literal(30)]),
  canApplyKb: z.boolean(),               // 按 kb.manage 控制「沉淀至知识库」
  canApplyFeedback: z.boolean(),         // PRO+ 且非只读
  items: z.array(z.object({
    insightId: WecomFeedbackInsightIdSchema,
    kind: WecomFeedbackKindSchema, // P1-R1：共享枚举 'KF_BLIND_SPOT' | 'LOST_OBJECTION'，对齐 PRD §8.2 C
    title: z.string().min(1),
    hitCount: z.number().int().positive(),
    suggestedTarget: z.enum(['KB_QA', 'GEO_FAQ_DRAFT', 'VIRAL_TOPIC_DRAFT']),
    status: z.enum(['PENDING', 'FEEDBACK_APPLIED', 'IGNORED']),
  })).max(10),
}).strict();

// 1.1) P2-R1：3 张卡在 a2ui-catalog 中声明 allowedActionKinds：
//   wecom_wakeup_confirm / wecom_moments_confirm → ['HITL_DECISION', 'INSPECT_NAV', 'DIRECT_API']（nudge 为 DIRECT_API）
//   wecom_feedback_digest → ['DIRECT_API', 'INSPECT_NAV']（apply / ignore 为 DIRECT_API，详情为 INSPECT_NAV）

// 2) packages/shared/src/a2ui-actions.ts 登记白名单：
// A2UI_DIRECT_API_KEYS += 'wecom.wakeup.nudge' | 'wecom.moments.nudge' | 'wecom.feedback.apply' | 'wecom.feedback.ignore'
// LIQUID_INSPECT_MODAL_KINDS += 'wecom_wakeup_detail' | 'wecom_moments_detail' | 'wecom_feedback_apply_confirm'

// 3) 工作台宿主接线（P0-07 + P2-03）：
// - WorkbenchPage.tsx：新增 3 个 modalKind 分支，直接复用 ScrmWakeupDetailModal / ScrmMomentsModal / ScrmFeedbackApplyModal
// - useWorkbenchController.ts：新增 4 个 DIRECT_API handler 映射到 scrm.api.ts
// - sys-wecom.pack.ts：新增 7 工具（含 sys_wecom_nudge_unconfirmed_staff；存量同步确认复用 system_op_confirm）
```

---

## 9. 第 2 轮复评补充契约（P1-R2 / P1-R3 / P1-R7 / P2-R1）

- **目标文件**：`packages/shared/src/proactive-routine.ts`、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`、`packages/core-domains/src/wecom/ports.ts`、`apps/api/src/modules/wecom/wecom-nurture.routes.ts`、`apps/job-worker/src/worker-app.ts`

```ts
// 1) P1-R2/N3：直接在 packages/shared/src/proactive-routine.ts 既有 ROUTINE_TYPES（z.enum 数组）末尾追加 3 个值，
//    不另建平行常量；getRoutineKindByType 全部归 'SCHEDULED'；同步核对 proactive_routines 的 DB CHECK 约束/迁移（0060 内一并更新）
//   'WECOM_WAKEUP_SCAN'（沉默唤醒巡检）| 'WECOM_MOMENTS_SCHEDULE'（朋友圈周排期）| 'WECOM_FEEDBACK_CLUSTER'（盲区聚类）
// ProactiveCreditQueryPort.getAccountSummary 不返回冻结态 status（proactive-routine.service.ts#L53-L58），
// 且 executor 默认 MIN_CREDIT_ENTRY_POINTS = 50 门槛不适用。因此 executor 对这 3 类：
//   - 跳过 50 点门槛与通用余额预检；
//   - 调用装配层注入的 wecomNurtureRoutineTrigger(ctx, routineType)；其内部复用 checkWecomNurtureCreditPrecheck
//     （含 status !== 'ACTIVE' 冻结判定），不通过则回传 { skippedCredit: true } 由 executor 记为「余额/冻结跳过」，不计失败、不扣点。

// 2) P1-R7：WecomModelPort 扩展 4 个 928 LLM 方法（均带 billingContext 与 maxOutputTokens，对齐 930 既有 4 方法风格，ports.ts#L207-L263）
export interface WecomModelPort {
  // ...930 既有 4 方法
  draftWakeupGroups(ctx: TenantContext, input: DraftWakeupInput & { maxOutputTokens: number; billingContext: BillingCallContext }): Promise<DraftWakeupOutput>;
  draftMomentsPosts(ctx: TenantContext, input: DraftMomentsInput & { maxOutputTokens: number; billingContext: BillingCallContext }): Promise<DraftMomentsOutput>;
  clusterFeedbackInsights(ctx: TenantContext, input: ClusterFeedbackInput & { maxOutputTokens: number; billingContext: BillingCallContext }): Promise<ClusterFeedbackOutput>;
  draftWelcomeMemory(ctx: TenantContext, input: DraftWelcomeMemoryInput & { maxOutputTokens: number; billingContext: BillingCallContext }): Promise<DraftWelcomeMemoryOutput>;
}
// billingContext.aggregation = 'AGGREGATE_TO_PARENT' + parentHoldId，子调用不单独预冻。
// 装配层：apps/api 与 apps/job-worker 各实现并透传 maxOutputTokens（worker-app.ts#L1430-L1545 现有适配器未透传，须补齐）。

// 3) P1-R3：审批接口统一请求体（唤醒与朋友圈同构，路径 .../approve）
export const WecomNurtureApproveBodySchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().max(200).optional(),   // REJECTED 时可填；驳回仅置 CANCELLED，不占配额、不外调
  idempotencyKey: z.string().min(8).max(64),
}).strict();

// 4) P2-R1：PUT /scrm/nurture/automation 直接复用 @lingshu/shared 既有 assertWecomTenantConfigPermission(ctx)，不重复手写权限判断。
```

**前端 TRIAL 约束（P1-R3）**：`ScrmPage.tsx` 顶层先判定套餐（既有 `ctx/plan` 信息），`TRIAL` 租户直接渲染 `ScrmTrialSandbox`，**不发起** `GET /scrm/nurture/overview`，避免多余 403 toast；仅非 `TRIAL` 才请求 overview。
