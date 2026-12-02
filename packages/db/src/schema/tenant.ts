import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  KybCheckStatus,
  KybStatus,
  MerchantSubRole,
  StoreStatus,
  TeamJoinRequestStatus,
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
    /** 平台手动风控冻结标识（独立于 status 业务流转态） */
    isFrozen: boolean('is_frozen').notNull().default(false),
    /** 最近一次平台风控冻结时间（UTC） */
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    /** 最近一次平台风控冻结原因说明 */
    frozenReason: text('frozen_reason'),
    /** 当前生效的租户能力权益声明快照（下发至 DSH） */
    entitlementsSnapshot: jsonb('entitlements_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_tenants_active_name').on(sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} IS NULL`),
    index('idx_tenants_status').on(t.status),
    index('idx_tenants_is_frozen').on(t.isFrozen),
  ],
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

/** 商家团队成员邀请链接表（有效期内可多人使用、可随时撤销） */
export const teamInvites = pgTable(
  'team_invites',
  {
    /** 邀请主键 Branded ID（inv_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 预设所属门店 ID（逻辑外键） */
    storeId: text('store_id').notNull(),
    /** 预设角色：store_manager / store_operator */
    role: text('role').$type<MerchantSubRole>().notNull(),
    /** 256-bit 密码学随机高熵邀请令牌（全局唯一） */
    token: text('token').notNull(),
    /** 持久化状态：ACTIVE-生效中, REVOKED-已撤销（过期按 expires_at 动态判定） */
    status: text('status').$type<'ACTIVE' | 'REVOKED'>().notNull().default('ACTIVE'),
    /** 邀请链接失效时间（UTC） */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** 创建该邀请的企业主理人用户 ID */
    createdBy: text('created_by').notNull(),
    /** 手动撤销时间（UTC） */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_team_invites_token').on(t.token),
    index('idx_team_invites_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_team_invites_tenant_store').on(t.tenantId, t.storeId),
  ],
);

/** 受邀员工入职审批申请表（不预占子账号配额，审批通过后正式建号） */
export const teamJoinRequests = pgTable(
  'team_join_requests',
  {
    /** 加入申请主键 Branded ID（req_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 来源邀请链接 ID（逻辑外键） */
    inviteId: text('invite_id').notNull(),
    /** 目标所属门店 ID（审批通过时可覆盖） */
    storeId: text('store_id').notNull(),
    /** 目标角色（store_manager / store_operator，审批通过时可覆盖） */
    role: text('role').$type<MerchantSubRole>().notNull(),
    /** 申请人登录手机号 */
    mobile: text('mobile').notNull(),
    /** 申请人姓名 */
    displayName: text('display_name').notNull(),
    /** 申请人自设密码的 scrypt 加盐哈希（严禁存明文） */
    passwordHash: text('password_hash').notNull(),
    /** 审批状态：PENDING / APPROVED / REJECTED */
    status: text('status').$type<TeamJoinRequestStatus>().notNull().default('PENDING'),
    /** 主理人拒绝原因（可选） */
    rejectReason: text('reject_reason'),
    /** 审批人用户 ID */
    reviewedBy: text('reviewed_by'),
    /** 审批处理时间（UTC） */
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    /** 审批通过后生成的 users.id（逻辑外键） */
    createdUserId: text('created_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_join_req_tenant_status').on(t.tenantId, t.status, t.createdAt),
    index('idx_join_req_invite_id').on(t.inviteId),
  ],
);
