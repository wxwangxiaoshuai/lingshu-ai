import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  KybCheckStatus,
  KybStatus,
  StoreStatus,
  TenantStatus,
  UserRole,
  UserStatus,
} from '@lingshu/shared';

/**
 * 租户、门店、用户与 KYB 认证领域表定义
 * 硬约束：严禁使用 .references() 产生数据库物理外键，所有表间关联由应用层维护并显式建索引
 */

/** 商家租户主表（两级租户顶层实体） */
export const tenants = pgTable(
  'tenants',
  {
    /** 租户主键 Branded ID（tn_前缀） */
    id: text('id').primaryKey(),
    /** 商家企业或品牌名称 */
    name: text('name').notNull(),
    /** 所属行业标签 */
    industry: text('industry').notNull().default('general'),
    /** 租户生命周期状态 */
    status: text('status').$type<TenantStatus>().notNull().default('UNVERIFIED'),
    /** 当前生效的租户能力权益声明快照（下发至 DSH） */
    entitlementsSnapshot: jsonb('entitlements_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('idx_tenants_status').on(t.status)],
);

/** 商家多门店表（单店租户注册时自动初始化 1 条默认主门店） */
export const stores = pgTable(
  'stores',
  {
    /** 门店主键 Branded ID（st_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 门店名称 */
    name: text('name').notNull(),
    /** 门店所在城市 */
    city: text('city').notNull().default(''),
    /** 门店详细经营地址 */
    address: text('address').notNull().default(''),
    /** 门店状态：ACTIVE-启用, FROZEN-降级冻结 */
    status: text('status').$type<StoreStatus>().notNull().default('ACTIVE'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('idx_stores_tenant_id').on(t.tenantId)],
);

/** 平台管理员与商家子账号表 */
export const users = pgTable(
  'users',
  {
    /** 用户主键 Branded ID（usr_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（平台管理员为 tn_platform） */
    tenantId: text('tenant_id').notNull(),
    /** 所属门店 ID（逻辑外键，可选） */
    storeId: text('store_id'),
    /** 登录手机号（全局唯一） */
    mobile: text('mobile').notNull(),
    /** 用户展示姓名或昵称 */
    displayName: text('display_name').notNull(),
    /** 加盐哈希密码密文 */
    passwordHash: text('password_hash').notNull(),
    /** 角色：platform_admin / tenant_owner / store_manager / store_operator */
    role: text('role').$type<UserRole>().notNull().default('tenant_owner'),
    /** 账号状态：ACTIVE / DISABLED */
    status: text('status').$type<UserStatus>().notNull().default('ACTIVE'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_users_mobile').on(t.mobile),
    index('idx_users_tenant_id').on(t.tenantId),
    index('idx_users_tenant_store').on(t.tenantId, t.storeId),
  ],
);

/** 9.9 元企业实名认证记录表（阿里云四要素 + 腾讯慧眼核身） */
export const kybVerifications = pgTable(
  'kyb_verifications',
  {
    /** KYB 主键 Branded ID（kyb_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 营业执照登记企业全称 */
    companyName: text('company_name').notNull(),
    /** 统一社会信用代码 */
    creditCode: text('credit_code').notNull(),
    /** 企业法定代表人姓名 */
    legalPersonName: text('legal_person_name').notNull(),
    /** 营业执照影像在腾讯云 COS 的租户隔离对象路径 */
    licenseCosKey: text('license_cos_key').notNull().default(''),
    /** 9.9 元认证礼包支付订单号 */
    feeOrderId: text('fee_order_id').notNull().default(''),
    /** 认证礼包支付金额（微元，默认 9,900,000 即 9.9 元） */
    feeAmountMicros: bigint('fee_amount_micros', { mode: 'number' }).notNull().default(9_900_000),
    /** 阿里云四要素核验状态 */
    aliyunCheckStatus: text('aliyun_check_status').$type<KybCheckStatus>().notNull().default('PENDING'),
    /** 腾讯慧眼人脸核身状态 */
    huiyanCheckStatus: text('huiyan_check_status').$type<KybCheckStatus>().notNull().default('PENDING'),
    /** KYB 综合审核状态 */
    status: text('status').$type<KybStatus>().notNull().default('PENDING'),
    /** 剩余免费核验试错次数（默认 2 次） */
    remainingFreeAttempts: integer('remaining_free_attempts').notNull().default(2),
    /** 核验驳回原因 */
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

/** 敏感操作全链路审计日志表 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    /** 关联租户 ID（平台操作记录关联租户或 tn_platform） */
    tenantId: text('tenant_id').notNull(),
    /** 操作人用户 ID */
    actorUserId: text('actor_user_id').notNull(),
    /** 操作标识（如 kyb.approve / pricing.update / billing.adjust） */
    action: text('action').notNull(),
    /** 被操作实体类型（如 tenant / kyb / rate_card） */
    targetType: text('target_type').notNull(),
    /** 被操作实体主键 ID */
    targetId: text('target_id').notNull(),
    /** 全链路追踪 ID（trc_前缀） */
    traceId: text('trace_id').notNull(),
    /** 变更前快照 */
    beforeSnapshot: jsonb('before_snapshot').$type<Record<string, unknown>>(),
    /** 变更后快照 */
    afterSnapshot: jsonb('after_snapshot').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_audit_trace_id').on(t.traceId),
  ],
);
