import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
} from '@lingshu/shared';

/**
 * 独立积分中心（Credit Center）五表复式账本 Schema
 * 强制约束：无物理外键 DDL、全 BIGINT 整数点数/微元、TIMESTAMPTZ UTC 时间、全中文注释、ENABLE + FORCE RLS
 */

/** 1. 租户积分账户主表（1:1 租户，兼任 FOR UPDATE 行锁锚点与 Redis 单调版本源） */
export const creditAccounts = pgTable(
  'credit_accounts',
  {
    /** 所属租户 ID（自然主键，行锁锚点与 RLS 隔离键） */
    tenantId: text('tenant_id').primaryKey(),
    /** 账户状态：ACTIVE-正常, FROZEN-风控冻结（仅拦截新 hold/consumeDirect） */
    status: text('status').$type<CreditAccountStatus>().notNull().default('ACTIVE'),
    /** ACTIVE 状态积分桶剩余点数汇总快照 */
    totalRemainingPoints: bigint('total_remaining_points', { mode: 'number' }).notNull().default(0),
    /** HELD 状态在途预冻结点数汇总快照 */
    heldPoints: bigint('held_points', { mode: 'number' }).notNull().default(0),
    /** 当前应急透支负债点数（>= 0，后续正向入账自动优先还债） */
    overdraftPoints: bigint('overdraft_points', { mode: 'number' }).notNull().default(0),
    /** 单调递增版本号（每次实质写变更 +1，驱动 Redis syncAvailable 版本守卫） */
    version: bigint('version', { mode: 'number' }).notNull().default(0),
    /** 风控冻结原因说明 */
    frozenReason: text('frozen_reason'),
    /** 风控冻结时间（UTC） */
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 更新时间（UTC） */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_credit_accounts_created_tenant').on(t.createdAt, t.tenantId)],
);

/** 2. 属性驱动积分桶表（彻底业务无关，按 PRIORITY_THEN_FEFO 跨桶扣减） */
export const creditBuckets = pgTable(
  'credit_buckets',
  {
    /** 积分桶主键 Branded ID（bkt_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 积分桶分类：GIFT/SUBSCRIPTION/TOPUP/COMPENSATION/CUSTOM */
    bucketCategory: text('bucket_category').$type<CreditBucketCategory>().notNull(),
    /** 扣减优先级序号（正整数，数值越小越先扣减） */
    priority: integer('priority').notNull(),
    /** 本桶实际入桶总积分点数 */
    totalPoints: bigint('total_points', { mode: 'number' }).notNull(),
    /** 本桶当前剩余可用积分点数 */
    remainingPoints: bigint('remaining_points', { mode: 'number' }).notNull(),
    /** 积分桶状态：ACTIVE-可用, DEPLETED-已耗尽, EXPIRED-已过期核销, REVOKED-已回收 */
    status: text('status').$type<CreditBucketStatus>().notNull().default('ACTIVE'),
    /** 过期时间（UTC，空值表示永不过期） */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** 是否允许来源批次逆向回收 */
    refundable: boolean('refundable').notNull().default(true),
    /** 单点折算价值（微元 BIGINT >= 0，用于精确递延收入与毛利核算） */
    unitValueMicros: bigint('unit_value_micros', { mode: 'number' }).notNull().default(0),
    /** 来源业务域标识（如 subscription / order / marketing / admin_adjust） */
    sourceDomain: text('source_domain').notNull(),
    /** 来源业务动作类型 */
    sourceType: text('source_type').notNull(),
    /** 来源业务单号（供来源批次回收与用量查询定位） */
    sourceRefId: text('source_ref_id').notNull(),
    /** 归属门店 ID（可选，逻辑外键） */
    storeId: text('store_id'),
    /** 触发操作人用户 ID（可选，逻辑外键） */
    actorId: text('actor_id'),
    /** 扩展元数据（JSONB） */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 更新时间（UTC） */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_credit_buckets_deduct').on(t.tenantId, t.status, t.priority, t.expiresAt, t.createdAt),
    index('idx_credit_buckets_source').on(t.tenantId, t.sourceDomain, t.sourceRefId),
    index('idx_credit_buckets_active_expires')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.expiresAt} IS NOT NULL`),
    index('idx_credit_buckets_source_expires')
      .on(t.sourceDomain, t.sourceType, t.expiresAt)
      .where(sql`${t.expiresAt} IS NOT NULL`),
  ],
);

/** 3. 持久化在途预冻结表（彻底消灭 Redis holdKey 过期导致的幽灵冻结） */
export const creditHolds = pgTable(
  'credit_holds',
  {
    /** 预冻结单主键 Branded ID（hld_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 预冻结全局幂等键（同租户唯一） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 请求参数规范化 SHA-256 指纹（用于重放参数冲突检测） */
    requestFingerprint: text('request_fingerprint').notNull(),
    /** 计量项标识（如 llm.deepseek-chat / geo.probe） */
    meterKey: text('meter_key').notNull(),
    /** 预冻结估算积分点数（> 0） */
    estimatedPoints: bigint('estimated_points', { mode: 'number' }).notNull(),
    /** 结算实耗积分点数（COMMITTED 后填充） */
    actualPoints: bigint('actual_points', { mode: 'number' }),
    /** 冻结单状态：HELD-冻结中, COMMITTED-已结算, RELEASED-已释放, EXPIRED-已超时回收 */
    status: text('status').$type<CreditHoldStatus>().notNull().default('HELD'),
    /** 是否属于超时回收后的迟到结算（Late Commit） */
    lateCommitted: boolean('late_committed').notNull().default(false),
    /** 预冻结策略快照：是否允许应急透支 */
    allowOverdraft: boolean('allow_overdraft').notNull().default(false),
    /** 预冻结策略快照：应急透支上限点数（默认 50） */
    overdraftLimitPoints: bigint('overdraft_limit_points', { mode: 'number' }).notNull().default(50),
    /** 冻结超时截止时间（UTC） */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** 关联结算生成的 CONSUME 流水 ID（逻辑外键） */
    ledgerId: text('ledger_id'),
    /** 归属门店 ID（可选） */
    storeId: text('store_id'),
    /** 触发操作人用户 ID（可选） */
    actorId: text('actor_id'),
    /** 关联上游业务单号（可选） */
    bizRefId: text('biz_ref_id'),
    /** 释放或超时回收原因说明 */
    releaseReason: text('release_reason'),
    /** 扩展元数据（JSONB） */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 更新时间（UTC） */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** 终态落定时间（UTC） */
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_credit_holds_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_credit_holds_tenant_status').on(t.tenantId, t.status, t.createdAt),
    index('idx_credit_holds_held_expires').on(t.expiresAt).where(sql`${t.status} = 'HELD'`),
  ],
);

/** 4. 复式记账流水主表（严格 append-only，维护 totalRemaining - overdraft === ΣdeltaPoints） */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    /** 流水主键 Branded ID（ldg_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 全局幂等键（同租户唯一，支持 :repay / :grant / :adjust 派生） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 请求参数规范化 SHA-256 指纹 */
    requestFingerprint: text('request_fingerprint').notNull(),
    /** 流水类型：GRANT/CONSUME/REFUND/REVOKE/EXPIRE/ADJUST/OVERDRAFT_REPAY */
    entryType: text('entry_type').$type<CreditLedgerEntryType>().notNull(),
    /** 计量项标识 */
    meterKey: text('meter_key').notNull(),
    /** 本次变动积分点数（正为入账/回冲/还债，负为扣减/回收/过期） */
    deltaPoints: bigint('delta_points', { mode: 'number' }).notNull(),
    /** 本次透支负债变化量（正为新增透支，负为还债或回冲减债） */
    overdraftDelta: bigint('overdraft_delta', { mode: 'number' }).notNull().default(0),
    /** 记账后账户 total_remaining_points 快照 */
    balanceAfterPoints: bigint('balance_after_points', { mode: 'number' }).notNull(),
    /** 记账后账户 overdraft_points 快照 */
    overdraftAfterPoints: bigint('overdraft_after_points', { mode: 'number' }).notNull().default(0),
    /** 平台底层采购成本（微元 BIGINT） */
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
    /** 平台折算递延收入（微元 BIGINT，纯整数汇总） */
    revenueCnyMicros: bigint('revenue_cny_micros', { mode: 'number' }).notNull().default(0),
    /** 关联预冻结 ID（可选，逻辑外键） */
    holdId: text('hold_id'),
    /** 关联原流水 ID（REFUND 指向原 CONSUME 流水 ID，逻辑外键） */
    relatedLedgerId: text('related_ledger_id'),
    /** 来源业务域标识（可选） */
    sourceDomain: text('source_domain'),
    /** 来源业务动作类型（可选） */
    sourceType: text('source_type'),
    /** 来源业务单号（可选） */
    sourceRefId: text('source_ref_id'),
    /** 归属门店 ID（可选） */
    storeId: text('store_id'),
    /** 操作人用户 ID（可选） */
    actorId: text('actor_id'),
    /** 扩展审计元数据（JSONB） */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    /** 流水记账时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_credit_ledger_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_credit_ledger_tenant_time').on(t.tenantId, t.createdAt),
    index('idx_credit_ledger_related')
      .on(t.tenantId, t.relatedLedgerId)
      .where(sql`${t.relatedLedgerId} IS NOT NULL`),
    index('idx_credit_ledger_source')
      .on(t.tenantId, t.sourceDomain, t.sourceRefId)
      .where(sql`${t.sourceDomain} IS NOT NULL AND ${t.sourceRefId} IS NOT NULL`),
  ],
);

/** 5. 1:N 跨桶分摊明细表（支撑精准毛利核算、消费原桶回冲与审计溯源） */
export const creditLedgerAllocations = pgTable(
  'credit_ledger_allocations',
  {
    /** 分摊明细主键 Branded ID（alc_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 关联复式流水主表 ID（逻辑外键） */
    ledgerId: text('ledger_id').notNull(),
    /** 关联积分桶 ID（逻辑外键） */
    bucketId: text('bucket_id').notNull(),
    /** 该桶变动积分点数（正为入桶/恢复，负为扣减/回收/过期） */
    deltaPoints: bigint('delta_points', { mode: 'number' }).notNull(),
    /** 分摊时刻桶单点折算微元快照（BIGINT >= 0） */
    unitValueMicros: bigint('unit_value_micros', { mode: 'number' }).notNull().default(0),
    /** 该分摊行折算收入（微元 BIGINT，等于 abs(deltaPoints) * unitValueMicros） */
    revenueCnyMicros: bigint('revenue_cny_micros', { mode: 'number' }).notNull().default(0),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_credit_alloc_tenant_ledger').on(t.tenantId, t.ledgerId, t.id),
    index('idx_credit_alloc_tenant_bucket').on(t.tenantId, t.bucketId, t.ledgerId),
  ],
);
