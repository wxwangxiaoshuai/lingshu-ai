import { sql } from 'drizzle-orm';
import { boolean, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  KybAttemptType,
  KybCheckStatus,
  KybEntityType,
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
    /** 二级细分赛道编码，须归属于 industry 大类，NULL 表示使用一级大类通用方案 */
    subIndustry: text('sub_industry'),
    /** 租户生命周期状态（商业订阅态，与 kybStatus 正交） */
    status: text('status').$type<TenantStatus>().notNull().default('INACTIVE'),
    /** 企业实名认证状态（独立并行门禁，仅 APPROVED 放行 requireKyb） */
    kybStatus: text('kyb_status').$type<KybStatus>().notNull().default('UNSUBMITTED'),
    /** 租户级剩余免费自动核验次数（默认 2 次；商家自助解除不重置） */
    kybRemainingFreeAttempts: integer('kyb_remaining_free_attempts').notNull().default(2),
    /** 平台手动风控冻结标识（独立于 status 业务流转态） */
    isFrozen: boolean('is_frozen').notNull().default(false),
    /** 最近一次平台风控冻结时间（UTC） */
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    /** 最近一次平台风控冻结原因说明 */
    frozenReason: text('frozen_reason'),
    /** 当前生效的租户能力权益快照，认证层解析后用于 Agent Runtime 准入 */
    entitlementsSnapshot: jsonb('entitlements_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_tenants_active_name').on(sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} IS NULL`),
    index('idx_tenants_status').on(t.status),
    index('idx_tenants_industry_sub').on(t.industry, t.subIndustry),
    index('idx_tenants_kyb_status').on(t.kybStatus),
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
    /** 门店经地理编码归一化后的 GCJ-02 纬度缓存 */
    latitude: doublePrecision('latitude'),
    /** 门店经地理编码归一化后的 GCJ-02 经度缓存 */
    longitude: doublePrecision('longitude'),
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

/** 企业实名认证（KYB）单租户权威档案表（全局已认证信用代码唯一防一照多开） */
export const kybVerifications = pgTable(
  'kyb_verifications',
  {
    /** KYB 主键 Branded ID（kyb_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，单租户唯一） */
    tenantId: text('tenant_id').notNull(),
    /** 主体类型：ENTERPRISE / INDIVIDUAL_BUSINESS */
    entityType: text('entity_type').$type<KybEntityType>().notNull().default('ENTERPRISE'),
    /** 最近一次认证方式：AUTO_FOUR_FACTOR_FACE / MANUAL_REVIEW */
    verificationMethod: text('verification_method').notNull().default('AUTO_FOUR_FACTOR_FACE'),
    /** 营业执照登记企业全称 */
    companyName: text('company_name').notNull(),
    /** 18 位大写统一社会信用代码 */
    creditCode: text('credit_code').notNull(),
    /** 企业法定代表人姓名 */
    legalPersonName: text('legal_person_name').notNull(),
    /** 法人身份证号脱敏展示值（严禁存明文） */
    legalPersonIdMasked: text('legal_person_id_masked').notNull().default(''),
    /** 法人身份证号加盐 SHA-256 摘要 */
    legalPersonIdHash: text('legal_person_id_hash').notNull().default(''),
    /** 营业执照文件 ID（逻辑引用 storage_files.id） */
    licenseFileId: text('license_file_id').notNull(),
    /** 人工复审补充材料 fileId 数组 */
    supplementFileIds: jsonb('supplement_file_ids').$type<string[]>().notNull().default([]),
    /** 人工复审申诉说明 */
    appealNote: text('appeal_note'),
    /** 企业四要素核验状态 */
    aliyunCheckStatus: text('aliyun_check_status').$type<KybCheckStatus>().notNull().default('PENDING'),
    /** 法人人脸核身状态 */
    huiyanCheckStatus: text('huiyan_check_status').$type<KybCheckStatus>().notNull().default('PENDING'),
    /** KYB 综合状态（6 态，无主表 VERIFYING） */
    status: text('status').$type<KybStatus>().notNull().default('UNSUBMITTED'),
    /** 剩余免费核验试错次数（默认 2 次） */
    remainingFreeAttempts: integer('remaining_free_attempts').notNull().default(2),
    /** 核验或复审驳回原因 */
    rejectReason: text('reject_reason'),
    /** 人工复审审核人用户 ID */
    reviewedBy: text('reviewed_by'),
    /** 人工复审审批时间（UTC） */
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    /** 认证通过时间（UTC） */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    /** 撤销或自助解除时间（UTC） */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** 撤销或自助解除原因 */
    revokedReason: text('revoked_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_kyb_verifications_active_tenant')
      .on(t.tenantId)
      .where(sql`${t.status} IN ('APPROVED', 'MANUAL_REVIEW_PENDING')`),
    uniqueIndex('uq_kyb_verifications_approved_credit_code')
      .on(t.creditCode)
      .where(sql`${t.status} = 'APPROVED'`),
    index('idx_kyb_verifications_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_kyb_verifications_status_updated').on(t.status, t.updatedAt),
  ],
);

/** 企业实名认证 1:N 核验尝试、人工复审、撤回与撤销流水表 */
export const kybVerificationAttempts = pgTable(
  'kyb_verification_attempts',
  {
    /** 尝试流水主键 Branded ID（kyba_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 关联认证单据 ID（逻辑引用 kyb_verifications.id；未建单据前 503 故障时为 null） */
    kybId: text('kyb_id'),
    /** 处置类型 */
    attemptType: text('attempt_type').$type<KybAttemptType>().notNull(),
    /** 执行结果状态（ERROR 不占幂等与人脸会话唯一索引） */
    checkStatus: text('check_status').$type<KybCheckStatus>().notNull().default('PENDING'),
    /** 租户内业务幂等键 */
    idempotencyKey: text('idempotency_key'),
    /** 操作人用户 ID */
    actorUserId: text('actor_user_id').notNull(),
    /** 快照企业全称 */
    companyName: text('company_name').notNull(),
    /** 快照信用代码 */
    creditCode: text('credit_code').notNull(),
    /** 快照法人姓名 */
    legalPersonName: text('legal_person_name').notNull(),
    /** 快照营业执照 fileId */
    licenseFileId: text('license_file_id').notNull(),
    /** 企业四要素供应商编码 */
    enterpriseProvider: text('enterprise_provider'),
    /** 人脸核身供应商编码 */
    faceProvider: text('face_provider'),
    /** 关联人脸核身会话 ID */
    faceSessionId: text('face_session_id'),
    /** 失败、驳回、撤回或撤销原因 */
    reason: text('reason'),
    /** 脱敏供应商回执摘要 */
    providerMeta: jsonb('provider_meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_kyb_attempts_tenant_idem')
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL AND ${t.checkStatus} <> 'ERROR'`),
    uniqueIndex('uq_kyb_attempts_face_session')
      .on(t.tenantId, t.faceSessionId)
      .where(sql`${t.faceSessionId} IS NOT NULL AND ${t.checkStatus} <> 'ERROR'`),
    index('idx_kyb_attempts_tenant_kyb_created').on(t.tenantId, t.kybId, t.createdAt),
    index('idx_kyb_attempts_tenant_type_created').on(t.tenantId, t.attemptType, t.createdAt),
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
    /** 客户端 IP；无请求上下文或历史记录为空 */
    clientIp: text('client_ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_audit_trace_id').on(t.traceId),
    index('idx_audit_created_id').on(t.createdAt, t.id),
    index('idx_audit_action_created').on(t.action, t.createdAt),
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
    /** 总管家路径业务幂等键（有审批单写 approvalId，自动放行写 executionId；设置页 REST 留空） */
    idempotencyKey: text('idempotency_key'),
    /** 手动撤销时间（UTC） */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_team_invites_token').on(t.token),
    uniqueIndex('uq_team_invites_tenant_idem')
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    index('idx_team_invites_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_team_invites_tenant_store').on(t.tenantId, t.storeId),
  ],
);

/** 受邀员工入职审批申请表（审批通过后正式建号） */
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
