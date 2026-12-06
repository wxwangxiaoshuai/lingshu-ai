# 商业模式 v2 底座重构 代码设计附录（for review check）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | Feature：982 | 状态：设计示意（尚未写入生产源码、未运行测试）

本附录聚焦核心契约、零 I/O 领域纯函数、幂等迁移 DDL 及高风险并发/防竞态编排骨架，供架构与代码评审阶段核验不变量与边界决策；外围样板代码（路由透传、日志字段映射、基础 CRUD）已省略。

---

## 1. 共享契约（`packages/shared`）

### 1.1 `packages/shared/src/enums.ts`（变更）

```ts
// [变更] 四档订阅套餐编码与权威等级序（彻底替换 STARTER / GROWTH / FLAGSHIP）
export const PLAN_CODES = ['TRIAL', 'LITE', 'PRO', 'ENTERPRISE'] as const;
export const PlanCodeSchema = z.enum(PLAN_CODES);
export type PlanCode = z.infer<typeof PlanCodeSchema>;

export const PLAN_CODE_RANKS: Readonly<Record<PlanCode, number>> = {
  TRIAL: 0,
  LITE: 1,
  PRO: 2,
  ENTERPRISE: 3,
};

// [新增] 商品销售渠道：SELF_SERVE 自助购买 / CONTACT_SALES 大客户联系销售
export const CATALOG_PURCHASE_CHANNELS = ['SELF_SERVE', 'CONTACT_SALES'] as const;
export const CatalogPurchaseChannelSchema = z.enum(CATALOG_PURCHASE_CHANNELS);
export type CatalogPurchaseChannel = z.infer<typeof CatalogPurchaseChannelSchema>;

// [变更] 移除 'ADDON'
export const CATALOG_SKU_TYPES = ['PLAN', 'TRIAL_PACK', 'CREDIT_PACK'] as const;
```

### 1.2 `packages/shared/src/catalog-pricing.ts`（变更）

```ts
// [变更] 周期折扣配置：新增声明式首月特惠价（PLAN_LITE 预置 99_000_000）
export const CatalogCycleDiscountsSchema = z.object({
  firstMonthPromoPriceMicros: z.number().int().min(0).optional(),
  quarterlyDiscountBps: z.number().int().min(1).max(10_000).optional(),
  yearlyDiscountBps: z.number().int().min(1).max(10_000).optional(),
  yearlyBonusMonths: z.number().int().min(0).max(12).optional(),
});

// [变更] CatalogSkuPayloadSchema：移除 delta* Add-on 字段，新增商业模式 v2 权益字段
export const CatalogSkuPayloadSchema = z
  .object({
    maxStores: z.number().int().min(0).optional(),
    maxSubAccounts: z.number().int().min(0).optional(),
    maxDesktopNodes: z.number().int().min(0).optional(),
    maxSocialAccounts: z.number().int().min(0).optional(),
    freeStorageGb: z.number().int().min(0).optional(),
    cloudConcurrencyLimit: z.number().int().min(1).optional(),
    creditPackDiscountBps: z.number().int().min(1_000).max(10_000).optional(),
    carryoverRateBps: z.number().int().min(0).max(10_000).optional(),
    allowTempHire: z.boolean().optional(),
    monthlyGrantPoints: z.number().int().min(0).optional(),
    grantPoints: z.number().int().min(0).optional(),
    validDays: z.number().int().min(1).max(3650).optional(),
    features: z.array(z.string().min(1).max(64)).optional(),
  })
  .passthrough();

// [变更] 商家端脱敏公开商品 DTO：CONTACT_SALES 时 basePriceMicros 为 null
export interface PublicCatalogSkuDto {
  readonly skuCode: string;
  readonly skuType: CatalogSkuType;
  readonly planCode: PlanCode | null;
  readonly purchaseChannel: CatalogPurchaseChannel;
  readonly displayName: string;
  readonly description: string;
  readonly badgeText: string | null;
  readonly highlight: boolean;
  readonly sortOrder: number;
  readonly version: number;
  readonly basePriceMicros: number | null;
  readonly cycleDiscounts: CatalogCycleDiscounts;
  readonly payload: CatalogSkuPayload;
  readonly eligibilityRule: SkuEligibilityRule | null;
}
```

### 1.3 `packages/shared/src/subscription.ts`（变更）

```ts
// [变更] 移除 ADDON_PURCHASE；新增 credit_carryover 守护任务
export const SUBSCRIPTION_ORDER_BIZ_TYPES = [
  'TRIAL_PACK_PURCHASE',
  'PLAN_PURCHASE',
  'PLAN_UPGRADE',
  'PLAN_RENEWAL',
  'CREDIT_PACK_PURCHASE',
] as const;

export const SUBSCRIPTION_LIFECYCLE_JOBS = [
  'monthly_grant',
  'credit_carryover',
  'downgrade_switch',
  'lifecycle_expiry',
] as const;

// [新增] 管理端人工开通定制权益覆写 Schema（BR-02 严格边界校验）
export const CustomEntitlementsOverrideSchema = z.object({
  monthlyGrantPoints: z.number().int().min(0).max(100_000_000).optional(),
  freeStorageGb: z.number().int().min(1).max(100_000).optional(),
  cloudConcurrencyLimit: z.number().int().min(1).max(1_000).optional(),
  creditPackDiscountBps: z.number().int().min(1_000).max(10_000).optional(),
  carryoverRateBps: z.number().int().min(0).max(10_000).optional(),
  enabledAgents: z.array(z.string().trim().min(1).max(64)).min(1).max(64).optional(),
  maxStores: z.number().int().min(1).max(100_000).optional(),
  maxSubAccounts: z.number().int().min(1).max(100_000).optional(),
  maxDesktopNodes: z.number().int().min(1).max(100_000).optional(),
  maxSocialAccounts: z.number().int().min(1).max(100_000).optional(),
});

// [变更] 移除 addons，新增 customContractAmountMicros 与 customEntitlementsOverride
export const AdminManualActivateBodySchema = z.object({
  skuCode: SkuCodeInputSchema,
  billingCycle: BillingCycleSchema,
  customContractAmountMicros: z.number().int().min(0).optional(),
  customEntitlementsOverride: CustomEntitlementsOverrideSchema.optional(),
  offlinePaymentRef: z.string().trim().min(1).max(128).optional(),
  reason: z.string().trim().min(2).max(500),
  idempotencyKey: IdempotencyKeySchema,
});
```

---

## 2. 计费领域纯函数（`packages/billing`）

### 2.1 `packages/billing/src/domain/plans.ts` & `quota.ts`（变更 + 新增）

```ts
/** 平台允许跨档按次临时雇佣的高阶 AI 员工集合（BR-10） */
export const TEMP_HIREABLE_AGENT_CODES = [
  'radar',
  'voice_outbound',
  'legal',
  'live_host',
  'multi_store_brain',
  'private_skill',
] as const;

export const AGENT_TEMP_HIRE_METER_KEY = 'agent.temp_hire' as const;

export interface TenantEntitlementsSnapshot {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  /** 以下四项为防滥用软上限，降级不冻结 */
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  /** 免费素材空间额度（GB，超额按 storage.overage 日扣而非硬拦截） */
  readonly freeStorageGb: number;
  readonly cloudConcurrencyLimit: number;
  readonly creditPackDiscountBps: number;
  readonly carryoverRateBps: number;
  readonly allowTempHire: boolean;
  readonly enabledAgents: readonly string[];
  readonly canExecuteActiveAiTasks: boolean;
  readonly updatedAt: string;
}

export type AgentAccessDecision =
  | { readonly decision: 'INCLUDED' }
  | { readonly decision: 'TEMP_HIRE_ALLOWED'; readonly meterKey: typeof AGENT_TEMP_HIRE_METER_KEY }
  | {
      readonly decision: 'DENIED';
      readonly reasonCode:
        | 'SUBSCRIPTION_INACTIVE'
        | 'TEMP_HIRE_NOT_ALLOWED'
        | 'AGENT_NOT_HIREABLE';
    };

/**
 * [新增] AI 员工运行时准入纯函数（FR-05 / BR-10）
 * 1. 订阅不可执行 AI 任务（INACTIVE/FROZEN_READONLY/ARCHIVED）-> 一律 DENIED
 * 2. 在编（enabledAgents 包含）-> INCLUDED
 * 3. 允许临时雇佣且属于平台高阶可雇佣集合 -> TEMP_HIRE_ALLOWED
 * 4. 其余 -> DENIED
 */
export function checkAgentAccess(
  entitlements: Pick<
    TenantEntitlementsSnapshot,
    'canExecuteActiveAiTasks' | 'enabledAgents' | 'allowTempHire'
  >,
  agentCode: string,
): AgentAccessDecision {
  if (!entitlements.canExecuteActiveAiTasks) {
    return { decision: 'DENIED', reasonCode: 'SUBSCRIPTION_INACTIVE' };
  }
  if (entitlements.enabledAgents.includes(agentCode)) {
    return { decision: 'INCLUDED' };
  }
  if (!entitlements.allowTempHire) {
    return { decision: 'DENIED', reasonCode: 'TEMP_HIRE_NOT_ALLOWED' };
  }
  if ((TEMP_HIREABLE_AGENT_CODES as readonly string[]).includes(agentCode)) {
    return { decision: 'TEMP_HIRE_ALLOWED', meterKey: AGENT_TEMP_HIRE_METER_KEY };
  }
  return { decision: 'DENIED', reasonCode: 'AGENT_NOT_HIREABLE' };
}
```

### 2.2 `packages/billing/src/domain/catalog-pricing.ts`（新增加油包折扣算价）

```ts
/**
 * [新增] 算力加油包档位折扣算价纯函数（FR-03 / BR-06 / NFR-01）
 * 强制使用 BigInt 单次向上取整：ceil(basePriceMicros * quantity * discountBps / 10000)
 */
export function calculateCreditPackQuote(params: {
  readonly sku: PricingCatalogSkuView;
  readonly quantity: number;
  readonly creditPackDiscountBps?: number;
}): {
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly quantity: number;
  readonly discountBps: number;
  readonly listAmountMicros: number;
  readonly payAmountMicros: number;
  readonly grantPoints: number;
  readonly effectiveUnitValueMicros: number;
} {
  if (params.sku.skuType !== 'CREDIT_PACK') {
    throw AppError.validation({ skuCode: ['目标商品不是算力加油包（CREDIT_PACK）'] });
  }
  const qty = Math.max(1, Math.trunc(params.quantity));
  const discountBps = Math.max(1_000, Math.min(10_000, Math.trunc(params.creditPackDiscountBps ?? 10_000)));
  const listAmount = BigInt(Math.max(0, Math.trunc(params.sku.basePriceMicros))) * BigInt(qty);
  // BigInt 单次向上取整，杜绝浮点精度漂移
  const payAmount = (listAmount * BigInt(discountBps) + 9_999n) / 10_000n;
  const grantPoints = Math.max(0, Math.trunc(params.sku.payload.grantPoints ?? 0)) * qty;
  const effectiveUnitValueMicros = grantPoints > 0 ? Number(payAmount / BigInt(grantPoints)) : 0;

  return {
    skuCode: params.sku.skuCode,
    skuVersion: params.sku.version,
    quantity: qty,
    discountBps,
    listAmountMicros: toSafeInteger(listAmount, '加油包原价'),
    payAmountMicros: toSafeInteger(payAmount, '加油包折后实付价'),
    grantPoints,
    effectiveUnitValueMicros,
  };
}
```

### 2.3 `packages/billing/src/domain/subscription-pricing.ts`（升档实付残值折算）

```ts
// [变更] 移除 activeAddons 与 addonAlignLines，新增 actualCurrentPeriodPaidMicros
export function calculateSubscriptionUpgradeQuote(params: {
  readonly fromSku: PricingCatalogSkuView;
  readonly toSku: PricingCatalogSkuView;
  readonly currentCycle: BillingCycle;
  readonly targetCycle: BillingCycle;
  readonly remainingPeriodDays: number;
  readonly totalPeriodDays: number;
  readonly remainingBillMonthDays: number;
  readonly totalBillMonthDays: number;
  /** BR-04 / BR-05：当期实际实付金额（如首月特惠 ¥99 或大客户合同价）；缺省回退目录周期价 */
  readonly actualCurrentPeriodPaidMicros?: number | null;
}): SubscriptionUpgradeQuoteResult {
  // ... 等级序与周期序校验保持不变 ...
  const oldQuote = calculateSkuCycleQuote(params.fromSku, params.currentCycle);
  const newQuote = calculateSkuCycleQuote(params.toSku, params.targetCycle);

  const effectiveOldPaid =
    typeof params.actualCurrentPeriodPaidMicros === 'number' && params.actualCurrentPeriodPaidMicros >= 0
      ? BigInt(Math.trunc(params.actualCurrentPeriodPaidMicros))
      : BigInt(oldQuote.payAmountMicros);

  const oldResidual = (effectiveOldPaid * safeRemain) / safeTotal;
  // SAME_CYCLE：newProrated - oldResidual；SHORT_TO_LONG：newQuote.payAmountMicros - oldResidual
}
```

---

## 3. 数据库 Schema 与幂等迁移（`packages/db`）

### 3.1 `packages/db/migrations/0011_commercial_model_v2.sql`（新增，关键片段）

```sql
-- 1. catalog_skus 增加销售渠道列
ALTER TABLE catalog_skus
  ADD COLUMN IF NOT EXISTS purchase_channel TEXT NOT NULL DEFAULT 'SELF_SERVE';
COMMENT ON COLUMN catalog_skus.purchase_channel IS
  '销售渠道：SELF_SERVE-商家自助购买, CONTACT_SALES-大客户联系销售线下签约';

-- 2. subscriptions 增加首月特惠防套利标记与当期实付金额
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS has_ever_subscribed_formal BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS current_period_paid_micros BIGINT;
COMMENT ON COLUMN subscriptions.has_ever_subscribed_formal IS
  '是否曾开通或支付过正式主套餐（LITE/PRO/ENTERPRISE），一经置 true 永不回退，用于首月特惠防套利';
COMMENT ON COLUMN subscriptions.current_period_paid_micros IS
  '当前计费周期生效订单实付金额（微元），用于途中升档残值按实付折算';

-- 3. 存量四档枚举幂等映射与旧 Add-on 清理
UPDATE subscriptions SET plan_code = 'LITE' WHERE plan_code = 'STARTER';
UPDATE subscriptions SET plan_code = 'PRO' WHERE plan_code IN ('GROWTH', 'FLAGSHIP');
UPDATE subscriptions SET pending_plan_code = 'LITE' WHERE pending_plan_code = 'STARTER';
UPDATE subscriptions SET pending_plan_code = 'PRO' WHERE pending_plan_code IN ('GROWTH', 'FLAGSHIP');
UPDATE subscriptions
  SET has_ever_subscribed_formal = TRUE
  WHERE plan_code IN ('LITE', 'PRO', 'ENTERPRISE')
     OR status IN ('ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD');

-- 清洗 tenants.entitlements_snapshot 中的旧 planCode 与 maxStorageGb -> freeStorageGb
UPDATE tenants
  SET entitlements_snapshot =
    (entitlements_snapshot - 'maxStorageGb')
    || CASE
         WHEN entitlements_snapshot ? 'maxStorageGb'
           THEN jsonb_build_object('freeStorageGb', entitlements_snapshot->'maxStorageGb')
         ELSE '{}'::jsonb
       END
    || CASE entitlements_snapshot->>'planCode'
         WHEN 'STARTER' THEN '{"planCode":"LITE"}'::jsonb
         WHEN 'GROWTH' THEN '{"planCode":"PRO"}'::jsonb
         WHEN 'FLAGSHIP' THEN '{"planCode":"PRO"}'::jsonb
         ELSE '{}'::jsonb
       END
  WHERE entitlements_snapshot IS NOT NULL;

-- 清理旧 Add-on 与旧档位预置 SKU（随后由 985 幂等 Seed 补齐 PLAN_LITE / PLAN_PRO / PLAN_ENTERPRISE）
DELETE FROM catalog_sku_versions WHERE sku_code IN (
  'PLAN_STARTER', 'PLAN_GROWTH', 'PLAN_FLAGSHIP',
  'ADDON_EXTRA_STORE', 'ADDON_EXTRA_DESKTOP', 'ADDON_EXTRA_SOCIAL_5', 'ADDON_EXTRA_STORAGE_50G'
);
DELETE FROM catalog_skus WHERE sku_type = 'ADDON'
   OR sku_code IN ('PLAN_STARTER', 'PLAN_GROWTH', 'PLAN_FLAGSHIP');

-- DR-01：显式同步既有 TRIAL_PACK_990 与 CREDIT_PACK_*（避免 985 幂等 Seed 跳过已存在编码导致软上限滞留旧值 1）
UPDATE catalog_skus
  SET display_name = '面试体验礼包',
      description = '一次性面试体验算力礼包，含 5,000 能量点（30 天有效）',
      payload = jsonb_build_object(
        'maxStores', 3,
        'maxSubAccounts', 10,
        'maxDesktopNodes', 2,
        'maxSocialAccounts', 10,
        'freeStorageGb', 2,
        'cloudConcurrencyLimit', 1,
        'creditPackDiscountBps', 10000,
        'carryoverRateBps', 0,
        'allowTempHire', false,
        'grantPoints', 5000,
        'validDays', 30,
        'features', jsonb_build_array('orchestrator', 'growth_trial')
      ),
      updated_at = NOW()
  WHERE sku_code = 'TRIAL_PACK_990';

UPDATE catalog_skus
  SET display_name = CASE sku_code
        WHEN 'CREDIT_PACK_100' THEN '能量点加油包（1 万点）'
        WHEN 'CREDIT_PACK_500' THEN '能量点加油包（5.5 万点）'
        WHEN 'CREDIT_PACK_2000' THEN '能量点加油包（24 万点）'
        ELSE display_name
      END,
      updated_at = NOW()
  WHERE sku_code IN ('CREDIT_PACK_100', 'CREDIT_PACK_500', 'CREDIT_PACK_2000');

-- DR-03：为 credit_buckets 新增业务无关通用局部索引，支撑结转扫描命中索引
CREATE INDEX IF NOT EXISTS idx_credit_buckets_source_expires
  ON credit_buckets (source_domain, source_type, expires_at)
  WHERE expires_at IS NOT NULL;

-- 迁移既有计量规则 plan_discount_bps 键名
UPDATE pricing_meters
  SET plan_discount_bps = jsonb_build_object(
    'TRIAL', COALESCE((plan_discount_bps->>'TRIAL')::int, 10000),
    'LITE', COALESCE((plan_discount_bps->>'LITE')::int, (plan_discount_bps->>'STARTER')::int, 10000),
    'PRO', COALESCE((plan_discount_bps->>'PRO')::int, (plan_discount_bps->>'GROWTH')::int, 10000),
    'ENTERPRISE', COALESCE((plan_discount_bps->>'ENTERPRISE')::int, (plan_discount_bps->>'FLAGSHIP')::int, 10000)
  );

-- 4. 彻底删除 subscription_addons 表
DROP TABLE IF EXISTS subscription_addons;

-- 5. 新增月赠 50% 单周期结转处理记录表（逻辑外键，无物理 FK，启用 FORCE RLS）
CREATE TABLE IF NOT EXISTS subscription_credit_carryovers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  source_bucket_id TEXT NOT NULL,
  source_order_id TEXT NOT NULL,
  expired_points BIGINT NOT NULL,
  carryover_rate_bps INTEGER NOT NULL,
  carryover_points BIGINT NOT NULL,
  status TEXT NOT NULL,
  skip_reason TEXT,
  carryover_bucket_id TEXT,
  credit_ledger_id TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_carryover_tenant_source_bucket
  ON subscription_credit_carryovers (tenant_id, source_bucket_id);
CREATE INDEX IF NOT EXISTS idx_sub_carryover_tenant_time
  ON subscription_credit_carryovers (tenant_id, processed_at);
ALTER TABLE subscription_credit_carryovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_credit_carryovers FORCE ROW LEVEL SECURITY;
-- (策略同 0010_subscription_lifecycle_and_entitlements.sql，支持 app.is_platform_admin 与 app.tenant_id)
```

---

## 4. API 用例编排与防竞态核心逻辑（`apps/api`）

### 4.1 `ENTERPRISE` 商家端脱敏出口（`catalog-pricing/domain/catalog-pricing.types.ts`）

```ts
export function toPublicCatalogSkuDto(sku: CatalogSkuEntity): PublicCatalogSkuDto {
  const isContactSales = sku.purchaseChannel === 'CONTACT_SALES';
  return {
    skuCode: sku.skuCode,
    skuType: sku.skuType,
    planCode: sku.planCode,
    purchaseChannel: sku.purchaseChannel,
    displayName: sku.displayName,
    description: sku.description,
    badgeText: sku.badgeText,
    highlight: sku.highlight,
    sortOrder: sku.sortOrder,
    version: sku.version,
    // BR-01 / NFR-04：CONTACT_SALES 内部指导价与周期折扣在商家端严格置空脱敏
    basePriceMicros: isContactSales ? null : sku.basePriceMicros,
    cycleDiscounts: isContactSales ? {} : sku.cycleDiscounts,
    payload: sku.payload,
    eligibilityRule: sku.eligibilityRule,
  };
}
```

### 4.2 `LITE` 首月特惠 ¥99 并发防刷与履约二次校验（`subscription-order.service.ts` & `subscription-fulfillment.service.ts`）

```ts
// [createPurchaseOrder] 调用 994 createOrder 前拦截并发 UNPAID 首月特惠单
if (q.isFirstMonthPromo) {
  const unpaidPromoOrders = await deps.orderQueryPort.listOrdersByBizRef(
    ctx.tenantId,
    SUBSCRIPTION_BIZ_DOMAIN,
    q.sku.skuCode,
    { bizTypes: ['PLAN_PURCHASE'], paymentStatuses: ['UNPAID'] },
  );
  const conflictOrder = unpaidPromoOrders.find(
    (o) =>
      o.idempotencyKey !== input.idempotencyKey &&
      (o.bizSnapshot as SubscriptionOrderBizSnapshot | null)?.isFirstMonthPromo === true,
  );
  if (conflictOrder) {
    throw AppError.of({
      code: 'SUBSCRIPTION_PROMO_ORDER_EXISTS',
      httpStatus: 409,
      message: '您已有一笔待支付的首月特惠订单，请完成原单支付或关闭原单后再试',
      meta: { existingOrderId: conflictOrder.id },
    });
  }
}

// [applyFulfillmentInTx] 锁住 subscriptions 行后二次防并发双享校验
if (params.bizType === 'PLAN_PURCHASE' && params.snapshot.isFirstMonthPromo && sub.hasEverSubscribedFormal) {
  throw new OrderSnapshotConflictError('首月特惠履约冲突：该租户已使用过正式主套餐首购资格');
}
```

### 4.3 月赠 50% 单周期结转守护任务（`subscription-lifecycle.jobs.ts`）

```ts
/**
 * [新增] FR-04 / BR-07 / BR-08：原始月赠桶 50% 单周期结转守护任务
 * 1. 先跨租户扫描到期原始月赠桶（sourceType='PLAN_MONTHLY_GRANT' 且非 isCarryover）
 * 2. 若桶仍 ACTIVE，先调 995 expireTenantBuckets(tenantId, traceId, now) 写入不可变 EXPIRE 流水
 * 3. 读取 EXPIRE 流水 abs(deltaPoints) 作为权威过期余量（免疫 995 惰性过期抢先清零）
 * 4. 事务内先锁 subscriptions 再校验状态并幂等发放结转桶（继承 sourceRefId、有效期 min(30天, 自然月)-1s）
 */
async function runCreditCarryoverJob(now: Date = new Date()) {
  const traceId = IdFactory.trace();
  const handle = await deps.lock.acquire({
    target: { scope: 'system', resource: 'subscription:job:credit_carryover' },
    ttlMs: 60_000,
    waitTimeoutMs: 0,
    traceId,
  });
  if (!handle) {
    return { skipped: true, scannedTenants: 0, grantedCount: 0, skippedCount: 0, failedCount: 0 };
  }

  try {
    const candidates = await deps.creditQueryPort.listExpiredBucketsBySourcePlatform({
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceType: 'PLAN_MONTHLY_GRANT',
      expiredAfter: addDays(now, -35), // DR-03：35 天保护窗口 + 命中 idx_credit_buckets_source_expires 局部索引
      expiredBefore: now,
      excludeMetaFlag: 'isCarryover',
      limit: 500,
    });
    const byTenant = groupByTenant(candidates);
    let grantedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const [tenantId, buckets] of byTenant) {
      try {
        // 过滤已处理过的桶（GRANTED 或 SKIPPED）
        const processedIds = await deps.subStore.findProcessedCarryoverBucketIds(
          tenantId,
          buckets.map((b) => b.bucketId),
        );
        const pending = buckets.filter((b) => !processedIds.has(b.bucketId));
        if (pending.length === 0) continue;

        // 若存在尚未核销的 ACTIVE 到期桶，先触发 995 核销写入不可变 EXPIRE 流水
        if (pending.some((b) => b.status === 'ACTIVE')) {
          await deps.creditService.expireTenantBuckets(tenantId, traceId, now);
        }

        // 读取权威 EXPIRE 流水余量
        const expiredPointsMap = await deps.creditQueryPort.findExpiredBucketLedgerPoints(
          tenantId,
          pending.map((b) => b.bucketId),
        );

        const afterCommits: Array<() => Promise<void>> = [];
        await deps.subStore.runInTenantTx(tenantId, async (tx) => {
          const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
          const snap = buildTenantEntitlementsSnapshot({
            planCode: sub.planCode,
            subscriptionStatus: sub.status,
            planQuotaOverride: extractPlanQuotaOverride(sub.planSnapshot),
            now,
          });
          const eligibleSub = sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE';
          const ctx: TenantContext = {
            traceId,
            tenantId,
            userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
            role: 'platform_admin',
          };

          for (const bucket of pending) {
            const expiredPoints = expiredPointsMap.get(bucket.bucketId) ?? 0;
            const carryoverPoints =
              eligibleSub && expiredPoints > 0
                ? Math.floor((expiredPoints * snap.carryoverRateBps) / 10_000)
                : 0;

            if (!eligibleSub || expiredPoints <= 0 || carryoverPoints <= 0) {
              const skipReason = !eligibleSub
                ? 'SUBSCRIPTION_INELIGIBLE'
                : expiredPoints <= 0
                  ? 'EXPIRED_ZERO'
                  : 'CARRYOVER_ZERO';
              await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
                sourceBucketId: bucket.bucketId,
                sourceOrderId: bucket.sourceRefId,
                expiredPoints,
                carryoverRateBps: snap.carryoverRateBps,
                carryoverPoints: 0,
                status: 'SKIPPED',
                skipReason,
                carryoverBucketId: null,
                creditLedgerId: null,
                processedAt: now,
              });
              skippedCount += 1;
              continue;
            }

            // 有效期取 min(30天, 1自然月) - 1秒，确保同 priority=2 下恒严格早于新月赠桶优先扣减
            const thirtyDays = addDays(bucket.expiresAt, 30);
            const oneCalMonth = addCalendarMonths(bucket.expiresAt, 1);
            const carryoverExpiresAt = new Date(
              Math.min(thirtyDays.getTime(), oneCalMonth.getTime()) - 1_000,
            );

            const grantRes = await deps.creditService.grantCredits(ctx, {
              tx,
              now, // DR-03：透传模拟时间，保障 AC-05 时间推进集成测试 100% 确定性
              idempotencyKey: `carryover:${bucket.bucketId}`,
              points: carryoverPoints,
              bucketCategory: 'SUBSCRIPTION',
              priority: 2,
              expiresAt: carryoverExpiresAt,
              refundable: true,
              unitValueMicros: 0,
              sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
              sourceType: 'PLAN_MONTHLY_CARRYOVER',
              sourceRefId: bucket.sourceRefId, // 继承原订单 ID，原单退款自动连带回收
              meta: { isCarryover: true, sourceBucketId: bucket.bucketId },
            });
            if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);

            await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
              sourceBucketId: bucket.bucketId,
              sourceOrderId: bucket.sourceRefId,
              expiredPoints,
              carryoverRateBps: snap.carryoverRateBps,
              carryoverPoints,
              status: 'GRANTED',
              skipReason: null,
              carryoverBucketId: grantRes.bucketId ?? null,
              creditLedgerId: grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? null,
              processedAt: now,
            });
            grantedCount += 1;
          }
        });

        if (afterCommits.length > 0) await runAllAfterCommits(afterCommits);
      } catch (err) {
        failedCount += 1;
        deps.logger.warn({ err, traceId, tenantId }, '月赠积分结转守护任务单租户处理失败，已隔离跳过');
      }
    }

    return { skipped: false, scannedTenants: byTenant.size, grantedCount, skippedCount, failedCount };
  } finally {
    await handle.release();
  }
}
```

---

## 5. 评审修订确认清单

1. **DR-01（已闭环）**：`0011` 显式 `UPDATE catalog_skus` 同步既有 `TRIAL_PACK_990`（`面试体验礼包`、软上限 `3/10/2/10`、`freeStorageGb: 2`）与 `CREDIT_PACK_*`，并注明清理 Redis `ls:sys:catalog:*` 热缓存。
2. **DR-02（已闭环）**：`current_period_paid_micros` 补齐 5 类写路径契约（含同档提前续费累加、低配提前续费生效日切换）及升级/续费退款 `previousPeriodPaidMicros` 还原。
3. **DR-03（已闭环）**：`credit_buckets` 新增通用局部索引 `idx_credit_buckets_source_expires`，结转扫描加 35 天下界窗口，995 `grantCredits` 与 `expireTenantBuckets` 均支持可选 `now?: Date`。
4. **DR-04（已闭环）**：首月特惠历史正式主套餐查询调用 `hasPaidOrder` 显式传入 `fulfillmentStatuses: []`。
