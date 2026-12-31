import type {
  CacheLifecycleStats,
  CatalogSkuEntity,
  CatalogSkuType,
  CatalogSkuVersionEntity,
  HoldId,
  LedgerId,
  MeteringUsageInput,
  PlanCode,
  PricingMeterEntity,
  PricingMeterRuleSnapshot,
  PricingMeterVersionEntity,
  PublicCatalogSkuDto,
  TenantId,
  TenantStatus,
  TraceId,
  UserId,
} from '@lingshu/shared';
import type { ListCatalogSkusFilter, ListPricingMetersFilter } from '@lingshu/db';

/** 平台管理员写操作审计上下文 */
export interface CatalogAdminContext {
  readonly traceId: TraceId;
  readonly actorId: UserId;
  readonly clientIp?: string;
}

/** CHG-04：算力消耗前实时核验租户冻结与订阅激活状态的只读端口（守住域边界，禁止直查 tenants 表） */
export interface TenantAccessState {
  readonly tenantId: TenantId;
  readonly status: TenantStatus | 'PENDING_DOWNGRADE';
  readonly isFrozen: boolean;
}

export interface TenantAccessGuardPort {
  getTenantAccessState(tenantId: TenantId): Promise<TenantAccessState | null>;
}

/** 将完整 SKU 实体脱敏为商家端公开 DTO（严格剔除内部审计字段；CONTACT_SALES 强制置空指导价、周期折扣与内部默认配额） */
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
    basePriceMicros: isContactSales ? null : sku.basePriceMicros,
    cycleDiscounts: isContactSales ? {} : sku.cycleDiscounts,
    payload: isContactSales ? {} : sku.payload,
    eligibilityRule: sku.eligibilityRule,
  };
}

/** 提取不可变计量规则快照（写入 credit_holds.meta 或传入纯函数算价） */
export function toPricingMeterRuleSnapshot(meter: PricingMeterEntity): PricingMeterRuleSnapshot {
  return {
    meterKey: meter.meterKey,
    version: meter.version,
    mode: meter.mode,
    costConfig: meter.costConfig,
    chargeConfig: meter.chargeConfig,
    freeOnFailure: meter.freeOnFailure,
    planDiscountBps: meter.planDiscountBps,
  };
}

/** 985 数据库仓储端口 */
export interface CatalogPricingStorePort {
  findSkuByCode(skuCode: string): Promise<CatalogSkuEntity | null>;
  findActiveSkuByPlanCode(planCode: PlanCode): Promise<CatalogSkuEntity | null>;
  listActiveSkus(skuType?: CatalogSkuType): Promise<CatalogSkuEntity[]>;
  listSkusPaged(filter: ListCatalogSkusFilter): Promise<{ readonly items: CatalogSkuEntity[]; readonly total: number }>;
  createSkuWithSnapshot(
    input: Omit<CatalogSkuEntity, 'createdAt' | 'updatedAt'>,
  ): Promise<CatalogSkuEntity>;
  updateSkuWithSnapshot(
    skuCode: string,
    updater: (current: CatalogSkuEntity) => {
      readonly next: Omit<CatalogSkuEntity, 'id' | 'skuCode' | 'skuType' | 'planCode' | 'version' | 'createdAt' | 'updatedAt'>;
      readonly changeNote: string;
      readonly actorId: string;
    },
  ): Promise<CatalogSkuEntity>;
  findSkuVersion(skuCode: string, version: number): Promise<CatalogSkuVersionEntity | null>;
  listSkuVersionsPaged(
    skuCode: string,
    page: number,
    pageSize: number,
  ): Promise<{ readonly items: CatalogSkuVersionEntity[]; readonly total: number }>;

  findMeterByKey(meterKey: string): Promise<PricingMeterEntity | null>;
  listActiveMeters(): Promise<PricingMeterEntity[]>;
  listMetersPaged(
    filter: ListPricingMetersFilter,
  ): Promise<{ readonly items: PricingMeterEntity[]; readonly total: number }>;
  createMeterWithSnapshot(
    input: Omit<PricingMeterEntity, 'createdAt' | 'updatedAt'>,
  ): Promise<PricingMeterEntity>;
  updateMeterWithSnapshot(
    meterKey: string,
    updater: (current: PricingMeterEntity) => {
      readonly next: Omit<PricingMeterEntity, 'id' | 'meterKey' | 'mode' | 'version' | 'createdAt' | 'updatedAt'>;
      readonly changeNote: string;
      readonly actorId: string;
    },
  ): Promise<PricingMeterEntity>;
  findMeterVersion(meterKey: string, version: number): Promise<PricingMeterVersionEntity | null>;
  listMeterVersionsPaged(
    meterKey: string,
    page: number,
    pageSize: number,
  ): Promise<{ readonly items: PricingMeterVersionEntity[]; readonly total: number }>;
}

/** 985 平台级 Redis 只读热缓存端口 */
export interface CatalogPricingCachePort {
  getSku(skuCode: string): Promise<CatalogSkuEntity | null>;
  setSku(skuCode: string, entity: CatalogSkuEntity): Promise<void>;
  getActiveSkus(): Promise<CatalogSkuEntity[] | null>;
  getActiveSkusVersion?(): Promise<number>;
  setActiveSkus(list: readonly CatalogSkuEntity[], expectedVersion?: number): Promise<void>;
  invalidateSku(skuCode: string): Promise<void>;

  getMeter(meterKey: string): Promise<PricingMeterEntity | null>;
  setMeter(meterKey: string, entity: PricingMeterEntity): Promise<void>;
  getActiveMeters(): Promise<PricingMeterEntity[] | null>;
  getActiveMetersVersion?(): Promise<number>;
  setActiveMeters(list: readonly PricingMeterEntity[], expectedVersion?: number): Promise<void>;
  invalidateMeter(meterKey: string): Promise<void>;
  getStats?(): CacheLifecycleStats;
}

/** MeteringService 四方法入参/出参定义 */
export interface EstimateAndHoldInput {
  readonly meterKey: string;
  readonly estimatedUsage: MeteringUsageInput;
  readonly idempotencyKey: string;
  readonly occurredAt?: Date;
  readonly ttlSeconds?: number;
  readonly allowOverdraft?: boolean;
  readonly overdraftLimitPoints?: number;
  readonly bizRefId?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface EstimateAndHoldResult {
  readonly holdId: HoldId;
  readonly meterKey: string;
  readonly rateCardVersion: number;
  readonly estimatedPoints: number;
  readonly estimatedCostCnyMicros: number;
  readonly expiresAt: Date;
  readonly netAvailableAfterHold: number;
  readonly replayed: boolean;
}

export interface SettleCommitInput {
  readonly recoveryReceipt?: { readonly actionId: string; readonly receiptId: string };
  readonly holdId: HoldId;
  readonly actualUsage: MeteringUsageInput;
  /** 建议显式传入确定性调用时间；缺失时兜底取 hold.createdAt 防止重试跨峰谷边界引发幂等冲突（F-02） */
  readonly occurredAt?: Date;
  readonly meta?: Record<string, unknown>;
}

/** 978 复合业务聚合子调用成本与积分归因明细项 */
export interface AggregatedSubCallBreakdownItem {
  readonly invocationId: string;
  readonly modelKey: string;
  readonly capabilityFamily: string;
  readonly points: number;
  readonly costCnyMicros: number;
}

/** 978 复合业务聚合结算入参（单笔多退少补） */
export interface SettleAggregatedCommitInput {
  readonly holdId: HoldId;
  /** 全部子调用实算积分之和（>= 0 整型） */
  readonly actualPoints: number;
  /** 全部子调用实算采购成本之和（>= 0 微元整型） */
  readonly costCnyMicros: number;
  /** 子调用成本与积分归因明细（写入账本 meta 供审计与对账） */
  readonly breakdown: readonly AggregatedSubCallBreakdownItem[];
  /** 是否在透支结算时按 hold.overdraftLimitPoints 封顶（超出尾差由平台吸收，严守第三会计恒等式） */
  readonly capOverdraftAtLimit?: boolean;
  readonly meta?: Record<string, unknown>;
}

export interface SettleCommitResult {
  readonly settledMode: 'COMMITTED' | 'RELEASED_ZERO_USAGE';
  readonly holdId: HoldId;
  readonly ledgerId?: LedgerId;
  readonly actualPoints: number;
  readonly costCnyMicros: number;
  readonly revenueCnyMicros: number;
  readonly overdraftDelta?: number;
  readonly rateCardVersion: number;
  readonly isOffPeak: boolean;
  readonly lateCommitted?: boolean;
  readonly replayed: boolean;
}

export interface ReleaseHoldMeteringInput {
  readonly holdId: HoldId;
  readonly failureReason: string;
  /** 显式取消任务时允许绕过 freeOnFailure 校验 */
  readonly forceCancel?: boolean;
}

export interface MeterAndConsumeInput {
  readonly meterKey: string;
  readonly actualUsage: MeteringUsageInput;
  readonly idempotencyKey: string;
  /** 建议显式传入确定性业务发生时间，避免重试跨越峰谷边界触发 995 幂等指纹冲突（P2-2） */
  readonly occurredAt?: Date;
  readonly allowOverdraft?: boolean;
  readonly overdraftLimitPoints?: number;
  readonly bizRefId?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface MeterAndConsumeResult {
  readonly ledgerId?: LedgerId;
  readonly consumedPoints: number;
  readonly costCnyMicros: number;
  readonly revenueCnyMicros: number;
  readonly overdraftDelta?: number;
  readonly rateCardVersion: number;
  readonly isOffPeak: boolean;
  readonly replayed: boolean;
}
