# 993: 企业实名认证（KYB）与通用对象存储直传底座 技术方案

> Feature：993 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-03 评审通过） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main` (`b931c62`) | 状态：评审通过

[返回需求简报](../BRIEF.md) | [查看供评审代码设计附录](CODE_DESIGN.md)

---

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md)（有效需求唯一维护源），覆盖全部功能需求 `FR-01 ~ FR-13`、变更需求 `CHG-01 ~ CHG-04`、业务规则 `BR-01 ~ BR-09`、非功能约束 `NFR-01 ~ NFR-04` 及验收标准 `AC-01 ~ AC-08`。

- **必做范围**：
  1. **通用对象存储与文件直传中心**：`infra/storage/`（`StorageProviderPort` + `StorageProviderRegistry` + `TENCENT_COS` mock/prod 适配器）+ `modules/file/`（`FileScenePolicyRegistry` + `FileService` + `FileQueryPort` + `StorageOrphanSweepJob`）+ `storage_files` 表 + 商家端 `/api/v1/merchant/files/*` 与非生产 mock 直传 `/api/v1/public/storage/mock-upload/:token`。
  2. **独立企业实名认证中心**：`infra/kyb/`（`EnterpriseVerifyProviderPort` + `FaceVerifyProviderPort` 双 Port/Registry 及阿里云四要素 V2 / 腾讯慧眼 mock/prod 适配器）+ `modules/kyb/`（纯领域状态机 + `FaceSessionStore` + `KybService` + `KybQueryPort`）+ `kyb_verifications` / `kyb_verification_attempts` 1:N 双表 + 商家端 `/api/v1/merchant/kyb/*` 与管理端 `/api/v1/admin/kyb/*`。
  3. **跨包与基线改造**：`packages/shared` 枚举/错误码/Branded ID/升级 `CosPaths`、`packages/db` 迁移 `0008_storage_files_and_kyb.sql`、`994` 的 `OrderQueryPort.hasPaidOrder` 最小实付金额过滤、`env.ts` 生产 Fail-Fast 与移除 `KYB_PROVIDER`、收窄免登录 `/auth/sms/send` 场景、`auth-guard.ts` 的 `requireKyb` 正交改造。
- **不做范围**：前端 UI 页面、海外企业认证/对公打款/OCR、公有 CDN 与转码、认证送积分。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **物理双模块、单向依赖**：将彻底业务无关的「对象存储直传中心（`file`）」与「企业实名认证中心（`kyb`）」完全拆分，依赖方向严格收敛为 `kyb → FileQueryPort / OrderQueryPort / SmsService / infra/kyb`、`file → infra/storage`，严禁跨域直查表或反向依赖 `995` 积分中心。
2. **事务外 I/O + 无主表瞬时态 + 统一互斥锁**：所有云存储与三方核验 HTTP 请求均在 PG 事务外执行（单次超时严格 ≤ 5 秒）；全模块所有 KYB 状态变更写操作（商家 `submit`/`manual-review`/`withdraw`/`revoke` 与管理端 `review`/`revoke`）**统一共用同一把租户级互斥锁 `kyb:mutate`**（TTL 25s / 支持 Watchdog 续期），且**不落主表 `VERIFYING` 瞬时态**，单次短事务原子落库终态，彻底杜绝进程崩溃卡死与双端并发状态覆盖。
3. **复用现有底座 + 全环境真实中间件（严禁新增 `in-memory`）**：
   - 复用 `@lingshu/redis` 的 `DistributedLockPort` 与 `RedisHandle`（承载人脸会话持久化与分布式锁）；
   - 复用 `apps/api/src/infra/sms.service.ts` 的 `SmsService`（承载商家自助解除认证的绑定手机二次验身）；
   - 复用 `apps/api/src/modules/order/order-query.port.ts` 的 `OrderQueryPort`（仅增量扩展 `minPayableAmountMicros`）；
   - 严格遵循工程宪章「全环境真实中间件铁律」：`modules/file`、`modules/kyb`、`FaceSessionStore` **仅实现真实 PG16 + Redis 7，严禁新增任何 `*.in-memory.store.ts` 或内存假中间件**，993 集成测试统一直连真实 PG16 + Redis 7。
4. **安全内建与生产 Fail-Fast**：3 张表强制 `ENABLE + FORCE ROW LEVEL SECURITY`、零物理外键并向 `lingshu_app` 非超管角色显式 `GRANT`；`TENCENT_COS_MODE` / `KYB_ENTERPRISE_MODE` / `KYB_FACE_MODE` 任一为 `prod` 缺配即启动期 Fail-Fast；`faceSessionId` 由 Redis 绑定身份哈希 + PG `kyb_verification_attempts` 部分唯一索引原子锁死单次消费；身份证号仅存脱敏值与加盐单向哈希。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Routes["接入层：三域物理隔离路由 (apps/api/src/modules/*/routes)"]
        RM_FILE["/api/v1/merchant/files/*<br/>presign / confirm / download-url"]
        RP_FILE["/api/v1/public/storage/mock-upload/:token<br/>(仅 mock && non-prod)"]
        RM_KYB["/api/v1/merchant/kyb/*<br/>status / face-session / submit / manual-review<br/>withdraw / revoke/sms-code / revoke"]
        RA_KYB["/api/v1/admin/kyb/*<br/>list / detail / review / revoke"]
    end

    subgraph FileCenter["通用对象存储直传中心 (彻底业务无关)"]
        F_POL["FileScenePolicyRegistry<br/>(bizDomain, bizScene) 策略注册"]
        F_SVC["FileService & StorageOrphanSweepJob"]
        F_PORT["FileQueryPort (只读/签名URL)"]
        F_STORE["FileStorePort (PG16 RLS)"]
    end

    subgraph KybCenter["独立企业实名认证中心"]
        K_DOM["domain/ (纯函数状态机 & 脱敏/校验)"]
        K_SVC["KybService (商家核验/复审/撤回/自助解除 + 管理审批/撤销)"]
        K_FACE["FaceSessionStore (Redis 7 TTL)"]
        K_PORT["KybQueryPort (只读查询)"]
        K_STORE["KybStorePort (PG16 RLS)"]
    end

    subgraph Infra["横切基础设施 (apps/api/src/infra)"]
        I_STO["storage/: StorageProviderPort + Registry<br/>(TencentCosAdapter mock/prod)"]
        I_KYB["kyb/: EnterpriseVerifyProviderPort + FaceVerifyProviderPort<br/>(AliyunFourFactorV2 / TencentHuiyan mock/prod)"]
        I_SMS["SmsService (复用, 新增 kyb_revoke 场景)"]
        I_ORD["994 OrderQueryPort (复用, +minPayableAmountMicros)"]
    end

    RM_FILE --> F_SVC
    RP_FILE --> I_STO
    F_SVC --> F_POL
    F_SVC --> F_STORE
    F_SVC --> I_STO
    F_PORT --> F_STORE
    F_PORT --> I_STO

    RM_KYB --> K_SVC
    RA_KYB --> K_SVC
    K_SVC --> K_DOM
    K_SVC --> K_FACE
    K_SVC --> K_STORE
    K_SVC --> F_PORT
    K_SVC --> I_KYB
    K_SVC --> I_SMS
    K_SVC --> I_ORD
    K_PORT --> K_STORE
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **无主表 `VERIFYING` 态 + 统一互斥锁 `kyb:mutate`** | 商家端与管理端所有 KYB 写操作共用同一把租户锁 `kyb:mutate`（TTL 25s / Watchdog 续期），事务外调完三方后单次短事务落终态，杜绝崩溃卡死与双端并发状态覆盖 | 核验进行中（1~3 秒）查 `/status` 仍显示原态；备选是落库 `VERIFYING` + 超时扫表自愈，复杂度高 | 已确认（评审通过） | [2.1.2](#212-数据流设计) / [CODE_DESIGN.md](CODE_DESIGN.md#4-kyb-核心用例编排无-verifying-态--人脸防重放--503-重试) |
| **全环境真实中间件（零新增 `in-memory`）** | `file`、`kyb`、`FaceSessionStore` 仅实现真实 PG16 + Redis 7，直接验证 RLS、部分唯一索引与分布式锁，削减 ~700 行假存储维护债 | 跑 993 集成测试依赖本地 PG16 + Redis 7；已固化为工程宪章硬约束 | 已确认（用户拍板） | [2.3.2](#232-业务模块modulesfile--moduleskyb) |
| **人脸会话双防线（Redis 绑定 + PG 唯一索引兜底）** | `FaceSessionStore` 走真实 Redis 7（TTL 900s）存身份哈希绑定，同时 PG `kyb_verification_attempts` 加部分唯一索引 `uq_kyb_attempts_face_session` 原子锁死单次消费，消除 Redis/PG 双写不一致 | `markConsumed` 写 Redis 失败仅 `warn` 不影响接口返回，PG 索引兜底防重放 | 已确认（评审修订） | [2.1.1](#211-数据结构设计) / [CODE_DESIGN.md](CODE_DESIGN.md#3-人脸核身会话防重放存储) |
| **原生 `fetch` + `node:crypto` 实现 `prod` 签名协议** | 使用 Node 24 原生能力实现 COS V5 / 阿里云 AppCode / 腾讯云 TC3-HMAC-SHA256 签名，零新增重型云 SDK；T3 强制编写 COS V5 官方测试向量单测 | 需严格按官方签名向量自测；备选引入 3 套云 SDK 会显著膨胀依赖树 | 已确认（评审附单测门槛） | [2.3.1](#231-横切基础设施infra-storage--infra-kyb) |
| **`503 PROVIDER_ERROR` 幂等不死锁** | `kyb_verification_attempts` 的 `(tenant_id, idempotency_key)` 部分唯一索引加上 `WHERE idempotency_key IS NOT NULL AND check_status <> 'ERROR'` | 同一 `idempotencyKey` 多次触发 `503` 会留下多条 `PROVIDER_ERROR` 审计流水，一旦终态即锁定幂等 | 已确认（PRD 评审） | [2.1.1](#211-数据结构设计) |
| **公开 `/auth/sms/send` 场景收窄** | `packages/shared` 保留全量 `SMS_SCENES`（含 `kyb_revoke`），新增 `PUBLIC_AUTH_SMS_SCENES` 供免登录 `/auth/sms/send` 校验，阻断未登录刷发 `kyb_revoke` | 同步调整 `merchant-auth.routes.ts` 与 `auth.service.ts`（2 处文件） | 已确认（PRD 评审） | [2.3.3](#233-跨包与基线改造) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增单一迁移脚本 `packages/db/migrations/0008_storage_files_and_kyb.sql`（沿用项目迁移序列，严格无物理外键、全表全字段中文 `COMMENT`、`ENABLE + FORCE ROW LEVEL SECURITY`）。

```mermaid
erDiagram
    tenants ||--o| kyb_verifications : "单租户唯一权威档案"
    kyb_verifications ||--o{ kyb_verification_attempts : "1:N 核验与处置流水"
    tenants ||--o{ storage_files : "租户隔离文件元数据"
    kyb_verifications }o--|| storage_files : "license_file_id (逻辑引用)"

    tenants {
        text id PK "租户ID (tn_)"
        text status "商业订阅态 (正交)"
        text kyb_status "新增: 企业实名态默认UNSUBMITTED"
        boolean is_frozen "平台风控冻结"
    }

    storage_files {
        text id PK "文件ID (file_)"
        text tenant_id FK "所属租户ID (RLS)"
        text biz_domain "业务域如kyb"
        text biz_scene "业务场景如business_license"
        text provider_code "存储厂商如TENCENT_COS"
        text bucket_name "存储桶名"
        text object_key UK "租户隔离对象键"
        text original_file_name "原始文件名"
        text declared_mime_type "声明MIME"
        bigint declared_size_bytes "声明字节数"
        text actual_mime_type "headObject核验MIME"
        bigint actual_size_bytes "headObject核验字节数"
        text etag "云端ETag"
        text access_level "PRIVATE或PUBLIC_READ"
        text status "PENDING/CONFIRMED/EXPIRED/DELETED"
        text idempotency_key "租户内幂等键"
        text uploaded_by "上传用户ID"
        timestamptz expires_at "预签名过期时间"
        timestamptz confirmed_at "确认时间"
        timestamptz deleted_at "逻辑删除时间"
        timestamptz purged_at "云端物理清理时间"
    }

    kyb_verifications {
        text id PK "认证档案ID (kyb_)"
        text tenant_id UK "所属租户ID (单租户唯一+RLS)"
        text entity_type "ENTERPRISE/INDIVIDUAL_BUSINESS"
        text verification_method "AUTO_FOUR_FACTOR_FACE/MANUAL_REVIEW"
        text company_name "企业全称"
        text credit_code "18位大写信用代码(APPROVED部分唯一)"
        text legal_person_name "法人姓名"
        text legal_person_id_masked "脱敏身份证号"
        text legal_person_id_hash "加盐SHA256身份证哈希"
        text license_file_id FK "营业执照fileId"
        jsonb supplement_file_ids "补充材料fileId数组"
        text appeal_note "人工复审申诉说明"
        text aliyun_check_status "四要素状态"
        text huiyan_check_status "人脸核身状态"
        text status "6态枚举"
        integer remaining_free_attempts "剩余免费次数默认2"
        text reject_reason "驳回原因"
        text reviewed_by "平台审核人ID"
        timestamptz reviewed_at "审核时间"
        timestamptz verified_at "通过时间"
        timestamptz revoked_at "撤销/解除时间"
        text revoked_reason "撤销/解除原因"
    }

    kyb_verification_attempts {
        text id PK "尝试流水ID (kyba_)"
        text tenant_id FK "所属租户ID (RLS)"
        text kyb_id FK "关联档案ID"
        text attempt_type "AUTO_VERIFY/MANUAL_REVIEW/MERCHANT_WITHDRAW/MERCHANT_REVOKE/ADMIN_APPROVE/ADMIN_REJECT/ADMIN_REVOKE"
        text check_status "PENDING/PASSED/FAILED/ERROR"
        text idempotency_key "租户内幂等键(排除ERROR部分唯一)"
        text actor_user_id "操作人ID"
        text company_name "快照企业名"
        text credit_code "快照信用代码"
        text legal_person_name "快照法人姓名"
        text license_file_id "快照营业执照fileId"
        text enterprise_provider "企业核验供应商编码"
        text face_provider "人脸核身供应商编码"
        text face_session_id "关联人脸会话ID"
        text reason "失败/驳回/撤回/撤销原因"
        jsonb provider_meta "脱敏供应商回执摘要"
        timestamptz created_at "创建时间"
    }
```

**关键索引与约束说明**：
1. **`tenants`**：新增 `kyb_status TEXT NOT NULL DEFAULT 'UNSUBMITTED'` + `idx_tenants_kyb_status (kyb_status)`。
2. **`storage_files`**：
   - `uq_storage_files_tenant_idem (tenant_id, idempotency_key)`；
   - `uq_storage_files_object (provider_code, bucket_name, object_key)`；
   - `idx_storage_files_tenant_status_expires (tenant_id, status, expires_at)`（支撑单租户活跃 `PENDING` 计数与扫表）；
   - `idx_storage_files_sweep_pending (status, expires_at) WHERE status = 'PENDING'` 与 `idx_storage_files_sweep_deleted (status, purged_at) WHERE status = 'DELETED' AND purged_at IS NULL`。
3. **`kyb_verifications`**（按零历史兼容原则 `DROP TABLE IF EXISTS kyb_verifications` 后重建，支持多单据归档）：
   - `uq_kyb_verifications_active_tenant (tenant_id) WHERE status IN ('APPROVED', 'MANUAL_REVIEW_PENDING')`：同一租户同时最多仅 1 条生效/审批中认证单据，旧 `REVOKED`/`WITHDRAWN`/`REJECTED` 单据完整归档保留；
   - `uq_kyb_verifications_approved_credit_code (credit_code) WHERE status = 'APPROVED'`：全局防“一照多开”，变为 `REVOKED` 自动释放占用；
   - `idx_kyb_verifications_tenant_created (tenant_id, created_at DESC)` 与 `idx_kyb_verifications_status_updated (status, updated_at DESC)`：租户历史单据与管理端列表筛选排序；
   - `tenants.kyb_remaining_free_attempts INTEGER NOT NULL DEFAULT 2`：租户级免费自动核验额度真源；`kyb_verification_attempts.kyb_id` 允许 `NULL`（首次未建单据前 `503` 记 `NULL`）。
4. **`kyb_verification_attempts`**：
   - `uq_kyb_attempts_tenant_idem (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND check_status <> 'ERROR'`：防并发重放，同时允许 `503 ERROR` 使用同一 `idempotencyKey` 直接重试；
   - `uq_kyb_attempts_face_session (tenant_id, face_session_id) WHERE face_session_id IS NOT NULL AND check_status <> 'ERROR'`：**PG 事务级原子锁死人脸会话单次消费**，即使 Redis `markConsumed` 瞬断也能彻底防重放；
   - `idx_kyb_attempts_tenant_kyb_created (tenant_id, kyb_id, created_at DESC)`：1:N 历史时间线查询；
   - `idx_kyb_attempts_tenant_type_created (tenant_id, attempt_type, created_at DESC)`：30 天内 `MERCHANT_REVOKE` 频控高效查询。
5. **非超管角色 `lingshu_app` 授权**：`0008` 迁移末尾必须显式执行 `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage_files, kyb_verifications, kyb_verification_attempts TO lingshu_app`（补回 `DROP TABLE kyb_verifications` 清除的旧权限并覆盖两张新表），确保 `lingshu_app` 真库 RLS 测试正常执行。
6. **Redis 人脸会话结构**（`RedisKeys.kybFaceSession(tenantId, faceSessionId)`，默认 TTL 900 秒）：
   `{ faceSessionId, tenantId, legalPersonName, legalPersonIdHash, providerCode, expiresAt, consumedAt: string | null }`。

#### 2.1.2 数据流设计

**流 1：文件直传闭环（事务外 I/O + 预签名头绑定 + `headObject` 强核验）**

```mermaid
sequenceDiagram
    participant C as 商家端
    participant API as FileService
    participant DB as PG (RLS)
    participant COS as StorageProviderPort

    C->>API: POST /merchant/files/presign (idempotencyKey, mime, size)
    API->>API: 校验 FileScenePolicyRegistry + 角色权限
    API->>DB: 短事务: 查幂等 / 校验活跃PENDING<=50 / 插入 storage_files(PENDING)
    API->>COS: 事务外: presignUpload(objectKey, Content-Type, Content-Length 签入Header)
    COS-->>API: uploadUrl, headers, expiresAt
    API-->>C: 200 { fileId, uploadUrl, headers, expiresAt }
    C->>COS: PUT uploadUrl (直传二进制，网关强校 Content-Type & Content-Length)
    C->>API: POST /merchant/files/:fileId/confirm
    API->>DB: 短事务: 查归属与状态(已CONFIRMED幂等返回; EXPIRED/DELETED报409)
    API->>COS: 事务外: headObject(objectKey)
    COS-->>API: { exists, contentLength, contentType, etag }
    API->>API: 核验真实大小与MIME符合场景策略
    API->>DB: 短事务: 更新 CONFIRMED + actualSizeBytes + actualMimeType + etag
    API-->>C: 200 { fileId, status: 'CONFIRMED', ... }
```

**流 2：KYB 自动核验（无主表 `VERIFYING` + 人脸防重放 + `503` 免扣重试）**

```mermaid
sequenceDiagram
    participant C as 主理人
    participant SVC as KybService
    participant LOCK as Redis Lock
    participant FS as FaceSessionStore
    participant ORD as OrderQueryPort
    participant FILE as FileQueryPort
    participant EXT as 四要素 + 慧眼 Port
    participant DB as PG (RLS)

    C->>SVC: POST /merchant/kyb/submit (faceSessionId, idempotencyKey...)
    SVC->>LOCK: withLock(tenant:kyb:mutate, 25s / Watchdog)
    SVC->>DB: 短事务查: 幂等(非ERROR命中即返) + 档案状态 + 全局creditCode占用(platformTx)
    SVC->>ORD: hasPaidOrder(tenantId, { minPayableAmountMicros: 1 })
    SVC->>FILE: getConfirmedFile(tenantId, licenseFileId, kyb/business_license)
    SVC->>FS: 校验 faceSessionId 归属/姓名+身份证哈希一致/未过期/未消费
    SVC->>EXT: 事务外(单次<=5s): 1) verifyEnterpriseFourFactors → 2) queryFaceResult
    alt 上游 5xx / 超时 (KybProviderUnavailableError)
        SVC->>DB: 短事务: 仅写 attempts(PROVIDER_ERROR); 主表/次数/会话均不动
        SVC-->>C: 503 KYB_PROVIDER_UNAVAILABLE (可同键重试)
    else 任一业务不通过
        SVC->>DB: 短事务: remainingFreeAttempts-1 + 写 attempts(FAILED, PG唯一索引锁死faceSession) + 主表&tenants置REJECTED + audit_logs
        SVC->>FS: best-effort 标记 faceSessionId 已消费(失败仅warn)
        SVC-->>C: 200 { status: 'REJECTED', remainingFreeAttempts }
    else 双项通过
        SVC->>DB: 短事务: 写 attempts(PASSED, PG唯一索引锁死faceSession) + 主表&tenants置APPROVED(信用代码唯一索引兜底) + audit_logs
        SVC->>FS: best-effort 标记 faceSessionId 已消费(失败仅warn)
        SVC-->>C: 200 { status: 'APPROVED', verifiedAt }
    end
```

> **失败一致性说明**：若双项通过落库时命中并发全局信用代码唯一索引冲突（PostgreSQL 错误码 `23505` 且约束名为 `uq_kyb_verifications_approved_credit_code`），事务自动回滚，不扣减免费次数、不消费 `faceSessionId`，安全映射为 `409 KYB_CREDIT_CODE_OCCUPIED`。

#### 2.1.3 接口设计

**商家端文件直传（`/api/v1/merchant/files/*`）与 Mock 上传（`/api/v1/public/storage/*`）**

| 方法与路径 | 鉴权与门禁 | 关键入参 | 返回与关键错误码 |
|---|---|---|---|
| `POST /api/v1/merchant/files/presign` | 登录 + `isWriteAction: true` + 场景策略权限 | `bizDomain`, `bizScene`, `fileName`, `mimeType`, `declaredSizeBytes`, `idempotencyKey` | `{ fileId, uploadUrl, method, headers, expiresAt }`；`400 FILE_SCENE_NOT_REGISTERED`、`422 FILE_POLICY_VIOLATION`、`429 FILE_PENDING_LIMIT_EXCEEDED` |
| `POST /api/v1/merchant/files/:fileId/confirm` | 登录 + `isWriteAction: true` | 路径 `fileId` | `{ fileId, status: 'CONFIRMED', actualSizeBytes, actualMimeType, confirmedAt }`；`404 FILE_NOT_FOUND`、`409`、`422 FILE_UPLOAD_VERIFY_FAILED` |
| `GET /api/v1/merchant/files/:fileId/download-url` | 登录（租户 RLS） | 路径 `fileId` | `{ fileId, downloadUrl, expiresAt }`（默认 300s）；`404 FILE_NOT_FOUND`、`409 FILE_NOT_CONFIRMED` |
| `PUT /api/v1/public/storage/mock-upload/:token` | 仅 `TENCENT_COS_MODE=mock && NODE_ENV!=='production'` 挂载 | 二进制 Body + `Content-Type` / `Content-Length` | `200`（校验 token、签名 `Content-Type` 与大小一致） |

**商家端企业实名认证（`/api/v1/merchant/kyb/*`）**

| 方法与路径 | 鉴权与门禁 | 关键入参 | 返回与关键错误码 |
|---|---|---|---|
| `GET /api/v1/merchant/kyb/status` | 任意已登录商家成员 | 无 | `{ kybStatus, eligibility, capabilities: { canWithdrawReview, canSelfRevoke, nextSelfRevokeAllowedAt }, verification }`（未开通/欠费/冻结前置返回 `COPY-01`/`COPY-05`/`COPY-06`） |
| `POST /api/v1/merchant/kyb/face-session` | `kyb.submit` + `isWriteAction: true` | `legalPersonName`, `legalPersonIdNo`, `redirectUrl?`（白名单域名校验） | `{ faceSessionId, verifyUrl, sdkToken, expiresAt }`；`403 KYB_PAYMENT_REQUIRED`（`COPY-02`）、`403 KYB_ATTEMPTS_EXCEEDED` |
| `GET /api/v1/merchant/kyb/face-session/:faceSessionId` | `kyb.submit`（PC 扫码轮询） | 路径 `faceSessionId` | `{ faceSessionId, status: 'PENDING' \| 'PASSED' \| 'FAILED' \| 'EXPIRED', reason?, pollAfterMs: 2000 }`（2s 服务端节流 + 终态缓存，轮询失败不扣免费次数） |
| `POST /api/v1/merchant/kyb/submit` | `kyb.submit` + `isWriteAction: true` | `entityType?`, `companyName`, `creditCode`, `legalPersonName`, `legalPersonIdNo`, `licenseFileId`, `faceSessionId`, `idempotencyKey` | `{ kybId, status, remainingFreeAttempts, rejectReason, verifiedAt }`；`422 KYB_FACE_SESSION_INVALID`、`409 KYB_CREDIT_CODE_OCCUPIED`、`503 KYB_PROVIDER_UNAVAILABLE` |
| `POST /api/v1/merchant/kyb/manual-review` | `kyb.submit` + `isWriteAction: true` | `entityType?`, `companyName`, `creditCode`, `legalPersonName`, `licenseFileId`, `supplementFileIds?` (≤5), `appealNote` (10~500字), `idempotencyKey` | `{ kybId, status: 'MANUAL_REVIEW_PENDING' }`；`403 KYB_MANUAL_REVIEW_NOT_ALLOWED`（仍有免费次数） |
| `POST /api/v1/merchant/kyb/withdraw` | `kyb.submit` + `isWriteAction: true` | `idempotencyKey`, `reason?` | `{ kybId, status: 'WITHDRAWN' }`；`409 KYB_INVALID_STATE` |
| `POST /api/v1/merchant/kyb/revoke/sms-code` | `kyb.submit` + `isWriteAction: true` | 无（自动取 `req.authUser.mobile`） | `{ maskedMobile, cooldownSeconds: 60 }`；`409 KYB_INVALID_STATE`、`429 KYB_SELF_REVOKE_RATE_LIMITED`、`429 AUTH_SMS_RATE_LIMITED` |
| `POST /api/v1/merchant/kyb/revoke` | `kyb.submit` + `isWriteAction: true` | `confirmImpact: true`, `smsCode`, `reason` (5~200字), `idempotencyKey` | `{ kybId, status: 'REVOKED', remainingFreeAttempts }`；`422 AUTH_SMS_INVALID`、`429 KYB_SELF_REVOKE_RATE_LIMITED`（`COPY-04`） |
| `GET /api/v1/merchant/kyb/verification-check` | `requireKyb: true`（已有路由保留） | 无 | `{ verified: true }`；未通过返回 `403 TENANT_UNVERIFIED`（`action: 'COMPLETE_KYB'`） |

**平台管理端（`/api/v1/admin/kyb/*`）**

| 方法与路径 | 鉴权与门禁 | 关键入参 | 返回与关键错误码 |
|---|---|---|---|
| `GET /api/v1/admin/kyb` | `anyPermissions: ['admin.kyb.review', 'admin.overview.read']` | `tenantId?`, `status?`, `companyName?`, `creditCode?`, `page`, `pageSize` | `PagedResult<AdminKybSummary>` |
| `GET /api/v1/admin/kyb/:kybId` | `anyPermissions: ['admin.kyb.review', 'admin.overview.read']` | 路径 `kybId` | 完整脱敏档案 + 1:N `attempts` + 5 分钟临时预览 URL（自动写 `audit_logs` `file.admin_preview`） |
| `POST /api/v1/admin/kyb/:kybId/review` | `permission: 'admin.kyb.review'` | `decision: 'APPROVE' \| 'REJECT'`, `reviewNote`, `idempotencyKey` | `{ kybId, status }`；`409 KYB_INVALID_STATE` / `KYB_CREDIT_CODE_OCCUPIED` |
| `POST /api/v1/admin/kyb/:kybId/revoke` | `permission: 'admin.kyb.review'` | `reason` (5~500字), `resetFreeAttempts?`, `idempotencyKey` | `{ kybId, status: 'REVOKED', remainingFreeAttempts }` |

### 2.2 配置变更

修改 `apps/api/src/config/env.ts`（删除旧 `KYB_PROVIDER`，新增以下配置并实施 `mode === 'prod'` 启动期 Fail-Fast）：

| 配置项 | 当前用途与来源 | 默认值 / 缺失行为 | 生效时机 |
|---|---|---|---|
| `STORAGE_PROVIDER` | 激活的对象存储适配器编码 | `'tencent_cos'` | 启动期 |
| `TENCENT_COS_MODE` | 腾讯云 COS 模式（`mock \| prod`） | `'mock'`；设为 `prod` 时缺失下方 4 项启动立即抛错 | 启动期 Fail-Fast |
| `TENCENT_COS_SECRET_ID` / `SECRET_KEY` / `BUCKET` / `REGION` / `ENDPOINT?` | 腾讯云 COS 生产凭证与桶配置 | `mock` 可空；`prod` 必填（`ENDPOINT` 可选） | 启动期 Fail-Fast |
| `STORAGE_ORPHAN_SWEEP_INTERVAL_MS` | 孤儿与已删文件清理间隔（毫秒，`0` 为仅手动触发） | `0`（测试默认关闭，生产推荐 `300000`） | 启动期 |
| `KYB_ENTERPRISE_PROVIDER` / `KYB_ENTERPRISE_MODE` | 企业四要素供应商与模式（`mock \| prod`） | `'aliyun_four_factor_v2'` / `'mock'`；`prod` 缺 `ALIYUN_KYB_*` Fail-Fast | 启动期 Fail-Fast |
| `ALIYUN_KYB_APPCODE` / `ALIYUN_KYB_ENDPOINT?` | 阿里云企业四要素 V2 生产凭证 | `prod` 必填 `ALIYUN_KYB_APPCODE` | 启动期 Fail-Fast |
| `KYB_FACE_PROVIDER` / `KYB_FACE_MODE` | 法人人脸核身供应商与模式（`mock \| prod`） | `'tencent_huiyan'` / `'mock'`；`prod` 缺 `TENCENT_HUIYAN_*` Fail-Fast | 启动期 Fail-Fast |
| `TENCENT_HUIYAN_SECRET_ID` / `SECRET_KEY` / `RULE_ID` / `REDIRECT_URL` / `REGION?` | 腾讯慧眼人脸核身生产凭证与刷脸完成回跳地址 | `prod` 必填前 4 项（`TENCENT_HUIYAN_REDIRECT_URL` 必须为合法 HTTPS URL；`REGION` 默认 `ap-guangzhou`） | 启动期 Fail-Fast |
| `KYB_ID_HASH_SALT` | 法人身份证单向哈希盐值 | 非生产给默认开发盐；`NODE_ENV=production` 必须显式配置（≥16 字节） | 启动期 Fail-Fast |

### 2.3 分模块详细设计

#### 2.3.1 横切基础设施（`infra/storage` & `infra/kyb`）

- **`apps/api/src/infra/storage/`**：
  - `storage-provider.port.ts`：定义 `StorageProviderPort`（6 方法）、内置轻量 `StorageProviderRegistry`、`PresignUploadInput/Output`、`HeadObjectOutput`、`StorageProviderUnavailableError`。
  - `tencent-cos.adapter.ts`：实现 `createMockTencentCosAdapter`（内置进程可控 `Map` 模拟存储桶 + 短期签名 token + 强校验 PUT `Content-Type` / `Content-Length`）与 `createProdTencentCosAdapter`（使用 Node `node:crypto` 生成标准 COS V5 预签名 URL，显式签入 `content-type` 与 `content-length` 请求头，使用原生 `fetch` + 5 秒 `AbortSignal.timeout` 实现 `headObject` / `deleteObject`，严格映射 `404 → { exists: false }`、`5xx/超时 → StorageProviderUnavailableError`；**T3 强制配套 COS V5 官方签名测试向量单测**）。
- **`apps/api/src/infra/kyb/`**：
  - `kyb-provider.port.ts`：拆分为独立 `EnterpriseVerifyProviderPort` + `FaceVerifyProviderPort`（内置各自轻量注册器），定义 `KybProviderUnavailableError`（区分上游 5xx/超时与 `{ passed: false, reason }` 业务不通过）。
  - `aliyun-four-factor.adapter.ts`：`mock` 模式支持 `FAIL` 前缀模拟业务驳回、`ERR_` 前缀模拟 `KybProviderUnavailableError`；`prod` 模式调用阿里云企业四要素 V2 HTTPS 接口（单次超时严格 ≤ 5 秒，5xx/429/网络异常抛 `KybProviderUnavailableError`）。
  - `tencent-huiyan.adapter.ts`：`mock` 模式支持 `initFaceSession` 返回模拟 `faceSessionId` + `verifyUrl`，`queryFaceResult` 支持 `FAIL_FACE` / `ERR_FACE` 触发规则；`prod` 模式使用 TC3-HMAC-SHA256 签名调用腾讯慧眼 `DetectAuth` / `GetDetectInfoEnhanced`（单次超时严格 ≤ 5 秒）。

#### 2.3.2 业务模块（`modules/file` & `modules/kyb`）

- **`apps/api/src/modules/file/`**（仅实现真实 PG16，零 `in-memory`）：
  - `file-scene-policy.registry.ts`：`FileScenePolicyRegistry` 按 `${bizDomain}:${bizScene}` 注册 `allowedMimeTypes`、`maxSizeBytes`、`accessLevel`、`requiredPermission`、`maxPendingPerTenant`（默认 50）。
  - `file.service.ts`：实现 `presignUpload`、`confirmUpload`、`getDownloadUrl`；严格执行事务外 I/O 与安全扩展名清洗（仅允许 `[a-z0-9]` 且与白名单 MIME 匹配）。
  - `file-query.port.ts`：导出 `FileQueryPort`（`getConfirmedFile`、`getSignedReadUrl`、`getSignedReadUrlPlatform`、`markFileDeleted`），`getSignedReadUrlPlatform` 内部通过 `withPlatformAdminTransaction` 读取并强制写入 `audit_logs`（`action: 'file.admin_preview'`）。
  - `storage-orphan-sweep.job.ts`：通过极窄 `withPlatformAdminTransaction` 分批扫描超时 `PENDING`（事务外 `deleteObject` → 短事务置 `EXPIRED`）与已 `DELETED` 且 `purged_at IS NULL`（事务外 `deleteObject` → 回填 `purged_at`），单条云端失败仅 `warn` 不中断批次。
  - `file.store.ts`：唯一持久化实现（封装 `packages/db/src/repositories/file.repository.ts` + `withTenantTransaction` / `withPlatformAdminTransaction`）。
- **`apps/api/src/modules/kyb/`**（仅实现真实 PG16 + Redis 7，零 `in-memory`）：
  - `domain/kyb.domain.ts`：零 I/O 纯函数——信用代码归一化与格式校验、身份证脱敏（`1101**********1234`）与加盐 SHA-256、状态跃迁守卫函数（`assertCanSubmitAuto`、`assertCanSubmitManualReview`、`assertCanWithdraw`、`assertCanSelfRevoke`、`assertCanAdminReview`、`assertCanAdminRevoke`）、前置准入引导计算（`resolveKybEligibility`）。
  - `face-session.store.ts`：唯一真实 Redis 实现（`RedisKeys.kybFaceSession(tenantId, faceSessionId)`，TTL 900s），提供 `save`、`get`、`markConsumed`；与 PG `uq_kyb_attempts_face_session` 部分唯一索引组成双防线。
  - `kyb.store.ts`：唯一真实 PG16 实现（封装 `packages/db/src/repositories/kyb.repository.ts`），其中跨租户信用代码查重 `isCreditCodeOccupiedByOtherTenant` 经极窄 `withPlatformAdminTransaction` 执行且**仅返回布尔值**，严禁泄露他租户信息。
  - `kyb.service.ts`：彻底替换旧内存占位；所有 KYB 状态变更写操作（商家与管理端）统一共用同一把租户级互斥锁 `resource: 'kyb:mutate'`（TTL 25s / Watchdog 续期），协调 `OrderQueryPort`、`FileQueryPort`、`SmsService`、`FaceSessionStore` 与双核验 Port。
  - `kyb-query.port.ts`：导出只读 `KybQueryPort`（`getTenantKybStatus`、`isTenantKybApproved`、`getVerifiedEnterpriseSummary`）。
  - `merchant-kyb.routes.ts` & `admin-kyb.routes.ts`：三域物理隔离挂载；应用启动期在 `app.ts` 集中注册 `('kyb', 'business_license')` 与 `('kyb', 'supplement_doc')` 场景策略，并将 `fileCenter` 与 `kybCenter` 挂载到 Fastify 实例便于测试与运维调用。

#### 2.3.3 跨包与基线改造

1. **`packages/shared`**：更新 `enums.ts`（`KYB_STATUSES`、`SMS_SCENES` 新增 `kyb_revoke` + 新增 `PUBLIC_AUTH_SMS_SCENES` + 文件/KYB 枚举）、`ids.ts`（`FileId`/`KybAttemptId`）、`errors.ts`（全部新增错误码）、`tenant.ts`（升级 `CosPaths` 构造器为 `tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}` 并新增 `RedisKeys.kybFaceSession`）。同步更新 `.agents/rules/05-saas-security-billing.md` 第 10 行路径说明。
2. **`packages/db`**：新增 `schema/storage.ts`、`repositories/file.repository.ts`、`repositories/kyb.repository.ts`、`migrations/0008_storage_files_and_kyb.sql`（含 `lingshu_app` 角色 `GRANT`）；重构 `schema/tenant.ts`（`tenants.kybStatus` + 新 `kybVerifications` + `kybVerificationAttempts`）；更新 `repositories/auth.repository.ts`、`repositories/tenant.repository.ts` 返回 `kybStatus`；扩展 `repositories/order.repository.ts` 的 `HasPaidOrderFilter` 支持 `minPayableAmountMicros`（顺手在既有 `order.in-memory.store.ts` 补 2 行过滤以保持旧单测不破，但不新增任何内存文件）。
3. **`apps/api` 基线**：更新 `infra/auth-identity.ts`（`AuthIdentityTenant.kybStatus`）、`infra/in-memory-db.ts`（仅给既有 `InMemoryTenantRecord` 补 `kybStatus: 'UNSUBMITTED'` 以满足类型兼容，严禁新增文件/KYB 内存表）、`plugins/auth-guard.ts` 第 136 行改为 `identity.tenant.kybStatus !== 'APPROVED'`、`modules/auth/merchant-auth.routes.ts` 收窄 `/auth/sms/send` 仅接受 `PublicAuthSmsSceneSchema`、清理旧 `KYB_PROVIDER` 与 5000 积分硬编码回调。

### 2.4 供评审的代码设计（for review check）

本次涉及核心架构、双模块 Port 抽象、纯领域状态机与高风险并发/幂等/防重放编排，完整代码骨架、签名、局部 diff 与审查问题详见同目录附录：**[CODE_DESIGN.md](CODE_DESIGN.md)**。

重点审查索引：
- [1. 跨包契约与 `CosPaths` / `PUBLIC_AUTH_SMS_SCENES` 变更](CODE_DESIGN.md#1-跨包契约与路径短信场景变更)
- [2. 对象存储与 KYB 双供应商 Port 抽象](CODE_DESIGN.md#2-对象存储与-kyb-双供应商-port-抽象)
- [3. 人脸核身会话防重放存储](CODE_DESIGN.md#3-人脸核身会话防重放存储)
- [4. KYB 核心用例编排（无 `VERIFYING` 态 + 人脸防重放 + `503` 重试 + 短信二次校验自助解除）](CODE_DESIGN.md#4-kyb-核心用例编排无-verifying-态--人脸防重放--503-重试)
- [5. 数据库迁移核心约束（`0008_storage_files_and_kyb.sql`）](CODE_DESIGN.md#5-数据库迁移核心约束)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **并发一照多开**：两个租户用同一 `creditCode` 同时通过自动核验或管理端审批 | 同一营业执照绑定多个租户，违背合规唯一性 | 前置查重 + PG 全局部分唯一索引 `uq_kyb_verifications_approved_credit_code WHERE status = 'APPROVED'` 兜底，捕获 `23505` 安全转 `409 KYB_CREDIT_CODE_OCCUPIED` 且不扣次数 | PG16 + Redis 7 并发集成测试（AC-04） |
| **四要素通过后人脸查询偶发 `503`**：客户端重试导致重复调用阿里云四要素 | 额外产生 1 次四要素查询费用，但业务状态与免费次数不受损 | 上游 `503` 不消费 `faceSessionId`、不扣次数、允许同键重试；单次超时设为 5 秒防阻塞 | 集成测试验证 `503` 恢复与同键重试（AC-04） |
| **自研 COS / 阿里云 / 慧眼签名在生产环境细节偏差** | 生产模式调用三方报签名错误 | 采用官方标准测试向量编写离线签名单元测试；上线前在预发环境做真实账号最小连通性验证 | 签名向量单元测试 + 预发实测 |
| **公开 `/auth/sms/send` 被刷 `kyb_revoke` 短信码** | 绕过主理人鉴权与 30 天频控刷发解除验证码 | `merchant-auth.routes.ts` 改用 `PublicAuthSmsSceneSchema`（排除 `kyb_revoke`），接口层直接返回 `422` | API 集成测试断言（AC-08） |
| **旧测试夹具依赖 `KYB_PROVIDER` 或旧 `CosPaths` / `requireKyb` 语义** | 全仓既有测试失败 | 在任务 T7 集中清理 7 处测试/脚本的 `KYB_PROVIDER` 与 `shared.test.ts`、`api.test.ts` 断言 | 全仓 `pnpm test` 回归（NFR-04） |

---

## 4. 兼容性考量

按 [01-architecture.md](../../../.agents/rules/01-architecture.md) 第 5 节「首期研发零历史兼容原则」，本次一步到位完成全仓切换，不保留旧字段或过渡别名：

| 受影响面 | 变更内容 | 配套同步动作 |
|---|---|---|
| `packages/db` (`kyb_verifications` / `tenants`) | 重建 `kyb_verifications` 表，移除 `fee_order_id`/`fee_amount_micros`/`license_cos_key`；`tenants` 新增 `kyb_status` 默认 `UNSUBMITTED` | `0008_storage_files_and_kyb.sql` 幂等迁移，同步更新 `packages/db/src/schema/tenant.ts` 与 `client.ts` |
| `packages/shared` (`CosPaths` / `KYB_STATUSES`) | `CosPaths.tenantObject` 升级为 `(tenantId, bizDomain, bizScene, fileId, ext)`；`KYB_STATUSES` 改为 6 态 | 同步更新 `packages/shared/src/shared.test.ts` 与 `.agents/rules/05-saas-security-billing.md` |
| `apps/api` (`env.ts` / `auth-guard.ts` / 既有测试) | 移除 `KYB_PROVIDER`；`requireKyb` 改为校验 `kybStatus === 'APPROVED'`；`/auth/sms/send` 排除 `kyb_revoke` | 同步更新 7 个测试/脚本中的 `env` 夹具及 `api.test.ts` 中 `requireKyb` 用例 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增 `+` / 修改 `!` / 删除 `-`） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与路径规范升级** | `packages/shared` / CHG-01 | `! packages/shared/src/enums.ts`<br>`! packages/shared/src/ids.ts`<br>`! packages/shared/src/errors.ts`<br>`! packages/shared/src/tenant.ts`<br>`! packages/shared/src/shared.test.ts`<br>`! .agents/rules/05-saas-security-billing.md` | 无 | 6 态 `KYB_STATUSES`、`SMS_SCENES` + `PUBLIC_AUTH_SMS_SCENES`、`FileId`/`KybAttemptId`、新错误码、新 `CosPaths` 与 `RedisKeys.kybFaceSession`；`packages/shared` 测试全绿 |
| **T2：数据库迁移、Schema 与仓储层** | `packages/db` / CHG-02, CHG-03 | `+ packages/db/migrations/0008_storage_files_and_kyb.sql`<br>`+ packages/db/src/schema/storage.ts`<br>`+ packages/db/src/repositories/file.repository.ts`<br>`+ packages/db/src/repositories/kyb.repository.ts`<br>`! packages/db/src/schema/tenant.ts`<br>`! packages/db/src/client.ts`<br>`! packages/db/src/index.ts`<br>`! packages/db/src/repositories/auth.repository.ts`<br>`! packages/db/src/repositories/tenant.repository.ts`<br>`! packages/db/src/repositories/order.repository.ts` | T1 | 3 表 `FORCE RLS` + 零物理外键 + 全中文注释；`OrderRepository.hasPaidOrder` 支持 `minPayableAmountMicros`；`pnpm check:constraints` 通过 |
| **T3：横切基础设施（对象存储 & KYB 双 Port）** | `infra/storage`, `infra/kyb`, `config/env` / FR-01, FR-06, CHG-04 | `+ apps/api/src/infra/storage/storage-provider.port.ts`<br>`+ apps/api/src/infra/storage/tencent-cos.adapter.ts`<br>`+ apps/api/src/infra/storage/tencent-cos.signature.test.ts`<br>`+ apps/api/src/infra/kyb/kyb-provider.port.ts`<br>`+ apps/api/src/infra/kyb/aliyun-four-factor.adapter.ts`<br>`+ apps/api/src/infra/kyb/tencent-huiyan.adapter.ts`<br>`! apps/api/src/config/env.ts` | T1 | `mock`/`prod` 双模完整，**COS V5 官方签名向量单测通过**，`prod` 缺配 Fail-Fast（AC-07），移除旧 `KYB_PROVIDER` |
| **T4：通用文件直传中心（`modules/file`）** | `modules/file` / FR-02 ~ FR-05 | `+ apps/api/src/modules/file/file-scene-policy.registry.ts`<br>`+ apps/api/src/modules/file/file.store.ts`<br>`+ apps/api/src/modules/file/file.service.ts`<br>`+ apps/api/src/modules/file/file-query.port.ts`<br>`+ apps/api/src/modules/file/storage-orphan-sweep.job.ts`<br>`+ apps/api/src/modules/file/merchant-file.routes.ts`<br>`+ apps/api/src/modules/file/public-mock-storage.routes.ts` | T2, T3 | 仅真实 PG16 实现；直传闭环、预签名头绑定、活跃 `PENDING` 限额、`FileQueryPort` 与 `StorageOrphanSweepJob`（`withPlatformAdminTransaction` 扫表）完整可用（AC-01, AC-02） |
| **T5：独立企业实名认证中心（`modules/kyb`）** | `modules/kyb` / FR-07 ~ FR-13 | `+ apps/api/src/modules/kyb/domain/kyb.domain.ts`<br>`+ apps/api/src/modules/kyb/face-session.store.ts`<br>`+ apps/api/src/modules/kyb/kyb.store.ts`<br>`+ apps/api/src/modules/kyb/kyb-query.port.ts`<br>`+ apps/api/src/modules/kyb/admin-kyb.routes.ts`<br>`! apps/api/src/modules/kyb/kyb.service.ts`<br>`! apps/api/src/modules/kyb/merchant-kyb.routes.ts` | T2, T3, T4 | 仅真实 PG16 + Redis 7 实现；统一互斥锁 `kyb:mutate` + PG 人脸单次消费唯一索引 + 纯领域单测 + 完整商家/管理端闭环（AC-03 ~ AC-06, AC-08） |
| **T6：鉴权正交改造、短信收窄与 Composition Root 装配** | `plugins/auth-guard`, `modules/auth`, `app.ts` / FR-12, CHG-03, CHG-04 | `! apps/api/src/infra/auth-identity.ts`<br>`! apps/api/src/infra/in-memory-db.ts`（仅补 `kybStatus` 类型字段）<br>`! apps/api/src/plugins/auth-guard.ts`<br>`! apps/api/src/modules/auth/merchant-auth.routes.ts`<br>`! apps/api/src/modules/auth/auth.service.ts`<br>`! apps/api/src/modules/order/order.in-memory.store.ts`（仅 2 行过滤兼容旧测试）<br>`! apps/api/src/app.ts` | T4, T5 | `requireKyb` 正交校验 `kybStatus === 'APPROVED'`；`/auth/sms/send` 拒绝 `kyb_revoke`；`app.ts` 集中装配真实中间件驱动的 `fileCenter` 与 `kybCenter` |
| **T7：全链路真实中间件测试、真库 RLS 并发验证与门禁** | 测试与门禁 / AC-01 ~ AC-08, NFR-01 ~ NFR-04 | `+ apps/api/src/modules/kyb/kyb.domain.test.ts`<br>`+ apps/api/src/modules/file/file.pg.integration.test.ts`<br>`+ apps/api/src/modules/kyb/kyb.pg-redis.integration.test.ts`<br>`! apps/api/src/api.test.ts` 等 7 处旧 `KYB_PROVIDER` 夹具 | T6 | 全部 993 集成测试直连真实 PG16（含 `lingshu_app` RLS）+ Redis 7，覆盖 AC-01 ~ AC-08、5 并发、一照多开并发与锁互斥测试；`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 |
