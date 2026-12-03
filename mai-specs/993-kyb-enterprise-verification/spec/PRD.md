# PRD：企业实名认证（KYB）与通用对象存储直传底座

> 状态：通过 | 负责人：汪小帅 | Profile：standard | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md) + 2026-12-02 架构对齐结论（拆分自原规划 002，推进顺序 3/3，依赖 994）

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 当前仓库中的 [kyb.service.ts](../../../apps/api/src/modules/kyb/kyb.service.ts) 仅为内存 `Map` 占位实现，且旧 [tenant.ts](../../../packages/db/src/schema/tenant.ts) 的 `kyb_verifications` 表与 9.9 元认证礼包（`fee_order_id` / `fee_amount_micros`）强耦合；[auth-guard.ts](../../../apps/api/src/plugins/auth-guard.ts#L136) 的 `requireKyb` 仍误用商业订阅状态 `tenants.status === 'UNVERIFIED'` 判定实名门禁，导致商业化订阅与企业实名认证互相缠绕；
  2. 企业实名认证需上传营业执照与补充证明，而后续知识库、AI 素材库、内容生产与合规归档等模块同样需要安全、多租户隔离的云端文件直传能力。若将腾讯云 COS 逻辑直接写死在 KYB 模块内，必然造成对象存储代码重复、密钥与路径规范失控、孤儿文件堆积以及无法替换云厂商；
  3. 现有 KYB 缺少真实付费防刷门槛、缺乏核验尝试 1:N 审计留痕、缺少 2 次自动核验失败后的人工复审通道，也缺少认证通过后发现证照造假或主体变更时的平台撤销风控闭环。

- **目标**：
  严格遵循 [01-architecture.md](../../../.agents/rules/01-architecture.md) 的**模块化设计六原则**，在本 Feature 内物理拆分为**两个独立高内聚、低耦合、可独立演进的后端模块**交付：
  1. **通用对象存储与文件直传中心（Universal Object Storage & File Center）**：
     - 彻底业务无关：向上通过 `FileScenePolicyRegistry` 按 `(bizDomain, bizScene)` 注册上传策略（MIME、大小上限、私有/公有访问级别），对外仅暴露只读 `FileQueryPort`；向下通过 `StorageProviderPort` + `StorageProviderRegistry`（归位 `apps/api/src/infra/storage/`）解耦云厂商，本期交付腾讯云 COS（`TENCENT_COS`）`mock`/`prod` 双模与生产 Fail-Fast，未来零侵入扩展阿里云 OSS / AWS S3；
     - 稳定闭环：落地 `storage_files` 独立元数据表（`FORCE RLS`、无物理外键、`BIGINT` 字节数），完整覆盖 `Presign → Upload → Confirm(headObject 强核验) → 短时效签名读 URL` 与后台孤儿/已删对象清理自愈任务（`StorageOrphanSweepJob`）。
  2. **独立企业实名认证中心（KYB Enterprise Verification Domain）**：
     - 状态与业务正交解耦：在 `tenants` 新增独立并行字段 `kyb_status`（默认 `UNSUBMITTED`），改造 `auth-guard.ts` 的 `requireKyb` 严格校验 `tenants.kyb_status === 'APPROVED'`；彻底清理旧表与 9.9 元礼包耦合字段，零反向依赖 `995` 积分中心；
     - 1:N 档案与流水模型：落地 `kyb_verifications`（单租户唯一 + 全局已认证 `credit_code` 部分唯一索引防一照多开）与 `kyb_verification_attempts`（1:N 核验、复审与撤销留痕表）；
     - 供应商双 Port 解耦与稳态防错：将「企业四要素核验（`EnterpriseVerifyProviderPort`）」与「法人活体人脸核身（`FaceVerifyProviderPort`）」拆分为独立可插拔 Port（归位 `apps/api/src/infra/kyb/`），本期交付阿里云企业四要素 V2 与腾讯慧眼 `mock`/`prod` 双模 + 生产 Fail-Fast；严格事务外执行三方 I/O，上游 5xx/超时**不扣减**商家 2 次免费核验额度；
     - 全生命周期风控与商家自助闭环：通过 `994` 的 `OrderQueryPort` 校验任意实付 `> 0` 的有效已付订单作为准入门槛（未满足或租户欠费只读/风控冻结时由状态接口前置返回温和业务引导与 `UPGRADE_PLAN` 动作，绝不暴露“未付费/防刷”等生硬用语）→ 2 次免费自动核验（靠租户分布式锁串行、不落主表 `VERIFYING` 瞬时态以杜绝崩溃卡死）→ 次数用尽后免扣分直转人工复审（`MANUAL_REVIEW_PENDING`）→ 支持商家主理人一键撤回审核中申请（`WITHDRAWN`）以及经绑定手机号短信验证码二次确认后自助解除已通过认证（`APPROVED → REVOKED`，30 天限 1 次、不重置免费次数、释放信用代码占用后可重新发起认证）→ 管理端审批与合规撤销闭环。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 上层业务模块（`993` KYB、未来知识库/素材库/内容模块） | 接入租户隔离文件上传与私有文件读取 | 作为上层业务模块，我希望在启动期按 `(bizDomain, bizScene)` 注册文件上传策略，通过统一 `FileQueryPort` 校验已确认文件并获取短时效访问 URL，以便零侵入复用云端直传且严禁跨模块直查存储表或硬编码 COS Key。 | FR-01, FR-02, FR-03, FR-04 |
| US-02 | 商家企业主理人（`tenant_owner`） | 上传营业执照、提交认证、撤回申请或更换认证主体 | 作为企业主理人，我希望尚未开通套餐时能看到温和清晰的开通引导；开通后可直传营业执照并完成人脸与四要素自动核验，2 次失败后可免扣分转人工复审；审核中填错资料能一键撤回重提，已认证后需要更换企业主体也能在确认影响后自助解除认证并重新发起新认证。 | FR-02, FR-06, FR-07, FR-08, FR-09, FR-13 |
| US-03 | 商家员工（`tenant_owner` / `store_manager` / `store_operator`） | 查看企业当前认证状态或访问受 `requireKyb` 保护的合规接口 | 作为商家成员，我希望准确看到本企业实名认证状态（不影响常规商业化使用），仅在触发高合规门禁能力且未认证时收到清晰的 `TENANT_UNVERIFIED` 引导提示。 | FR-09, FR-12 |
| US-04 | 平台合规审核员/管理员（`platform_admin`） | 检索认证记录、审批人工复审申请或撤销已通过认证 | 作为平台管理员，我希望跨租户检索企业认证档案与 1:N 核验流水、通过短时效签名链接安全预览营业执照原件，并对人工复审单执行通过/驳回，或在发现证照造假/主体变更时撤销已通过认证（释放信用代码占用），全程审计留痕。 | FR-10, FR-11 |
| US-05 | 平台后台定时调度器 | 定时清理超时未确认与已逻辑删除的云端孤儿文件 | 作为系统守护任务，我希望定期清理超期未 `Confirm` 的 `PENDING` 上传记录及已逻辑删除的文件对象，以便防止云存储空间泄漏与脏元数据堆积。 | FR-05 |
| US-06 | 其他业务域（直播、AI 外呼、经营驾驶舱、风控） | 只读查询租户实名状态或已认证企业主体摘要 | 作为其他业务域，我希望通过标准化只读 `KybQueryPort` 查询租户是否已通过实名认证及已认证企业名称/信用代码摘要，严禁直接查询 KYB 数据表。 | FR-12 |

---

## 3. 总体业务流程

### BF-01：通用租户隔离对象存储直传与孤儿自愈流程

**参与者与起止**：商家端业务页面申请预签名 → 文件中心校验场景策略与权限并落库 `storage_files(PENDING)` → 事务外向 `StorageProviderPort` 申请直传凭证 → 客户端直传云端对象存储 → 客户端调用 `confirm` → 事务外调用 `headObject` 核验对象存在性与真实大小/MIME → 短事务置 `CONFIRMED` → 业务域经 `FileQueryPort` 引用 `fileId` 并按需签发短时效只读 URL；未确认或逻辑删除对象由 `StorageOrphanSweepJob` 定时回收。

```mermaid
flowchart LR
    A[客户端请求 POST /merchant/files/presign] --> B[校验 FileScenePolicyRegistry 策略与权限]
    B --> C[落库 storage_files PENDING + 生成租户隔离 objectKey]
    C --> D[事务外调 StorageProviderPort.presignUpload 返回直传凭证]
    D --> E[客户端直传对象存储 PUT]
    E --> F[客户端请求 POST /merchant/files/:fileId/confirm]
    F --> G[事务外调 StorageProviderPort.headObject 核验存在性/大小/MIME]
    G -->|校验失败| X[拒绝确认并返回明确错误码]
    G -->|校验通过| H[短事务置 storage_files CONFIRMED]
    H --> I[上层业务经 FileQueryPort 校验引用并签发短时效读 URL]
    C -->|超时未确认| J[StorageOrphanSweepJob 置 EXPIRED 并清理云端残留]
```

**流程说明**：
- **彻底业务无关与事务外 I/O**：文件中心不感知 KYB 或其他业务表，仅按注册的 `(bizDomain, bizScene)` 策略执行准入；所有云存储网络请求（`presignUpload` / `headObject` / `presignDownload` / `deleteObject`）严格在数据库事务外执行；
- **私有安全访问**：敏感文件（如营业执照）存储于私有空间，客户端与管理端一律通过服务端签发的短时效只读 URL（默认 300 秒）访问，严禁返回永久公网链接。关联 FR-01 ~ FR-05、BR-01 ~ BR-03。

### BF-02：企业实名认证（KYB）前置引导、自动核验、人工复审、商家撤回与风控撤销流程

**参与者与起止**：商家端先查 `GET /merchant/kyb/status` 获取当前状态与准入引导（未开通套餐或欠费只读/冻结时前置展示温和引导，不暴露内部防刷术语）→ 满足条件后上传营业执照确认 `fileId` → 初始化腾讯慧眼人脸核身会话（绑定租户与法人身份哈希并持久化）并提交自动核验 → 租户分布式锁内前置校验状态/次数/人脸会话归属/信用代码占用（**不落主表 `VERIFYING` 瞬时态**）→ 事务外依次调阿里云四要素 V2 与腾讯慧眼查验结果 → 单次短事务落库 1:N 流水、标记人脸会话已消费并原子同步 `kyb_verifications` 与 `tenants.kyb_status`；2 次业务失败后免扣分转人工复审（审核中商家可一键撤回为 `WITHDRAWN` 修改重提）；已 `APPROVED` 档案可由管理端合规撤销，或由商家主理人完成绑定手机号短信验证码二次校验并确认影响后自助解除（`REVOKED`，30 天限 1 次、不重置免费次数），释放信用代码唯一占用后即可重新发起新认证。

```mermaid
flowchart LR
    A0[查询 /merchant/kyb/status 获准入引导] -->|未开通套餐或欠费只读| X1[前端前置引导: 开通/续费套餐 action=UPGRADE_PLAN]
    A0 -->|已满足准入| A[主理人直传营业执照获 fileId]
    A --> C[initFaceSession 绑定租户与法人身份获会话]
    C --> D[提交 POST /merchant/kyb/submit]
    D --> E[租户锁 + 校验 fileId/faceSession/状态/次数/信用代码]
    E --> F[事务外依次调四要素核验与人脸核验]
    F -->|上游 5xx 或超时| X2[不扣次数 + 不消费会话 + 主表不变 + 返回 503 可重试]
    F -->|业务核验不通过| G[扣减 1 次免费额度 + 消费会话 + 写流水 + 置 REJECTED]
    F -->|双项核验通过| H[消费会话 + 事务置 APPROVED + 同步 tenants.kyb_status + 写审计]
    G -->|剩余次数为 0| I[提交人工复审 POST /merchant/kyb/manual-review]
    I --> J[置 MANUAL_REVIEW_PENDING 等待管理端审核]
    J -->|商家主动撤回| W[置 WITHDRAWN 不扣次数 可改资料重提]
    W --> I
    J --> K{管理端审批}
    K -->|通过| H
    K -->|驳回| L[置 REJECTED 记录驳回原因 + 写审计]
    H -->|管理端合规撤销 或 商家短信二次校验自助解除 30天限1次| M[置 REVOKED 释放信用代码占用 立即停用合规门禁]
    M --> A
```

**流程说明**：
- **前置温和引导（禁止暴露内部风控措辞）**：状态接口直接返回 `eligibility` 结构化准入结论与温和引导文案（未开通套餐或欠费只读时主动作 `UPGRADE_PLAN` 跳转套餐页），避免用户填完资料提交时才碰壁，也严禁出现“未花钱/未付费/防羊毛党”等措辞；
- **无主表瞬时态 + 上游故障不误扣次数**：依赖租户分布式锁保证串行，不落库主表 `VERIFYING` 瞬时态，杜绝进程崩溃/重启造成永久卡死；仅当三方供应商明确返回核验不通过（业务失败）时才扣减 `remainingFreeAttempts` 并消费 `faceSessionId`；网络超时或供应商 5xx 故障保留原状态、原次数与人脸会话并允许直接重试；
- **商家双撤回与防刷平衡**：审核中撤回（`MANUAL_REVIEW_PENDING → WITHDRAWN`）即时生效且不限次、不扣额度；已认证自助解除（`APPROVED → REVOKED`）需主理人通过绑定手机号短信验证码二次校验并显式确认停用影响，**严禁重置 2 次免费自动核验次数**并施加 30 天 1 次频控，既满足主体变更诉求，又防误操作、防会话劫持与防反复解绑刷三方接口；
- **并发防一照多开与状态强一致**：PG 全局部分唯一索引（`WHERE status = 'APPROVED'`）终极兜底并发一照多开；每次 `kyb_verifications.status` 变更均在同一数据库事务内原子同步 `tenants.kyb_status`，确保 `auth-guard` 的 `requireKyb` 读取零延迟、零漂移。关联 FR-06 ~ FR-13、BR-04 ~ BR-09。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 封装统一对象存储网关 `StorageProviderPort` 与 `StorageProviderRegistry`（归位 `apps/api/src/infra/storage/`） | 环境变量配置（`STORAGE_PROVIDER` 默认 `tencent_cos`、`TENCENT_COS_MODE=mock\|prod` 及生产必填项 `TENCENT_COS_SECRET_ID` / `TENCENT_COS_SECRET_KEY` / `TENCENT_COS_BUCKET` / `TENCENT_COS_REGION` / 可选 `TENCENT_COS_ENDPOINT`） | ① 定义与云厂商无关的 `StorageProviderPort` 接口（6 个标准方法：`presignUpload`、`headObject`、`presignDownload`、`deleteObject`、`getProviderCode`、`getBucketName`）；② 本期实现并注册 `TENCENT_COS` 适配器（支持 `mock`/`prod` 双模：`prod` 模式下缺失任一必填配置启动期立即 Fail-Fast 抛错中止，严禁静默回退 `mock`；`mock` 模式在进程可控测试存储中模拟签名直传、对象头读取与删除，开发/CI 零外网依赖）；③ 保持开闭原则，未来接入阿里云 OSS / AWS S3 仅需新增适配器并注册 | 屏蔽云对象存储 SDK 细节，支持多云扩展与零外网 CI 闭环验证 | BR-01, BR-03, NFR-03 |
| FR-02 | 上层业务域在应用启动期通过 `FileScenePolicyRegistry` 注册上传场景策略，商家端发起 `POST /api/v1/merchant/files/presign` 申请直传凭证 | `TenantContext`、`bizDomain`、`bizScene`、`fileName`、`mimeType`、`declaredSizeBytes`、`idempotencyKey` | ① 校验 `(bizDomain, bizScene)` 已在 `FileScenePolicyRegistry` 注册、当前角色具备该场景所需权限且租户未处于欠费只读/风控冻结状态（`isWriteAction: true`）；② 校验 `mimeType` 在白名单内、`declaredSizeBytes > 0` 且不超过场景 `maxSizeBytes`，并校验单租户当前未过期活跃 `PENDING` 文件数不超过上限（默认 `50`，防刷库）；③ 校验同租户 `idempotencyKey` 幂等（已存在且参数一致时：若仍未过期且为 `PENDING` 则复用原 `fileId` 重签预签名 URL 返回，若已 `CONFIRMED` 直接返回已确认记录，参数冲突报 `409`）；④ 清洗提取安全扩展名，按租户物理隔离规则生成 `objectKey = tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}`；⑤ 短事务落库 `storage_files(status=PENDING, expiresAt)`，**事务外**调用 `StorageProviderPort.presignUpload` 生成限时直传凭证（默认 15 分钟），**必须将 `Content-Type` 与 `Content-Length` 签入预签名 Header** 从云存储网关源头拦截超大或篡改类型的上传 | 返回 `fileId`、`uploadUrl`、`method`、`headers`、`expiresAt`；严禁客户端自定义 `objectKey` 或跨租户路径 | BR-01, BR-02, BR-03, NFR-02 |
| FR-03 | 客户端完成云端直传后调用 `POST /api/v1/merchant/files/:fileId/confirm` 确认上传，或调用 `GET /api/v1/merchant/files/:fileId/download-url` 获取临时访问链接 | `TenantContext`、`fileId`；`mock` 模式提供 `PUT /api/v1/public/storage/mock-upload/:token`（仅 `TENCENT_COS_MODE=mock` 且 `NODE_ENV !== 'production'` 挂载） | ① `confirm`：在租户 RLS 上下文下查询 `storage_files` 归属与状态（已 `CONFIRMED` 幂等返回；已 `EXPIRED`/`DELETED` 返回 `409`）；**事务外**调用 `StorageProviderPort.headObject` 核验云端对象真实存在，且真实 `contentLength` 与 `contentType` 满足对应场景策略限制（防伪造确认或绕过大小限制）；短事务更新 `storage_files(status=CONFIRMED, actualSizeBytes, actualMimeType, etag, confirmedAt)`；② `download-url`：校验租户归属与 `CONFIRMED` 状态，**事务外**调用 `StorageProviderPort.presignDownload` 返回短时效签名读 URL（默认 300 秒） | 确保进入业务域的每一个 `fileId` 均对应云端真实、合规、归属本租户的对象 | BR-01, BR-02, BR-03, NFR-02 |
| FR-04 | 跨模块通用只读与访问 Port（`FileQueryPort`） | `tenantId`、`fileId`、可选 `expectedBizDomain` / `expectedBizScene`、`ttlSeconds` | 对外暴露业务无关的标准化方法：`getConfirmedFile(tenantId, fileId, expected?)`（校验存在、租户归属、`CONFIRMED` 状态及可选业务场景匹配）、`getSignedReadUrl(tenantId, fileId, ttlSeconds?)`、`getSignedReadUrlPlatform(fileId, ttlSeconds?)`（仅供平台管理端合规审核使用，强制审计可追溯）、`markFileDeleted(tenantId, fileId)`；严禁上层业务模块直查 `storage_files` 表或直接导入 `StorageProviderPort` | 严格遵守跨域通信铁律，KYB 及未来所有业务域统一经 `FileQueryPort` 消费文件 | BR-01, BR-02 |
| FR-05 | 后台孤儿与已删文件清理自愈任务（`StorageOrphanSweepJob`） | 定时调度触发或测试/运维显式调用，配置 `batchSize`（默认 50） | ① 扫描 `status = 'PENDING' AND expires_at < now()` 的超时未确认记录，逐条在事务外尝试调用 `StorageProviderPort.deleteObject` 清理云端残留（忽略对象不存在），短事务置为 `EXPIRED`；② 扫描 `status = 'DELETED' AND purged_at IS NULL` 的逻辑删除记录，事务外调用 `deleteObject` 成功后回填 `purged_at`；单条云端调用失败仅记 `warn` 日志并跳过，不阻塞整批执行 | 彻底消除孤儿上传文件与云端存储空间泄漏 | BR-03, NFR-03 |
| FR-06 | 封装独立可插拔的 KYB 三方核验 Port 与注册表（归位 `apps/api/src/infra/kyb/`） | 环境变量配置（`KYB_ENTERPRISE_PROVIDER` 默认 `aliyun_four_factor_v2`、`KYB_ENTERPRISE_MODE=mock\|prod` 及阿里云凭证；`KYB_FACE_PROVIDER` 默认 `tencent_huiyan`、`KYB_FACE_MODE=mock\|prod` 及腾讯慧眼凭证含 `TENCENT_HUIYAN_REDIRECT_URL`） | ① 拆分为两个独立 Port：`EnterpriseVerifyProviderPort`（`verifyEnterpriseFourFactors`）与 `FaceVerifyProviderPort`（`initFaceSession` 传 `redirectUrl`、`queryFaceResult` 返回三态 `PENDING \| PASSED \| FAILED`），分别由注册器管理；② 明确区分三类结果：`PENDING`（用户尚未完成刷脸）、`FAILED`（业务明确不通过）与 `KybProviderUnavailableError`（网络超时/5xx/上游限流，**不扣减**免费次数）；③ 任一适配器设为 `prod` 且缺失必填密钥（含 `TENCENT_HUIYAN_REDIRECT_URL` HTTPS 校验）时启动期 Fail-Fast 抛错中止，严禁静默降级 `mock`；④ `mock` 适配器支持可编程规则（如信用代码 `FAIL` 前缀模拟四要素驳回、`ERR_` 前缀模拟上游故障；`huiyanToken === 'FAIL_FACE'` 模拟人脸失败、`PENDING_FACE` 模拟未完成、`ERR_FACE` 模拟上游故障） | 企业核验与人脸核身供应商各自独立可插拔，支持 PC 扫码轮询三态与零外网 CI 闭环 | BR-04, BR-06, NFR-03 |
| FR-07 | 商家主理人初始化法人人脸核身会话（`POST /api/v1/merchant/kyb/face-session`）及 PC 扫码结果轮询（`GET /api/v1/merchant/kyb/face-session/:faceSessionId`） | 初始化：`TenantContext`、`legalPersonName`、`legalPersonIdNo`（中国大陆 18 位身份证号，仅用于传参给核身供应商与计算加盐哈希，不落明文库与日志）、可选 `redirectUrl`；轮询：`TenantContext`、`faceSessionId` | ① **初始化**：校验 `kyb.submit` 权限（仅 `tenant_owner`）与 `isWriteAction: true`（拦截风控冻结与 `FROZEN_READONLY` 欠费只读态）；校验当前租户 KYB 状态非 `APPROVED` 且非 `MANUAL_REVIEW_PENDING`；校验开通准入门槛（未满足返回 `403 KYB_PAYMENT_REQUIRED` + `COPY-02`）与剩余免费次数 `> 0`；解析 `redirectUrl`（默认取 `TENCENT_HUIYAN_REDIRECT_URL`，若入参覆盖则强制校验白名单域名防开放重定向）；**事务外**调用 `FaceVerifyProviderPort.initFaceSession` 获取 `faceSessionId` 与前端唤起参数（`verifyUrl` / `sdkToken` / `expiresAt`），并将 `(faceSessionId, tenantId, legalPersonName, legalPersonIdHash, status: 'PENDING', expiresAt)` 持久化至 Redis；② **PC 扫码轮询**：校验 `kyb.submit` 权限与会话租户归属（不存在返回 `404`）；已过期直接返回 `EXPIRED`，已缓存终态（`PASSED`/`FAILED`）直接返回缓存结果，距上次查单 `< 2s` 节流返回 `PENDING` 防刷爆腾讯 QPS，否则事务外调 `queryFaceResult` 并缓存终态；轮询查到 `FAILED` 仅引导重新扫码，**不扣减** 2 次免费核验额度 | 支持 PC 端扫码刷脸后无感自动感知完成并推进提交，同时防跨主体重放与防打爆三方查单 QPS | BR-04, BR-05, BR-06, NFR-03 |
| FR-08 | 商家主理人提交企业实名自动核验（`POST /api/v1/merchant/kyb/submit`） | `TenantContext`、`entityType`（默认 `ENTERPRISE`，支持 `INDIVIDUAL_BUSINESS`）、`companyName`、`creditCode`（18 位统一社会信用代码，自动 `trim().toUpperCase()`）、`legalPersonName`、`legalPersonIdNo`、`licenseFileId`、`faceSessionId`（或 `huiyanToken`）、`idempotencyKey` | ① 校验 `kyb.submit` 权限、`isWriteAction: true` 与租户级分布式锁（`kyb:submit`，防并发双提交，**不落主表 `VERIFYING` 瞬时态**以杜绝进程崩溃卡死）；② 校验同租户 `idempotencyKey` 幂等（若已存在非 `PROVIDER_ERROR` 终态记录则直接返回对应尝试与档案结果；历史 `PROVIDER_ERROR` 不阻塞同键或新键重试）；③ 校验 `faceSessionId` 已持久化且归属当前 `tenantId`、绑定之 `legalPersonName` 与 `legalPersonIdHash` 与本次提交一致、未过期且未消费（非法/不匹配/已消费返回 `422 KYB_FACE_SESSION_INVALID`）；④ 经 `FileQueryPort.getConfirmedFile(tenantId, licenseFileId, { bizDomain: 'kyb', bizScene: 'business_license' })` 核验营业执照已确认且归属本租户；⑤ 校验开通准入门槛（未满足返回 `403 KYB_PAYMENT_REQUIRED` + `action: 'UPGRADE_PLAN'` + 温和文案 `COPY-02`）、当前允许自动核验（`UNSUBMITTED`/`REJECTED`/`REVOKED`）且剩余免费次数 `remainingFreeAttempts > 0`；⑥ 前置检查全局是否已有其他租户以该 `creditCode` 处于 `APPROVED`（冲突直接报 `409 KYB_CREDIT_CODE_OCCUPIED`，**不扣次数**）；⑦ **事务外**依次调用 `EnterpriseVerifyProviderPort.verifyEnterpriseFourFactors` 与 `FaceVerifyProviderPort.queryFaceResult`：若任一抛出 `KybProviderUnavailableError`（超时/5xx），仅写 `kyb_verification_attempts(PROVIDER_ERROR)` 留痕，**主表与 `tenants.kyb_status` 保持原态不动、不扣免费次数、不消费 `faceSessionId`**，返回可重试 `503 KYB_PROVIDER_UNAVAILABLE`；若任一业务不通过，单次短事务标记 `faceSessionId` 已消费、扣减 `remainingFreeAttempts -= 1`、更新/创建档案（保存脱敏身份证号如 `1101**********1234` 与单向哈希摘要，严禁存明文）与尝试流水为 `REJECTED` 并原子同步 `tenants.kyb_status = 'REJECTED'`；若双项通过，单次短事务标记 `faceSessionId` 已消费（通过不扣免费次数）、更新尝试为 `PASSED`、档案与 `tenants.kyb_status` 为 `APPROVED`（受全局部分唯一索引终极兜底防并发一照多开）并记录 `verifiedAt`；⑧ 全程写 `audit_logs` | 100% 持久化、幂等、事务外 I/O、无崩溃卡死态、防人脸重放、防并发一照多开且上游故障不误扣次数 | BR-04, BR-05, BR-06, BR-07, NFR-01, NFR-02, NFR-03 |
| FR-09 | 商家主理人提交人工复审申请（`POST /api/v1/merchant/kyb/manual-review`）及商家端查询认证状态与准入引导（`GET /api/v1/merchant/kyb/status`） | 人工复审：`TenantContext`、`entityType`、`companyName`、`creditCode`、`legalPersonName`、`licenseFileId`、可选 `supplementFileIds[]`（最多 5 个）、`appealNote`（10~500 字）、`idempotencyKey`；查询：`TenantContext` | ① 人工复审（校验 `kyb.submit` + `isWriteAction: true` + 租户锁 + 幂等键）：校验开通准入门槛（未满足返回 `403 KYB_PAYMENT_REQUIRED` + `action: 'UPGRADE_PLAN'` + 温和文案 `COPY-02`）、当前状态允许转人工复审（`REJECTED` / `WITHDRAWN` / `REVOKED` 且 `remainingFreeAttempts === 0`；若仍有免费次数则提示优先走自动核验）；校验 `licenseFileId` 与所有 `supplementFileIds` 均已通过 `FileQueryPort` 确认；校验全局 `creditCode` 未被其他已认证租户占用；事务内写入 `kyb_verification_attempts(MANUAL_REVIEW)`、更新 `kyb_verifications` 与 `tenants.kyb_status = 'MANUAL_REVIEW_PENDING'`、写 `audit_logs`；② 商家端查询（任意已登录商家成员可查）：返回当前租户 `kybStatus`、结构化前置准入引导 `eligibility`（`eligible: boolean`；若租户风控冻结 `isFrozen=true` 返回 `reasonCode: 'TENANT_FROZEN'` 与提示 `COPY-06`；若欠费只读 `FROZEN_READONLY` 返回 `reasonCode: 'TENANT_FROZEN_READONLY'`、`action: 'UPGRADE_PLAN'`、`ctaLabel: '前往续费套餐'` 与提示 `COPY-05`；若无有效付费订单返回 `reasonCode: 'PLAN_ACTIVATION_REQUIRED'`、`action: 'UPGRADE_PLAN'`、`ctaLabel: '前往开通套餐'` 与提示 `COPY-01`）、可操作能力标记（`canWithdrawReview`、`canSelfRevoke`、`nextSelfRevokeAllowedAt`）及认证档案脱敏视图（含 `remainingFreeAttempts`、`rejectReason`、`verifiedAt` 及营业执照临时预览链接，不暴露身份证原文与内部供应商密钥） | 未开通套餐或欠费只读时前端可直接前置温和引导；2 次自动核验失败或撤回/解除后具备清晰无积分依赖人工复审闭环 | BR-05, BR-06, BR-07, BR-08, BR-09 |
| FR-10 | 平台管理端 KYB 列表检索、详情预览与人工复审审批（`/api/v1/admin/kyb/*`） | 列表：`GET /api/v1/admin/kyb`（按 `tenantId`/`status`/`companyName`/`creditCode` 分页筛选）；详情：`GET /api/v1/admin/kyb/:kybId`；审批：`POST /api/v1/admin/kyb/:kybId/review`（`decision: 'APPROVE' \| 'REJECT'`、`reviewNote`，驳回时必填 `reviewNote`、`idempotencyKey`） | ① 列表与详情校验 `admin.kyb.review` 或 `admin.overview.read`；详情返回完整档案（脱敏身份证号）、1:N `kyb_verification_attempts` 历史流水，并通过 `FileQueryPort.getSignedReadUrlPlatform` 按需签发营业执照与补充材料的 5 分钟临时预览 URL；② 审批接口校验 `admin.kyb.review` 并在租户分布式锁内执行：严格校验当前档案处于 `MANUAL_REVIEW_PENDING`（已审批幂等校验），`APPROVE` 时同步置 `kyb_verifications.status = 'APPROVED'` 与 `tenants.kyb_status = 'APPROVED'`（若命中全局 `credit_code` 部分唯一索引冲突则返回 `409 KYB_CREDIT_CODE_OCCUPIED`）；`REJECT` 时置 `REJECTED` 并记录 `rejectReason`；记录审批人、审批时间与 `audit_logs` | 为平台合规运营提供可追溯、安全的跨租户复审工作台控制面 | BR-07, BR-08, BR-09, NFR-02, NFR-03 |
| FR-11 | 平台管理端合规风控撤销已通过认证（`POST /api/v1/admin/kyb/:kybId/revoke`） | `kybId`、`reason`（必填，5~500 字）、`resetFreeAttempts`（可选布尔，默认 `false`；设为 `true` 时重置自动核验次数为 2 便于主体变更后自助重审）、`idempotencyKey` | ① 校验 `admin.kyb.review` 权限与租户分布式锁；② 严格校验当前档案处于 `APPROVED`（已 `REVOKED` 按幂等键返回或报状态冲突）；③ 事务内将 `kyb_verifications.status` 与 `tenants.kyb_status` 原子更新为 `REVOKED`、写入 `kyb_verification_attempts(ADMIN_REVOKE)` 流水、记录 `revokedAt`/`revokedReason`（因部分唯一索引仅作用于 `WHERE status = 'APPROVED'`，撤销后自动释放 `credit_code` 全局唯一占用）；④ 强制写入标准 `audit_logs`（`action: 'kyb.admin_revoke'`，记录操作人、撤销原因与变更前后快照）；⑤ 撤销后该租户受 `requireKyb` 保护的合规接口立即拦截生效，商家主理人可按规则重新提交认证 | 闭环解决证照造假、监管撤回与企业主体变更的风控处置问题 | BR-07, BR-08, BR-09, NFR-02, NFR-03 |
| FR-12 | 跨模块只读查询 Port（`KybQueryPort`）与 `auth-guard` 的 `requireKyb` 正交改造 | `tenantId`；路由中间件选项 `{ requireKyb: true }` | ① 在 `modules/kyb` 导出标准化只读 `KybQueryPort`（`getTenantKybStatus(tenantId)`、`isTenantKybApproved(tenantId)`、`getVerifiedEnterpriseSummary(tenantId)`），严禁其他模块直查 `kyb_verifications` 表；② 改造 `apps/api/src/plugins/auth-guard.ts`：当 `opts.requireKyb === true` 时，由原判断 `identity.tenant.status === 'UNVERIFIED'` 彻底改为判断 `identity.tenant.kybStatus !== 'APPROVED'`，未通过时抛出 `AppError.tenantUnverified('当前功能需完成企业实名认证后方可使用')`（`403`, `code: 'TENANT_UNVERIFIED'`, `action: 'COMPLETE_KYB'`） | 彻底落实商业订阅状态与企业实名状态的物理正交解耦 | BR-08, BR-09 |
| FR-13 | 商家主理人撤回人工复审申请（`POST /api/v1/merchant/kyb/withdraw`）、下发解除认证短信码（`POST /api/v1/merchant/kyb/revoke/sms-code`）与自助解除已通过认证（`POST /api/v1/merchant/kyb/revoke`） | 撤回审核中：`TenantContext`、`idempotencyKey`、可选 `reason`；下发解除短信码：`TenantContext`（自动取当前主理人绑定手机号）；自助解除已通过：`TenantContext`、`confirmImpact: true`（必填显式确认）、`smsCode`（6 位主理人绑定手机短信验证码）、`reason`（必填，5~200 字）、`idempotencyKey` | ① **撤回审核中申请（`withdraw`）**：校验 `kyb.submit` + `isWriteAction: true` + 租户分布式锁 + 幂等键；严格校验当前状态为 `MANUAL_REVIEW_PENDING`（否则返回 `409 KYB_INVALID_STATE`）；事务内原子更新 `kyb_verifications.status` 与 `tenants.kyb_status` 为 `WITHDRAWN`，写入 `kyb_verification_attempts(MERCHANT_WITHDRAW)` 与 `audit_logs`（`action: 'kyb.merchant_withdraw'`），不扣减任何次数；撤回后主理人可立即修改资料重新提交人工复审；② **下发解除认证短信验证码（`revoke/sms-code`）**：校验 `kyb.submit` + `isWriteAction: true` + 当前状态为 `APPROVED` + 未命中 30 天频控，复用 `infra/sms.service.ts`（`SmsService`）向 `req.authUser.mobile` 下发 `scene: 'kyb_revoke'` 验证码（返回脱敏手机号与冷却秒数）；该接口为 `'kyb_revoke'` 场景唯一发码入口，免登录 `/auth/sms/send` 严禁接受 `'kyb_revoke'`；③ **自助解除已通过认证（`revoke`）**：校验 `kyb.submit` + `isWriteAction: true` + `confirmImpact === true` + 租户分布式锁，锁内严格按序执行：**优先校验 `idempotencyKey` 幂等（命中直接返回已解除结果，避免超时重试因短信码已消费而误报 `AUTH_SMS_INVALID`）** → 严格校验当前状态为 `APPROVED` → 校验该租户近 `30` 天内（查 `kyb_verification_attempts` 中 `attemptType = 'MERCHANT_REVOKE'` 的最近记录）未执行过商家自助解除（超频返回 `429 KYB_SELF_REVOKE_RATE_LIMITED`，并在 `meta.nextAllowedAt` 返回下次可用时间与温和提示 `COPY-04`）→ 最后调用 `SmsService.verifyAndConsumeCode({ mobile: req.authUser.mobile, scene: 'kyb_revoke', code: smsCode })` 完成主理人二次验身（失败抛 `422 AUTH_SMS_INVALID`）→ 事务内原子更新 `kyb_verifications.status` 与 `tenants.kyb_status` 为 `REVOKED`、**严禁重置 `remainingFreeAttempts`**（防刷三方核验额度）、自动释放 `credit_code` 全局唯一占用、写入 `kyb_verification_attempts(MERCHANT_REVOKE)` 与标准 `audit_logs`（`action: 'kyb.merchant_revoke'`）；解除后受 `requireKyb` 保护的能力立即停用，主理人可按标准流程重新发起新认证 | 商家端具备完整的撤回错误申请与高安全级别自助更换认证主体闭环，防误操作、防会话劫持、防绕过刷码与防重试破坏幂等 | BR-06, BR-07, BR-08, BR-09, NFR-03 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | `packages/shared` 统一更新 KYB、短信场景与文件中心枚举、路径构造器、Branded ID 与错误码 | 枚举、路径工具、ID 工厂、错误码 | ① 更新 `KYB_STATUSES` 为 `['UNSUBMITTED', 'MANUAL_REVIEW_PENDING', 'WITHDRAWN', 'APPROVED', 'REJECTED', 'REVOKED']`（移除 `VERIFYING`）；`SMS_SCENES` 新增 `'kyb_revoke'`，并**同步收窄免登录 `/api/v1/merchant/auth/sms/send` 仅允许公开认证场景**（`['register', 'login', 'reset_password', 'invite_join']`，禁止接受 `'kyb_revoke'`）；新增 `KYB_ENTITY_TYPES`（`['ENTERPRISE', 'INDIVIDUAL_BUSINESS']`）、`KYB_ATTEMPT_TYPES`（`['AUTO_VERIFY', 'MANUAL_REVIEW', 'MERCHANT_WITHDRAW', 'MERCHANT_REVOKE', 'ADMIN_APPROVE', 'ADMIN_REJECT', 'ADMIN_REVOKE']`）、`KYB_CHECK_STATUSES`（`['PENDING', 'PASSED', 'FAILED', 'ERROR']`）、`STORAGE_FILE_STATUSES`（`['PENDING', 'CONFIRMED', 'EXPIRED', 'DELETED']`）、`STORAGE_ACCESS_LEVELS`（`['PRIVATE', 'PUBLIC_READ']`）、`STORAGE_PROVIDER_CODES`（`['TENCENT_COS']`）；② 升级 `packages/shared/src/tenant.ts` 的 `CosPaths` 构造器为通用 `tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}`（同步更新单测与 `.agents/rules/05-saas-security-billing.md`，消除两套路径规范分裂）；③ 新增 Branded ID `FileId`（`file_`）、`KybAttemptId`（`kyba_`）；④ 新增标准错误码：`KYB_PAYMENT_REQUIRED`、`KYB_CREDIT_CODE_OCCUPIED`、`KYB_FACE_SESSION_INVALID`、`KYB_MANUAL_REVIEW_NOT_ALLOWED`、`KYB_INVALID_STATE`、`KYB_SELF_REVOKE_RATE_LIMITED`、`KYB_PROVIDER_UNAVAILABLE`、`FILE_SCENE_NOT_REGISTERED`、`FILE_POLICY_VIOLATION`、`FILE_PENDING_LIMIT_EXCEEDED`、`FILE_NOT_FOUND`、`FILE_NOT_CONFIRMED`、`FILE_UPLOAD_VERIFY_FAILED`、`STORAGE_PROVIDER_UNAVAILABLE` | 全仓 KYB 与文件中心契约单一事实来源 | FR-01 ~ FR-13 |
| CHG-02 | `packages/db` 迁移 `tenants.kyb_status`、重构 KYB 双表并新增 `storage_files` 表 | SQL 迁移与 Drizzle Schema | ① `tenants` 表新增 `kyb_status` 列（默认 `'UNSUBMITTED'`，建索引 `idx_tenants_kyb_status`），同步更新 `AuthIdentityTenant`（`apps/api/src/infra/auth-identity.ts`）及相关租户查询返回 `kybStatus`；② 按首期零历史兼容原则，重构 `kyb_verifications` 表（移除过时的 `fee_order_id` / `fee_amount_micros` / `license_cos_key`，改为 `license_file_id`、`supplement_file_ids` JSONB、`entity_type`、`verification_method`、`legal_person_id_masked`、`legal_person_id_hash`、`revoked_at`、`revoked_reason`，增加单租户唯一索引 `uq_kyb_verifications_tenant_id` 与全局已认证部分唯一索引 `uq_kyb_verifications_approved_credit_code WHERE status = 'APPROVED'`）；③ 新增 `kyb_verification_attempts`（1:N 尝试流水表，含 `(tenant_id, idempotency_key)` 部分唯一索引且排除 `PROVIDER_ERROR` 以支持 `503` 重试）与 `storage_files`（文件元数据表，含 `(tenant_id, idempotency_key)` 唯一索引与 `(provider_code, bucket_name, object_key)` 唯一索引）；全部表严格无物理外键、全表全字段中文注释、`ENABLE + FORCE ROW LEVEL SECURITY` | 数据库层具备多租户 RLS、单租户唯一与全局防一照多开硬约束 | FR-02 ~ FR-12, NFR-02 |
| CHG-03 | `994` 订单中心 `OrderQueryPort.hasPaidOrder` 扩展支持实付金额下限过滤 | `HasPaidOrderFilter` 新增可选 `minPayableAmountMicros?: number` | 在 `packages/db` 的 `HasPaidOrderFilter`、`orderRepository.hasPaidOrder` 以及 `apps/api/src/modules/order/order.in-memory.store.ts` 中同步新增可选字段 `minPayableAmountMicros`（透传自 `OrderQueryPort.hasPaidOrder`），使 KYB 可通过 `{ minPayableAmountMicros: 1 }` 精准排除 `ZERO_AMOUNT` 零元抵扣单，同时保持订单中心 100% 业务无关且 PG/内存测试行为一致 | 防羊毛党门槛精准排除 0 元单，且零侵入订单中心业务无关边界 | FR-07, FR-08, FR-09, BR-05 |
| CHG-04 | 启动期环境变量强校验（`apps/api/src/config/env.ts`）与 `auth-guard.ts` 改造 | `EnvSchema` 与 `AuthGuards` | ① 扩展 `EnvSchema` 支持 `STORAGE_PROVIDER`、`TENCENT_COS_*`、`KYB_ENTERPRISE_*`、`KYB_FACE_*` 及 `STORAGE_ORPHAN_SWEEP_INTERVAL_MS`，对任意 `mode === 'prod'` 的外部适配器实施启动期 Fail-Fast 校验，并按零历史兼容原则**移除旧变量 `KYB_PROVIDER`**（同步清理测试夹具引用）；② 改造 `auth-guard.ts` 第 136 行 `requireKyb` 为校验 `identity.tenant.kybStatus !== 'APPROVED'`；③ 清理旧内存版 `kyb.service.ts` 占位逻辑与过时的「通过即送 5000 体验积分」硬编码回调 | 彻底消除历史占位实现、旧环境变量残留与订阅/KYB 状态混用隐患 | FR-01, FR-06, FR-12, BR-03, BR-08 |

---

## 5. UI 视觉与交互（按需）

纯后端基础设施与领域服务模块（涉及 `packages/shared`、`packages/db`、`apps/api`），本期不涉及前端 UI 页面变更；商家端认证向导与管理端审核工作台将在后续前端 Feature 中承接本 PRD 的 API 与状态契约。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **文件中心业务无关与策略注册铁律**：`storage_files` 与 `modules/file` 严禁硬编码 KYB 或任何上层业务枚举；所有允许上传的 `(bizDomain, bizScene)` 必须经 `FileScenePolicyRegistry` 显式注册，未注册场景一律拒绝（`400 FILE_SCENE_NOT_REGISTERED`）。本期由 `modules/kyb` 启动期注册两个策略：`('kyb', 'business_license')`（`image/jpeg`, `image/png`, `application/pdf`，上限 `10 MB`，`PRIVATE`，需 `kyb.submit`）与 `('kyb', 'supplement_doc')`（同 MIME 与上限，`PRIVATE`，需 `kyb.submit`）。 | FR-01, FR-02, FR-04 |
| BR-02 | **对象键租户物理隔离、预签名头绑定与 Confirm 强核验**：服务端强制经升级后的 `CosPaths` 按 `tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}` 生成 `objectKey`，严禁客户端指定路径；`presignUpload` 必须将 `Content-Type` 与 `Content-Length` 签入预签名 Header 从云存储网关层阻断超大或篡改类型上传，并限制单租户活跃 `PENDING` 文件上限（默认 `50`）；文件必须在 `confirmUpload` 经 `StorageProviderPort.headObject` 核验真实存在、实际字节数不超过场景上限且 MIME 合法后方可变为 `CONFIRMED`；未 `CONFIRMED` 或不属于本租户/目标场景的 `fileId` 严禁被业务接口绑定。私有文件严禁暴露永久公网直链，统一签发默认 300 秒短时效签名读 URL。 | FR-02, FR-03, FR-04 |
| BR-03 | **事务外外部 I/O 与生产 Fail-Fast 铁律**：所有对象存储 HTTP I/O（`presignUpload`/`headObject`/`presignDownload`/`deleteObject`）与 KYB 三方核验 HTTP I/O（`initFaceSession`/`verifyEnterpriseFourFactors`/`queryFaceResult`）严禁放在 PG 数据库事务内执行。`TENCENT_COS_MODE=prod`、`KYB_ENTERPRISE_MODE=prod`、`KYB_FACE_MODE=prod` 任一开启但缺必填配置时，服务启动期必须 Fail-Fast 抛错中止，严禁静默回退 `mock`；`mock` 直传模拟路由仅在 `mode === 'mock'` 且 `NODE_ENV !== 'production'` 双重条件下挂载。 | FR-01, FR-03, FR-05, FR-06, FR-08 |
| BR-04 | **KYB 供应商双 Port 解耦、人脸会话防重放与故障免扣额度规则**：企业四要素核验（`EnterpriseVerifyProviderPort`）与法人人脸核身（`FaceVerifyProviderPort`）物理拆分为两个独立 Port，互不耦合；单次自动核验需两项均通过方可进入 `APPROVED`。`initFaceSession` 签发的 `faceSessionId` 必须持久化绑定 `(tenantId, legalPersonName, legalPersonIdHash, expiresAt, consumedAt)`，仅归属本租户、身份一致、未过期且未消费的会话可用于自动核验，业务终态后即刻标记已消费（防跨主体冒用与重放）。若任一三方供应商抛出网络超时/5xx/上游限流（`KybProviderUnavailableError`），系统必须保全 `remainingFreeAttempts` 不扣减、主表状态不变、不消费 `faceSessionId` 并允许使用同键或新键直接重试（返回 `503 KYB_PROVIDER_UNAVAILABLE`）；仅业务明确核验不通过时才扣减 1 次免费额度。 | FR-06, FR-07, FR-08 |
| BR-05 | **套餐开通准入门槛与温和前置引导（解耦 994、零依赖 995）**：发起人脸核身会话、提交自动核验与提交人工复审前，必须通过 `OrderQueryPort.hasPaidOrder(tenantId, { minPayableAmountMicros: 1 })` 校验该租户至少存在 1 笔 `paymentStatus = 'PAID' AND fulfillmentStatus = 'SUCCEEDED' AND payableAmountMicros > 0` 的有效订单（排除 `ZERO_AMOUNT` 零元单、全额退款 `REFUNDED` 与 `CONFLICT`/`FAILED` 异常单）。**面向用户的状态查询与错误提示必须使用温和业务表达**（未开通套餐或欠费只读时引导开通/续费套餐并携带 `action: 'UPGRADE_PLAN'`），严禁出现“未花钱/未付费/防羊毛党/防刷”等生硬或内部风控措辞。KYB 域严禁硬编码具体套餐/商品编码，严禁反向依赖 `995` 积分中心。 | FR-07, FR-08, FR-09, CHG-03 |
| BR-06 | **2 次免费自动核验、人工复审与双端撤回/解除状态机**：① 新租户初始 `tenants.kyb_status = 'UNSUBMITTED'`，默认拥有 `2` 次免费自动核验额度；自动核验依赖租户分布式锁串行且**不落主表 `VERIFYING` 瞬时态**；自动核验通过 → `APPROVED`（**通过不扣减免费次数**），业务不通过 → `REJECTED` 且额度 `-1`；② 当 `remainingFreeAttempts === 0` 且处于 `REJECTED` / `WITHDRAWN` / `REVOKED` 时，允许免扣分提交人工复审进入 `MANUAL_REVIEW_PENDING`；③ 处于 `MANUAL_REVIEW_PENDING` 时，禁止重复提交自动核验或二次复审，但允许商家主理人一键撤回为 `WITHDRAWN`（不扣额度，可立即修改资料重提人工复审）；④ 管理端审批 `APPROVE` → `APPROVED`，`REJECT` → `REJECTED`；⑤ 处于 `APPROVED` 时，允许管理端合规撤销 → `REVOKED`（可选 `resetFreeAttempts`），也允许商家主理人在通过**绑定手机号短信验证码二次校验（`scene: 'kyb_revoke'`）**并显式确认影响（`confirmImpact: true`）后自助解除 → `REVOKED`（**严禁重置 `remainingFreeAttempts`**，且施加 30 天内最多 1 次频控，防止误操作、会话劫持与反复解绑刷三方接口）；⑥ `REVOKED` 后均释放全局信用代码唯一占用，商家可按剩余次数规则重新发起新认证。 | FR-07, FR-08, FR-09, FR-10, FR-11, FR-13 |
| BR-07 | **多单据归档、同租户同时仅 1 条活跃单据、全局已认证信用代码唯一与敏感数据保护**：① 每个租户在 `kyb_verifications` 支持保留历史多条认证单据（如已撤销 `REVOKED` / 已撤回 `WITHDRAWN` / 已驳回 `REJECTED` 均归档留存，重提建新单据），通过部分唯一索引 `uq_kyb_verifications_active_tenant (tenant_id) WHERE status IN ('APPROVED', 'MANUAL_REVIEW_PENDING')` 严格保证同一租户同时最多仅 1 条生效/审批中单据；租户级剩余免费核验次数沉淀于 `tenants.kyb_remaining_free_attempts`；1:N 尝试流水 `kyb_verification_attempts` 允许 `kyb_id` 为空（未建单据前触发 `503` 时记 `NULL`，杜绝孤儿 `kyb_id`）；② 统一社会信用代码归一化为大写 18 位，通过 DB 部分唯一索引 `uq_kyb_verifications_approved_credit_code (credit_code) WHERE status = 'APPROVED'` 严格防止“一照多开”；无论是管理端撤销还是商家自助解除，变为 `REVOKED` 后均自动释放全局唯一占用与活跃租户唯一占用；③ 法人身份证号仅在自动核验瞬时透传给三方供应商，数据库仅存脱敏展示值（如 `1101**********1234`）与加盐单向哈希，严禁明文落库或打印至任何日志。 | FR-08, FR-09, FR-10, FR-11, FR-13, CHG-02 |
| BR-08 | **商业化与实名状态严格正交及强一致同步**：`tenants.kyb_status` 与 `tenants.status`（商业订阅态）完全正交，KYB 认证状态变更严禁修改 `tenants.status`，商业化下单/订阅严禁被未认证阻断；`auth-guard.ts` 的 `requireKyb` 仅校验 `identity.tenant.kybStatus === 'APPROVED'`。每次 `kyb_verifications.status` 变更必须在同一数据库事务内原子同步 `tenants.kyb_status`。当租户因欠费进入 `FROZEN_READONLY` 或被平台风控冻结（`isFrozen=true`）时，KYB 与文件直传写操作受 `isWriteAction: true` 统一拦截（需先续费或解冻），但已有的 `kybStatus` 查询不受影响。 | FR-08, FR-09, FR-10, FR-11, FR-12, FR-13 |
| BR-09 | **三域路由与 RBAC 物理隔离**：文件直传与 KYB 商家端均挂入 `/api/v1/merchant/*`（KYB 写操作含 `face-session` / `submit` / `manual-review` / `withdraw` / `revoke/sms-code` / `revoke` 及文件直传写操作 `presign` / `confirm` 均启用 `isWriteAction: true` 拦截冻结与欠费只读态，KYB 写操作统一校验 `kyb.submit` 即仅 `tenant_owner`；状态查询允许已登录商家成员访问；文件预签名按场景策略鉴权）；管理端挂入 `/api/v1/admin/kyb/*`（列表/详情校验 `admin.kyb.review` 或 `admin.overview.read`；审批与撤销强制校验 `admin.kyb.review`）；`mock` 模拟上传路由挂入 `/api/v1/public/storage/mock-upload/:token`（仅非生产 + `mock` 模式挂载）。 | FR-02, FR-03, FR-07 ~ FR-13 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 同一租户 5 并发提交 KYB 自动核验时，分布式锁 + 幂等键严格保证仅执行 1 次三方核验与 1 次额度变更；不同租户用同一 `credit_code` 并发通过核验/审批时，严格仅 1 个租户成功 `APPROVED`，其余安全返回 `409 KYB_CREDIT_CODE_OCCUPIED` | PG16 + Redis 7 并发集成测试 |
| NFR-02 | `storage_files`、`kyb_verifications`、`kyb_verification_attempts` 全部开启 `ENABLE + FORCE ROW LEVEL SECURITY`、无物理外键、全表全字段中文注释 | `lingshu_app` 非超管真库 RLS 隔离测试 + `pnpm check:constraints` |
| NFR-03 | 严禁在任何日志中打印 `COS_SECRET_KEY`、阿里云/慧眼密钥、法人完整身份证号或预签名私密参数；KYB 自动核验、人工复审提交、管理端审批、管理端撤销及文件管理端预览全链路写 `audit_logs` 并透传 `traceId` | 单元测试 + 代码审查 |
| NFR-04 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 | 全仓自动化门禁 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 通用对象存储与文件直传中心（`infra/storage/` + `modules/file/` + `storage_files` 表 + `StorageOrphanSweepJob` + `FileQueryPort` + 商家端直传 API）：FR-01 ~ FR-05；
  - 独立企业实名认证中心（`infra/kyb/` 双 Port + `modules/kyb/` + `kyb_verifications` / `kyb_verification_attempts` 双表 + `KybQueryPort` + 商家端前置引导/核验/复审/撤回/自助解除与管理端审批/撤销完整 API）：FR-06 ~ FR-13；
  - 跨包契约、DB 迁移、`OrderQueryPort` 最小金额过滤扩展、`EnvSchema` Fail-Fast 校验与 `auth-guard.ts` 的 `requireKyb` 正交改造：CHG-01 ~ CHG-04。
- **不包含**：
  - 商家端与管理端前端 UI 页面（由后续前端 Feature 承接）；
  - 海外企业认证、对公打款验证、多证合一 OCR 自动填表（表结构已预留 `entityType` / `verificationMethod` 扩展位，二期按需接入）；
  - 公有 CDN 分发与图片/视频转码处理管道；
  - 认证通过后赠送体验积分（商业激励归属订阅/营销域，严禁硬编码进 KYB 内核）。
- **依赖**：
  - 依赖 `994` 独立支付与订单中心的 `OrderQueryPort`（已交付，本期仅做 `CHG-03` 最小实付金额过滤扩展）；
  - 依赖 `997` 认证鉴权底座的 `auth-guard.ts`、Redis 分布式锁与 PG16 RLS 事务封装（已交付）。

---

## 8. 研发资源（按需）

### 最终文案（API 提示与前端承接标准文案）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | `GET /merchant/kyb/status`（`eligibility.eligible === false` 前置引导） | 开通体验套餐或任意正式版本后，即可开启企业实名认证，解锁直播与 AI 外呼等高级能力。 | 配套 `ctaLabel: "前往开通套餐"`、`action: "UPGRADE_PLAN"` |
| COPY-02 | `403 KYB_PAYMENT_REQUIRED`（未开通套餐直接调用 `face-session` / `submit` / `manual-review`） | 开通体验套餐或正式版本后即可提交企业实名认证 | 配套 `action: "UPGRADE_PLAN"`，严禁出现“未付费/花钱/防刷”字眼 |
| COPY-03 | 商家自助解除已通过认证二次确认（前端承接 `POST /merchant/kyb/revoke`） | 解除企业实名认证后，直播与 AI 外呼等需实名认证的功能将立即停用，直至重新认证通过；原统一社会信用代码将被释放。请输入主理人手机短信验证码以确认解除。 | 需输入 6 位短信验证码 + 主按钮文案：「确认解除认证」 |
| COPY-04 | `429 KYB_SELF_REVOKE_RATE_LIMITED`（30 天内重复自助解除认证） | 30 天内仅支持自助解除认证 1 次，请于 {nextAllowedAt} 后重试；如需紧急变更主体，请联系平台客服协助处理。 | `{nextAllowedAt}` 由 `meta.nextAllowedAt` 格式化为本地日期 |
| COPY-05 | `GET /merchant/kyb/status`（租户欠费只读 `FROZEN_READONLY` 前置引导） | 当前企业套餐已到期处于只读状态，续费恢复后即可继续办理企业实名认证。 | 配套 `reasonCode: "TENANT_FROZEN_READONLY"`、`ctaLabel: "前往续费套餐"`、`action: "UPGRADE_PLAN"` |
| COPY-06 | `GET /merchant/kyb/status`（平台风控冻结 `isFrozen=true` 前置引导） | 当前企业账号处于风控冻结状态，暂无法变更实名认证信息，请联系平台客服处理。 | 配套 `reasonCode: "TENANT_FROZEN"` |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `KYB_STATUSES` | `UNSUBMITTED` | 未提交认证 | `tenants.kyb_status` 默认值 |
| `KYB_STATUSES` | `MANUAL_REVIEW_PENDING` | 人工复审中 | 2 次自动失败后提交复审，待平台审核 |
| `KYB_STATUSES` | `WITHDRAWN` | 已撤回申请 | 商家主理人主动撤回人工复审申请，可修改资料重提人工复审 |
| `KYB_STATUSES` | `APPROVED` | 已认证通过 | 唯一放行 `requireKyb` 的状态，占用全局信用代码唯一性 |
| `KYB_STATUSES` | `REJECTED` | 认证未通过 | 自动核验或人工复审驳回，可重试或转人工复审 |
| `KYB_STATUSES` | `REVOKED` | 已撤销/已解除认证 | 管理端合规撤销或商家主理人自助解除，释放信用代码唯一占用，允许重提 |
| `SMS_SCENES`（增量） | `kyb_revoke` | 商家自助解除企业认证验证码 | 仅向当前登录 `tenant_owner` 绑定手机号下发 |
| `KYB_ENTITY_TYPES` | `ENTERPRISE` / `INDIVIDUAL_BUSINESS` | 企业 / 个体工商户 | 默认 `ENTERPRISE` |
| `KYB_ATTEMPT_TYPES` | `AUTO_VERIFY` / `MANUAL_REVIEW` / `MERCHANT_WITHDRAW` / `MERCHANT_REVOKE` / `ADMIN_APPROVE` / `ADMIN_REJECT` / `ADMIN_REVOKE` | 1:N 尝试与处置类型 | 按创建时间倒序展示 |
| `STORAGE_FILE_STATUSES` | `PENDING` / `CONFIRMED` / `EXPIRED` / `DELETED` | 待确认 / 已确认 / 已过期 / 已逻辑删除 | 预签名创建时默认 `PENDING` |
| `STORAGE_ACCESS_LEVELS` | `PRIVATE` / `PUBLIC_READ` | 私有读（签名访问） / 公有读 | 默认 `PRIVATE` |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：通用对象存储直传闭环与策略防线
**关联**：FR-01, FR-02, FR-03, FR-04, BR-01, BR-02, BR-03
- **Given**：系统已启动并注册 `('kyb', 'business_license')` 策略（`image/png`、`<= 10MB`、`PRIVATE`），租户 A 主理人已登录；
- **When**：① 使用未注册场景或超限大小/非法 MIME 申请 `presign`；② 使用合法参数申请 `presign`、通过 `mock` 直传上传真实文件并调用 `confirm`；③ 租户 B 尝试 `confirm` 或获取租户 A 的 `fileId` 下载链接；
- **Then**：① 非法场景返回 `400 FILE_SCENE_NOT_REGISTERED`，超限/非法 MIME 返回 `422 FILE_POLICY_VIOLATION`；② 合法流程落库 `storage_files(CONFIRMED)` 且 `objectKey` 严格以 `tenants/{tenantA}/kyb/business_license/` 开头，可获取短时效签名读 URL；③ 租户 B 访问返回 `404 FILE_NOT_FOUND`（受 RLS 物理隔离）。
- **验证方式**：集成测试（含真库 RLS 验证）。

### AC-02：孤儿与已删文件后台自愈清理
**关联**：FR-05, BR-03
- **Given**：存在 1 条已超过 `expiresAt` 仍为 `PENDING` 的 `storage_files` 记录，及 1 条已标记 `DELETED` 且 `purgedAt IS NULL` 的记录；
- **When**：显式触发 `StorageOrphanSweepJob`；
- **Then**：超时 `PENDING` 记录状态更新为 `EXPIRED` 并清理云端残留，`DELETED` 记录完成云端删除并回填 `purgedAt`；单条删除失败不影响同批次其他记录收敛。
- **验证方式**：自动化集成测试。

### AC-03：套餐开通准入门槛、欠费只读拦截与温和前置引导（排除 0 元单与异常单）
**关联**：FR-07, FR-08, FR-09, CHG-03, BR-05, BR-08, BR-09
- **Given**：租户 A 无订单、租户 B 仅有 `ZERO_AMOUNT` 零元单或 `CONFLICT` 异常单、租户 C 拥有 1 笔 `payableAmountMicros > 0` 且 `PAID + SUCCEEDED` 的订单、租户 D 有有效付费订单但当前处于 `FROZEN_READONLY` 欠费只读态；
- **When**：四个租户分别调用 `GET /merchant/kyb/status` 以及直接调用 `face-session` / `submit`；
- **Then**：① `GET /merchant/kyb/status` 对租户 A、B 返回 `eligibility.eligible = false`、`reasonCode = 'PLAN_ACTIVATION_REQUIRED'`、`action = 'UPGRADE_PLAN'`、`ctaLabel = '前往开通套餐'` 与温和引导文案 `COPY-01`（不含“未付费/花钱/防刷”字眼），对租户 D 返回 `eligibility.eligible = false`、`reasonCode = 'TENANT_FROZEN_READONLY'`、`action = 'UPGRADE_PLAN'` 与温和续费提示 `COPY-05`，对租户 C 返回 `eligibility.eligible = true`；② 直接调用 `face-session` / `submit` 时，租户 A 与 B 返回 `403 KYB_PAYMENT_REQUIRED` + `action: 'UPGRADE_PLAN'` + 温和文案 `COPY-02`；租户 D 返回 `403 TENANT_FROZEN_READONLY`；租户 C 通过门槛校验正常进入核验流程。
- **验证方式**：跨模块集成测试（对接 994 `OrderQueryPort`）+ 返回文案断言。

### AC-04：自动核验全链路、人脸会话防重放、上游故障免扣次数与并发防一照多开
**关联**：FR-06, FR-07, FR-08, BR-03, BR-04, BR-06, BR-07, NFR-01
- **Given**：租户 A 与租户 B 均满足付费门槛并已确认各自营业执照 `fileId`；
- **When**：① 租户 A 使用篡改法人身份或跨租户的 `faceSessionId` 提交；② 租户 A 使用合法 `faceSessionId` 触发上游供应商故障（`ERR_` 前缀），随后以同一 `idempotencyKey` 与同一 `faceSessionId` 重试；③ 租户 A 连续 2 次触发四要素/人脸业务不通过；④ 租户 B 与租户 C 使用同一合法 `creditCode` 并发提交自动核验通过；
- **Then**：① 非法/不匹配/已消费 `faceSessionId` 返回 `422 KYB_FACE_SESSION_INVALID`；② 上游故障返回 `503 KYB_PROVIDER_UNAVAILABLE` 且 `remainingFreeAttempts` 仍为 `2`、主表状态不变、`faceSessionId` 未消费，使用同一 `idempotencyKey` 重试可正常推进；③ 2 次业务不通过后 `remainingFreeAttempts` 降至 `0`、状态为 `REJECTED`，第 3 次调 `submit` 返回 `403 KYB_ATTEMPTS_EXCEEDED`；④ 同一 `creditCode` 并发通过时严格仅 1 个租户成功 `APPROVED`（且 `tenants.kyb_status === 'APPROVED'`），另一租户返回 `409 KYB_CREDIT_CODE_OCCUPIED`；数据库不存任何明文身份证号。
- **验证方式**：PG16 + Redis 7 并发集成测试 + 日志脱敏断言。

### AC-05：2 次失败后人工复审与管理端审批闭环
**关联**：FR-09, FR-10, BR-06, BR-07, BR-08
- **Given**：租户 A 已用尽 2 次免费自动核验且处于 `REJECTED`；
- **When**：主理人提交 `manual-review`（附已确认营业执照与补充材料 `fileId`）→ 管理端列表检索并查看详情预览 URL → 管理端先测试驳回（`REJECT`），主理人重提复审后管理端审批通过（`APPROVE`）；
- **Then**：提交复审后 `kyb_verifications.status` 与 `tenants.kyb_status` 同步为 `MANUAL_REVIEW_PENDING`；管理端驳回同步回 `REJECTED` 并记录原因；管理端通过同步为 `APPROVED`，1:N `kyb_verification_attempts` 与 `audit_logs` 完整留痕，且全过程不修改 `tenants.status`。
- **验证方式**：端到端 API 集成测试。

### AC-06：管理端风控撤销认证与 `requireKyb` 正交门禁
**关联**：FR-11, FR-12, CHG-04, BR-07, BR-08
- **Given**：租户 A 已处于 `APPROVED`（`tenants.kyb_status === 'APPROVED'`），且即使 `tenants.status === 'UNVERIFIED'` 也可访问挂载 `requireKyb: true` 的路由；
- **When**：① 未认证租户访问 `requireKyb: true` 路由；② 租户 A 访问 `requireKyb: true` 路由；③ 管理端对租户 A 执行 `revoke`（填入撤销原因）；④ 租户 A 再次访问 `requireKyb: true` 路由，同时租户 B 使用租户 A 原 `creditCode` 提交认证；
- **Then**：① 未认证租户返回 `403 TENANT_UNVERIFIED`（`action: 'COMPLETE_KYB'`）；② 已认证租户 A 放行；③ 撤销后 `kyb_verifications.status` 与 `tenants.kyb_status` 原子变为 `REVOKED` 且写 `audit_logs`；④ 租户 A 再次访问立即被 `requireKyb` 拦截，原 `creditCode` 全局唯一占用已释放，租户 B 可正常使用该信用代码完成认证。
- **验证方式**：集成测试 + 门禁权限回归测试。

### AC-07：生产 Fail-Fast、真库 RLS 隔离与全仓门禁
**关联**：FR-01, FR-06, CHG-02, CHG-04, NFR-02, NFR-03, NFR-04
- **Given**：环境变量设置 `TENCENT_COS_MODE=prod` 或 `KYB_ENTERPRISE_MODE=prod` 或 `KYB_FACE_MODE=prod` 且缺失必填凭证；以及 PG16 `lingshu_app` 非超管连接；
- **When**：调用 `loadEnv` 启动校验、执行跨租户 RLS 隔离测试与全仓门禁命令；
- **Then**：`prod` 缺配直接启动失败抛错；`storage_files` / `kyb_verifications` / `kyb_verification_attempts` 在非超管连接下严格按 `app.current_tenant_id` 隔离；`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿。
- **验证方式**：自动化单测、真库 RLS 测试与门禁脚本。

### AC-08：商家端撤回人工复审、短信二次校验自助解除已通过认证与重新发起认证闭环
**关联**：FR-09, FR-13, CHG-01, BR-06, BR-07, BR-08, BR-09, NFR-03
- **Given**：租户 A 主理人已登录；
- **When**：① 租户 A 处于 `MANUAL_REVIEW_PENDING` 时调用 `POST /merchant/kyb/withdraw`，随后修改资料重新提交 `manual-review`；② 未登录调用公开接口 `POST /merchant/auth/sms/send` 传 `scene: 'kyb_revoke'`；③ 租户 A 通过认证（`APPROVED`，且 `remainingFreeAttempts` 为 `0` 或 `1`）后，先传错误短信码调 `POST /merchant/kyb/revoke`，再调用 `POST /merchant/kyb/revoke/sms-code` 获取验证码并携正确 `smsCode`、`confirmImpact: true`、`idempotencyKey` 与原因调 `POST /merchant/kyb/revoke`，随后携带相同 `idempotencyKey` 重试一次；④ 租户 A 解除后访问 `requireKyb: true` 路由，同时租户 B 尝试使用租户 A 原 `creditCode` 认证；⑤ 租户 A 以新主体重新完成认证为 `APPROVED` 后，在 30 天内再次调用 `POST /merchant/kyb/revoke`；
- **Then**：① 撤回后状态同步变为 `WITHDRAWN`、不扣减任何次数、写入 `MERCHANT_WITHDRAW` 流水与审计日志（`action: 'kyb.merchant_withdraw'`），且可立即重提人工复审；② 免登录接口拒绝 `'kyb_revoke'` 场景返回 `422`；③ 错误短信码被拒返回 `422 AUTH_SMS_INVALID`；正确短信码解除后 `kyb_verifications.status` 与 `tenants.kyb_status` 原子变为 `REVOKED`、**`remainingFreeAttempts` 保持原值不重置**、写入 `MERCHANT_REVOKE` 流水与标准 `audit_logs`（`action: 'kyb.merchant_revoke'`），同 `idempotencyKey` 重试幂等返回成功不误报验证码失效；④ 租户 A 访问 `requireKyb: true` 路由立即返回 `403 TENANT_UNVERIFIED`，原 `creditCode` 唯一占用已释放且租户 B 可正常认证通过；⑤ 租户 A 30 天内二次自助解除被拦截返回 `429 KYB_SELF_REVOKE_RATE_LIMITED` 并返回 `meta.nextAllowedAt` 与温和提示 `COPY-04`。
- **验证方式**：端到端 API 集成测试 + RBAC 权限断言（非 `tenant_owner` 角色调用 `withdraw` / `revoke/sms-code` / `revoke` 返回 `403`）。

---

## 待确认事项

无（模块边界、套餐开通温和引导、人工复审路径、商家双撤回/短信二次校验自助解除、无 `VERIFYING` 瞬时态、`FROZEN_READONLY` 拦截策略及管理端撤销闭环均已于 2026-12-03 评审确认）。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-02 | 初版定稿：按模块化原则物理拆分通用对象存储直传中心与独立 KYB 认证中心，完成全部功能、业务规则与验收标准定义 | 全文（FR-01 ~ FR-12、CHG-01 ~ CHG-04、AC-01 ~ AC-07） |
| 2026-12-02 | 按用户评审意见增量修订：① 补齐无消费订单时的前置温和业务引导（`eligibility` + `UPGRADE_PLAN` + 最终文案 `COPY-01`/`COPY-02`，禁用“未付费/防刷”用语）；② 新增商家端撤回人工复审申请（`WITHDRAWN`）与自助解除已通过认证并重提（`REVOKED`，30 天限 1 次、不重置免费额度、确认影响） | BF-02、FR-07 ~ FR-09、FR-13、CHG-01、BR-05 ~ BR-09、第 8 节最终文案、AC-03、AC-08 |
| 2026-12-03 | 按 PRD 深度评审与用户拍板修订：① 移除主表与 `tenants.kyb_status` 的 `VERIFYING` 瞬时态（消除崩溃卡死风险）；② 补齐 `faceSessionId` 持久化绑定租户/法人身份与单次消费防重放；③ 明确 `503 PROVIDER_ERROR` 不阻塞幂等键重试；④ 商家自助解除新增主理人绑定手机短信验证码二次校验（`SMS_SCENES` 新增 `kyb_revoke`，收窄免登录 `/auth/sms/send` 禁止接受 `kyb_revoke`，锁定 `revoke` 先查幂等后消费短信码顺序）；⑤ 明确 `FROZEN_READONLY` 拦截策略与 `status` 接口前置引导（`COPY-05`/`COPY-06`）；⑥ 统一 `CosPaths` 路径规范、预签名绑定 `Content-Type`/`Content-Length`、修正 `AuthIdentityTenant` / `audit_logs` / `SmsService` / `KYB_PROVIDER` 清理与相对路径链接 | 全文（第 1 节、BF-02、FR-02、FR-07 ~ FR-13、CHG-01 ~ CHG-04、BR-02、BR-04 ~ BR-09、第 8 节、AC-03、AC-04、AC-08） |
