import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

/**
 * 租户、门店、用户与 KYB 认证领域表定义
 * 硬约束：严禁使用 .references() 产生数据库物理外键，所有表间关联由应用层维护并显式建索引
 */

export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    industry: text('industry').notNull().default('general'),
    status: text('status').notNull().default('UNVERIFIED'),
    entitlementsSnapshot: jsonb('entitlements_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('idx_tenants_status').on(t.status)],
);

export const stores = pgTable(
  'stores',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    city: text('city').notNull().default(''),
    address: text('address').notNull().default(''),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('idx_stores_tenant_id').on(t.tenantId)],
);

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id'),
    mobile: text('mobile').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull().default('tenant_owner'),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_users_mobile').on(t.mobile),
    index('idx_users_tenant_id').on(t.tenantId),
    index('idx_users_tenant_store').on(t.tenantId, t.storeId),
  ],
);

export const kybVerifications = pgTable(
  'kyb_verifications',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    companyName: text('company_name').notNull(),
    creditCode: text('credit_code').notNull(),
    legalPersonName: text('legal_person_name').notNull(),
    licenseCosKey: text('license_cos_key').notNull().default(''),
    feeOrderId: text('fee_order_id').notNull().default(''),
    feeAmountMicros: bigint('fee_amount_micros', { mode: 'number' }).notNull().default(9_900_000),
    aliyunCheckStatus: text('aliyun_check_status').notNull().default('PENDING'),
    huiyanCheckStatus: text('huiyan_check_status').notNull().default('PENDING'),
    status: text('status').notNull().default('PENDING'),
    remainingFreeAttempts: integer('remaining_free_attempts').notNull().default(2),
    rejectReason: text('reject_reason'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_kyb_tenant_id').on(t.tenantId),
    index('idx_kyb_status').on(t.status),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    traceId: text('trace_id').notNull(),
    beforeSnapshot: jsonb('before_snapshot').$type<Record<string, unknown>>(),
    afterSnapshot: jsonb('after_snapshot').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_audit_trace_id').on(t.traceId),
  ],
);
