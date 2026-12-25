# Feature 928 供评审的代码设计附录（CODE_DESIGN）

> 所属主文：[TECH_DESIGN.md](TECH_DESIGN.md) | 风险分级：`L4` | 声明：本文代码均为**设计示意与关键骨架（尚未写入生产源码，未编译/运行）**，全部跨包/库签名已对照 `main @ 601c191` 真实源码核实（含第 1~5 轮 L4 评审全部 P0/P1/P2 修正与 P0-01 方案 A），待审核心分支均已展开，不以 TODO 隐藏决策。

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
- `wecom_moments_tasks` 增补 `dispatched_date_key`（东八区实际下发日），`idx_wecom_moments_tasks_dispatch_date` 为部分索引 `WHERE dispatched_date_key IS NOT NULL`，列表查询显式 `.select(...)` 排除 `staff_results_json`（P2-4E）；
- `wecom_wakeup_dispatches` 与 `wecom_moments_tasks` 增补跨租户部分索引，支撑平台只读分页回采与滞留恢复；迁移文件编号为 `0061_wecom_nurture_and_feedback.sql`（`0060` 已被主干占用，P1-4A）。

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
 * 2) L2 审批批准并下发（P0-03 主审裁决 + P0-04 回执暂存箱 + P0-5A 固定锁序与真实 HITL 信号链路）
 * - 锁序红线（彻底消除 AB-BA 死锁）：
 *   * 分布式锁：若存在 approvalId 且 !opts?.fromHitlResume，固定先 `hitl:decide:${approvalId}` 再 `wecom:conn-write:${connectionId}`；
 *   * PG 事务：固定先 `hitl_approvals`（transitionFromPending） → `wecom_connections`（lockActiveByTenant） → 草稿表（lockCampaignForUpdate）。
 * - 强校验 `transitionFromPending` 非空：若已被 `/workbench` 驳回/过期/作废，在事务内将草稿收敛 `CANCELLED` 并提交后抛 409，绝不误下发。
 * - 移除不存在的 `cardStateBroadcaster`，经窄端口 `WecomHitlSyncPort` 在同事务调 `agentSignalRepository.signalTurn`
 *   （resultJson 带 `decidedViaScrm: true`）+ `agentEventRepository.appendEventsAtomic`，提交后调 `AgentCoordinator.publishSessionCommitted` + `publishTurnWake`。
 */
async function approveAndDispatchWakeup(
  ctx: TenantContext,
  campaignId: WecomWakeupCampaignId,
  idempotencyKey: string,
  opts?: { readonly fromHitlResume?: boolean },
): Promise<WecomWakeupCampaignDto> {
  assertPermission(ctx, 'content.publish');
  const now = new Date();
  const monthKey = formatYearMonthInTz(now, SHANGHAI_TZ);
  const preCamp = await loadCampaignOrThrow(ctx.tenantId, campaignId);
  const needHitlLock = Boolean(preCamp.approvalId) && opts?.fromHitlResume !== true;

  // Step 1: 短锁事务（绝不包含外部网络 I/O）
  const runPrepareInConnLock = () =>
    deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:conn-write:${preCamp.connectionId}` },
        ttlMs: 15_000,
        autoRenew: true,
        maxDurationMs: 30_000,
      },
      async () =>
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          // PG 固定锁序 1/3：先收敛 hitl_approvals（与 agent-hitl.service.ts / sweep 保持同序，零 AB-BA 死锁）
          let hitlSync: WecomHitlSyncTxResult | null = null;
          if (needHitlLock && preCamp.approvalId && deps.hitlSyncPort) {
            hitlSync = await deps.hitlSyncPort.syncScrmDecisionInTx(tx, ctx, {
              approvalId: preCamp.approvalId,
              cardKind: 'wecom_wakeup_confirm',
              decision: 'APPROVED',
              reason: null,
              decisionIdempotencyKey: `scrm-decide:${idempotencyKey}`,
              decidedAt: now,
            });
            if (hitlSync.outcome === 'CONFLICT_TERMINAL') {
              // 审批单已被工作台驳回/过期/作废：同事务收敛草稿为 CANCELLED（提交落库后再在事务外抛 409，绝不误下发）
              if (hitlSync.latestStatus !== 'APPROVED') {
                await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [preCamp.approvalId], now);
              }
              return { conflict: true as const, latestStatus: hitlSync.latestStatus };
            }
          }

          // PG 固定锁序 2/3：锁 wecom_connections
          const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
          if (!conn || conn.id !== preCamp.connectionId || conn.status !== 'ACTIVE') {
            throw new AppError({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，已暂停新任务下发。' });
          }

          // PG 固定锁序 3/3：锁草稿表
          const camp = await wecomNurtureRepository.lockCampaignForUpdate(tx, ctx.tenantId, campaignId);
          if (camp.status !== 'PENDING_APPROVAL') return { alreadyHandled: true as const, camp, hitlSync };

          // 校验门店非 FROZEN + 套餐月度配额 + 审批锁内二次过滤东八区日/月/跨月3天冷却（P1-03）
          const entitlements = await resolveWecomEntitlementsInTx(tx, ctx.tenantId);
          const usedCount = await wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey);
          if (usedCount >= entitlements.monthlyWakeupCampaignLimit) {
            throw new AppError({ code: 'PLAN_QUOTA_EXCEEDED', httpStatus: 403, message: '本月沉默唤醒配额已用完，请升级套餐。' });
          }
          // 写入 DISPATCHING + quotaConsumed=true + dispatches(含确定性 claimId) + recipients(互斥唯一索引)
          const next = await wecomNurtureRepository.markWakeupDispatchingInTx(tx, ctx.tenantId, camp, monthKey, now, ctx.userId);
          return { ...next, hitlSync };
        }),
    );

  // 分布式锁固定顺序：存在 approvalId 且非 fromHitlResume 时，先持 hitl:decide:${approvalId} 再持 wecom:conn-write:${connectionId}
  const prepared = needHitlLock
    ? await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${preCamp.approvalId!}` },
          ttlMs: 15_000,
          autoRenew: true,
          waitTimeoutMs: 3_000,
        },
        runPrepareInConnLock,
      )
    : await runPrepareInConnLock();

  if ('conflict' in prepared) {
    throw AppError.of({
      code: 'HITL_APPROVAL_ALREADY_DECIDED',
      httpStatus: 409,
      message:
        prepared.latestStatus === 'APPROVED'
          ? '该唤醒方案已由工作台批准下发，请刷新查看进度'
          : '该唤醒方案关联的工作台审批单已驳回、过期或作废，已自动取消草稿',
    });
  }

  // P0-5A：短事务提交后经 WecomHitlSyncPort 调 AgentCoordinator.publishSessionCommitted + publishTurnWake
  if (prepared.hitlSync?.afterCommit && deps.hitlSyncPort) {
    await deps.hitlSyncPort.publishAfterCommit(ctx, prepared.hitlSync.afterCommit);
  }
  if ('alreadyHandled' in prepared && prepared.alreadyHandled) return toCampaignDto(prepared.camp);

  // Step 2: 外调移出连接长锁，改持任务级托管锁（autoRenew: true），解绑可随时立即生效
  return deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:wakeup-exec:${campaignId}` },
      ttlMs: 30_000,
      autoRenew: true,
      maxDurationMs: 120_000,
    },
    async (handle) => {
      // 实时调用 932 resolveAssetsForWecomDispatch 校验全部 assetIds 为 PASS 并换取 { providerCode, storageKey }（P0-05 / P1-4J / P2-5A）
      const resolvedAssets = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
        ctx, ctx.tenantId, prepared.storeId, prepared.allAssetIds,
      );
      // 透传 providerCode 至 WecomAssetSearchPort.downloadAssetBuffer(storageKey, providerCode) -> storageRegistry.get(providerCode)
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
 * 952 登记（P1-4C）：拆分为两个独立 kind，避免漏验朋友圈 wmom_*：
 *   - 'WECOM_WAKEUP_DISPATCH_UNKNOWN'（objectId = wwdisp_*）→ recovery-audit.repository.ts#isAnomalyStillPresent 查 wecom_wakeup_dispatches.dispatch_status === 'UNKNOWN'；
 *   - 'WECOM_MOMENTS_DISPATCH_UNKNOWN'（objectId = wmom_*）→ 查 wecom_moments_tasks.status === 'UNKNOWN'；
 *   已回补/人工核销为终态时返回 false，952 复核消费者即可 VERIFIED 正常关单。
 *
 * P0-5A / P1-5A / P1-5B：双入口审批全路径双向同步契约（零死锁、零悬挂 Turn、全作废联动）：
 *   1) WecomHitlSyncPort.syncScrmDecisionInTx（在 apps/api/src/modules/wecom/index.ts 装配实现，不引入 core-domains -> apps/api 倒依赖）：
 *      - 若 decisionIdempotencyKey 已在同审批单命中（幂等重放），直接返回 { outcome: 'IDEMPOTENT_REPLAY' }；
 *      - 调 hitlApprovalRepository.transitionFromPending(...)；
 *      - 若返回 null，查 hitlApprovalRepository.findById 返回 { outcome: 'CONFLICT_TERMINAL', latestStatus }；
 *      - 跃迁成功后同事务调：
 *        a) agentSignalRepository.signalTurn(tx, ctx.tenantId, {
 *             signalKey: SignalKeys.hitl(approvalId), idempotencyKey: decisionIdempotencyKey,
 *             targetStatus: 'COMPLETED',
 *             resultJson: { approvalId, decision, decidedBy: ctx.userId, decidedByRole: ctx.role,
 *               effectiveArgs: updated.originalArgs ?? {}, decisionReason: reason ?? null, decidedViaScrm: true },
 *           })（确保 agent_ledger_entries 与 agent_turns 立即退出 WAITING，避免 24h 后 wait_deadline_sweep 覆写 EXPIRED）；
 *        b) agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, { sessionId, threadId, turnId, runId: null, events })
 *           写入 card/state_updated（含 resolvedState）及（signalRes.applied 时）turn/state_changed；
 *      - publishAfterCommit(ctx, afterCommit) 调 AgentCoordinator.publishSessionCommitted + publishTurnWake。
 *   2) /scrm 驳回（decision === 'REJECTED'）：存在 approvalId 时同样持 hitl:decide:${approvalId} 锁，
 *      PG 事务先调 syncScrmDecisionInTx('REJECTED') 再锁草稿置 CANCELLED，提交后 publishAfterCommit。
 *   3) /workbench 与 /approvals 全部 4 处反向作废路径（同事务将关联 PENDING_APPROVAL 草稿置 CANCELLED）：
 *      - apps/api/src/modules/agent/agent-hitl.service.ts（REJECTED 与惰性 markExpired）；
 *      - apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts（markExpiredByIdIdempotent 超时过期）；
 *      - packages/agent-runtime/src/adapters/db-hitl-gate.ts（onApprovalCreatedInTx 处理 replacePendingAndCreate 返回的 cancelledApprovalIds，并原子回填 created.id 至草稿表）；
 *      - apps/api/src/modules/agent/agent-turn-control.service.ts（调 cancelPendingByTurnIdReturningIds 取消 Turn 时批量置关联草稿 CANCELLED）。
 *   4) 禁用 APPROVED_WITH_EDITS（P1-5B）：
 *      - agent-hitl.service.ts 对 toolName IN ('sys_wecom_prepare_wakeup', 'sys_wecom_prepare_moments') 拒绝 APPROVED_WITH_EDITS，
 *        抛 AppError.of({ code: 'HITL_EDIT_NOT_SUPPORTED', httpStatus: 422, message: '...' })，引导至详情弹窗微调后再批准。
 *   5) 工作台工具 execute() 幂等短路（P0-5A）：
 *      - sys_wecom_prepare_wakeup / sys_wecom_prepare_moments 的 execute() 若检测到恢复信号含 decidedViaScrm === true，
 *        或查库目标草稿已非 PENDING_APPROVAL，直接返回草稿最新状态摘要，严禁二次下发；正常从工作台批准恢复时传 `{ fromHitlResume: true }` 跳过 HITL 跃迁。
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

// packages/core-domains/src/assets/distribution.ts（P0-05 / P1-R9 / P1-4J 新增端口方法）
// 一次批量校验 assetIds 归属当前租户/门店、状态为 ACTIVE 且 light === 'PASS'，
// 关联 storage_files 强制过滤 status = 'CONFIRMED' AND deleted_at IS NULL，
// 返回 { assetId, providerCode, storageKey, mimeType, fileSize }[]：
//   - storageKey 为 storage_files.object_key 纯 COS 对象键（严禁含 '::' 的 assets 复合键）；
//   - worker-app.ts 经 storageRegistry.get(providerCode) 读取 Buffer 上传企微（并顺手清理既有 '::' 回落 fileQueryPort 的隐患）。
// 任意缺失、文件未确认或 light !== 'PASS'（含 BLOCKED / CHECKING）直接抛 AppError.complianceBlocked。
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
// P1-4G：推活码入队 wecom.welcome_memory_prepare 的幂等键绑定本次推码时间戳：
//   `wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt.getTime()}`
//   确保 72h 内同会话二次推码可重新生成并覆盖缓存、重置 TTL（避免静态键被队列去重丢弃）。
//
// P1-R6 / P1-4B：WELCOME（800ms 冷查）与 INGEST 并发乱序的确定性消息键 + 行锁串行化：
// 1) wecom_messages.wecom_msg_id 统一改为确定性 `welcome_receipt:${baseKey}`（替代原 `welcome_receipt:${claimed.id}`），
//    消除两任务键不匹配问题。
// 2) executeWelcomeJob 与 executeIngestJob 提交事务均先通过 wecomActionJobRepository 新增的四列行锁方法：
//    `lockByIdempotencyKeyForUpdate(tx, tenantId, connectionId, 'WELCOME', 'welcome:' + baseKey)`（P2-5B）
//    精准命中既有唯一索引 `uq_wecom_action_jobs_conn_kind_idem (tenant_id, connection_id, kind, idempotency_key)`
//    执行 `SELECT ... FOR UPDATE` 串行化（若无 welcomeCode 则 executeIngestJob 跳过该行锁），彻底消除 READ COMMITTED 并发丢更新竞态：
//    a. executeWelcomeJob 持锁将 { sentWelcomeText, welcomeSource } 写回 snapshotCipher（加密并清 welcomeCode）；
//       若 welcomeSource === 'DYNAMIC_MEMORY'，按 wecom_msg_id = `welcome_receipt:${baseKey}` 幂等 UPDATE
//       已落库的 wecom_messages.content_text 与 wecom_sessions.last_message_preview（INGEST 先于 WELCOME 场景）。
//    b. executeIngestJob 持锁读取同 baseKey WELCOME job 的 snapshotCipher.sentWelcomeText 落库
//       （WELCOME 先于 INGEST 场景，读不到则落模板正文），并重置 isDeletedByCustomer = false。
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

        // P0-05 / P1-4J：单页 <= 100 人严禁逐条循环：
        //   1) 按 externalUserId 排序防并发死锁；
        //   2) upsertSyncedContactsBatch 一次性批量 INSERT ... ON CONFLICT DO UPDATE（重置 isDeletedByCustomer=false）；
        //   3) 944 ingestLeadsBatch 一次性 IN 查重 + 批量写入（autoHandoff: false），遇 23505 唯一冲突降级单条重试，单页 SQL <= 15 次。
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
    // P1-07 / P2-4F：多店老板对 storeId=null 洞察反哺时弹窗必选目标门店（默认预选主门店），后端缺省兜底主门店；
    // 无活跃名片页抛 GEO_ANCHOR_NOT_FOUND(404)，原洞察保持 PENDING；内部校验非 FROZEN 与 snapshotVersion+1
    const targetStoreId = input.storeId ?? insight.storeId ?? (await resolvePrimaryActiveStoreIdOrThrow(ctx));
    const page = await deps.geoAnchor.appendFaqDraft(ctx, {
      storeId: targetStoreId,
      question: input.title,
      answer: input.content,
      idempotencyKey: `wfbk:${insightId}:geo`,
    });
    ref = { targetRefId: page.id, deepLink: `/geo?anchorId=${page.id}` };
  } else {
    const targetStoreId = input.storeId ?? insight.storeId ?? (await resolvePrimaryActiveStoreIdOrThrow(ctx));
    const item = await deps.viralRadar.createObjectionTopicDraft(ctx, {
      storeId: targetStoreId,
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
- **核心不变量**：`INV-06`（P0-07 / P1-4E / P1-4F：完整 `.strict()` Props Zod Schema 含 `canDecide`/`resolvedState`/可读业务名；工作台宿主 3 个 `modalKind` 复用 `/scrm` 弹窗 + 1 个 `DIRECT_API` handler `wecom.feedback.ignore`；`sys_wecom` 补齐轻催工具与审批 `approvalId` 回填）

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

// 1.1) P1-4E / P1-4F / P2-R1：3 张卡在 a2ui-catalog 中声明 allowedActionKinds：
//   wecom_wakeup_confirm / wecom_moments_confirm → ['HITL_DECISION', 'INSPECT_NAV']
//     （审批卡审批前未下发、审批后立即收敛，不承载轻催 DIRECT_API；工作台轻催统一由 sys_wecom_nudge_unconfirmed_staff 工具与详情弹窗承接）
//   wecom_feedback_digest → ['INSPECT_NAV', 'DIRECT_API']
//     （反哺统一走 INSPECT_NAV: wecom_feedback_apply_confirm 弹居中确认弹窗，不注册 DIRECT_API 避免绕过弹窗；ignore 走 DIRECT_API）

// 2) packages/shared/src/a2ui-actions.ts 登记白名单：
// A2UI_DIRECT_API_KEYS += 'wecom.feedback.ignore'（仅新增此 1 项，P1-4E/P1-4F）
// LIQUID_INSPECT_MODAL_KINDS += 'wecom_wakeup_detail' | 'wecom_moments_detail' | 'wecom_feedback_apply_confirm'

// 3) 工作台宿主接线（P0-07 / P2-03 / P1-4E / P1-4F）：
// - WorkbenchPage.tsx：新增 3 个 modalKind 分支，直接复用 ScrmWakeupDetailModal / ScrmMomentsModal / ScrmFeedbackApplyModal
//   （ScrmFeedbackApplyModal 通过 GET /scrm/feedback/insights/:id 按 insightId 拉取单条洞察详情）
// - useWorkbenchController.ts：新增 1 个 DIRECT_API handler（wecom.feedback.ignore）映射到 scrm.api.ts
// - sys-wecom.pack.ts：新增 7 工具（含 sys_wecom_nudge_unconfirmed_staff；存量同步确认复用 system_op_confirm）；
//   * system-pack-governance.ts：sys_wecom_prepare_wakeup / sys_wecom_prepare_moments 显式 isHardRedline: true（禁渐进授权自动降级，P1-5A）；
//   * db-hitl-gate.ts：HitlCustomCardResult.cardKind 增补 'wecom_wakeup_confirm' | 'wecom_moments_confirm'、
//     STORE_TARGETED_HITL_TOOLS 增补两工具、createDbHitlGateAdapter 增补可选 onApprovalCreatedInTx(tx, ctx, { created, cancelledApprovalIds })
//     回调，在 replacePendingAndCreate 同事务内原子回填 created.id 至草稿表并将 cancelledApprovalIds 关联草稿置 CANCELLED（P1-5A/P1-5B）；
//   * execute() 命中 decidedViaScrm: true 或草稿已非 PENDING_APPROVAL 时幂等短路返回摘要（P0-5A）。
```

---

## 9. 第 2~5 轮复评补充契约（P1-R2 / P1-R3 / P1-4D / P1-4H / P2-4A~4D / P0-5A / P1-5A~5B / P2-5A~5B）

- **目标文件**：`packages/shared/src/proactive-routine.ts`、`packages/shared/src/proactive-routine-labels.ts`、`packages/core-domains/src/agent-ops/proactive-routine.service.ts`、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`、`packages/core-domains/src/wecom/ports.ts`、`packages/agent-runtime/src/core/system-pack-governance.ts`、`packages/agent-runtime/src/adapters/db-hitl-gate.ts`、`packages/db/src/repositories/hitl-approval.repo.ts`、`packages/db/src/repositories/wecom-action-job.repository.ts`、`apps/api/src/modules/wecom/wecom-nurture.routes.ts`、`apps/api/src/modules/agent/agent-hitl.service.ts`、`apps/api/src/modules/agent/agent-turn-control.service.ts`、`apps/job-worker/src/worker-app.ts`

```ts
// 1) P1-R2 / P1-N3 / P1-4A / P2-4B / P2-4D：
//    - 直接在 packages/shared/src/proactive-routine.ts 既有 ROUTINE_TYPES 末尾追加 3 个值：
//        'WECOM_WAKEUP_SCAN'（沉默唤醒巡检）| 'WECOM_MOMENTS_SCHEDULE'（朋友圈周排期）| 'WECOM_FEEDBACK_CLUSTER'（盲区聚类）
//    - getRoutineKindByType 全部归 'SCHEDULED'；同步在 proactive-routine-labels.ts 的 ROUTINE_TYPE_LABELS 补齐 3 项中文标签（穷尽 Record<RoutineType, string> 防编译报错）；
//    - 经核实 0043_proactive_routines_and_broadcasts.sql 中 routine_type 为普通 TEXT NOT NULL（无 DB CHECK 约束），仅在 0061 迁移中更新列注释。
//    - ProactiveCreditQueryPort.getAccountSummary 不返回冻结态 status，且 50 点门槛不适用：
//      * proactive-routine.executor.ts 与 proactive-routine.service.ts#resumeRoutine（P2-4D）均对这 3 类跳过 50 点门槛与通用余额预检；
//      * executor 调用双端装配层（apps/api 与 apps/job-worker）注入的 wecomNurtureRoutineTrigger(ctx, routineType)，
//        其内部复用 checkWecomNurtureCreditPrecheck（含 status !== 'ACTIVE' 冻结判定），不通过回传 { skippedCredit: true } 记为跳过不计失败。
//    - P1-4D：PUT /scrm/nurture/automation 创建 946 Routine 时，若操作人为单店 store_manager（role === 'store_manager' && activeStoreCount === 1），
//      以 scope: 'STORE', storeId: activeStoreId 创建；tenant_owner 保持 scope: 'TENANT'，避免 verifyOwnerAndScopeInTx 触发 PERMISSION_REVOKED 自动暂停。

// 2) P1-R7 / P1-4H：WecomModelPort 扩展 4 个 928 LLM 方法，统一复用 ports.ts#L202-L206 既有 WecomAggregatedBillingRef
//    （{ mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }），严禁使用不存在的 BillingCallContext
export interface WecomModelPort {
  // ...930 既有 4 方法
  draftWakeupGroups(
    ctx: TenantContext,
    input: DraftWakeupInput & { readonly maxOutputTokens: number; readonly billingContext: WecomAggregatedBillingRef },
  ): Promise<DraftWakeupOutput>;
  draftMomentsPosts(
    ctx: TenantContext,
    input: DraftMomentsInput & { readonly maxOutputTokens: number; readonly billingContext: WecomAggregatedBillingRef },
  ): Promise<DraftMomentsOutput>;
  clusterFeedbackInsights(
    ctx: TenantContext,
    input: ClusterFeedbackInput & { readonly maxOutputTokens: number; readonly billingContext: WecomAggregatedBillingRef },
  ): Promise<ClusterFeedbackOutput>;
  draftWelcomeMemory(
    ctx: TenantContext,
    input: DraftWelcomeMemoryInput & { readonly maxOutputTokens: number; readonly billingContext: WecomAggregatedBillingRef },
  ): Promise<DraftWelcomeMemoryOutput>;
}
// 装配层：apps/api 与 apps/job-worker 各实现并透传 maxOutputTokens 至 modelRuntime.client.chat.invoke（worker-app.ts#L1430-L1545 须补齐透传）。

// 3) P1-R3：审批接口统一请求体（唤醒与朋友圈同构，路径 .../approve）
export const WecomNurtureApproveBodySchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().max(200).optional(),   // REJECTED 时可填；驳回仅置 CANCELLED，不占配额、不外调；若关联 approvalId 同步收敛 hitl_approvals
  idempotencyKey: z.string().min(8).max(64),
}).strict();

// 4) P2-4A：PUT /scrm/nurture/automation 复用 @lingshu/shared 既有 assertWecomTenantConfigPermission({ role: ctx.role, activeStoreCount })（wecom-helpers.ts#L218-L226）。

// 5) P0-5A / P2-5A：packages/core-domains/src/wecom/ports.ts 新增窄端口 WecomHitlSyncPort 与扩展 WecomAssetSearchPort.downloadAssetBuffer
export interface WecomHitlSyncAfterCommit {
  readonly sessionId: SessionId;
  readonly committedSeq: number | null;
  readonly wakeTurnId: AgentTurnId | null;
}

export type WecomHitlSyncTxResult =
  | { readonly outcome: 'TRANSITIONED'; readonly afterCommit: WecomHitlSyncAfterCommit }
  | { readonly outcome: 'IDEMPOTENT_REPLAY'; readonly afterCommit: null }
  | { readonly outcome: 'CONFLICT_TERMINAL'; readonly latestStatus: string };

export interface WecomHitlSyncPort {
  /** 同事务执行 transitionFromPending + signalTurn(decidedViaScrm: true) + appendEventsAtomic */
  syncScrmDecisionInTx(
    tx: TenantTx,
    ctx: TenantContext,
    input: {
      readonly approvalId: HitlApprovalId;
      readonly cardKind: 'wecom_wakeup_confirm' | 'wecom_moments_confirm';
      readonly decision: 'APPROVED' | 'REJECTED';
      readonly reason: string | null;
      readonly decisionIdempotencyKey: string;
      readonly decidedAt: Date;
    },
  ): Promise<WecomHitlSyncTxResult>;

  /** 提交后调 AgentCoordinator.publishSessionCommitted + publishTurnWake */
  publishAfterCommit(ctx: TenantContext, afterCommit: WecomHitlSyncAfterCommit): Promise<void>;
}

// WecomAssetSearchPort 增量签名（P2-5A）：
//   downloadAssetBuffer(storageKey: string, providerCode?: StorageProviderCode): Promise<{ readonly buffer: Buffer; readonly filename: string }>;

// 6) P1-5A / P1-5B：db-hitl-gate.ts 事务内回调签名示意
export type HitlOnApprovalCreatedInTx = (
  tx: TenantTx,
  ctx: TenantContext,
  event: {
    readonly created: HitlApprovalRow;
    readonly cancelledApprovalIds: readonly HitlApprovalId[];
  },
) => Promise<void>;
```

**前端 TRIAL 约束（P1-R3 / P2-4C）**：`ScrmPage.tsx` 沿用既有实时 `overview.isTrialSandbox` 短路判定，仅在 `!overview.isTrialSandbox` 时挂载 `ScrmNurtureTab` 并发起 `GET /scrm/nurture/overview`，避免 `TRIAL` 租户产生多余 403 toast。
