# 企业级知识库双端前端工作台（973）技术方案

> [返回需求简报](../BRIEF.md)
>
> Feature：`973-knowledge-base-ui` | 有效需求来源：[PRD.md](../spec/PRD.md)（已通过评审，含一轮代码对照审查修订）+ 会话补充确认（2026-12-09：Q&A 批量导入 JSON 模板下载） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 879a7a0` | 状态：已按二轮复评 P1-5/P1-6 及 Q&A JSON 模板下载需求修订，待复评

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 中已确认的全部产品范围与验收标准（无额外扩编）：

- **商家端 `/knowledge` 工作台**：`FR-01` ~ `FR-08`、`CHG-01`、`UI-01`、`BR-01` ~ `BR-05`，对应验收 `AC-01` ~ `AC-07`。
- **管理端 `/kb` 运营台**：`FR-09` ~ `FR-12`、`UI-02`、`BR-06`、`BR-07`，对应验收 `AC-08` ~ `AC-10`。
- **976 后端与契约最小闭环补齐**：`CHG-02`（管理端平台库 5 个薄路由 + `tenants/overview` 汇总统计）、`CHG-03`（`FileScenePolicy` 多权限匹配 + 管理端受控文件直传薄路由）、`CHG-04`（切片批量附带 `assets`、文档标题 `keyword` 筛选、东八区 `+08:00` 有效期兼容），对应验收 `AC-08`、`AC-09`、`NFR-04`。
- **视觉与工程红线**：`NFR-01` ~ `NFR-03`（U1–U5、零紫色、零原生交互控件、同屏唯一 `variant="primary"`、宽表操作列固定右侧、`web-design-guidelines` 离线逐行审计），对应验收 `AC-11`。
- **会话补充需求（2026-12-09 用户明确确认，关联 `FR-04` / `FR-10` / `AC-04` / `AC-08`）**：双端知识库批量导入标准 Q&A（JSON 模式）均须提供「下载 JSON 模板」入口，下载符合 `KbQaItemInputSchema` 的标准示例模板文件（`kb-qa-import-template.json`），并在导入提交前给出行级可读校验提示，避免用户不知如何填写。
- **不做范围**：音视频/网页爬虫入库、对话流内 A2UI 直接入库与 HITL 回写、管理端平台库文档覆盖/切片微调、无限多级文件夹树与在线协同编辑器（见 PRD §7）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与 SSOT 复用优先**：
   - 976（`@lingshu/kb`）已完成 23 个商家端端点与 10 个管理端端点及全部数据库表结构，本次**不新增数据表、不写数据库迁移 SQL**，仅做 PRD 明确登记的 3 项后端最小闭环补齐（`CHG-02` / `CHG-03` / `CHG-04`）。
   - 前端**不新增任何 `@lingshu/ui` 组件导出**（规避 U5 画廊回归面），100% 复用既有 L1/L2 组件（`PageContainer`、`UnderlineTabs`、`SegmentedControl`、`Card`、`StatCard`、`DataTable`、`Pagination`、`Drawer`、`Modal`、`AlertDialog`、`FileUploader`、`FormField`、`TextInput`、`SelectInput`、`Textarea`、`Switch`、`RadioGroup`、`DateRange`、`Accordion`、`Tag`、`StatusBadge`、`InlineCallout`、`EmptyState`、`PageSkeleton`、`Tooltip`、`DropdownMenu`、`toast`）。仅对 `FileUploader` 内部做向后兼容的 MIME 扩展名兜底、短名补充、正向图片白名单预览与可选 `onPreview` 兼容。
2. **UI 规范与工程门禁（`lingshu-ui-ux` v4）**：
   - 严格对照 `docs/design/lingshu-design-v4.html` 与静态高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)。
   - `apps/web-merchant` 与 `apps/web-admin` 只写布局类，零紫色、零硬编码色值/圆角/阴影/字阶类（U1–U4）、零原生 `<button>/<input>/<select>/<option>/<textarea>`。
   - 代码标识符与注释严禁出现任何外部竞品名称；单文件 ≤ 300 行、单函数 ≤ 50 行，按职责拆分页面子组件与纯函数工具。
   - 任务分解强制包含 `pnpm check:constraints` 全绿与 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计。
3. **多租户与隐私硬边界**：
   - 管理端平台官方库薄路由一律绑定 `PLATFORM_TENANT_ID` 并校验 `scope === 'PLATFORM_SHARED'`，越权传入租户私域 `kbId` 必定返回 `404 KB_NOT_FOUND`。
   - 管理端跨租户运维视图绝不拉取、不返回、不渲染任何租户文档原文、切片正文、Q&A 内容或原件下载链接。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph MerchantUI["apps/web-merchant (/knowledge)"]
        MKPage["KnowledgePage<br/>(4 Tab: 知识库/平台行业库/召回测试/效果洞察)"]
        MKHooks["useKbSilentPolling + useKbAssetPreview<br/>+ useFileUpload (复用/增强)"]
        MKApi["api/kb-api.ts + api/file-api.ts"]
    end

    subgraph AdminUI["apps/web-admin (/kb)"]
        AKPage["AdminKbPage<br/>(2 Tab: 平台官方行业库/跨租户运维与重建)"]
        AKHooks["useAdminFileUpload + useKbSilentPolling"]
        AKApi["api/kb-api.ts + api/file-api.ts<br/>+ api/model-gateway-api.ts (复用)"]
    end

    subgraph SharedPkg["公共契约与组件"]
        Shared["@lingshu/shared<br/>kb.ts (offset:true + 中文标签 SSOT)"]
        UI["@lingshu/ui<br/>L1/L2 组件复用 + FileUploader MIME 兜底"]
    end

    subgraph API["apps/api 控制面"]
        MKB["merchant-kb.routes.ts<br/>(既有 23 端点)"]
        MFile["merchant-file.routes.ts<br/>(既有直传)"]
        AKB["admin-kb.routes.ts<br/>(既有 10 + CHG-02 新增 5 端点)"]
        AFile["admin-file.routes.ts (CHG-03 新增)<br/>(/api/v1/admin/files/presign & confirm)"]
    end

    subgraph Domain["领域与数据层"]
        KBSvc["@lingshu/kb<br/>KbManagementService / KbSearchService<br/>KbAssetService / KbReindexService"]
        FileSvc["@lingshu/core-domains/file<br/>FileService + FileScenePolicyRegistry"]
        DB["@lingshu/db<br/>kbRepository + kbDocumentRepository"]
    end

    MKPage --> MKHooks --> MKApi
    AKPage --> AKHooks --> AKApi
    MKPage -.-> UI
    AKPage -.-> UI
    MKApi -.-> Shared
    AKApi -.-> Shared

    MKApi --> MKB --> KBSvc
    MKApi --> MFile --> FileSvc
    AKApi --> AKB --> KBSvc
    AKApi --> AFile --> FileSvc
    KBSvc --> DB
    FileSvc --> DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D-01：管理端平台库 5 端点实现路径（CHG-02） | 在 `KbManagementService` 新增 `assertPlatformSharedKb(kbId)`（在 `PLATFORM_TENANT_ID` 事务内显式断言 `kb && kb.scope === 'PLATFORM_SHARED'`，否则抛 `404 KB_NOT_FOUND`）；`admin-kb.routes.ts` 5 个薄路由统一前置调用该断言，再以 `platformCtx` 复用 `KbManagementService` 既有方法。零重复业务逻辑，天然复享租户事务隔离与单测覆盖。 | 备选：为管理端另起一套 `*Platform` 方法。代价：重复维护分页、Q&A 重算向量、安全审核与统计扣减逻辑，增加持续维护成本。 | 已确认（对齐 PRD CHG-02 & 评审 P1-4） | 见 §2.2.3 与 §2.3.2 |
| D-02：`FileScenePolicy` 权限扩展与管理端直传（CHG-03） | 扩展 `FileScenePolicy` 新增可选 `requiredPermissions?: readonly PermissionCode[]`（OR 语义，保留 `requiredPermission` 向后兼容）；`apps/api/src/modules/file/admin-file.routes.ts` 仅暴露 `presign` + `confirm`，白名单限定 `kb/document` 与 `kb/image`（越界复用 `AppError.forbidden` 返回 `403 AUTH_FORBIDDEN`），绑定 `PLATFORM_TENANT_ID` 与 `admin.kb.manage`。 | 备选：为管理端新注册 `kb/admin_document` 场景。代价：会破坏 `KbManagementService.submitDocument` 对 `KB_FILE_SCENES.DOCUMENT` 的场景校验，需改写多处文件查询逻辑。 | 已确认（对齐 PRD CHG-03 & 评审 P1-1） | 见 §2.2.2 与 §2.3.1 |
| D-03：切片内嵌图与文档关键词补齐（CHG-04） | 直接复用 `kbDocumentRepository` 既有 `listAssetsByParentIds(tx, tenantId, parentIds)`（已按 `sortOrder` 升序返回），在 `listDocChunks` 内一次批量查询后按 `parentChunkId` 内存分组挂载到每条切片的 `assets` 字段（零 N+1）；`listDocuments` 增加 `keyword` 参数走 `ilike(kbDocuments.title, ...)`（转义 `%`/`_` 通配符）。 | 备选：前端按切片逐条请求附件接口。代价：每页 20 条切片触发 20 次请求，违反批量 I/O 原则且体验卡顿。 | 已确认（对齐 PRD CHG-04 & 评审 P1-3） | 见 §2.2.3 与 §2.3.2 |
| D-04：Windows 浏览器 `.md/.csv` 空 MIME 兜底与非图片文档预览兼容 | 抽离纯函数 `resolveCanonicalMimeType(file)`，当 `file.type` 为空或非标准时按安全白名单扩展名映射规范 MIME；修复 `packages/ui/src/file-uploader.tsx` 的 `rejectReason`/`MIME_SHORT`，将 `isPdfFile` 替换为正向图片白名单 `isImageFile`（避免 `.md/.docx/.xlsx/.csv/.txt` 渲染 `<img>` 裂图）并将 `onPreview` 改为可选；同步修复 `use-file-upload.ts`（含 `mapFileUploadError` 与 `parseXhrError` 413）硬编码 “10 MB” 文案，并将本地 Mock 存储体上限放宽至 `52 MiB`。 | 备选：不改 `FileUploader`。代价：Windows 上传 `.md`/`.csv` 被误拒，非图片文档上传后必现裂图报错，本地联调 >15MB 文档报 413。 | 已确认（对齐评审 P1-2） | 见 §2.2.4 与 §2.3.5 |
| D-05：解析中文档 / Re-index 静默轮询机制 | 抽离轻量通用 Hook `useKbSilentPolling(hasActiveItems, onTick, intervalMs = 4000)`：仅当列表存在非终态项且 `document.visibilityState === 'visible'` 时每 4 秒触发静默刷新（不置 `loading = true`），全部终态、切后台或组件卸载时立即清理定时器，且内置并发防重入锁（上一次请求未完成不叠发）。 | 备选：接入 SSE/WebSocket 推送文档解析状态。代价：976 后端未提供文档解析 SSE 推送通道，新增推流会引入跨进程 Pub/Sub 复杂度，超出 MVP 范围。 | 已确认（对齐 PRD BR-03） | 见 §2.3.5 与 §2.4.4 |
| D-06：内嵌图受控签名 URL 缓存策略 | 抽离 `useKbAssetPreview` Hook：组件级 `Map<assetId, { url, expiresAtMs }>` 缓存 `/kb/assets/:assetId/download-url` 返回的短时效签名地址（提前 30 秒视为过期），配合交集可见/按需请求，避免切片分页切换或诊断面板展开时重复签发，且不持久化至 `localStorage`。 | 备选：每次渲染重新请求或服务端拼裸链。前者浪费请求，后者违反 BR-04 私有资产安全红线。 | 建议采用，待设计评审确认 | 见 §2.3.5 |
| D-07：`GET /kb/tenants/overview` 汇总返回结构 | 将 `getTenantsOverviewPlatform` 返回升级为 `{ summary: { totalKbs, totalDocs, processingDocCount, failedDocCount }, tenants: [...] }`（经核查全仓目前无其他调用方消费该接口）。 | 备选：另开新接口 `/kb/tenants/summary`。代价：管理端多一次 HTTP 往返且与 PRD CHG-02 约定不符。 | 已确认（对齐 PRD CHG-02） | 见 §2.1.3 与 §2.4.3 |
| D-08：Q&A 批量导入 JSON 模板下载路径 | 在 `@lingshu/shared`（`packages/shared/src/kb.ts`）统一导出 `KB_QA_IMPORT_TEMPLATE_ITEMS`（SSOT，与 `KbQaItemInputSchema` 同源并通过单测校验），商家端与管理端 Q&A 批量导入抽屉均采用纯前端 `Blob` 下载 `kb-qa-import-template.json`（零后端接口、零网络往返）。 | 备选：后端新增 `/qa/import-template` 下载接口。代价：多维护双端路由且增加无意义网络开销，模板内容本即静态契约示例。 | 已确认（对齐 2026-12-09 会话补充需求） | 见 §2.2.1、§2.2.5 与 §2.2.6 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次**不新增数据库表、不修改表字段、不生成 Drizzle 迁移 SQL**，完全复用 976 既有表（`knowledge_bases`、`kb_tenant_mounts`、`kb_documents`、`kb_parent_chunks`、`kb_child_chunks`、`kb_chunk_assets`、`kb_chunk_vectors`、`kb_reindex_jobs`、`kb_search_logs`）。

仅在 `@lingshu/shared`（`packages/shared/src/kb.ts`）做以下契约补充：

1. **东八区有效期偏移兼容（CHG-04）**：将 `CreateKbDocumentBodySchema`、`OverrideKbDocumentBodySchema`、`UpdateKbDocumentBodySchema`、`KbQaItemInputSchema`、`UpdateKbChunkBodySchema` 共 5 处的 `effectiveFrom` / `expiresAt` 由 `z.string().datetime().nullable().optional()` 放宽为 `z.string().datetime({ offset: true }).nullable().optional()`。
2. **知识库中文展示标签与状态分类 SSOT**：在 `packages/shared/src/kb.ts` 新增只读映射常量，供双端页面共享，避免 `apps/web-merchant` 与 `apps/web-admin` 重复定义：
   - `KB_SCOPE_LABELS`（`品牌通用` / `门店专属` / `平台官方`）
   - `KB_STATUS_LABELS`（`使用中` / `已发布` / `已归档`）与 `KB_PLATFORM_STATUS_LABELS`（`草稿` / `已发布` / `已归档`）
   - `KB_SOURCE_TYPE_LABELS`（`文件` / `图片` / `纯文本` / `标准 Q&A`）
   - `KB_DOCUMENT_STATUS_LABELS`（7 态中文）与 `KB_DOCUMENT_PROCESSING_STATUSES = ['QUEUED', 'PARSING', 'MODERATION', 'EMBEDDING'] as const`
   - `KB_CHUNK_TYPE_LABELS`（`文本` / `表格` / `图注` / `问答`）
   - `KB_IMAGE_PARSE_MODE_LABELS`（`标准图文理解（推荐）` / `高密票据与合同 OCR`）
   - `KB_REINDEX_STATUS_LABELS`（`排队中` / `重建中` / `已完成` / `失败`）与 `KB_REINDEX_ACTIVE_STATUSES = ['QUEUED', 'RUNNING'] as const`
   - `KB_REINDEX_BILLING_OWNER_LABELS`（`平台承担（免扣租户积分）` / `租户承担`）
3. **切片附件 DTO、跨租户概览/文档 DTO 与 Q&A JSON 导入模板 SSOT**：
   - `KbParentChunkAssetDto`：`{ id: KbChunkAssetId; mediaType: KbAssetMediaType; caption: string | null; pageNo: number | null }`
   - `AdminKbTenantsOverviewDto`：`{ summary: { totalKbs: number; totalDocs: number; processingDocCount: number; failedDocCount: number }; tenants: readonly { tenantId: string; kbCount: number; docCount: number; chunkCount: number; storageBytes: number }[] }`
   - `AdminTenantKbDocItem`：在既有脱敏字段基础上补齐 `tenantName: string | null` 与 `kbName: string | null`（严禁含正文/切片/下载链接）。
   - `KB_QA_IMPORT_TEMPLATE_ITEMS`：只读示例数组（含 2 条真实业务场景示例，覆盖必填 `question`/`answer` 及可选 `similarQuestions`/`effectiveFrom`/`expiresAt` 字段，且单测断言 100% 通过 `KbQaItemInputSchema` 校验），供双端前端生成 `kb-qa-import-template.json` 模板下载。

#### 2.1.2 数据流设计

**1. 商家端 & 管理端文件直传与解析静默轮询主链路**

```mermaid
sequenceDiagram
    participant U as 用户(商家/平台运营)
    participant UI as FileUploader + 抽屉
    participant API as /files/presign & confirm
    participant COS as 对象存储(COS/Mock)
    participant KB as /kb/:kbId/documents
    participant Poll as useKbSilentPolling(4s)

    U->>UI: 拖拽/选择文件(PDF/DOCX/MD/图片)
    UI->>UI: resolveCanonicalMimeType + 大小校验
    UI->>API: POST presign (idempotencyKey)
    API-->>UI: { fileId, uploadUrl, headers }
    UI->>COS: XHR PUT (实时进度条)
    UI->>API: POST /files/:fileId/confirm
    API-->>UI: { status: CONFIRMED }
    U->>UI: 点击提交入库
    UI->>KB: POST documents { storageFileId, duplicatePolicy: 'REJECT', ... }
    alt 正常入库
        KB-->>UI: 201 { status: QUEUED }
        UI->>Poll: 检测到处理中文档 → 启动 4s 静默轮询
        loop 存在非终态文档 & 页面可见
            Poll->>KB: GET documents (无整表 Loading 闪烁)
            KB-->>Poll: 最新状态列表
        end
        Poll->>Poll: 全部到达 READY/FAILED/REJECTED_UNSAFE → 自动停表
    else 命中 409 KB_DUPLICATE_DOCUMENT
        KB-->>UI: 409 { meta: { existingDocumentId, existingDocumentTitle } }
        UI-->>U: 原位提示已有文档标题(COPY-10) + 选项「零停机覆盖已有文档」(免重传) / 「取消」
    else 命中 403/402 算力不足或配额超限
        KB-->>UI: 403/402 KB_QUOTA_EXCEEDED / BILLING_INSUFFICIENT_CREDITS
        UI-->>U: InlineCallout 提示原因 + 直达 /settings/billing
    end
```

**2. 商家端效果洞察 → 高频零命中一键转标准 Q&A 闭环**

1. 进入「效果洞察」Tab，调用 `GET /api/v1/merchant/kb/analytics/overview?days=7|30`，同时复用已加载的知识库列表构建 `kbNameMap: Record<KbId, string>` 用于映射 Top 10 命中文档的所属知识库名称。
2. 点击 Top 10 零命中问题行的「转为标准 Q&A」，弹窗预填 `question = item.querySummary`，目标库下拉**仅过滤当前角色可写的活跃自有库**（通过 `resolveKbUiCapabilities` 过滤：老板为全部 `ACTIVE` 自有库，店长为本门店 `STORE_SCOPED` 库；若无可写库则展示引导去新建）。
3. 提交调用 `POST /api/v1/merchant/kb/:kbId/qa`，强制携带 `sourceChannel: 'zero_hit_convert'`，成功后 `toast.success` 并提供一键跳转「召回测试」Tab 并预填该问题验证。

#### 2.1.3 接口设计

**一、本次新增 / 变更后端接口契约（CHG-02、CHG-03、CHG-04）**

| 端点 | 方法 | 权限与隔离 | 请求 / 查询参数 | 响应结构 | 失败与错误码 |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/admin/kb/platform/:kbId/documents` | `GET` | `admin.kb.read`；强制 `PLATFORM_TENANT_ID` + `scope='PLATFORM_SHARED'` | `KbPaginationQuerySchema`（`page`, `pageSize`, `status?`, `keyword?`） | `ApiResult<PagedResult<KbDocumentRow>>` | 非平台库返回 `404 KB_NOT_FOUND` |
| `/api/v1/admin/kb/platform/:kbId/qa` | `GET` | `admin.kb.read`；强制 `PLATFORM_TENANT_ID` + `scope='PLATFORM_SHARED'` | `KbPaginationQuerySchema`（`page`, `pageSize`） | `ApiResult<PagedResult<KbParentChunkRow>>` | 非平台库返回 `404 KB_NOT_FOUND` |
| `/api/v1/admin/kb/platform/:kbId/chunks/:chunkId` | `PATCH` | `admin.kb.manage`；强制 `PLATFORM_TENANT_ID` + `scope='PLATFORM_SHARED'` | `UpdateKbChunkBodySchema`（仅微调 Q&A 或启停，不走租户算力扣费） | `ApiResult<KbParentChunkRow>` | 非平台库返回 `404`；内容审核不通过 `422 KB_DOCUMENT_UNSAFE` |
| `/api/v1/admin/kb/platform/:kbId/documents/:docId` | `DELETE` | `admin.kb.manage`；强制 `PLATFORM_TENANT_ID` + `scope='PLATFORM_SHARED'` | Path: `kbId`, `docId` | `ApiResult<{ deleted: true; docId }>` | 非平台库或文档不存在返回 `404` |
| `/api/v1/admin/kb/platform/:kbId/documents/:docId/retry` | `POST` | `admin.kb.manage`；强制 `PLATFORM_TENANT_ID` + `scope='PLATFORM_SHARED'` | Path: `kbId`, `docId` | `ApiResult<KbDocumentRow>` | 非 `FAILED` 态返回 `409 RESOURCE_CONFLICT` |
| `/api/v1/admin/kb/tenants/overview`（扩展） | `GET` | `admin.kb.read`；跨租户只读聚合 | 无 | `ApiResult<AdminKbTenantsOverviewDto>`（含 `summary` + `tenants`） | — |
| `/api/v1/admin/kb/tenants/documents`（扩展） | `GET` | `admin.kb.read`；跨租户只读脱敏 | `AdminListTenantKbDocsQuerySchema`（新增 `keyword?` 支持租户名称模糊或租户 ID 精确筛选，保留 `tenantId?`） | `ApiResult<PagedResult<AdminTenantKbDocItem>>`（每项补齐 `tenantName`、`kbName` 脱敏元信息） | — |
| `/api/v1/admin/files/presign`（新增） | `POST` | `admin.kb.manage`；强制 `PLATFORM_TENANT_ID`；白名单仅放行 `kb/document`、`kb/image` | `PresignBodySchema`（复用商家端字段） | `ApiResult<PresignFileResult>` | 非白名单场景返回 `403 AUTH_FORBIDDEN`（复用 `AppError.forbidden`）；超限返回 `422 FILE_POLICY_VIOLATION` |
| `/api/v1/admin/files/:fileId/confirm`（新增） | `POST` | `admin.kb.manage`；强制 `PLATFORM_TENANT_ID` | Path: `fileId` | `ApiResult<ConfirmFileResult>` | 文件不存在返回 `404`；校验失败 `422` |
| `/api/v1/merchant/kb/:kbId/documents`（扩展） | `GET` | 既有 `authRead` | 新增生效 `keyword`（标题模糊搜索） | 既有 `PagedResult<KbDocumentRow>` | 既有不变 |
| `/api/v1/merchant/kb/:kbId/documents/:docId/chunks`（扩展） | `GET` | 既有 `authRead` | 既有 `page`, `pageSize` | `PagedResult<KbParentChunkRow & { assets: KbParentChunkAssetDto[] }>` | 既有不变 |

**二、直接复用的既有端点（不修改）**

- **商家端（23 端点，见 `apps/api/src/modules/kb/merchant-kb.routes.ts`）**：`/kb`（GET/POST/PATCH/DELETE）、`/kb/platform-catalog`（GET + mount/unmount）、`/kb/:kbId/documents`（GET/POST/override/PATCH/retry/download-url/DELETE）、`/kb/:kbId/qa`（GET/POST/export）、`/kb/:kbId/documents/:docId/chunks`（GET）、`/kb/:kbId/chunks/:chunkId`（PATCH）、`/kb/assets/:assetId/download-url`（GET）、`/kb/sandbox/search`（POST）、`/kb/analytics/overview`（GET）。
- **管理端既有（10 端点，见 `apps/api/src/modules/kb/admin-kb.routes.ts`）**：`/kb/platform`（GET/POST/PATCH/documents POST/qa POST）、`/kb/tenants/documents`（GET）、`/kb/tenants/:tenantId/documents/:docId/retry`（POST）、`/kb/:kbId/reindex`（POST）、`/kb/:kbId/reindex-jobs`（GET）。
- **管理端模型网关复用**：`GET /api/v1/admin/model-gateway/models?status=ACTIVE&modelType=embedding`（供 Re-index 抽屉下拉选择已启用向量模型，与固定默认项 `embedding.default` 合并）。

---

### 2.2 分模块详细设计

#### 2.2.1 `packages/shared`（契约与中文映射 SSOT）

- **修改文件**：`packages/shared/src/kb.ts`
- **变更内容**：
  1. 5 处 `effectiveFrom` / `expiresAt` 改为 `z.string().datetime({ offset: true }).nullable().optional()`（CHG-04）。
  2. 新增 PRD §8 枚举的中文展示名常量与处理中状态常量集合（`KB_SCOPE_LABELS`、`KB_DOCUMENT_STATUS_LABELS`、`KB_DOCUMENT_PROCESSING_STATUSES`、`KB_REINDEX_ACTIVE_STATUSES` 等）。
  3. 新增 `KbParentChunkAssetDto`、`AdminKbTenantsOverviewDto`、`AdminTenantKbDocItem` 类型导出与 `KB_QA_IMPORT_TEMPLATE_ITEMS` 模板常量；`AdminListTenantKbDocsQuerySchema` 新增可选 `keyword`（按租户名称模糊或租户 ID 精确筛选，保留 `tenantId` 向后兼容）。

#### 2.2.2 `packages/core-domains/file` 与 `apps/api/src/modules/file`（CHG-03）

- **修改文件**：
  - `packages/core-domains/src/file/file-scene-policy.registry.ts`：`FileScenePolicy` 新增 `readonly requiredPermissions?: readonly PermissionCode[];`。
  - `packages/core-domains/src/file/file.service.ts`：`presignUpload` 中权限检查改为：若 `policy.requiredPermissions?.length` 非空，则使用 `hasPermission(ctx.role, p)` 满足任一即放行，否则抛 `AppError.forbidden('当前角色无权上传该场景文件')`；若未配置 `requiredPermissions` 但配置了 `requiredPermission`，沿用原有 `assertPermission`。
  - `apps/api/src/app.ts`：
    1. 将 `kb/document` 与 `kb/image` 的策略由 `requiredPermission: 'kb.manage'` 升级为 `requiredPermissions: ['kb.manage', 'admin.kb.manage']`。
    2. 在 `adminApp` 作用域下注册 `registerAdminFileRoutes(adminApp, { fileService: fileCenter.fileService, guards })`。
  - `apps/api/src/modules/file/public-mock-storage.routes.ts`：将本地 Mock 上传体上限 `MOCK_UPLOAD_BODY_LIMIT` 由 `15 * 1024 * 1024` 放宽至 `52 * 1024 * 1024`（仅在 `TENCENT_COS_MODE === 'mock' && NODE_ENV !== 'production'` 下生效），避免本地联调 20MB 图片或 50MB 文档直接报 413。
- **新增文件**：
  - `apps/api/src/modules/file/admin-file.routes.ts`：挂载 `/files/presign` 与 `/files/:fileId/confirm`，使用 `guards.requireAdminAuth({ permission: 'admin.kb.manage' })`，强制校验 `bizDomain === 'kb' && (bizScene === 'document' || bizScene === 'image')` 白名单（越界复用 `AppError.forbidden` 返回 `403 AUTH_FORBIDDEN`，不新增冗余错误码），构造 `platformCtx`（`tenantId: PLATFORM_TENANT_ID, role: 'platform_admin'`）委托给 `fileService`。

#### 2.2.3 `packages/db`、`packages/kb` 与 `apps/api/src/modules/kb`（CHG-02 & CHG-04）

- **修改文件**：
  - `packages/db/src/repositories/kb-document.repository.ts`：
    1. `listDocuments` 参数新增 `keyword?: string`，当 `keyword?.trim()` 非空时转义 `%`、`_`、`\` 后叠加 `ilike(kbDocuments.title, `%${escaped}%`)`。
    2. 既有 `listAssetsByParentIds(tx, tenantId, parentIds)`（见 `kb-document.repository.ts:637-650`，已按 `asc(kbChunkAssets.sortOrder)` 排序且空数组早返回）直接复用，不重复新增。
  - `packages/db/src/repositories/kb.repository.ts`：
    1. `getTenantsOverviewPlatform(tx: PlatformTx)` 增加一次针对 `kb_documents`（`isNull(deletedAt)`）的聚合查询：`count(*) filter (where status in ('QUEUED','PARSING','MODERATION','EMBEDDING'))` 与 `count(*) filter (where status = 'FAILED')` 及总文档数，连同各租户明细一并返回 `{ summary, tenants }`。
    2. `listDocumentsPlatform(tx: PlatformTx, filter)` 在 **`count(*)` 与 `items` 两次查询中均显式 `leftJoin(tenants, eq(kbDocuments.tenantId, tenants.id))`**（避免仅在 `items` 联表导致 `count(*)` 报 `missing FROM-clause entry for table "tenants"`），并在 `items` 查询同步 `leftJoin(knowledgeBases, eq(kbDocuments.kbId, knowledgeBases.id))` 补齐 `tenantName: string | null`、`kbName: string | null` 脱敏元信息；当 `filter.keyword?.trim()` 非空时先经 `escapeLikePattern` 转义 `%`/`_`/`\` 再叠加 `or(ilike(tenants.name, pattern), eq(kbDocuments.tenantId, trimmed))`（严禁返回切片原文）。
  - `packages/kb/src/services/kb-management.service.ts`：
    1. `listDocuments` 透传 `query.keyword`。
    2. `listDocChunks` 查出当前页父切片后，直接调用既有 `kbDocumentRepository.listAssetsByParentIds` 并按 `parentChunkId` 组装 `assets: KbParentChunkAssetDto[]`（零 N+1）。
    3. 新增公开方法 `assertPlatformSharedKb(kbId: KbId): Promise<KnowledgeBaseRow>`：在 `PLATFORM_TENANT_ID` 租户事务内查询知识库并显式校验 `kb && kb.scope === 'PLATFORM_SHARED'`，否则抛 `404 KB_NOT_FOUND`。
    4. `listTenantDocumentsAdmin` 透传 `keyword` 并在脱敏返回项中附带 `tenantName` 与 `kbName`。
  - `apps/api/src/modules/kb/admin-kb.routes.ts`：
    - 补齐 5 个薄路由（`GET /kb/platform/:kbId/documents`、`GET /kb/platform/:kbId/qa`、`PATCH /kb/platform/:kbId/chunks/:chunkId`、`DELETE /kb/platform/:kbId/documents/:docId`、`POST /kb/platform/:kbId/documents/:docId/retry`），每个路由先调用 `await deps.kbManagementService.assertPlatformSharedKb(kbId)`，再复用统一 `buildPlatformCtx(req)` 委托 `KbManagementService`。

#### 2.2.4 `packages/ui`（零新增导出，最小兼容增强）

- **修改文件**：`packages/ui/src/file-uploader.tsx`（及同步补充单测 `packages/ui/src/file-uploader.test.tsx`）
- **变更内容**：
  1. 扩展 `MIME_SHORT` 补充 `image/webp`（WEBP）、`application/vnd.openxmlformats-officedocument.wordprocessingml.document`（DOCX）、`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`（XLSX）、`text/csv`（CSV）、`text/markdown`（MD）、`text/plain`（TXT）。
  2. 在 `rejectReason` 中引入扩展名兜底映射（当 `file.type` 为空或为浏览器历史别名如 `application/vnd.ms-excel` 对 `.csv` 时，按小写扩展名推导出规范 MIME 再匹配 `accept`），确保 Windows/macOS 下 `.md`、`.csv`、`.docx`、`.xlsx` 拖拽与选择均不会误报格式不符。
  3. 将 `FileRow` 中的 `isPdfFile` 替换为正向图片白名单 `isImageFile(file)`（仅 `image/png`、`image/jpeg`、`image/jpg`、`image/webp` 或对应扩展名渲染 `<img>` 缩略图预览与过期刷新条，避免 `.md`/`.docx`/`.xlsx`/`.csv`/`.txt` 将文档链接塞入 `<img>` 导致裂图报错）；非图片文件的预览按钮文案改为「查看文件」；并将 `FileUploaderProps.onPreview` 改为可选（未传时隐藏预览按钮，供无 `/download-url` 端点的管理端直传场景使用）。
- **门禁核对**：不新增 `packages/ui/src/index.tsx` 导出符号，不触碰 U5 画廊缺失风险；原有 KYB/合规上传调用方行为 100% 兼容。

#### 2.2.5 `apps/web-merchant`（商家端 `/knowledge` 完整工作台）

- **路由与文案清理（CHG-01）**：
  - `apps/web-merchant/src/router/routes.tsx`：将 `knowledge` 路由的 `description` 更新为 `COPY-01`（`维护品牌资料、门店知识、标准 Q&A 与平台行业库，为数字员工提供精准检索依据。`），移除包含“违禁词清单”的 `capabilities`。
  - `apps/web-merchant/src/App.tsx`：将 `knowledge` 从 `placeholderPrimaryRoutes` 排除，挂载 `<MerchantRouteGuard requiredPermissions={['kb.manage']}><MerchantKnowledgePage /></MerchantRouteGuard>`。
- **上传 Hook 最小修复**：
  - `apps/web-merchant/src/hooks/use-file-upload.ts`：`presign` 传参使用 `resolveCanonicalMimeType(file)`；`mapFileUploadError` 对 `FILE_POLICY_VIOLATION` 优先返回后端 `err.message`；同步修正 `parseXhrError` 在 `413` 时的硬编码文案为「文件超过服务器单次上传上限，请压缩后重试」（不再硬编码 “10 MB”）。
- **页面与子模块目录结构（严格遵守单文件 ≤ 300 行）**：
  ```text
  apps/web-merchant/src/
    api/
      kb-api.ts                         # 23 个商家端 KB 端点封装 + DTO 类型
    pages/knowledge/
      kb-permissions.ts                 # 纯函数：单/多店自适应、角色读写边界、可写库过滤、MIME 规范化
      use-kb-polling.ts                 # 4s 静默轮询 Hook（可见性感知 + 防并发重入）
      use-kb-asset-preview.ts           # 受控签名图片 URL 组件级缓存 Hook
      MerchantKnowledgePage.tsx         # 顶层壳：PageContainer + UnderlineTabs (4 Tab) + 共享库列表状态
      components/
        KbSidebarList.tsx               # 左栏 260px：分组（品牌通用/门店专属/已挂载平台库）+ 轻量操作菜单
        KbFormModal.tsx                 # 新建/编辑知识库弹窗（单店老板自动隐藏选店；店长锁定本店）
        KbDocumentsPanel.tsx            # 右栏文档视图：筛选条 + 唯一主按钮 + DataTable(sticky left/right) + 4s 轮询
        KbUploadDrawer.tsx              # 640px 抽屉：上传文件/图片/纯文本 & 零停机覆盖（不常驻重复策略，仅 409 按需弹出覆盖确认）+ 算力降级提示
        KbDocMetaModal.tsx              # 编辑文档标题与有效期（DateRange → +08:00 ISO）
        KbChunksDrawer.tsx              # 640px 抽屉：父切片分页 + 内嵌图缩略/灯箱 + 自有库原位微调/启停（平台/只读库隐藏）
        KbQaPanel.tsx                   # 右栏 Q&A 视图：列表 + 启停 + 导出 JSON/CSV + 640px 批量/单条录入抽屉
        KbPlatformCatalogTab.tsx        # Tab 2：平台行业库目录卡片 + 老板一键挂载/卸载（店长只读轻提示）
        KbSandboxTab.tsx                # Tab 3：召回测试参数区 + 耗时/高置信标记 + 匹配度定性/人话命中依据 + 带图溯源 + 「为什么找到这条？」(含原文子片段/归因/微调与转 Q&A)
        KbAnalyticsTab.tsx              # Tab 4：7/30 天 4 张 StatCard + Top 10 零命中/命中双栏 + 一键转标准 Q&A 弹窗
  ```
- **关键交互与异常降级细节**：
  - **同屏唯一主操作（NFR-02）**：页头右侧不放 `primary` 按钮；左栏顶部「新建知识库」用 `variant="secondary"`；右栏当前视图核心动作（「上传资料」或「新增 Q&A」）为 `variant="primary"`；召回测试「开始测试」为 `variant="primary"`；空态无库时「新建首个知识库」为 `variant="primary"`。
  - **算力与配额降级（BR-04 / COPY-06）**：统一拦截错误码 `KB_QUOTA_EXCEEDED`、`BILLING_INSUFFICIENT_CREDITS`、`TENANT_FROZEN_READONLY`、`CREDIT_ACCOUNT_FROZEN` 或 `action ∈ {'TOPUP_CREDITS', 'UPGRADE_PLAN'}`，原位渲染 `InlineCallout` 附带 `前往订阅与账本`（跳转 `/settings/billing`）。
  - **重复文档 409 按需弹出与原位恢复（COPY-10）**：`KbUploadDrawer` 表单**不常驻**「重复文件处理」下拉框，默认以 `duplicatePolicy: 'REJECT'` 提交；仅当捕获 `409 KB_DUPLICATE_DOCUMENT` 时，读取 `err.meta?.existingDocumentId` 与 `err.meta?.existingDocumentTitle`，弹出确认弹窗（`AlertDialog`/`Modal`）提示已有文档标题并提供「零停机覆盖已有文档」与「取消，保留原文档」按钮，点击覆盖后复用已上传 `storageFileId` 以 `duplicatePolicy: 'OVERWRITE'` 秒级重提（无需用户重传 COS 文件）。
  - **召回测试业务化交付与纠偏边界（FR-07 / 评审 P1-5）**：
    - `KbSandboxTab` 严禁向商家暴露向量分、全文分、RRF、重排分等原始算法分值；前端纯函数将 `score` 映射为定性标签（`≥0.80` 高度匹配 / `0.50~0.79` 相关参考 / `<0.50` 弱相关），将 `chunkType`、`debug.storeBoosted`、`debug.ftsScore`、`debug.vectorScore` 映射为人话命中依据胶囊；折叠区「为什么找到这条？」展示 `debug.matchedChildSnippet`、自然语言归因总结及「微调该片段」「转为标准 Q&A」快捷纠偏入口。
    - **权限守卫**：通过父级已加载的知识库列表按 `hit.kbId` 查找元数据并调用 `canWriteKb(roleCtx, kb)`，仅对当前角色可写自有库展示「微调该片段」（`PLATFORM_SHARED` 平台库及店长视角下的 `TENANT_GLOBAL` 品牌通用库一律隐藏，防止误触 403）。
    - **按切片类型分流编辑（防 QA 静默丢修改且扣费）**：核查 `kb-management.service.ts:656-662`，后端对 `chunkType === 'QA'` 会按 `qaQuestion`/`qaAnswer` 重拼正文并忽略 `body.content`（但提交 `content` 仍会触发 `kb.ingest` 扣费）。因此：`hit.chunkType !== 'QA'`（文本/表格/图注）支持原位微调并提交 `{ content }` 至 `PATCH /kb/:kbId/chunks/:parentChunkId`；`hit.chunkType === 'QA'` **严禁提交 `{ content }`**，点击「微调该片段」直接切换至 Tab 1 选中 `hit.kbId` 的「标准 Q&A」子视图进行完整表单编辑（提交 `qaQuestion`/`qaSimilarQuestions`/`qaAnswer`）。
    - **「转为标准 Q&A」**：弹窗预填 `question = 当前测试提问`、`answer = hit.content`，目标库下拉复用 `canWriteKb` 仅展示可写自有库，提交固定携带 `sourceChannel: 'manual_upload'`（不与 Tab 4 的 `zero_hit_convert` 混用）。
  - **Q&A 批量 JSON 导入模板下载与导出下载（D-08）**：
    - 在 `KbQaPanel` 的 640px 批量录入抽屉 JSON 导入区，提供 `variant="text"` 按钮「下载 JSON 模板」，基于 `@lingshu/shared` 的 `KB_QA_IMPORT_TEMPLATE_ITEMS` 生成格式化 UTF-8 `Blob` 下载 `kb-qa-import-template.json`（零后端请求）；同时支持上传 `.json` 文件或直接粘贴 JSON，提交前逐条用 `KbQaItemInputSchema` 做前端校验并给出行号级可读错误提示（上限 500 条）。
    - 导出调用 `GET /api/v1/merchant/kb/:kbId/qa/export?format=json|csv` 时使用 `fetch(..., { credentials: 'include' })` 读取 `Blob` 触发浏览器下载，避免 `merchantFetch` 尝试按 JSON 解析 CSV 文本。

#### 2.2.6 `apps/web-admin`（管理端 `/kb` 运营台）

- **导航与路由注册（FR-09）**：
  - `apps/web-admin/src/router/routes.tsx`：在 `ai-runtime`（「AI 能力与运行」）分组下紧邻 `llm-gateway` 新增：
    - `id: 'kb'`、`label: '知识库'`、`path: '/kb'`、`description: COPY-02`、`icon: <BookOpen className="h-4 w-4" strokeWidth={1.75} />`、`requiredPermissions: ['admin.kb.read']`、`implemented: true`。
  - `apps/web-admin/src/App.tsx`：注册 `/kb` 路由并包裹 `<AdminRouteGuard requiredPermissions={['admin.kb.read']}><AdminKbPage /></AdminRouteGuard>`。
- **页面与子模块目录结构**：
  ```text
  apps/web-admin/src/
    api/
      kb-api.ts                         # 15 个管理端 KB 端点封装（10 既有 + 5 新增）
      file-api.ts                       # 管理端受控文件直传 API（presign / confirm）
    hooks/
      use-admin-file-upload.ts          # 管理端直传 Hook（复用 XHR 进度 + MIME 规范化；本地 ObjectURL 预览）
    pages/kb/
      AdminKbPage.tsx                   # 顶层壳：PageContainer + UnderlineTabs (2 Tab) + admin.kb.manage 写权限判断
      components/
        AdminPlatformKbTab.tsx          # Tab 1：左栏官方库列表 + 状态切换（草稿/已发布/已归档）+ 右栏文档/Q&A 与上传/微调
        AdminPlatformUploadDrawer.tsx   # 640px 抽屉：上传官方文档/图片/纯文本 & 批量录入 Q&A
        AdminTenantOpsTab.tsx           # Tab 2：COPY-07 隐私声明 + 4 张脱敏 StatCard + 筛选条 + 跨租户脱敏文档 DataTable
        AdminReindexDrawer.tsx          # 640px 抽屉：模型网关 EMBEDDING 模型下拉 + 维度 + 计费归属（默认 PLATFORM）+ 任务历史表(4s 轮询)
  ```
- **隐私红线与写权限守卫（BR-06 / BR-07）**：
  - 从 `useAdminSession()` 读取 `permissions.includes('admin.kb.manage')` 作为 `canManage`；无写权限时隐藏或禁用全部写操作按钮并给出提示。
  - Tab 2 顶部常驻 `InlineCallout` 展示 `COPY-07`；筛选条支持按**租户名称或租户 ID**与状态筛选；表格列严格限定为：租户（主行 `tenantName`，当 `tenantName` 为空时若 `tenantId === PLATFORM_TENANT_ID` 兜底显示「平台官方」否则显示「未知租户」+ 次行等宽 `tenantId`）、知识库（主行 `kbName ?? '未命名知识库'` + 次行等宽 `kbId`）、文档标题、来源类型、状态、文件大小/页数、错误码与脱敏摘要、更新时间、操作列（`sticky: 'right'`，仅「重试」与「重建索引」），绝无查看原文/切片/下载入口。
  - `AdminPlatformUploadDrawer` 批量录入官方库 Q&A 的 JSON 模式复用 `@lingshu/shared` 的 `KB_QA_IMPORT_TEMPLATE_ITEMS`，同样提供 `variant="text"`「下载 JSON 模板」按钮（下载 `kb-qa-import-template.json`）、支持上传 `.json` 文件或粘贴文本，并在提交前做 `KbQaItemInputSchema` 校验。
  - `AdminReindexDrawer` 加载 `modelGatewayApi.listModels({ status: 'ACTIVE', modelType: 'embedding' })`，将 `embedding.default`（系统默认路由）置顶，选中具体模型时读取 `model.configJson.defaultDimensions ?? 1024` 作为默认维度，并按 `model.configJson.supportedDimensions`（回退 `[1024, 1536]`）动态渲染可选维度。`billingOwner` 默认 `'PLATFORM'`；切换 `'TENANT'` 时展示醒目 `InlineCallout` 警示将扣除租户算力积分。

---

### 2.3 供评审的代码设计（for review check）

> 以下代码均为**设计示意片段（未写入生产源码，未运行测试）**，用于评审关键权限隔离、多租户防线、批量查询零 N+1、状态轮询与边界逻辑。外围 UI 表单样板已省略。

#### 2.3.1 `FileScenePolicy` 多权限扩展与管理端受控直传（CHG-03）

- **目标文件**：`packages/core-domains/src/file/file.service.ts`、`apps/api/src/modules/file/admin-file.routes.ts`
- **审查重点**：是否保持既有 `requiredPermission` 100% 向后兼容？管理端直传路由是否严格限制在 `PLATFORM_TENANT_ID` 与 `kb/document|image` 白名单内？

```ts
// [设计示意] packages/core-domains/src/file/file.service.ts — presignUpload 权限校验变更
if (policy.requiredPermissions && policy.requiredPermissions.length > 0) {
  const allowed = policy.requiredPermissions.some((perm) => hasPermission(ctx.role, perm));
  if (!allowed) {
    throw AppError.forbidden(`当前角色无权上传场景 ${policy.bizDomain}/${policy.bizScene} 的文件`);
  }
} else if (policy.requiredPermission) {
  assertPermission({ role: ctx.role }, policy.requiredPermission);
}
```

```ts
// [设计示意] apps/api/src/modules/file/admin-file.routes.ts（拟新增）
const ADMIN_ALLOWED_KB_SCENES = new Set(['kb:document', 'kb:image']);

export function registerAdminFileRoutes(
  app: FastifyInstance,
  deps: { fileService: FileService; guards: AuthGuards },
): void {
  const kbManage = deps.guards.requireAdminAuth({ permission: 'admin.kb.manage' });

  const buildPlatformCtx = (req: FastifyRequest): TenantContext => ({
    traceId: req.traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: req.tenantContext!.userId,
    role: 'platform_admin',
  });

  app.post('/files/presign', { preHandler: [kbManage] }, async (req) => {
    const body = PresignBodySchema.parse(req.body);
    const key = `${body.bizDomain.toLowerCase()}:${body.bizScene.toLowerCase()}`;
    if (!ADMIN_ALLOWED_KB_SCENES.has(key)) {
      throw AppError.forbidden('管理端仅允许直传平台官方行业知识库文档或图片');
    }
    const data = await deps.fileService.presignUpload(buildPlatformCtx(req), body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/files/:fileId/confirm', { preHandler: [kbManage] }, async (req) => {
    const { fileId } = z.object({ fileId: FileIdSchema }).parse(req.params);
    const data = await deps.fileService.confirmUpload(buildPlatformCtx(req), fileId);
    return ApiResult.ok(data, req.traceId);
  });
}
```

#### 2.3.2 平台官方库越权隔离与切片批量关联资产（CHG-02 / CHG-04）

- **目标文件**：`packages/db/src/repositories/kb-document.repository.ts`、`packages/kb/src/services/kb-management.service.ts`、`apps/api/src/modules/kb/admin-kb.routes.ts`
- **审查重点**：
  1. `listDocChunks` 单次批量查询 `assets`，零 N+1；
  2. `listDocuments` 的 `keyword` 转义通配符防全表模糊误匹配；
  3. 管理端 5 个薄路由仅操作 `PLATFORM_TENANT_ID` 下 `scope === 'PLATFORM_SHARED'` 的库，传租户 `kbId` 必抛 404。

```ts
// [设计示意] packages/db/src/repositories/kb-document.repository.ts
function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// listDocuments 内新增 keyword 条件：
if (filter.keyword?.trim()) {
  const pattern = `%${escapeLikePattern(filter.keyword.trim())}%`;
  conds.push(ilike(kbDocuments.title, pattern));
}

// 批量查询父切片关联资产：直接复用既有 kbDocumentRepository.listAssetsByParentIds(tx, tenantId, parentIds)
// （见 packages/db/src/repositories/kb-document.repository.ts:637-650，已按 asc(kbChunkAssets.sortOrder) 排序，不重复新增）
```

```ts
// [设计示意] packages/kb/src/services/kb-management.service.ts — 平台官方库作用域显式断言 & listDocChunks 批量组装 assets
async assertPlatformSharedKb(kbId: KbId): Promise<KnowledgeBaseRow> {
  const kb = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
    kbRepository.findById(tx, PLATFORM_TENANT_ID, kbId),
  );
  if (!kb || kb.scope !== 'PLATFORM_SHARED') {
    throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '平台知识库不存在' });
  }
  return kb;
}

// [设计示意] apps/api/src/modules/kb/admin-kb.routes.ts — 5 个平台库薄路由统一前置断言
app.get('/kb/platform/:kbId/documents', { preHandler: [kbRead] }, async (req) => {
  const { kbId } = KbIdParamSchema.parse(req.params);
  await deps.kbManagementService.assertPlatformSharedKb(kbId);
  const query = KbPaginationQuerySchema.parse(req.query);
  const data = await deps.kbManagementService.listDocuments(buildPlatformCtx(req), kbId, query);
  return ApiResult.ok(data, req.traceId);
});
// 其余 4 路由（GET /qa、PATCH /chunks/:chunkId、DELETE /documents/:docId、POST /documents/:docId/retry）同构前置调用 assertPlatformSharedKb(kbId)

// listDocChunks 批量组装 assets（复用既有 listAssetsByParentIds）
async listDocChunks(ctx: TenantContext, kbId: KbId, docId: KbDocumentId, page: number, pageSize: number) {
  const kb = await this.getKbDetail(ctx, kbId);
  const targetTenantId = kb.tenantId as TenantId;
  return withTenantTransaction(deps.db, targetTenantId, async (tx) => {
    const doc = await kbDocumentRepository.findDocumentById(tx, targetTenantId, docId);
    if (!doc || doc.kbId !== kbId) {
      throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
    }
    const ver = doc.activeVersion > 0 ? doc.activeVersion : doc.latestVersion;
    const { items, total } = await kbDocumentRepository.listParentChunksByDoc(
      tx, targetTenantId, docId, ver, page, pageSize,
    );
    const assets = await kbDocumentRepository.listAssetsByParentIds(
      tx, targetTenantId, items.map((c) => c.id as KbParentChunkId),
    );
    const assetMap = new Map<string, KbParentChunkAssetDto[]>();
    for (const a of assets) {
      const list = assetMap.get(a.parentChunkId) ?? [];
      list.push({ id: a.id as KbChunkAssetId, mediaType: a.mediaType, caption: a.caption, pageNo: a.pageNo });
      assetMap.set(a.parentChunkId, list);
    }
    return {
      total,
      items: items.map((c) => ({ ...c, assets: assetMap.get(c.id) ?? [] })),
    };
  });
}
```

#### 2.3.3 跨租户脱敏健康聚合查询（CHG-02）

- **目标文件**：`packages/db/src/repositories/kb.repository.ts`
- **审查重点**：使用 `PlatformTx` 品牌类型，仅做计数聚合，绝不触碰任何正文表。

```ts
// [设计示意] packages/db/src/repositories/kb.repository.ts — getTenantsOverviewPlatform
async getTenantsOverviewPlatform(tx: PlatformTx): Promise<AdminKbTenantsOverviewDto> {
  const [tenantRows, docSummaryRows] = await Promise.all([
    tx
      .select({
        tenantId: knowledgeBases.tenantId,
        kbCount: sql<number>`count(*)::int`,
        docCount: sql<number>`coalesce(sum(${knowledgeBases.docCount}), 0)::int`,
        chunkCount: sql<number>`coalesce(sum(${knowledgeBases.chunkCount}), 0)::int`,
        storageBytes: sql<number>`coalesce(sum(${knowledgeBases.storageBytes}), 0)::bigint`,
      })
      .from(knowledgeBases)
      .where(isNull(knowledgeBases.deletedAt))
      .groupBy(knowledgeBases.tenantId),
    tx
      .select({
        totalDocs: sql<number>`count(*)::int`,
        processingDocCount: sql<number>`count(*) filter (where ${kbDocuments.status} in ('QUEUED','PARSING','MODERATION','EMBEDDING'))::int`,
        failedDocCount: sql<number>`count(*) filter (where ${kbDocuments.status} = 'FAILED')::int`,
      })
      .from(kbDocuments)
      .where(isNull(kbDocuments.deletedAt)),
  ]);

  const tenants = tenantRows.map((r) => ({ ...r, storageBytes: Number(r.storageBytes) }));
  const totalKbs = tenants.reduce((sum, t) => sum + t.kbCount, 0);
  const docRow = docSummaryRows[0];
  return {
    summary: {
      totalKbs,
      totalDocs: docRow?.totalDocs ?? 0,
      processingDocCount: docRow?.processingDocCount ?? 0,
      failedDocCount: docRow?.failedDocCount ?? 0,
    },
    tenants,
  };
}

// [设计示意] packages/db/src/repositories/kb.repository.ts — listDocumentsPlatform（P1-6：count 与 items 同步 leftJoin）
async listDocumentsPlatform(
  tx: PlatformTx,
  filter: { tenantId?: TenantId; keyword?: string; status?: KbDocumentStatus; page: number; pageSize: number },
): Promise<{ items: Array<KbDocumentRow & { tenantName: string | null; kbName: string | null }>; total: number }> {
  const conds = [isNull(kbDocuments.deletedAt)];
  if (filter.tenantId) conds.push(eq(kbDocuments.tenantId, filter.tenantId));
  if (filter.status) conds.push(eq(kbDocuments.status, filter.status));
  const trimmed = filter.keyword?.trim();
  if (trimmed) {
    const pattern = `%${escapeLikePattern(trimmed)}%`;
    conds.push(or(ilike(tenants.name, pattern), eq(kbDocuments.tenantId, trimmed))!);
  }
  const whereClause = and(...conds);

  const [cnt] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(kbDocuments)
    .leftJoin(tenants, eq(kbDocuments.tenantId, tenants.id))
    .where(whereClause);

  const rows = await tx
    .select({
      doc: kbDocuments,
      tenantName: tenants.name,
      kbName: knowledgeBases.name,
    })
    .from(kbDocuments)
    .leftJoin(tenants, eq(kbDocuments.tenantId, tenants.id))
    .leftJoin(knowledgeBases, eq(kbDocuments.kbId, knowledgeBases.id))
    .where(whereClause)
    .orderBy(desc(kbDocuments.updatedAt))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);

  return {
    items: rows.map((r) => ({ ...r.doc, tenantName: r.tenantName ?? null, kbName: r.kbName ?? null })),
    total: cnt?.total ?? 0,
  };
}
```

#### 2.3.4 商家端角色权限与单/多店自适应纯函数 + 静默轮询 Hook

- **目标文件**：`apps/web-merchant/src/pages/knowledge/kb-permissions.ts`、`apps/web-merchant/src/pages/knowledge/use-kb-polling.ts`
- **审查重点**：与 976 后端 `assertCanWriteKb` / `createMerchantKb` / `mountPlatformKb` 完全同构，防止店长在界面看到可点按钮却触发 403。

```ts
// [设计示意] apps/web-merchant/src/pages/knowledge/kb-permissions.ts
export interface KbRoleContext {
  readonly role: MerchantRole;
  readonly currentStoreId: StoreId | null;
  readonly storeCount: number;
}

export function canWriteKb(ctx: KbRoleContext, kb: { scope: KbScope; storeId: string | null }): boolean {
  if (kb.scope === 'PLATFORM_SHARED') return false;
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager') {
    return kb.scope === 'STORE_SCOPED' && Boolean(ctx.currentStoreId && kb.storeId === ctx.currentStoreId);
  }
  return false;
}

export function getReadOnlyReason(ctx: KbRoleContext, kb: { scope: KbScope }): 'PLATFORM' | 'BRAND_FOR_MANAGER' | null {
  if (kb.scope === 'PLATFORM_SHARED') return 'PLATFORM';
  if (ctx.role === 'store_manager' && kb.scope === 'TENANT_GLOBAL') return 'BRAND_FOR_MANAGER';
  return null;
}

export function shouldCollapseStoreGroup(ctx: KbRoleContext): boolean {
  // 单店老板默认折叠「门店专属」分组（BR-01）；店长始终展示本门店专属分组
  return ctx.role === 'tenant_owner' && ctx.storeCount <= 1;
}

export function canMountPlatformCatalog(role: MerchantRole): boolean {
  return role === 'tenant_owner';
}
```

```ts
// [设计示意] apps/web-merchant/src/pages/knowledge/use-kb-polling.ts
export function useKbSilentPolling(enabled: boolean, onTick: () => Promise<void>, intervalMs = 4000): void {
  const tickRef = useRef(onTick);
  tickRef.current = onTick;

  useEffect(() => {
    if (!enabled) return;
    let inFlight = false;
    let disposed = false;

    const run = async () => {
      if (disposed || inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        await tickRef.current();
      } catch {
        // 静默轮询失败不弹 toast 打断用户
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void run();
    }, intervalMs);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs]);
}
```

#### 2.3.5 通用安全扩展名 → 规范 MIME 映射（D-04）

- **目标文件**：`packages/ui/src/file-uploader.tsx`（及前端上传 Hook 复用）
- **审查重点**：解决 Windows 浏览器对 `.md` / `.csv` / `.docx` 返回空 `file.type` 导致前端误拒或后端 `PresignBodySchema` 校验失败。

```ts
// [设计示意] 安全扩展名兜底映射表
const EXT_TO_MIME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export function resolveCanonicalMimeType(file: Pick<File, 'name' | 'type'>): string {
  const raw = file.type.trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream' && raw !== 'application/vnd.ms-excel') {
    return raw;
  }
  const dot = file.name.lastIndexOf('.');
  if (dot > 0 && dot < file.name.length - 1) {
    const ext = file.name.slice(dot + 1).toLowerCase();
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  }
  return raw || 'application/octet-stream';
}
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| R-01：管理端平台库薄路由被传入租户私域 `kbId` / `docId` / `chunkId` | 破坏管理端隐私红线（BR-06），泄露租户私域原文或误删租户资料 | 全部 5 个薄路由强制使用 `PLATFORM_TENANT_ID` 租户事务，并在读写前核验 `kb.scope === 'PLATFORM_SHARED'`；越权直接 404 | PG + Redis 真机集成测试显式构造跨租户越权请求断言 404（AC-09 / NFR-04） |
| R-02：Windows 浏览器上传 `.md` / `.csv` 时 `file.type` 为空或为 `vnd.ms-excel` | 前端 `FileUploader` 拒绝选择或后端 `presign` 报 400/422 | `FileUploader` 与双端上传 Hook 统一走 `resolveCanonicalMimeType` 规范化；`FileUploader` 单测覆盖空 MIME `.md` 文件 | `packages/ui` 单测 + 浏览器实传 `.md`/`.csv` 验证（AC-02） |
| R-03：切片内嵌图或召回命中附图并发签发 `/download-url` 过多或地址过期裂图 | 列表渲染触发大量重复签发请求或停留超 5 分钟后图片无法打开 | `useKbAssetPreview` 对同一 `assetId` 做组件级去重与 TTL 缓存（提前 30s 失效），点击灯箱放大时确保拉取有效签名地址 | 前端单测 + 浏览器网络面板检查去重与灯箱预览（AC-06） |
| R-04：商家端页面代码体量较大导致触犯单文件 ≤ 300 行或 U4 直接写 Tailwind 视觉类 | 触发 `pnpm check:constraints` 门禁失败或代码难以维护 | 按 §2.2.5 拆分为 10 个独立子组件与纯函数模块；所有颜色/字阶/圆角/阴影经 `@lingshu/ui` 语义原语表达 | `pnpm check:constraints` 全绿 + `web-design-guidelines` 离线逐行审计（AC-11） |
| R-05：管理端 Re-index 模型下拉遇到模型网关未配置任何 `embedding` 模型 | 管理员无法发起 Re-index | 始终保留并置顶系统默认路由项 `embedding.default`（默认维度 `1024`），即使列表为空仍可正常触发 | 前端单测 + 浏览器空模型列表兜底验证（AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| `GET /api/v1/admin/kb/tenants/overview` | 原返回数组升级为 `{ summary, tenants }`；经全仓检索，目前无既有前端或外部调用方消费该端点 | 无旧端受影响 | 后端（CHG-02/03/04）与双端前端随同版本发布即可；先发 API 再发前端 |
| `@lingshu/shared` 5 处有效期 `datetime({ offset: true })` | 向后兼容：既继续接受原 UTC `Z` 格式，又新增接受 `+08:00` 东八区偏移 | 无 breaking change | 随 API 同步发版 |
| `FileScenePolicy.requiredPermissions` | 向后兼容：保留既有单权限字段 `requiredPermission`，仅 `kb/document` 与 `kb/image` 切换为多权限数组 | 商家端既有 `kb.manage` 角色完全不受影响 | 随 API 同步发版 |
| 商家端 `/knowledge` 路由 | 由 `ComingSoonState` 占位页平滑替换为真实 `MerchantKnowledgePage`，路由路径与 `kb.manage` 权限不变 | 无 breaking change | 独立上线 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T-01：共享契约与枚举标签 SSOT 补齐 | `@lingshu/shared`（CHG-02、CHG-04、D-08） | 修改：`packages/shared/src/kb.ts` | 无 | 5 处有效期支持 `offset: true`；`AdminListTenantKbDocsQuerySchema` 新增 `keyword`；导出中文标签与状态集合、`KbParentChunkAssetDto`、`AdminKbTenantsOverviewDto`、`AdminTenantKbDocItem` 与 `KB_QA_IMPORT_TEMPLATE_ITEMS`（单测验证模板 100% 通过 `KbQaItemInputSchema`）；`pnpm --filter @lingshu/shared typecheck` 通过 |
| T-02：文件直传多权限策略与管理端薄路由 | `@lingshu/core-domains/file`、`apps/api`（CHG-03、D-02） | 修改：`packages/core-domains/src/file/file-scene-policy.registry.ts`、`packages/core-domains/src/file/file.service.ts`、`apps/api/src/app.ts`、`apps/api/src/modules/file/public-mock-storage.routes.ts`；新增：`apps/api/src/modules/file/admin-file.routes.ts` | T-01 | `platform_admin` 可通过 `/api/v1/admin/files/presign` & `confirm` 直传 `kb/document` 与 `kb/image`，非白名单场景返回 `403 AUTH_FORBIDDEN`，Mock 上传上限放宽至 `52 MiB`，商家端直传回归正常 |
| T-03：平台库 5 端点、跨租户汇总与 CHG-04 查询补齐 | `@lingshu/db`、`@lingshu/kb`、`apps/api`（CHG-02、CHG-04、D-01、D-03、D-07、P1-6） | 修改：`packages/db/src/repositories/kb-document.repository.ts`（仅增 `keyword` 筛选，复用既有 `listAssetsByParentIds`）、`packages/db/src/repositories/kb.repository.ts`（`getTenantsOverviewPlatform` 补 `summary`、`listDocumentsPlatform` 补 `leftJoin(tenants/knowledgeBases)` 含 `count(*)` 联表与 `keyword` 转义过滤）、`packages/kb/src/services/kb-management.service.ts`（增 `assertPlatformSharedKb`、`listDocChunks` 附带 `assets`、`listTenantDocumentsAdmin` 透传 `keyword` 并返回 `tenantName`/`kbName`）、`apps/api/src/modules/kb/admin-kb.routes.ts`；新增/补充：真实 PG+Redis 集成测试 | T-01、T-02 | 本地真机 PG+Redis 集成测试全绿（验证跨租户及非 `PLATFORM_SHARED` 越权 404、`tenants/overview.summary`、`listDocumentsPlatform` 返回 `tenantName`/`kbName` 且按租户名称模糊/ID 精确筛选及分页 `total` 正确、`listDocChunks` 附带 `assets`、`keyword` 筛选、`+08:00` 有效期与测试数据零残留）（AC-08/09、NFR-04） |
| T-04：`FileUploader` MIME 兜底、非图片预览兼容与上传 Hook 修复 | `@lingshu/ui`、`apps/web-merchant`（D-04） | 修改：`packages/ui/src/file-uploader.tsx`、`packages/ui/src/file-uploader.test.tsx`、`apps/web-merchant/src/hooks/use-file-upload.ts` | T-01 | `.md`/`.csv`/`.docx`/`.xlsx`/`.webp` 友好提示且空 `file.type` 可通过校验；正向 `isImageFile` 白名单避免非图片文档裂图，`onPreview` 可选；`mapFileUploadError` 与 `parseXhrError`(413) 不再硬编码 “10 MB”；`@lingshu/ui` 单测全绿 |
| T-05：商家端 `/knowledge` 核心工作台（Tab 1 + 路由激活） | `apps/web-merchant`（FR-01~05、CHG-01、D-05、D-06、D-08） | 修改：`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx`；新增：`api/kb-api.ts`、`pages/knowledge/{kb-permissions.ts,use-kb-polling.ts,use-kb-asset-preview.ts,MerchantKnowledgePage.tsx}` 及 `components/{KbSidebarList,KbFormModal,KbDocumentsPanel,KbUploadDrawer,KbDocMetaModal,KbChunksDrawer,KbQaPanel}.tsx` | T-03、T-04 | 路由激活且无“违禁词”残余；单/多店与老板/店长权限对齐；多源入库、4s 静默轮询、409 按需弹窗展示 `existingDocumentTitle` 一键覆盖、切片原位微调与附图预览、Q&A 批量录入（含「下载 JSON 模板」`kb-qa-import-template.json` 与行级校验）及导出闭环（AC-01~04） |
| T-06：商家端平台行业库、召回测试与效果洞察（Tab 2~4） | `apps/web-merchant`（FR-06~08、P1-5） | 新增：`apps/web-merchant/src/pages/knowledge/components/{KbPlatformCatalogTab,KbSandboxTab,KbAnalyticsTab}.tsx` 及核心纯函数/组件单测 | T-05 | 平台库挂载/卸载（店长只读）；带图溯源召回沙箱（定性匹配度、人话依据、灯箱、折叠「为什么找到这条？」）；单测覆盖「微调该片段」按 `canWriteKb` 隐藏只读库按钮且 `QA` 切片跳转 Tab 1 Q&A 编辑（严禁提交 `{ content }`）；7/30 天洞察与高频零命中一键转标准 Q&A（`zero_hit_convert`）全部打通（AC-05~07） |
| T-07：管理端 `/kb` 知识库运营台 | `apps/web-admin`（FR-09~12、D-08） | 修改：`apps/web-admin/src/router/routes.tsx`、`apps/web-admin/src/App.tsx`；新增：`api/kb-api.ts`、`api/file-api.ts`、`hooks/use-admin-file-upload.ts`、`pages/kb/AdminKbPage.tsx` 及 `components/{AdminPlatformKbTab,AdminPlatformUploadDrawer,AdminTenantOpsTab,AdminReindexDrawer}.tsx` 与单测 | T-03、T-04 | 侧栏入口紧邻模型网关；平台官方库全生命周期闭环（含 Q&A 批量导入「下载 JSON 模板」与校验）；跨租户脱敏运维严守隐私红线（COPY-07），租户/知识库列主行展示可读名称（`PLATFORM_TENANT_ID` 兜底「平台官方」）+ 次行等宽 ID，支持名称/ID 筛选；Re-index 下拉已启用 `embedding` 模型并读取 `defaultDimensions` / `supportedDimensions`，默认 `PLATFORM` 计费（AC-08~10） |
| T-08：全仓门禁、双端构建与 `web-design-guidelines` 离线逐行审计 | 全仓（NFR-01~03） | 无业务功能变更；修复审计发现的 P0/P1 缺陷 | T-05、T-06、T-07 | `pnpm check:constraints`、`pnpm typecheck`、双端 `build` 与单测全绿；按 `.agents/skills/web-design-guidelines/references/command.md` 输出 `file:line` 审计报告且 P0/P1 清零（AC-11） |

---

## 6. 业务测试缺口评估

本次新增/变更了双端知识库前端完整工作台及 3 组后端补齐契约（`CHG-02` / `CHG-03` / `CHG-04`），目前 `mai-specs/973-knowledge-base-ui/` 下尚未创建测试计划（`test/TEST_PLAN.md`）。建议在方案评审通过后或编码提测前，由编排者安排 `my-create-test-plan` 补齐以下业务验收用例：

1. **双角色与单/多店矩阵**：单店老板、多店老板、店长、执行专员 4 种视角访问 `/knowledge` 的显隐与只读边界（`AC-01`、`AC-05`）。
2. **异步解析静默轮询与冲突恢复**：上传文件/图片（含 Windows `.md` 空 MIME）→ 4s 轮询自动停表 → 重复文档 409 一键切换覆盖 → 算力不足原位引导 `/settings/billing`（`AC-02`、`AC-03`）。
3. **跨端联动与隐私红线**：管理端发布平台官方库 → 商家端挂载并召回命中带图溯源 → 管理端 Tab 2 核验零租户原文泄露与越权 404（`AC-06`、`AC-08`、`AC-09`、`AC-10`）。
