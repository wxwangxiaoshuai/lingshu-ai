# 商品目录、计价引擎与用量计量中心 — 代码设计附录（for review check）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | Feature：985 | 验证状态：**设计示意（尚未写入生产源码、未运行测试）**

本文档按模块展示本次核心类型、数据库 Schema、纯函数双轨算价逻辑、Redis 热缓存与 `MeteringService` 关键分支，供架构与代码设计评审使用。外围 CRUD 样板与路由 Zod 包装已省略，所有决定正确性、并发、幂等与权限边界的逻辑均完整展开。

---

## 模块 1：共享契约与上下文扩展（`packages/shared`）

**涉及文件**：
- 修改：`packages/shared/src/enums.ts`、`packages/shared/src/ids.ts`、`packages/shared/src/errors.ts`、`packages/shared/src/tenant.ts`、`packages/shared/src/index.ts`
- 新增：`packages/shared/src/catalog-pricing.ts`

```ts
// [拟议代码] packages/shared/src/enums.ts（增量追加）
export const PLAN_CODE_RANKS: Readonly<Record<PlanCode, number>> = {
  KYB_TRIAL: 0,
  STARTER: 1,
  GROWTH: 2,
  FLAGSHIP: 3,
};

export const CATALOG_SKU_TYPES = ['PLAN', 'TRIAL_PACK', 'CREDIT_PACK', 'ADDON'] as const;
export const CatalogSkuTypeSchema = z.enum(CATALOG_SKU_TYPES);
export type CatalogSkuType = z.infer<typeof CatalogSkuTypeSchema>;

export const CATALOG_STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED'] as const;
export const CatalogStatusSchema = z.enum(CATALOG_STATUSES);
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

export const PRICING_METER_STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED'] as const;
export const PricingMeterStatusSchema = z.enum(PRICING_METER_STATUSES);
export type PricingMeterStatus = z.infer<typeof PricingMeterStatusSchema>;

export const PRICING_METER_MODES = ['LLM_TOKEN', 'FLAT_UNIT'] as const;
export const PricingMeterModeSchema = z.enum(PRICING_METER_MODES);
export type PricingMeterMode = z.infer<typeof PricingMeterModeSchema>;

export const CHARGING_STRATEGIES = ['COST_MARKUP', 'FIXED_POINTS'] as const;
export const ChargingStrategySchema = z.enum(CHARGING_STRATEGIES);
export type ChargingStrategy = z.infer<typeof ChargingStrategySchema>;

export const BENEFIT_ALLOCATION_MODES = ['PASS_THROUGH', 'PLATFORM_ARBITRAGE'] as const;
export const BenefitAllocationModeSchema = z.enum(BENEFIT_ALLOCATION_MODES);
export type BenefitAllocationMode = z.infer<typeof BENEFIT_ALLOCATION_MODES>;
```

```ts
// [拟议代码] packages/shared/src/tenant.ts（FR-CHG-01 向后兼容扩展）
export interface TenantEntitlements {
  /** 租户当前生效套餐标签（只读透传，缺失时按无折扣 10000 bps 兜底） */
  readonly planCode?: PlanCode;
}

export interface TenantContext {
  readonly traceId: TraceId;
  readonly tenantId: TenantId;
  readonly storeId?: StoreId;
  readonly userId: UserId;
  readonly role: UserRole;
  readonly entitlements?: TenantEntitlements;
}

// RedisKeys 增量追加平台级 Key（强制 ls:sys:* 前缀）
// catalogSku: (skuCode: string) => `ls:sys:catalog:sku:${skuCode}`
// catalogActiveList: () => `ls:sys:catalog:active_list`
// pricingMeter: (meterKey: string) => `ls:sys:pricing:meter:${meterKey}`
// pricingActiveList: () => `ls:sys:pricing:active_list`
```

```ts
// [拟议代码] packages/shared/src/catalog-pricing.ts（核心配置结构 SSOT）
export interface SkuEligibilityRule {
  /** 仅限租户注册后 N 天内可购（如 30；不填表示不限） */
  readonly maxDaysSinceRegistration?: number;
  /** 单租户历史累计限购次数（如 1；不填表示不限） */
  readonly maxPurchasesPerTenant?: number;
  /** 是否要求从未开通正式付费套餐 */
  readonly requireNeverPaid?: boolean;
  /** 是否要求已完成 KYB 企业认证 */
  readonly requireKybApproved?: boolean;
}

export type SkuEligibilityRejectReason =
  | 'REGISTRATION_WINDOW_EXPIRED'
  | 'PURCHASE_LIMIT_REACHED'
  | 'PAID_TENANT_EXCLUDED'
  | 'KYB_REQUIRED';

export interface OffPeakWindow {
  /** ISO 星期：1=周一 ... 7=周日 */
  readonly weekdays: readonly number[];
  /** HH:mm（如 "09:00"） */
  readonly startTime: string;
  /** HH:mm（如 "12:00"，严格大于 startTime） */
  readonly endTime: string;
}

export interface OffPeakScheduleRule {
  readonly enabled: boolean;
  /** IANA 时区，默认 Asia/Shanghai */
  readonly timezone: string;
  /** 高峰时间窗列表：落在任一窗口内视为高峰，其余时段视为低谷 */
  readonly peakWindows: readonly OffPeakWindow[];
  /** 低谷进价折扣基点（如 5000 = 5 折） */
  readonly offPeakDiscountBps: number;
  /** 预留法定节假日日期（YYYY-MM-DD），本期可选留空 */
  readonly holidayDates?: readonly string[];
}

export type PricingCostConfig =
  | {
      readonly mode: 'LLM_TOKEN';
      /** 高峰每 1,000,000 Token 进价（微元） */
      readonly inputUncachedPricePerMillionMicros: number;
      readonly inputCachedPricePerMillionMicros: number;
      readonly cacheWritePricePerMillionMicros: number;
      readonly outputPricePerMillionMicros: number;
      readonly offPeakSchedule?: OffPeakScheduleRule;
    }
  | {
      readonly mode: 'FLAT_UNIT';
      /** 计量单位名（如 "次" / "分钟"） */
      readonly unitName: string;
      /** 输入粒度步长（如按秒传参、按分钟计费则 unitStep = 60；按次则为 1） */
      readonly unitStep: number;
      /** 步长取整方式：CEIL 向上取整 / EXACT 整除 */
      readonly roundingMode: 'CEIL' | 'EXACT';
      /** 每计费单位进价（微元） */
      readonly unitCostMicros: number;
    };

export type PricingChargeConfig =
  | {
      readonly strategy: 'COST_MARKUP';
      /** 成本加成基点（如 25000 = 2.5x） */
      readonly markupBps: number;
      /** 单点算力积分基准面值（微元，默认 10_000 = ¥0.01） */
      readonly pointFaceValueMicros: number;
      readonly offPeakBenefitMode: BenefitAllocationMode;
      readonly cacheBenefitMode: BenefitAllocationMode;
    }
  | {
      readonly strategy: 'FIXED_POINTS';
      /** FLAT_UNIT 形态：每计费单位固定点数 */
      readonly pointsPerUnit?: number;
      /** LLM_TOKEN 形态：每 1,000,000 Token 固定点数 */
      readonly inputUncachedPointsPerMillion?: number;
      readonly inputCachedPointsPerMillion?: number;
      readonly cacheWritePointsPerMillion?: number;
      readonly outputPointsPerMillion?: number;
      readonly offPeakBenefitMode?: BenefitAllocationMode;
      readonly cacheBenefitMode?: BenefitAllocationMode;
    };

export type MeteringUsageInput =
  | {
      readonly mode: 'LLM_TOKEN';
      readonly inputUncachedTokens: number;
      readonly inputCachedTokens?: number;
      readonly cacheWriteTokens?: number;
      readonly outputTokens: number;
    }
  | {
      readonly mode: 'FLAT_UNIT';
      /** 原始物理量（例如次数 3，或视频渲染秒数 61） */
      readonly quantity: number;
    };
```

**待评审关注点**：
- `FLAT_UNIT` 使用 `unitStep` + `roundingMode: 'CEIL'`（如视频渲染入参 `quantity = 61` 秒、`unitStep = 60` 秒向上取整为 2 分钟），可完全用纯整数表达 AC-05 的 `61 秒 -> 2 分钟`，彻底避免浮点分钟数 `1.017`。

---

## 模块 2：数据库 Schema 与迁移（`packages/db`）

**涉及文件**：
- 修改：`packages/db/src/schema/billing.ts`（删除 `pricingRateCards`）、`packages/db/src/client.ts`、`packages/db/src/index.ts`
- 新增：`packages/db/src/schema/catalog-pricing.ts`、`packages/db/migrations/0009_catalog_pricing_metering.sql`、`packages/db/src/repositories/catalog-pricing.repository.ts`

```sql
-- [拟议代码] packages/db/migrations/0009_catalog_pricing_metering.sql（关键 DDL 骨架）
-- 1. 清除初版单维度占位表（BR-04）
DROP TABLE IF EXISTS pricing_rate_cards;

-- 2. 商品 SKU 主表（平台级，无 tenant_id，严禁物理外键）
CREATE TABLE IF NOT EXISTS catalog_skus (
  id                TEXT PRIMARY KEY,
  sku_code          TEXT NOT NULL,
  sku_type          TEXT NOT NULL,
  plan_code         TEXT,
  display_name      TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  badge_text        TEXT,
  highlight         BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order        INTEGER NOT NULL DEFAULT 100,
  status            TEXT NOT NULL DEFAULT 'DRAFT',
  version           INTEGER NOT NULL DEFAULT 1,
  base_price_micros BIGINT NOT NULL,
  cycle_discounts   JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload           JSONB NOT NULL DEFAULT '{}'::jsonb,
  eligibility_rule  JSONB,
  updated_by        TEXT NOT NULL,
  change_note       TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_skus_code
  ON catalog_skus (sku_code);

-- BR-13 数据库级硬护栏：同一 plan_code 同时最多允许 1 条 ACTIVE 的 PLAN / TRIAL_PACK SKU
CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_skus_active_plan_code
  ON catalog_skus (plan_code)
  WHERE status = 'ACTIVE' AND plan_code IS NOT NULL AND sku_type IN ('PLAN', 'TRIAL_PACK');

CREATE INDEX IF NOT EXISTS idx_catalog_skus_type_status_sort
  ON catalog_skus (sku_type, status, sort_order);

-- 3. 商品 SKU 不可变历史快照表（append-only，逻辑外键 sku_id 建索引，无 REFERENCES）
CREATE TABLE IF NOT EXISTS catalog_sku_versions (
  id          TEXT PRIMARY KEY,
  sku_id      TEXT NOT NULL,
  sku_code    TEXT NOT NULL,
  version     INTEGER NOT NULL,
  snapshot    JSONB NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_sku_versions_code_ver
  ON catalog_sku_versions (sku_code, version);
CREATE INDEX IF NOT EXISTS idx_catalog_sku_versions_sku_id
  ON catalog_sku_versions (sku_id, version DESC);

-- 4. 计量计价规则主表 + 不可变快照表（结构对称：pricing_meters / pricing_meter_versions）
-- 注：正式迁移脚本中为全部 4 张表与全部业务列补齐 COMMENT ON TABLE / COMMENT ON COLUMN
```

**待评审关注点**：
- `uq_catalog_skus_active_plan_code` 部分唯一索引确保即便多管理员并发操作，PostgreSQL 也会在事务层拒绝重复启用同一 `planCode`，仓储层捕获 `err.code === '23505'` 且约束名匹配时统一转换为 `AppError.conflict(..., 'CATALOG_PLAN_ACTIVE_CONFLICT')`。

---

## 模块 3：纯函数算价与双轨计量内核（`packages/billing`）

**涉及文件**：
- 新增：`packages/billing/src/domain/catalog-pricing.ts`、`packages/billing/src/domain/usage-metering.ts`、`packages/billing/src/domain/catalog-seed-data.ts`
- 修改：`packages/billing/src/index.ts`（保留 `plans.ts` 旧导出完全兼容）

```ts
// [拟议代码] packages/billing/src/domain/usage-metering.ts（核心 BigInt 双轨算价逻辑）
const ONE_MILLION = 1_000_000n;
const BPS_BASE = 10_000n;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;

/** 非负整数精确向上取整除法（全 BigInt 杜绝溢出与浮点漂移） */
export function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('denominator must be positive');
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

/** 峰谷时段纯函数判定：显式接收 occurredAt，无系统时钟隐式依赖 */
export function isOffPeakTimestamp(occurredAt: Date, schedule?: OffPeakScheduleRule): boolean {
  if (!schedule?.enabled || schedule.peakWindows.length === 0) return false;

  const { weekday, minuteOfDay, dateYmd } = extractLocalClock(occurredAt, schedule.timezone || 'Asia/Shanghai');
  // 预留节假日扩展位：命中法定节假日视为全天低谷
  if (schedule.holidayDates?.includes(dateYmd)) return true;

  const inPeakWindow = schedule.peakWindows.some((w) => {
    if (!w.weekdays.includes(weekday)) return false;
    const startMin = parseHhMmToMinutes(w.startTime);
    const endMin = parseHhMmToMinutes(w.endTime);
    return minuteOfDay >= startMin && minuteOfDay < endMin;
  });
  return !inPeakWindow;
}

/**
 * 双轨用量计量纯函数：
 * 1. COGS 轨道：按真实采购成本（含峰谷折扣 + 缓存命中低价）向上取整计算 costCnyMicros
 * 2. 扣分轨道：按 COST_MARKUP / FIXED_POINTS + 红利归属开关 + planDiscountBps 一次 BigInt 向上取整
 * 3. 防白嫖不变量：存在正向物理用量时最低扣 1 积分；零用量时扣 0 积分且成本 0
 */
export function calculateUsageMetering(params: {
  readonly rule: PricingMeterRuleSnapshot;
  readonly usage: MeteringUsageInput;
  readonly occurredAt: Date;
  readonly planCode?: PlanCode;
}): UsageMeteringResult {
  const { rule, usage, occurredAt, planCode } = params;
  if (rule.costConfig.mode !== usage.mode) {
    throw AppError.validation({ usage: [`计量形态不匹配：规则为 ${rule.costConfig.mode}，入参为 ${usage.mode}`] });
  }

  const planDiscountBps = BigInt(
    planCode && rule.planDiscountBps?.[planCode] !== undefined ? rule.planDiscountBps[planCode]! : 10_000,
  );

  if (rule.costConfig.mode === 'LLM_TOKEN' && usage.mode === 'LLM_TOKEN') {
    const inUncached = BigInt(Math.max(0, Math.trunc(usage.inputUncachedTokens)));
    const inCached = BigInt(Math.max(0, Math.trunc(usage.inputCachedTokens ?? 0)));
    const cacheWrite = BigInt(Math.max(0, Math.trunc(usage.cacheWriteTokens ?? 0)));
    const outTokens = BigInt(Math.max(0, Math.trunc(usage.outputTokens)));
    const hasPositiveUsage = inUncached + inCached + cacheWrite + outTokens > 0n;

    if (!hasPositiveUsage) {
      return { points: 0, costCnyMicros: 0, isOffPeak: false, breakdown: { mode: 'LLM_TOKEN', dimensions: {} } };
    }

    const isOffPeak = isOffPeakTimestamp(occurredAt, rule.costConfig.offPeakSchedule);
    const offPeakBps = isOffPeak ? BigInt(rule.costConfig.offPeakSchedule?.offPeakDiscountBps ?? 10_000) : BPS_BASE;

    // 1. COGS 轨道：保留未除缩放分子（10^-6 微元），全局单次 ceilDivBigInt 消除分维叠加取整失真
    const pUncached = BigInt(rule.costConfig.inputUncachedPricePerMillionMicros);
    const pCached = BigInt(rule.costConfig.inputCachedPricePerMillionMicros);
    const pCacheWrite = BigInt(rule.costConfig.cacheWritePricePerMillionMicros);
    const pOutput = BigInt(rule.costConfig.outputPricePerMillionMicros);

    const rawPeakCostScaled =
      inUncached * pUncached + inCached * pCached + cacheWrite * pCacheWrite + outTokens * pOutput;
    const actualCostMicros = ceilDivBigInt(rawPeakCostScaled * offPeakBps, ONE_MILLION * BPS_BASE);

    // 2. 扣分轨道：同样基于未除缩放分子单次 ceilDivBigInt，零中间取整误差
    let computedPoints = 0n;
    if (rule.chargeConfig.strategy === 'COST_MARKUP') {
      const effectiveCachedPrice =
        rule.chargeConfig.cacheBenefitMode === 'PLATFORM_ARBITRAGE' ? pUncached : pCached;
      const rawBasisPeakScaled =
        inUncached * pUncached + inCached * effectiveCachedPrice + cacheWrite * pCacheWrite + outTokens * pOutput;
      const chargeOffPeakBps = rule.chargeConfig.offPeakBenefitMode === 'PASS_THROUGH' ? offPeakBps : BPS_BASE;

      const numerator =
        rawBasisPeakScaled * chargeOffPeakBps * BigInt(rule.chargeConfig.markupBps) * planDiscountBps;
      const denominator =
        ONE_MILLION * BigInt(rule.chargeConfig.pointFaceValueMicros) * BPS_BASE * BPS_BASE * BPS_BASE;
      computedPoints = ceilDivBigInt(numerator, denominator);
    } else {
      // FIXED_POINTS：按每百万 Token 固定点数核算
      const cachedRate =
        rule.chargeConfig.cacheBenefitMode === 'PLATFORM_ARBITRAGE'
          ? BigInt(rule.chargeConfig.inputUncachedPointsPerMillion ?? 0)
          : BigInt(rule.chargeConfig.inputCachedPointsPerMillion ?? 0);
      const chargeOffPeakBps = rule.chargeConfig.offPeakBenefitMode === 'PASS_THROUGH' ? offPeakBps : BPS_BASE;
      const weightedTokens =
        inUncached * BigInt(rule.chargeConfig.inputUncachedPointsPerMillion ?? 0) +
        inCached * cachedRate +
        cacheWrite * BigInt(rule.chargeConfig.cacheWritePointsPerMillion ?? 0) +
        outTokens * BigInt(rule.chargeConfig.outputPointsPerMillion ?? 0);
      computedPoints = ceilDivBigInt(weightedTokens * chargeOffPeakBps * planDiscountBps, ONE_MILLION * BPS_BASE * BPS_BASE);
    }

    const finalPoints = computedPoints < 1n ? 1 : Number(computedPoints);
    return {
      points: finalPoints,
      costCnyMicros: Number(actualCostMicros),
      isOffPeak,
      breakdown: {
        mode: 'LLM_TOKEN',
        offPeakBps: Number(offPeakBps),
        planDiscountBps: Number(planDiscountBps),
      },
    };
  }

  // FLAT_UNIT 形态
  const rawQty = BigInt(Math.max(0, Math.trunc((usage as { quantity: number }).quantity)));
  if (rawQty === 0n) {
    return { points: 0, costCnyMicros: 0, isOffPeak: false, breakdown: { mode: 'FLAT_UNIT', billableUnits: 0 } };
  }
  const flatCost = rule.costConfig as Extract<PricingCostConfig, { mode: 'FLAT_UNIT' }>;
  const step = BigInt(Math.max(1, flatCost.unitStep));
  const billableUnits = flatCost.roundingMode === 'CEIL' ? ceilDivBigInt(rawQty, step) : rawQty / step;
  const costCnyMicros = billableUnits * BigInt(flatCost.unitCostMicros);

  let computedPoints: bigint;
  if (rule.chargeConfig.strategy === 'FIXED_POINTS') {
    computedPoints = ceilDivBigInt(billableUnits * BigInt(rule.chargeConfig.pointsPerUnit ?? 0) * planDiscountBps, BPS_BASE);
  } else {
    computedPoints = ceilDivBigInt(
      costCnyMicros * BigInt(rule.chargeConfig.markupBps) * planDiscountBps,
      BigInt(rule.chargeConfig.pointFaceValueMicros) * BPS_BASE * BPS_BASE,
    );
  }
  return {
    points: computedPoints < 1n ? 1 : Number(computedPoints),
    costCnyMicros: Number(costCnyMicros),
    isOffPeak: false,
    breakdown: { mode: 'FLAT_UNIT', billableUnits: Number(billableUnits), planDiscountBps: Number(planDiscountBps) },
  };
}

// [拟议代码] packages/billing/src/domain/catalog-pricing.ts（BR-15 声明式购买资格纯函数求值器）
export function evaluateSkuEligibility(
  rule: SkuEligibilityRule | null | undefined,
  facts: {
    readonly registeredAt: Date;
    readonly purchasedCount: number;
    readonly hasEverPaid: boolean;
    readonly kybApproved: boolean;
  },
  now: Date,
): { readonly eligible: true } | { readonly eligible: false; readonly reasonCode: SkuEligibilityRejectReason } {
  if (!rule) return { eligible: true };
  if (rule.maxDaysSinceRegistration !== undefined) {
    const deadlineMs = facts.registeredAt.getTime() + rule.maxDaysSinceRegistration * 86_400_000;
    if (now.getTime() > deadlineMs) {
      return { eligible: false, reasonCode: 'REGISTRATION_WINDOW_EXPIRED' };
    }
  }
  if (rule.maxPurchasesPerTenant !== undefined && facts.purchasedCount >= rule.maxPurchasesPerTenant) {
    return { eligible: false, reasonCode: 'PURCHASE_LIMIT_REACHED' };
  }
  if (rule.requireNeverPaid && facts.hasEverPaid) {
    return { eligible: false, reasonCode: 'PAID_TENANT_EXCLUDED' };
  }
  if (rule.requireKybApproved && !facts.kybApproved) {
    return { eligible: false, reasonCode: 'KYB_REQUIRED' };
  }
  return { eligible: true };
}
```

**待评审关注点**：
- `COST_MARKUP` 计算将 `chargeOffPeakBps * markupBps * planDiscountBps` 合并为单次 `ceilDivBigInt`，避免多次中间取整叠加放大误差；而 COGS 轨道分维向上取整确保平台进价成本绝不低估。
- `extractLocalClock` 对 `Asia/Shanghai` 走 `occurredAt.getTime() + 8h` 纯数学快路径，其他时区走 Node 24 原生 `Intl.DateTimeFormat('en-US', { timeZone, weekday, hour, minute, hour12: false })`，零三方依赖。

---

## 模块 4：PG 仓储与 Redis 热缓存（`apps/api/src/modules/catalog-pricing`）

**涉及文件**：
- 新增：`catalog-pricing.store.ts`、`catalog-pricing.cache.ts`、`catalog.service.ts`、`pricing.service.ts`

```ts
// [拟议代码] apps/api/src/modules/catalog-pricing/catalog-pricing.cache.ts
const CACHE_TTL_SECONDS = 300; // 5 分钟兜底 TTL（NFR-02）

export function createRedisCatalogPricingCache(redis: Redis, logger: Logger): CatalogPricingCachePort {
  async function getJson<T>(key: string): Promise<T | null> {
    try {
      const raw = await redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (err) {
      logger.warn({ err, key }, '读取平台目录/计价缓存失败，自动回源 PG');
      return null;
    }
  }

  async function setJson(key: string, value: unknown): Promise<void> {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_SECONDS);
    } catch (err) {
      logger.warn({ err, key }, '回填平台目录/计价缓存失败，忽略并继续');
    }
  }

  async function delKeys(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await redis.del(...keys);
    } catch (err) {
      // NFR-02：删除失败绝不回滚已提交 PG 事务，依赖 5 分钟 TTL 收敛
      logger.warn({ err, keys }, '主动失效平台目录/计价缓存失败，等待 TTL 自动收敛');
    }
  }

  return {
    getSku: (skuCode) => getJson(RedisKeys.catalogSku(skuCode)),
    setSku: (skuCode, entity) => setJson(RedisKeys.catalogSku(skuCode), entity),
    getActiveSkus: () => getJson(RedisKeys.catalogActiveList()),
    setActiveSkus: (list) => setJson(RedisKeys.catalogActiveList(), list),
    invalidateSku: (skuCode) => delKeys([RedisKeys.catalogSku(skuCode), RedisKeys.catalogActiveList()]),

    getMeter: (meterKey) => getJson(RedisKeys.pricingMeter(meterKey)),
    setMeter: (meterKey, entity) => setJson(RedisKeys.pricingMeter(meterKey), entity),
    getActiveMeters: () => getJson(RedisKeys.pricingActiveList()),
    setActiveMeters: (list) => setJson(RedisKeys.pricingActiveList(), list),
    invalidateMeter: (meterKey) => delKeys([RedisKeys.pricingMeter(meterKey), RedisKeys.pricingActiveList()]),
  };
}
```

**待评审关注点**：
- `JSON.parse` 还原后的日期字段（`createdAt`/`updatedAt`）在反序列化辅助函数中统一转回 `Date`（或统一保持 ISO 字符串由 Entity Mapper 转换），避免缓存命中态与回源 PG 态字段类型不一致。

---

## 模块 5：995 `CreditQueryPort` 最小只读扩展与 985 `MeteringService`

**涉及文件**：
- 修改：`apps/api/src/modules/credit/credit-query.port.ts`（仅新增 `getHoldById`）
- 新增：`apps/api/src/modules/catalog-pricing/metering.service.ts`

```ts
// [拟议代码] apps/api/src/modules/credit/credit-query.port.ts（增量 5 行）
// 接口新增：
// getHoldById(ctx: TenantContext, holdId: HoldId): Promise<CreditHoldEntity | null>;
// 实现新增：
async getHoldById(ctx, holdId) {
  return store.withTenantTx(ctx.tenantId, (tx) => store.findHoldById(tx, ctx.tenantId, holdId));
}
```

```ts
// [拟议代码] apps/api/src/modules/catalog-pricing/metering.service.ts（核心四方法完整分支）
export function createMeteringService(deps: {
  readonly pricingService: PricingService;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly logger: Logger;
}) {
  return {
    /** 1. 预估并预冻结：锁定当前生效费率快照至 credit_holds.meta（BR-08, BR-14） */
    async estimateAndHold(ctx: TenantContext, input: EstimateAndHoldInput): Promise<EstimateAndHoldResult> {
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      // BR-14：LLM 预估未显式传 inputCachedTokens 时，按 0（无缓存）保守估算
      const conservativeUsage: MeteringUsageInput =
        input.estimatedUsage.mode === 'LLM_TOKEN'
          ? { ...input.estimatedUsage, inputCachedTokens: input.estimatedUsage.inputCachedTokens ?? 0 }
          : input.estimatedUsage;

      const calc = calculateUsageMetering({
        rule,
        usage: conservativeUsage,
        occurredAt: input.occurredAt ?? new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      if (calc.points <= 0) {
        throw AppError.validation({ estimatedUsage: ['预估物理用量不能为零'] });
      }

      const holdRes = await deps.creditService.holdCredits(ctx, {
        estimatedPoints: calc.points,
        meterKey: rule.meterKey,
        idempotencyKey: input.idempotencyKey,
        ttlSeconds: input.ttlSeconds,
        allowOverdraft: input.allowOverdraft,
        overdraftLimitPoints: input.overdraftLimitPoints,
        storeId: ctx.storeId ?? null,
        actorId: ctx.userId,
        bizRefId: input.bizRefId ?? null,
        meta: {
          ...(input.meta ?? {}),
          metering: {
            meterKey: rule.meterKey,
            rateCardVersion: rule.version,
            pricingSnapshot: toRuleSnapshot(rule),
            estimatedUsage: conservativeUsage,
          },
        },
      });

      return {
        ...holdRes,
        meterKey: rule.meterKey,
        rateCardVersion: rule.version,
        estimatedCostCnyMicros: calc.costCnyMicros,
      };
    },

    /** 2. 精确结算：严格读取 Hold.meta 锁定费率快照，零用量转释放，超预估透传 995 补扣（BR-08, BR-14） */
    async settleCommit(ctx: TenantContext, input: SettleCommitInput): Promise<SettleCommitResult> {
      const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
      if (!hold) {
        throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
      }

      const lockedMeta = extractLockedMeteringMeta(hold.meta);
      const rule = lockedMeta?.pricingSnapshot ?? (await deps.pricingService.getActiveMeterByKey(hold.meterKey));
      // F-02：优先使用调用方传入的确定性 occurredAt，缺失时兜底取 hold.createdAt，防止重试跨峰谷边界引发幂等冲突
      const calc = calculateUsageMetering({
        rule,
        usage: input.actualUsage,
        occurredAt: input.occurredAt ?? hold.createdAt,
        planCode: ctx.entitlements?.planCode,
      });

      // BR-14：全 0 实际用量自动转调 995 releaseHold，不写 0 分扣款流水
      if (calc.points === 0) {
        const rel = await deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: 'ZERO_USAGE' });
        return {
          settledMode: 'RELEASED_ZERO_USAGE',
          holdId: rel.holdId,
          actualPoints: 0,
          costCnyMicros: 0,
          revenueCnyMicros: 0,
          rateCardVersion: lockedMeta?.rateCardVersion ?? rule.version,
          isOffPeak: calc.isOffPeak,
          replayed: rel.replayed,
        };
      }

      const commitRes = await deps.creditService.commitHold(ctx, {
        holdId: input.holdId,
        actualPoints: calc.points,
        costCnyMicros: calc.costCnyMicros,
        meterKey: hold.meterKey,
        meta: {
          ...(input.meta ?? {}),
          metering: {
            rateCardVersion: lockedMeta?.rateCardVersion ?? rule.version,
            isOffPeak: calc.isOffPeak,
            breakdown: calc.breakdown,
            actualUsage: input.actualUsage,
          },
        },
      });

      return {
        settledMode: 'COMMITTED',
        holdId: commitRes.holdId,
        ledgerId: commitRes.ledgerId,
        actualPoints: commitRes.actualPoints,
        costCnyMicros: calc.costCnyMicros,
        revenueCnyMicros: commitRes.revenueCnyMicros,
        overdraftDelta: commitRes.overdraftDelta,
        rateCardVersion: lockedMeta?.rateCardVersion ?? rule.version,
        isOffPeak: calc.isOffPeak,
        lateCommitted: commitRes.lateCommitted,
        replayed: commitRes.replayed,
      };
    },

    /** 3. 失败免扣或取消释放：校验锁定规则 freeOnFailure；非 HELD 终态透传 995 保持幂等（F-03） */
    async releaseHold(ctx: TenantContext, input: ReleaseHoldMeteringInput): Promise<ReleaseHoldResult> {
      const hold = await deps.creditQueryPort.getHoldById(ctx, input.holdId);
      if (!hold || hold.status !== 'HELD') {
        // 交由 995 保持标准 404 与终态（RELEASED / EXPIRED / COMMITTED）幂等重放语义
        return deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: input.failureReason });
      }
      const lockedMeta = extractLockedMeteringMeta(hold.meta);
      const rule = lockedMeta?.pricingSnapshot ?? (await deps.pricingService.getActiveMeterByKey(hold.meterKey));
      if (!rule.freeOnFailure && !input.forceCancel) {
        throw AppError.conflict('当前计量规则不允许执行失败免扣释放', 'METERING_HOLD_RELEASE_NOT_ALLOWED');
      }
      return deps.creditService.releaseHold(ctx, { holdId: input.holdId, reason: input.failureReason });
    },

    /** 4. 轻量同步工具单阶段直扣 */
    async meterAndConsume(ctx: TenantContext, input: MeterAndConsumeInput): Promise<MeterAndConsumeResult> {
      const rule = await deps.pricingService.getActiveMeterByKey(input.meterKey);
      const calc = calculateUsageMetering({
        rule,
        usage: input.actualUsage,
        occurredAt: input.occurredAt ?? new Date(),
        planCode: ctx.entitlements?.planCode,
      });
      if (calc.points === 0) {
        return {
          consumedPoints: 0,
          costCnyMicros: 0,
          revenueCnyMicros: 0,
          rateCardVersion: rule.version,
          isOffPeak: calc.isOffPeak,
          replayed: false,
        };
      }
      const res = await deps.creditService.consumeDirect(ctx, {
        points: calc.points,
        meterKey: rule.meterKey,
        idempotencyKey: input.idempotencyKey,
        costCnyMicros: calc.costCnyMicros,
        allowOverdraft: input.allowOverdraft,
        overdraftLimitPoints: input.overdraftLimitPoints,
        storeId: ctx.storeId ?? null,
        actorId: ctx.userId,
        bizRefId: input.bizRefId ?? null,
        meta: {
          ...(input.meta ?? {}),
          metering: {
            rateCardVersion: rule.version,
            isOffPeak: calc.isOffPeak,
            breakdown: calc.breakdown,
            actualUsage: input.actualUsage,
          },
        },
      });
      return {
        ledgerId: res.ledgerId,
        consumedPoints: res.consumedPoints,
        costCnyMicros: calc.costCnyMicros,
        revenueCnyMicros: res.revenueCnyMicros,
        overdraftDelta: res.overdraftDelta,
        rateCardVersion: rule.version,
        isOffPeak: calc.isOffPeak,
        replayed: res.replayed,
      };
    },
  };
}
```

**待评审关注点**：
- `settleCommit` 在 `calc.points === 0` 时直接转调 `creditService.releaseHold(ctx, { holdId, reason: 'ZERO_USAGE' })`，保证 995 `credit_ledger` 不产生 0 分无效扣款流水（BR-14, AC-08）。
- 整个 `catalog-pricing` 模块对 `modules/order` 与 `subscriptions` 零导入，单向注入 `CreditService` + `CreditQueryPort`，完全满足 AC-11。
