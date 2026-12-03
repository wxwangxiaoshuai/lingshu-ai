-- 993: 企业实名认证（KYB）与通用对象存储直传底座迁移脚本
-- 硬约束：严禁使用 FOREIGN KEY / REFERENCES 物理外键；全表全字段带中文 COMMENT；强制 ENABLE + FORCE ROW LEVEL SECURITY

-- 1. tenants 表新增并行企业实名认证状态列与租户级免费核验额度（与商业订阅态 status 严格正交）
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS kyb_status TEXT NOT NULL DEFAULT 'UNSUBMITTED',
  ADD COLUMN IF NOT EXISTS kyb_remaining_free_attempts INTEGER NOT NULL DEFAULT 2;

CREATE INDEX IF NOT EXISTS idx_tenants_kyb_status ON tenants (kyb_status);

COMMENT ON COLUMN tenants.kyb_status                  IS '企业实名认证状态（与商业订阅态正交）：UNSUBMITTED/MANUAL_REVIEW_PENDING/WITHDRAWN/APPROVED/REJECTED/REVOKED';
COMMENT ON COLUMN tenants.kyb_remaining_free_attempts IS '租户级剩余免费自动核验次数（默认 2 次；通过/上游5xx不扣减；商家自助解除不重置）';

-- 2. 通用对象存储元数据表（彻底业务无关，多租户物理隔离）
CREATE TABLE IF NOT EXISTS storage_files (
  id                  TEXT        PRIMARY KEY,
  tenant_id           TEXT        NOT NULL,
  biz_domain          TEXT        NOT NULL,
  biz_scene           TEXT        NOT NULL,
  provider_code       TEXT        NOT NULL DEFAULT 'TENCENT_COS',
  bucket_name         TEXT        NOT NULL,
  object_key          TEXT        NOT NULL,
  original_file_name  TEXT        NOT NULL,
  declared_mime_type  TEXT        NOT NULL,
  declared_size_bytes BIGINT      NOT NULL,
  actual_mime_type    TEXT,
  actual_size_bytes   BIGINT,
  etag                TEXT,
  access_level        TEXT        NOT NULL DEFAULT 'PRIVATE',
  status              TEXT        NOT NULL DEFAULT 'PENDING',
  idempotency_key     TEXT        NOT NULL,
  uploaded_by         TEXT        NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  confirmed_at        TIMESTAMPTZ,
  deleted_at          TIMESTAMPTZ,
  purged_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_files_tenant_idem
  ON storage_files (tenant_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_files_object
  ON storage_files (provider_code, bucket_name, object_key);
CREATE INDEX IF NOT EXISTS idx_storage_files_tenant_status_expires
  ON storage_files (tenant_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_storage_files_sweep_pending
  ON storage_files (status, expires_at)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_storage_files_sweep_deleted
  ON storage_files (status, purged_at)
  WHERE status = 'DELETED' AND purged_at IS NULL;

COMMENT ON TABLE  storage_files                     IS '通用对象存储文件元数据表（业务无关，按租户与业务场景隔离）';
COMMENT ON COLUMN storage_files.id                  IS '文件主键 Branded ID（file_前缀）';
COMMENT ON COLUMN storage_files.tenant_id           IS '所属租户 ID（逻辑外键，强制 RLS 隔离）';
COMMENT ON COLUMN storage_files.biz_domain          IS '业务域标识（如 kyb / kb / assets）';
COMMENT ON COLUMN storage_files.biz_scene           IS '业务场景标识（如 business_license / supplement_doc）';
COMMENT ON COLUMN storage_files.provider_code       IS '对象存储厂商编码：TENCENT_COS';
COMMENT ON COLUMN storage_files.bucket_name         IS '对象存储桶名称';
COMMENT ON COLUMN storage_files.object_key          IS '服务端生成的租户隔离对象键（tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}）';
COMMENT ON COLUMN storage_files.original_file_name  IS '客户端提交的原始文件名';
COMMENT ON COLUMN storage_files.declared_mime_type  IS '申请预签名时声明的 MIME 类型';
COMMENT ON COLUMN storage_files.declared_size_bytes IS '申请预签名时声明的文件字节数';
COMMENT ON COLUMN storage_files.actual_mime_type    IS 'confirm 阶段经 headObject 核验的真实 MIME 类型';
COMMENT ON COLUMN storage_files.actual_size_bytes   IS 'confirm 阶段经 headObject 核验的真实文件字节数';
COMMENT ON COLUMN storage_files.etag                IS '对象存储返回的 ETag 摘要';
COMMENT ON COLUMN storage_files.access_level        IS '访问级别：PRIVATE-私有签名读, PUBLIC_READ-公有读';
COMMENT ON COLUMN storage_files.status              IS '文件生命周期状态：PENDING-待确认, CONFIRMED-已确认, EXPIRED-超时过期, DELETED-逻辑删除';
COMMENT ON COLUMN storage_files.idempotency_key     IS '同租户预签名幂等键';
COMMENT ON COLUMN storage_files.uploaded_by         IS '发起上传的用户 ID（逻辑外键）';
COMMENT ON COLUMN storage_files.expires_at          IS '预签名直传凭证过期时间（UTC）';
COMMENT ON COLUMN storage_files.confirmed_at        IS '完成 headObject 校验并确认的时间（UTC）';
COMMENT ON COLUMN storage_files.deleted_at          IS '逻辑删除时间（UTC）';
COMMENT ON COLUMN storage_files.purged_at           IS '后台任务完成云端物理删除的时间（UTC）';
COMMENT ON COLUMN storage_files.created_at          IS '创建时间（UTC）';
COMMENT ON COLUMN storage_files.updated_at          IS '最后更新时间（UTC）';

-- 3. 按首期零历史兼容原则重构企业实名认证权威档案表（移除旧 9.9 元礼包耦合字段）
DROP TABLE IF EXISTS kyb_verifications;

CREATE TABLE kyb_verifications (
  id                       TEXT        PRIMARY KEY,
  tenant_id                TEXT        NOT NULL,
  entity_type              TEXT        NOT NULL DEFAULT 'ENTERPRISE',
  verification_method      TEXT        NOT NULL DEFAULT 'AUTO_FOUR_FACTOR_FACE',
  company_name             TEXT        NOT NULL,
  credit_code              TEXT        NOT NULL,
  legal_person_name        TEXT        NOT NULL,
  legal_person_id_masked   TEXT        NOT NULL DEFAULT '',
  legal_person_id_hash     TEXT        NOT NULL DEFAULT '',
  license_file_id          TEXT        NOT NULL,
  supplement_file_ids      JSONB       NOT NULL DEFAULT '[]'::jsonb,
  appeal_note              TEXT,
  aliyun_check_status      TEXT        NOT NULL DEFAULT 'PENDING',
  huiyan_check_status      TEXT        NOT NULL DEFAULT 'PENDING',
  status                   TEXT        NOT NULL DEFAULT 'UNSUBMITTED',
  remaining_free_attempts  INTEGER     NOT NULL DEFAULT 2,
  reject_reason            TEXT,
  reviewed_by              TEXT,
  reviewed_at              TIMESTAMPTZ,
  verified_at              TIMESTAMPTZ,
  revoked_at               TIMESTAMPTZ,
  revoked_reason           TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_kyb_verifications_active_tenant
  ON kyb_verifications (tenant_id)
  WHERE status IN ('APPROVED', 'MANUAL_REVIEW_PENDING');
CREATE UNIQUE INDEX uq_kyb_verifications_approved_credit_code
  ON kyb_verifications (credit_code)
  WHERE status = 'APPROVED';
CREATE INDEX idx_kyb_verifications_tenant_created
  ON kyb_verifications (tenant_id, created_at DESC);
CREATE INDEX idx_kyb_verifications_status_updated
  ON kyb_verifications (status, updated_at DESC);

COMMENT ON TABLE  kyb_verifications                         IS '企业实名认证（KYB）单据表（支持同租户多单据归档，部分唯一索引保证同时仅 1 条生效/审批中单据及全局已认证信用代码唯一）';
COMMENT ON COLUMN kyb_verifications.id                      IS '认证单据主键 Branded ID（kyb_前缀）';
COMMENT ON COLUMN kyb_verifications.tenant_id               IS '所属租户 ID（逻辑外键，同时仅允许 1 条 APPROVED/MANUAL_REVIEW_PENDING 活跃单据，强制 RLS 隔离）';
COMMENT ON COLUMN kyb_verifications.entity_type             IS '主体类型：ENTERPRISE-企业, INDIVIDUAL_BUSINESS-个体工商户';
COMMENT ON COLUMN kyb_verifications.verification_method     IS '最近一次认证方式：AUTO_FOUR_FACTOR_FACE-四要素与人脸自动核验, MANUAL_REVIEW-人工复审';
COMMENT ON COLUMN kyb_verifications.company_name            IS '营业执照登记企业或个体户全称';
COMMENT ON COLUMN kyb_verifications.credit_code             IS '18 位大写统一社会信用代码（APPROVED 态全局唯一）';
COMMENT ON COLUMN kyb_verifications.legal_person_name       IS '法定代表人或经营者姓名';
COMMENT ON COLUMN kyb_verifications.legal_person_id_masked  IS '法人身份证号脱敏展示值（如 1101**********1234，严禁存明文）';
COMMENT ON COLUMN kyb_verifications.legal_person_id_hash    IS '法人身份证号加盐 SHA-256 单向摘要';
COMMENT ON COLUMN kyb_verifications.license_file_id         IS '营业执照文件 ID（逻辑引用 storage_files.id）';
COMMENT ON COLUMN kyb_verifications.supplement_file_ids     IS '人工复审补充证明材料 fileId JSON 数组（最多 5 个）';
COMMENT ON COLUMN kyb_verifications.appeal_note             IS '人工复审申诉说明';
COMMENT ON COLUMN kyb_verifications.aliyun_check_status     IS '企业四要素核验状态：PENDING/PASSED/FAILED/ERROR';
COMMENT ON COLUMN kyb_verifications.huiyan_check_status     IS '法人人脸核身状态：PENDING/PASSED/FAILED/ERROR';
COMMENT ON COLUMN kyb_verifications.status                  IS '认证总状态：UNSUBMITTED/MANUAL_REVIEW_PENDING/WITHDRAWN/APPROVED/REJECTED/REVOKED';
COMMENT ON COLUMN kyb_verifications.remaining_free_attempts IS '剩余免费自动核验次数（默认 2 次，通过与上游 5xx 不扣减）';
COMMENT ON COLUMN kyb_verifications.reject_reason           IS '最近一次自动核验或人工复审驳回原因';
COMMENT ON COLUMN kyb_verifications.reviewed_by             IS '人工复审平台管理员用户 ID';
COMMENT ON COLUMN kyb_verifications.reviewed_at             IS '人工复审审批时间（UTC）';
COMMENT ON COLUMN kyb_verifications.verified_at             IS '最近一次认证通过时间（UTC）';
COMMENT ON COLUMN kyb_verifications.revoked_at              IS '管理端撤销或商家自助解除时间（UTC）';
COMMENT ON COLUMN kyb_verifications.revoked_reason          IS '撤销或自助解除原因说明';
COMMENT ON COLUMN kyb_verifications.created_at              IS '创建时间（UTC）';
COMMENT ON COLUMN kyb_verifications.updated_at              IS '最后更新时间（UTC）';

-- 4. 企业实名认证 1:N 尝试与处置审计流水表
CREATE TABLE IF NOT EXISTS kyb_verification_attempts (
  id                   TEXT        PRIMARY KEY,
  tenant_id            TEXT        NOT NULL,
  kyb_id               TEXT,
  attempt_type         TEXT        NOT NULL,
  check_status         TEXT        NOT NULL DEFAULT 'PENDING',
  idempotency_key      TEXT,
  actor_user_id        TEXT        NOT NULL,
  company_name         TEXT        NOT NULL,
  credit_code          TEXT        NOT NULL,
  legal_person_name    TEXT        NOT NULL,
  license_file_id      TEXT        NOT NULL,
  enterprise_provider  TEXT,
  face_provider        TEXT,
  face_session_id      TEXT,
  reason               TEXT,
  provider_meta        JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_kyb_attempts_tenant_idem
  ON kyb_verification_attempts (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND check_status <> 'ERROR';
CREATE UNIQUE INDEX IF NOT EXISTS uq_kyb_attempts_face_session
  ON kyb_verification_attempts (tenant_id, face_session_id)
  WHERE face_session_id IS NOT NULL AND check_status <> 'ERROR';
CREATE INDEX IF NOT EXISTS idx_kyb_attempts_tenant_kyb_created
  ON kyb_verification_attempts (tenant_id, kyb_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kyb_attempts_tenant_type_created
  ON kyb_verification_attempts (tenant_id, attempt_type, created_at DESC);

COMMENT ON TABLE  kyb_verification_attempts                     IS '企业实名认证 1:N 核验尝试、人工复审、商家撤回/解除与管理端审批/撤销流水表';
COMMENT ON COLUMN kyb_verification_attempts.id                  IS '流水主键 Branded ID（kyba_前缀）';
COMMENT ON COLUMN kyb_verification_attempts.tenant_id           IS '所属租户 ID（逻辑外键，强制 RLS 隔离）';
COMMENT ON COLUMN kyb_verification_attempts.kyb_id              IS '关联认证单据 ID（逻辑引用 kyb_verifications.id；未建单据前触发上游 503 时为 NULL）';
COMMENT ON COLUMN kyb_verification_attempts.attempt_type        IS '处置类型：AUTO_VERIFY/MANUAL_REVIEW/MERCHANT_WITHDRAW/MERCHANT_REVOKE/ADMIN_APPROVE/ADMIN_REJECT/ADMIN_REVOKE';
COMMENT ON COLUMN kyb_verification_attempts.check_status        IS '本次执行结果：PENDING/PASSED/FAILED/ERROR（ERROR 不占用幂等与人脸会话唯一索引）';
COMMENT ON COLUMN kyb_verification_attempts.idempotency_key     IS '租户内业务幂等键（排除 ERROR 态部分唯一）';
COMMENT ON COLUMN kyb_verification_attempts.actor_user_id       IS '触发本次操作的用户 ID';
COMMENT ON COLUMN kyb_verification_attempts.company_name        IS '本次快照企业名称';
COMMENT ON COLUMN kyb_verification_attempts.credit_code         IS '本次快照统一社会信用代码';
COMMENT ON COLUMN kyb_verification_attempts.legal_person_name   IS '本次快照法人姓名';
COMMENT ON COLUMN kyb_verification_attempts.license_file_id     IS '本次快照营业执照 fileId';
COMMENT ON COLUMN kyb_verification_attempts.enterprise_provider IS '企业四要素核验供应商编码';
COMMENT ON COLUMN kyb_verification_attempts.face_provider       IS '法人人脸核身供应商编码';
COMMENT ON COLUMN kyb_verification_attempts.face_session_id     IS '关联人脸核身会话 ID（排除 ERROR 态租户内唯一防重放）';
COMMENT ON COLUMN kyb_verification_attempts.reason              IS '核验失败、驳回、撤回或撤销原因说明';
COMMENT ON COLUMN kyb_verification_attempts.provider_meta       IS '脱敏后的供应商回执摘要 JSON';
COMMENT ON COLUMN kyb_verification_attempts.created_at          IS '流水创建时间（UTC）';

-- 5. 开启强制多租户 RLS 并显式授权给 lingshu_app 非超管应用角色
DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'storage_files',
    'kyb_verifications',
    'kyb_verification_attempts'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )
       WITH CHECK (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )',
      tbl
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      storage_files,
      kyb_verifications,
      kyb_verification_attempts
    TO lingshu_app;
  END IF;
END $$;
