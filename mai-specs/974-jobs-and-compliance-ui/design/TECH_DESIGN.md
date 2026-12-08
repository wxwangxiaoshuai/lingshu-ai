# 任务队列与全域合规双端前端工作台 技术方案

> Feature：974 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-08 复查修订版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ e281a0c` | 状态：评审修订版（已回应 DR-01 ~ DR-07）

[返回需求简报](../BRIEF.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案唯一需求维护源为 [spec/PRD.md](../spec/PRD.md)，对应交互高保真原型为 [spec/prototype/index.html](../spec/prototype/index.html)。

- **覆盖范围**：
  - 管理端 `/jobs` 运维台：FR-01 ~ FR-05、CHG-01（激活占位路由，权限校准至 `admin.jobs.read` / `admin.jobs.manage`）
  - 管理端 `/compliance` 治理台：FR-06 ~ FR-09、CHG-02（激活占位路由，权限校准至 `admin.compliance.manage`）
  - 后端增量只读接口：CHG-03（管理端按白名单 `entryId` 受控签发资质文件短时只读 URL）
  - 商家端 `/settings/compliance` 工作台：FR-10 ~ FR-13（含 `settings` 一级导航补入 `compliance.manage` 权限）
- **核心约束与验收口径**：严格满足 BR-01 ~ BR-12、NFR-01 ~ NFR-05 与 AC-01 ~ AC-12。
- **不做范围**：不修改 981 物理队列结构与 BullMQ 重试策略；不修改 980 合规 DFA/Tier2 改写算法与数据库表结构（零 DDL 迁移）；不实现商家端对话流 A2UI 拦截卡片。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与存量复用优先**：后端 981（12 个 `/api/v1/admin/jobs/*`）与 980（12 个 `/api/v1/admin/compliance/*` + 9 个 `/api/v1/merchant/compliance/*`）端点及 993 对象存储直传（`compliance/qualification_doc`）均已就绪。本次后端仅增量补齐 1 个管理端受控凭证只读预览端点（CHG-03，复用 `FileQueryPort.getSignedReadUrlPlatform` 并内置 `audit_logs` 审计），并顺带修复既有合规列表路由中 4 处 `z.coerce.boolean()` 查询参数解析缺陷（DR-01），零新表、零新第三方依赖。
2. **严格遵守 `lingshu-ui-ux` v4 与工程门禁（U1–U5）**：
   - 全量复用 `@lingshu/ui` 现有 L1/L2 组件（`PageContainer`、`UnderlineTabs`、`SegmentedControl`、`DataTable`、`Pagination`、`Drawer`、`Modal`、`AlertDialog`、`Accordion`、`FileUploader`、`DatePicker`、`InlineCallout`、`MetricCapsule`、`StatusBadge`、`Text`/`Heading`/`Surface`）。
   - `apps/web-admin` 与 `apps/web-merchant` 严禁出现原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`，严禁写颜色 / 字阶 / 圆角 / 阴影类（U4），零紫粉系色值（U1–U3）。
   - 因 FR-07（本地 CSV 文件选取）与 FR-13（原文合规命中词交互高亮）在 `apps/*` 下无法通过原生 `<input type="file">` 或手写高亮色类实现，在 `packages/ui` 下沉 2 个轻量通用原语 `LocalFilePicker` 与 `TextMark`，并同步登记至管理端画廊 `registry.ts`（U5）。
3. **契约单一事实来源（SSOT）与文案去研发化**：双端共用的合规/任务中文枚举标签统一沉淀在 `packages/shared`，界面严禁露出需求编号、后端裸枚举或裸 `JSON.stringify`。
4. **模块化拆分控制单文件复杂度**：每个页面按 Tab / 抽屉 / 弹窗与纯函数解析器拆分为独立子文件，确保单文件 ≤ 300 行、单函数 ≤ 50 行，便于单测覆盖与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Admin["apps/web-admin（管理端）"]
        AJ["/jobs AdminJobsPage<br/>队列卡片 / 任务表 / 守护任务 / DLQ"]
        AC["/compliance AdminCompliancePage<br/>词库双栏 / 批量导入 / 白名单巡检 / 进化审批"]
        AApi["api/jobs-api.ts<br/>api/compliance-api.ts"]
    end

    subgraph Merchant["apps/web-merchant（商家端）"]
        MC["/settings/compliance MerchantCompliancePage<br/>企业词库 / 触达与AI规范 / 双栏检测改写试跑"]
        MApi["api/compliance-api.ts<br/>hooks/use-file-upload.ts"]
    end

    subgraph Shared["公共资产（packages/*）"]
        UI["@lingshu/ui<br/>复用 L1/L2 + 新增 LocalFilePicker / TextMark"]
        SH["@lingshu/shared<br/>复用 jobs.ts / compliance.ts + 新增中文标签映射"]
    end

    subgraph Api["apps/api + packages/core-domains + packages/db"]
        RJob["admin-job.routes.ts（12 个既有端点）"]
        RCompA["admin-compliance.routes.ts<br/>12 既有 + 1 新增凭证只读预览（CHG-03）"]
        RCompM["merchant-compliance.routes.ts（9 既有端点）"]
        RFile["merchant-file.routes.ts（993 直传）"]
        FPort["FileQueryPort.getSignedReadUrlPlatform<br/>（自动写 audit_logs）"]
        Repo["compliancePlatformRepository<br/>+ findTenantWhitelistByIdPlatform"]
    end

    AJ --> AApi --> RJob
    AC --> AApi --> RCompA
    MC --> MApi --> RCompM
    MC --> MApi --> RFile
    RCompA --> Repo
    RCompA --> FPort
    Admin --> UI & SH
    Merchant --> UI & SH
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D-01：CHG-03 白名单凭证预览复用 `FileQueryPort` 并扩展返回元信息 | 在 `ComplianceAdminService` 注入既有 `FileQueryPort`，新增 `findTenantWhitelistByIdPlatform` 按 `entryId` 校验归属 `TENANT_WHITELIST` 后调用 `getSignedReadUrlPlatform`（已自动写 `audit_logs`）；向后兼容地让 `getSignedReadUrlPlatform` 补充返回 `mimeType` 与 `originalFileName`，使前端预览弹窗能准确区分图片 `<img>` 与 PDF `<iframe>`。 | 备选：管理端新开通用 `/admin/files/:fileId/download-url`（存在任意 `fileId` 跨租户枚举风险，违背 BR-07）；或前端凭 URL 后缀猜测类型（对无后缀对象键不可靠）。 | 已确认（对齐 BR-07 / CHG-03） | 见 2.1.3 与 [CODE_DESIGN.md §1](CODE_DESIGN.md#1-后端增量受控白名单凭证只读预览chg-03与布尔查询修复dr-01) |
| D-02：`packages/ui` 新增 2 个轻量通用原语（`LocalFilePicker`、`TextMark`） | `apps/*` 受门禁 U4 禁止原生 `<input>` 与背景/文字颜色类。CSV 批量导入需本地选文件读文本（不走 COS 上传，不适合硬塞进 `FileUploader`）；合规试跑需在段落中渲染可点击高亮词块。沉淀 2 个通用原语并登记画廊 U5（`TextMark` 全部复用 `tokens.css` 既有语义 Token），保持 `apps/*` 零违规。 | 备选：改造 `FileUploader` 支持本地模式（增加上传状态机分支复杂度）；用普通 `Tag` 拼高亮（无法良好贴合段落换行与键盘选中态）。 | 已按 DR-02 修正 Token | 见 2.3.2 与 [CODE_DESIGN.md §2](CODE_DESIGN.md#2-packagesui-新增轻量原语) |
| D-03：中文枚举映射下沉 `@lingshu/shared` | 合规枚举（层级、匹配模式、级别、渠道、AI 场景、判定、改写方式等）在管理端与商家端双向复用；任务队列与状态枚举也对应 `jobs.ts` 契约。集中放在 `packages/shared/src/compliance-labels.ts` 与 `jobs-labels.ts`（经主入口导出），避免双端手写漂移。 | 备选：在 `web-admin` 与 `web-merchant` 各自维护一份映射（增加维护点与文案不一致风险）。 | 评审确认保留 | 见 2.3.1 |
| D-04：商家端词库真实配额独立查询 | 列表查询带 `keyword` / `severity` / `isActive` 筛选时，`PagedResult.total` 为筛选后条数而非词库已用配额。页面加载及每次增删后，对 `TENANT_BLACKLIST` 与 `TENANT_WHITELIST` 分别以无筛选 `page=1&pageSize=1` 查询真实 `total`，保证配额胶囊（`used/500`、`used/200`）与上限禁用态绝不失真（BR-10）。 | 备选：后端扩展 `GET /entries` 返回 `quotaUsed` 字段（需改既有 980 响应契约）。独立轻量计数请求零后端改动，延迟 < 10ms。 | 已确认（对齐 BR-10） | 见 2.3.5 |
| D-05：`/jobs` 轮询抽离 `usePolling` Hook | 将 `0 / 10s / 30s` 周期、页面可见性（`document.visibilitychange`）、抽屉/弹窗开启暂停（`paused` 布尔入参）、防重叠请求及卸载清理收敛为纯 Hook，主页面仅传 `paused={anyOverlayOpen}` 与 `onTick`，并在 `.finally` 前兜底 `.catch` 防未捕获 rejection（NFR-04）。 | 备选：在页面内联 `useEffect` + `setInterval`（容易遗漏重叠请求去重与卸载清理，难单测）。 | 已按 DR-05 补齐异常兜底 | 见 2.3.4 与 [CODE_DESIGN.md §3](CODE_DESIGN.md#3-管理端-jobs-自动轮询与状态管理) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次**不新增或修改任何数据库表、列或索引**，全部复用 980 / 981 既有表结构与 `@lingshu/shared` 契约类型：

- **管理端任务队列 DTO**（直接复用 `packages/shared/src/jobs.ts`）：`QueueOverviewDto`、`JobSchedulerDto`、`JobSummaryDto`、`JobDetailDto`、`DlqJobDto`、`DlqBatchReplayResultDto`。
- **双端合规 DTO**（对应 `packages/db/src/schema/compliance.ts` 行序列化与 `packages/shared/src/compliance.ts`）：
  - `ComplianceDictionaryDto`（`id`, `layer`, `code`, `name`, `industry`, `channel`, `isActive`, `description`, `createdAt`, `updatedAt`）
  - `ComplianceWordEntryDto`（`id`, `dictionaryId`, `ownerScope`, `tenantId`, `layer?`, `word`, `normalizedWord`, `matchMode`, `safePhrases`, `severity`, `allowTenantWhitelist`, `category`, `legalBasis`, `suggestedReplacement`, `qualificationNote`, `qualificationFileId`, `expiresAt`, `isActive`, `createdAt`, `updatedAt`）
  - `TenantCompliancePolicyDto`：`GET /policy` 返回 `{ reachStartMinute, reachEndMinute, legalStartMinute, legalEndMinute }`（直接驱动法定红线区间，对齐 `compliance-merchant.service.ts:271-281`）；`PUT /policy` 返回持久化策略行（含 `reachStartMinute`, `reachEndMinute`, `updatedAt`）
  - `EvolutionCandidateDto`（`id`, `normalizedWord`, `candidateReplacement`, `status`, `source`, `acceptedCount`, `rejectedCount`, `wilsonScoreBps`, `decisionConfidenceBps`, `decisionReason`, `distinctTenantCount`, `createdAt`, `updatedAt`）
  - 试跑请求/响应：`ComplianceCheckRequest` / `ComplianceCheckResult`、`ComplianceRewriteRequest` / `ComplianceRewriteResult`、`ComplianceRewriteFeedbackRequest`。
- **新增后端返回结构（CHG-03）**：
  - `WhitelistQualificationDownloadUrlDto`：`{ entryId: ComplianceWordId; fileId: FileId; downloadUrl: string; expiresAt: string; mimeType: string; originalFileName: string }`。
- **前端内部视图状态结构**：
  - 批量导入解析行：`ParsedImportRow = { rowNumber: number; rawLine: string; entry?: PlatformWordEntryInput; errors: string[] }`。
  - 原文高亮分段：`HighlightSegment = { key: string; text: string; hit?: ComplianceHit; index?: number }`。

#### 2.1.2 数据流设计

**1. 管理端白名单资质受控预览链路（CHG-03）**

```mermaid
sequenceDiagram
    participant UI as 管理端白名单 Tab
    participant Route as admin-compliance.routes.ts
    participant Svc as ComplianceAdminService
    participant Repo as compliancePlatformRepository
    participant File as FileQueryPort

    UI->>Route: GET /api/v1/admin/compliance/tenant-whitelists/:entryId/qualification-download-url
    Route->>Route: 校验 admin.compliance.manage + ComplianceWordIdSchema
    Route->>Svc: getTenantWhitelistQualificationDownloadUrl(ctx, entryId)
    Svc->>Repo: withPlatformAdminTransaction -> findTenantWhitelistByIdPlatform(tx, entryId)
    alt 记录不存在或非 TENANT_WHITELIST
        Svc-->>UI: 404 COMPLIANCE_WORD_NOT_FOUND
    else qualificationFileId 为空
        Svc-->>UI: 404 FILE_NOT_FOUND（未上传资质证明文件）
    else 存在绑定文件
        Svc->>File: getSignedReadUrlPlatform({ fileId, actorUserId, traceId, ttlSeconds: 300 })
        Note over File: 自动校验 CONFIRMED 状态并写入 audit_logs
        File-->>Svc: { url, expiresAt, mimeType, originalFileName }
        Svc-->>UI: 200 { entryId, fileId, downloadUrl, expiresAt, mimeType, originalFileName }
        UI->>UI: 按 mimeType 渲染 <img> 或 <iframe> 预览，失效可点击重新加载
    end
```

**2. 商家端白名单直传 + 试跑检测/改写/反馈链路**

- **资质上传**：`TenantEntryDrawer` 内嵌 `FileUploader`，复用推广后的 `useFileUpload({ bizDomain: 'compliance', bizScene: 'qualification_doc' })` → `POST /api/v1/merchant/files/presign` → `PUT` 直传 COS → `POST /api/v1/merchant/files/:fileId/confirm` → 表单记录 `qualificationFileId`，提交 `POST/PATCH /api/v1/merchant/compliance/entries`。若提交平台不允许加白的词条，后端返回 422 `COMPLIANCE_WHITELIST_NOT_ALLOWED`，表单在抽屉顶部 `InlineCallout` 原位展示 `COPY-11` 报错。
- **检测与改写试跑**：左栏提交 `POST /api/v1/merchant/compliance/check` → 右栏按后端返回的 `ComplianceFieldCheckResult[].hits` 的 `[start, end]` 构建非重叠高亮分段（严禁前端二次正则匹配）→ 点击「一键合规改写」调用 `POST /api/v1/merchant/compliance/rewrite` → 展示改写结果与 `changes[]` 逐条替换明细 → 对每条替换提交 `POST /api/v1/merchant/compliance/rewrite-feedback`（本地 `Map<string, RewriteFeedbackAction>` 记录已反馈态防止重复提交）。

#### 2.1.3 接口设计

**1. 新增后端端点（CHG-03，共 1 个）**

| 方法与路径 | 权限 | 入参 | 成功响应（200） | 错误码 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/admin/compliance/tenant-whitelists/:entryId/qualification-download-url` | `admin.compliance.manage` | 路径 `entryId: ComplianceWordId` | `{ entryId, fileId, downloadUrl, expiresAt, mimeType, originalFileName }`（URL 有效期 300s） | `401`/`403` 无权限；`404 COMPLIANCE_WORD_NOT_FOUND` 记录不存在或非白名单；`404 FILE_NOT_FOUND` 未上传凭证或文件不存在；`409 FILE_NOT_CONFIRMED` 文件未确认 |

**2. 复用既有后端端点汇总（共 33 个）与布尔查询参数修复（DR-01）**

- **既有路由布尔查询参数修复（DR-01）**：`admin-compliance.routes.ts`（`ListDictsQuerySchema.isActive`、`ListEntriesQuerySchema.isActive`、`ListWhitelistsQuerySchema.expiredOnly`）与 `merchant-compliance.routes.ts`（`ListTenantEntriesQuerySchema.isActive`）原使用 `z.coerce.boolean().optional()`，会将 HTTP query string 中的 `"false"` 误解析为 `true`（`Boolean("false") === true`）。本次在 T2 同步替换为显式字符串布尔解析 `QueryBooleanSchema`（仅接受 `'true'/true` → `true`、`'false'/false` → `false`，空值 → `undefined`，其余非法值报 400）；前端 API 客户端同时约定 `expiredOnly` 为 `false` 时省略该参数。

- **管理端 `/jobs`（12 个，见 `apps/api/src/modules/job-control/admin-job.routes.ts`）**：
  - 读（`admin.jobs.read`）：`GET /queues`、`GET /schedulers`、`GET /queues/:queueName/jobs`、`GET /queues/:queueName/jobs/:jobId`、`GET /dlq`
  - 写（`admin.jobs.manage`）：`POST /queues/:queueName/pause`、`POST /queues/:queueName/resume`、`POST /schedulers/:jobName/trigger`、`POST /queues/:queueName/jobs/:jobId/retry`、`POST /dlq/:dlqQueueName/:jobId/replay`、`POST /dlq/:dlqQueueName/replay-batch`、`DELETE /dlq/:dlqQueueName/:jobId`
- **管理端 `/compliance`（12 个既有，见 `apps/api/src/modules/compliance/admin-compliance.routes.ts`，均需 `admin.compliance.manage`）**：
  - 词库：`GET/POST /dictionaries`、`PATCH /dictionaries/:dictId`
  - 词条：`GET/POST /dictionaries/:dictId/entries`、`POST /dictionaries/:dictId/entries/batch-import`、`PATCH/DELETE /entries/:entryId`
  - 白名单：`GET /tenant-whitelists`、`POST /tenant-whitelists/:entryId/revoke`
  - 进化候选：`GET /evolution-candidates`、`POST /evolution-candidates/:candidateId/decision`
- **商家端 `/settings/compliance`（9 个既有，见 `apps/api/src/modules/compliance/merchant-compliance.routes.ts`）**：
  - 词库与策略（`compliance.manage`）：`GET/POST /entries`、`PATCH/DELETE /entries/:entryId`、`GET/PUT /policy`
  - 试跑与反馈（`workspace.chat` 或 `content.generate`）：`POST /check`、`POST /rewrite`、`POST /rewrite-feedback`

### 2.2 配置变更

无环境变量、数据库配置或基础设施配置变更。

### 2.3 分模块详细设计

#### 2.3.1 共享枚举与标签映射（`packages/shared`）

- 新增 `packages/shared/src/compliance-labels.ts` 与 `packages/shared/src/jobs-labels.ts`，并在 `packages/shared/src/index.ts` 导出：
  - 任务标签：`JOB_QUEUE_LABELS`、`JOB_STATE_LABELS`、`JOB_TRIGGER_SOURCE_LABELS`、`MAINTENANCE_JOB_LABELS`（12 项守护任务中文名）及纯函数 `formatCronZh(pattern: string): string`（将常见东八区 Cron 转为「每 1 分钟」「每日 03:00」等可读中文，未知表达式降级显示原表达式）。
  - 合规标签：`PLATFORM_DICT_LAYER_LABELS`、`TENANT_DICT_LAYER_LABELS`、`COMPLIANCE_MATCH_MODE_LABELS`、`COMPLIANCE_SEVERITY_LABELS`、`COMPLIANCE_DECISION_LABELS`、`COMPLIANCE_CHANNEL_LABELS`、`COMPLIANCE_AI_SCENE_LABELS`、`REWRITE_CANDIDATE_STATUS_LABELS`、`REWRITE_CANDIDATE_SOURCE_LABELS`、`COMPLIANCE_REWRITE_PROVIDER_LABELS`、以及 `formatMinuteOfDay(minute: number): string`（如 `510 → '08:30'`）和 `AI_DISCLOSURE_POLICY_TIERS` 只读法规范例常量。
- 在 `packages/shared/src/compliance.ts` 补充导出 `WhitelistQualificationDownloadUrlDto` 类型（或 Schema），供后端与 `web-admin` 共享。

#### 2.3.2 共享 UI 原语增量（`packages/ui` + 画廊登记）

1. **`LocalFilePicker`**（`packages/ui/src/local-file-picker.tsx`）：
   - 职责：面向本地文件读取（如 CSV 批量导入）的轻量拖拽/点击选文件组件，封装隐藏 `<input type="file">`，支持 `accept`、`maxSizeBytes`、`disabled`、`label`、`hint`、`selectedFileName`、`error`、`onSelect(file: File)`、`onClear()`；支持 `Enter`/`Space` 键盘触发与拖拽高亮，仅使用 `tokens.css` 语义变量。
2. **`TextMark`**（`packages/ui/src/text-mark.tsx`）：
   - 职责：段落内可交互高亮词块（用于合规检测原文按 `start/end` 标注拦截/预警命中词），封装语义化 `<button type="button">` + `<mark>`，支持 `tone: 'danger' | 'warning' | 'brand'`、`active?: boolean`、`onClick?: () => void`，具备 `focus-visible` 聚焦环与无障碍 `aria-pressed`。
3. **画廊与测试（门禁 U5）**：在 `packages/ui/src/index.tsx` 导出两个组件，同步在 `apps/web-admin/src/gallery/registry.ts` 的 `covers` 登记并在 `GalleryPage` 补充状态样张，配套 Vitest + Testing Library 单元与键盘测试。

#### 2.3.3 后端受控凭证只读预览（`packages/core-domains` + `packages/db` + `apps/api`）

- **`packages/core-domains/src/file/file-query.port.ts`**：`getSignedReadUrlPlatform` 返回值扩展为 `{ url: string; expiresAt: string; mimeType: string; originalFileName: string }`（从已查询的 `row` 直接取 `row.actualMimeType ?? row.declaredMimeType` 与 `row.originalFileName`，零额外 SQL，完全向后兼容 `kyb-admin.service.ts`）。
- **`packages/db/src/repositories/compliance-platform.repository.ts`**：新增 `findTenantWhitelistByIdPlatform(tx: PlatformTx, entryId: ComplianceWordId)`，显式 `innerJoin(complianceDictionaries)` 并校验 `ownerScope = 'TENANT'`、`layer = 'TENANT_WHITELIST'`、`deletedAt IS NULL`。
- **`apps/api/src/modules/compliance/compliance-admin.service.ts`**：`ComplianceAdminServiceDeps` 新增 `fileQueryPort: FileQueryPort`（`apps/api/src/app.ts` 装配时直接传入既有 `fileQueryPort`）；新增 `getTenantWhitelistQualificationDownloadUrl(ctx, entryId)` 方法。
- **`apps/api/src/modules/compliance/admin-compliance.routes.ts` & `merchant-compliance.routes.ts`**：
  - 挂载 `GET /compliance/tenant-whitelists/:entryId/qualification-download-url`，复用 `guard`（`admin.compliance.manage`）；
  - 将两文件中共 4 处 `z.coerce.boolean().optional()` 替换为显式字符串布尔解析 `QueryBooleanSchema`（DR-01，确保 `?isActive=false` 正确筛出已停用记录）。

#### 2.3.4 管理端 `/jobs` 与 `/compliance`（`apps/web-admin`）

**路由与权限校准（CHG-01 / CHG-02）**：
- `apps/web-admin/src/router/routes.tsx`：
  - `jobs`：`requiredPermissions: ['admin.jobs.read']`、`implemented: true`、更新描述对齐 `COPY-01`。
  - `compliance`：`requiredPermissions: ['admin.compliance.manage']`、`implemented: true`、更新描述对齐 `COPY-05`。
- `apps/web-admin/src/App.tsx`：显式注册 `/jobs`（`<AdminJobsPage />`）与 `/compliance`（`<AdminCompliancePage />`）。

**`/jobs` 模块拆分（`apps/web-admin/src/pages/jobs/`）**：
- `use-polling.ts`：封装周期轮询（`intervalMs: 0 | 10000 | 30000`），监听 `visibilitychange`，在 `document.hidden || paused` 时暂停，且通过 `inFlightRef` 防止慢请求重叠。
- `AdminJobsPage.tsx`：读取 `useAdminSession().permissions.includes('admin.jobs.manage')` 得到 `canManageJobs`；页头放轮询 `SelectInput`（开启时显示呼吸状态点，抽屉/弹窗打开时展示「已暂停轮询」）+「立即刷新」按钮；中部 2 列 `QueueOverviewCards`；底部 `UnderlineTabs` 切换 `queues` / `schedulers` / `dlq`；统一聚合 `anyOverlayOpen` 传给 `usePolling`。
- `QueueOverviewCards.tsx`：展示 6 项 `MetricCapsule` / mono 计数、`workerCount === null ? '托管模式不可见' : String(workerCount)`；写操作按 `canManageJobs` 控制可见性，暂停前弹 `AlertDialog`（`COPY-02`）。
- `QueueJobsTab.tsx` + `JobDetailDrawer.tsx`：`SegmentedControl` 切换队列与状态（默认 `failed`），`DataTable` 固定左列（任务 ID）与右列（操作），默认 10 条/页；640px 抽屉结构化展示信封元信息（TraceId 一键复制），失败时 `InlineCallout` 展示原因，堆栈与原始信封/返回值默认折叠在 `Accordion` 内（零裸铺 `JSON.stringify`）。
- `SchedulersTab.tsx`：动态渲染 `GET /schedulers` 全部守护任务；点击「手动触发」打开 `Modal size="md"`，校验 `batchSize`（空或 1–500 整数）与可选 `tenantId`，成功后 Toast 返回 `jobId` / `traceId` 并支持点击跳转「队列与任务」Tab。
- `DlqTab.tsx` + `DlqBatchReplayModal.tsx`：顶部 `SegmentedControl` 单选来源队列（默认 `system_maintenance`），切队列或翻页清空 `selectedIds`；首列 `Checkbox` 多选（全选当前页上限 50 条，超 50 禁用并提示）；点击「批量重放（N）」弹窗确认后调用 `replay-batch`，成功响应后在弹窗内原地切换为逐条结果明细表（成功显示新 `replayedJobId`，失败标红显示 `error`）；删除前弹 `AlertDialog`（`COPY-03`）。

**`/compliance` 模块拆分（`apps/web-admin/src/pages/compliance/`）**：
- `AdminCompliancePage.tsx`：页头（`COPY-05`）+ `UnderlineTabs`（`dictionaries` / `whitelists` / `evolution`）。
- `PlatformDictionariesTab.tsx` + `PlatformDictModal.tsx` + `PlatformEntryDrawer.tsx`：
  - Master-Detail 双栏布局（左侧 280px 词库列表：层级筛选 + 新建/编辑词库 + 展示词库名、`code`、层级徽标、行业/渠道、启停态；右侧词条区：关键词/级别/启停筛选 + 批量导入 + 新增词条 + `DataTable` 右侧固定操作列 + `Drawer size="sm"`（560px，对齐 `packages/ui/src/dialog.tsx` 既有档位，严禁在 `apps/*` 覆盖抽屉宽度类）编辑抽屉，含 `safePhrases` 多标签输入最多 50 项 + 删除 `AlertDialog`）。
- `BatchImportModal.tsx` + `csv-word-parser.ts`：
  - 纯函数 `parseWordImportContent(rawText: string)`：支持 RFC4180 CSV（去 UTF-8 BOM、支持引号内逗号与 `""` 转义、检测未闭合双引号报错、自动识别中英文表头）与多行文本（每行一词或逗号分隔 6–8 列）；支持中英文枚举别名映射（如 `强制拦截`/`风险预警` → `BLOCK`/`WARN`、`包含匹配`/`整词边界` → `CONTAINS`/`WORD_BOUNDARY`，未知值交由 Zod 报错）；`allowTenantWhitelist` 非空时按大小写无关白名单解析（`true/1/是`、`false/0/否`，非法值报错绝不静默转 `false`）；逐行用 `PlatformWordEntryInputSchema` 校验并校验 1000 条上限；提供标准 CSV 模板客户端 Blob 下载；预览表高亮错误行，支持勾选「仅导入有效行（忽略异常行）」；提交后原地展示新增/更新/跳过三格结果卡。
- `TenantWhitelistsTab.tsx` + `QualificationPreviewModal.tsx` + `RevokeWhitelistModal.tsx`：
  - 按 `tenantId`（空串不传参，非空先做 `TenantIdSchema.safeParse` 预检并给出友好格式提示，避免直接触发后端 400）与 `expiredOnly`（仅开启时传 `true`）筛选；三态判定纯函数 `resolveWhitelistStatus(row, now)`：`!row.isActive` → `revoked`（「已停用/已撤回」）、`expiresAt && expiresAt <= now` → `expired`（「已过期」）、否则 `active`（「生效中」）；仅 `isActive === true` 展示「撤回」按钮；「查看凭证」打开 `Modal size="lg"`，调用 CHG-03 接口并按 `mimeType` 渲染 `<img>` 或 `<iframe>`（支持「重新加载签名」与「新窗口打开」）。
- `EvolutionCandidatesTab.tsx`：
  - 状态 `SegmentedControl`（默认 `CANDIDATE`）；列表直接渲染 `normalizedWord → candidateReplacement`、来源标签、采纳率（`accepted + rejected === 0 ? '—' : ...`）、Wilson 置信分（`(wilsonScoreBps / 100).toFixed(2)%`）、`distinctTenantCount`、`decisionReason`；`CANDIDATE` 行显示「采纳晋升」（`variant="primary" size="sm"`）与「驳回」（`variant="danger-outline" size="sm"`），确认弹窗支持填写理由（最多 300 字）。

#### 2.3.5 商家端 `/settings/compliance`（`apps/web-merchant`）

**路由与设置导航接入（FR-12）**：
- `apps/web-merchant/src/router/routes.tsx`：`settings` 一级路由 `requiredPermissions` 追加 `'compliance.manage'`；`MERCHANT_SETTINGS_ROUTES` 在 `kyb` 之后新增 `{ id: 'compliance', path: '/settings/compliance', label: '合规与词库', description: '...', permission: 'compliance.manage' }`。
- `apps/web-merchant/src/App.tsx`：`/settings` 路由守卫追加 `'compliance.manage'`，子路由分发 `sub.id === 'compliance' ? <MerchantCompliancePage />`。
- `apps/web-merchant/src/pages/SettingsLayout.tsx`：描述更新为包含「合规与词库」。
- `apps/web-merchant/src/hooks/use-file-upload.ts`：从 `pages/kyb/use-file-upload.ts` 提升为通用 Hook（原路径保留 re-export 保证零破坏）。

**`/settings/compliance` 模块拆分（`apps/web-merchant/src/pages/compliance/`）**：
- `MerchantCompliancePage.tsx`：`UnderlineTabs` 切换「企业词库」「触达与 AI 规范」「检测与改写试跑」。
- `TenantEntriesTab.tsx` + `TenantEntryDrawer.tsx`：
  - `SegmentedControl` 切换 `TENANT_BLACKLIST` / `TENANT_WHITELIST`；顶部右侧展示无筛选真实配额胶囊（`used / 500` 或 `used / 200`）与「新增词条」按钮（满额禁用 + 展示 `COPY-10` `InlineCallout`）；
  - 表格行内 `Switch` 快速启停、过期白名单红标提醒、右侧固定操作列（编辑/删除）；
  - 560px 抽屉：编辑态 `word` 只读禁用；白名单顶部展示 `COPY-11` `InlineCallout`，`qualificationNote` 必填，日期选择 `DatePicker`（转为当日 23:59:59+08:00 ISO），`FileUploader` 固定 `accept={['image/jpeg', 'image/png', 'application/pdf']}`、`maxSizeBytes={10 * 1024 * 1024}`、`maxCount={1}`，复用 `previewUploadedFile` 原位预览；422 `COMPLIANCE_WHITELIST_NOT_ALLOWED` 原位提示 `COPY-11`。
- `ReachPolicyTab.tsx`：
  - 卡片 1：东八区触达时段配置（开始/结束 `SelectInput` 按 15 分钟步进覆盖 `00:00–23:45`，确保 AC-10 越界值 `07:30`/`21:30` 可被选择并触发前端校验；直接以 `GET /policy` 返回的 `legalStartMinute`/`legalEndMinute`（默认 480/1260）实时校验 `legalStart <= start < end <= legalEnd`，违规提示 `COPY-09` 并禁用保存；可视化范围条展示 `08:00–21:00` 法定红线与已选区间）；
  - 卡片 2：只读「平台 AI 标识分级规范」4 档说明列表，明确不可关闭。
- `CompliancePlaygroundTab.tsx` + `highlight-segments.ts`：
  - 全宽双栏 `grid grid-cols-1 gap-6 lg:grid-cols-2`；
  - 左栏：渠道、场景、已含 AI 标识 `Switch`、可选计划触达时间、纯文本 / 多字段（标题 `title` + 正文 `body` + 标签数组 `tags[]`）切换与输入框、「开始合规检测」主按钮；
  - 右栏：综合判定条 + 触达/AI 标识校验徽标 + 按后端 `ComplianceFieldCheckResult.fieldPath`（纯文本为 `text`，多字段为 `title` / `body` / `tags[0]` / `tags[1]`，对齐 `packages/compliance/src/guard.service.ts:62-75`）映射回对应原文并调用 `buildHighlightSegments(text, hits)` 渲染（命中词用 `TextMark` 按 `BLOCK`/`WARN` 高亮，点击展示对应命中详情卡：分类、法规依据、建议替换词）；有命中时启用改写模式切换（`auto` / `full_polish`）与 `Button variant="ai"`「一键合规改写」；改写后展示新文案（一键复制）、改写方式标签与逐条替换反馈条（「采纳」「不合适」「手动修改」内联输入框校验 1–64 字）。

### 2.4 供评审的代码设计（for review check）

因本次变更横跨 4 个子系统（后端受控预览端点、`@lingshu/ui` 原语、管理端轮询与 CSV 解析、商家端区间高亮算法），详细的代码骨架、类型签名、状态不变量与待评审问题已单独拆至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，主文评审重点索引如下：

- **后端受控预览、布尔查询修复与权限边界**：[CODE_DESIGN.md §1](CODE_DESIGN.md#1-后端增量受控白名单凭证只读预览chg-03与布尔查询修复dr-01)（重点核查跨租户防越权、`TENANT_WHITELIST` 强过滤、`audit_logs` 审计与 `QueryBooleanSchema`）
- **`@lingshu/ui` 轻量原语接口**：[CODE_DESIGN.md §2](CODE_DESIGN.md#2-packagesui-新增轻量原语)（重点核查 U4/U5 门禁合规与键盘可访问性）
- **管理端轮询与批量导入解析器**：[CODE_DESIGN.md §3](CODE_DESIGN.md#3-管理端-jobs-自动轮询与状态管理) & [§4](CODE_DESIGN.md#4-管理端-compliance-批量导入解析器与三态判定)（重点核查防重入、切后台暂停、RFC4180 CSV 解析与 1000 条上限）
- **商家端命中高亮分段算法**：[CODE_DESIGN.md §5](CODE_DESIGN.md#5-商家端合规检测命中区间高亮算法)（重点核查重叠/越界区间防御与零二次正则匹配）

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 既有合规列表路由使用 `z.coerce.boolean()` 解析 HTTP query string | `?isActive=false` 被误解析为 `true`，导致双端「仅看已停用」筛选静默失效 | 在 T2 将 `admin-compliance.routes.ts` 与 `merchant-compliance.routes.ts` 中 4 处布尔参数改为显式 `QueryBooleanSchema` | 真机 PG+Redis 集成测试断言 `?isActive=false` 准确返回停用记录（DR-01） |
| 管理端 `/jobs` 自动轮询在抽屉/弹窗编辑或弱网时并发触发，导致界面抖动或旧响应覆盖新数据 | 运维表单输入被打断或计数回退 | `usePolling` 通过 `inFlightRef` 串行防重入，且在 `document.hidden || anyOverlayOpen` 时暂停，`onTick` 加 `.catch` 防未捕获 rejection；刷新仅静默更新数据，不重新渲染整页骨架屏 | Vitest fake timers 单测覆盖切后台、开抽屉、请求抛错恢复、卸载清理（NFR-04） |
| 商家端白名单凭证预览被跨租户任意 `fileId` 枚举 | 租户隐私资质文件泄露 | CHG-03 接口仅接收白名单 `entryId`，后端联表校验 `TENANT_WHITELIST` 后读取绑定的 `qualificationFileId`，经 `FileQueryPort.getSignedReadUrlPlatform` 签发 300s 短时 URL 并自动写审计日志 | 真机 PG+Redis API 集成测试验证 403、404（非白名单/无文件）、200 与审计落库（AC-07） |
| 后端 `ComplianceHit.start/end` 在多词命中时出现区间重叠或越界 | 前端字符串切片错位或重复渲染原文 | `buildHighlightSegments` 按 `start` 升序 + `BLOCK` 优先排序，越界坐标钳制至 `[0, text.length]`，重叠区间跳过次优先级渲染并在侧边命中列表保留完整命中项 | 纯函数边界单测覆盖重叠、相邻、越界、空数组与中文字符索引 |
| 大量新增前端文件触发 U1–U5 或可访问性回归 | 违背零紫色 / 零原生控件 / a11y 红线 | 下沉 `LocalFilePicker` 与 `TextMark` 至 `@lingshu/ui` 并登记画廊；实施收尾强制运行 `pnpm check:constraints` 并执行 `web-design-guidelines` 离线逐行审计 | `pnpm check:constraints` 全绿 + 离线逐行审计 P0/P1 清零（AC-12） |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| `packages/core-domains/file` `FileQueryPort.getSignedReadUrlPlatform` → `apps/api` KYB 模块 | 完全向后兼容：仅在返回对象新增 `mimeType`、`originalFileName` 只读字段，原 `url`/`expiresAt` 不变 | 无 breaking change | 随 `apps/api` 同步部署即可 |
| `apps/web-admin` 白名单凭证预览 → `apps/api` CHG-03 端点 | 需后端先于管理端前端上线 | 若前端先上，点击「查看凭证」将 404 | 先发布 `apps/api`，再发布 `apps/web-admin` 与 `apps/web-merchant` |
| `apps/web-merchant` `pages/kyb/use-file-upload.ts` 提升至 `hooks/use-file-upload.ts` | 原路径保留 `export * from '../../hooks/use-file-upload'`，既有 KYB 页面与单测零破坏 | 无 breaking change | 无需特殊顺序 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：共享中文枚举标签与契约补齐 | 2.3.1 / D-03 | 新增 `packages/shared/src/jobs-labels.ts`、`packages/shared/src/compliance-labels.ts`；修改 `packages/shared/src/compliance.ts`、`packages/shared/src/index.ts`；新增对应单测 | 无 | 全量枚举中文映射与 `formatCronZh`、`formatMinuteOfDay` 单测通过，`pnpm typecheck` 通过 |
| T2：后端 CHG-03 白名单凭证受控只读预览 + 合规路由布尔筛选修复 | 2.3.3 / D-01, DR-01 | 修改 `packages/core-domains/src/file/file-query.port.ts`、`packages/db/src/repositories/compliance-platform.repository.ts`、`apps/api/src/modules/compliance/compliance-admin.service.ts`、`apps/api/src/modules/compliance/admin-compliance.routes.ts`、`apps/api/src/modules/compliance/merchant-compliance.routes.ts`、`apps/api/src/app.ts`；补充 `apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts` | T1 | 真机 PG+Redis 集成测试验证 CHG-03 200/403/404 与审计落库（AC-07），以及 `?isActive=false` 准确筛出停用词库/词条（DR-01），测试数据零残留 |
| T3：`packages/ui` 新增 `LocalFilePicker` 与 `TextMark` 并登记画廊 | 2.3.2 / D-02, DR-02 | 新增 `packages/ui/src/local-file-picker.tsx`、`packages/ui/src/text-mark.tsx` 及单测；修改 `packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-admin/src/gallery/GalleryPage.tsx` | 无 | 组件单测 + 键盘测试通过，`TextMark` 全量复用 `tokens.css` 既有 Token，`pnpm check:constraints`（U1–U5）全绿 |
| T4：管理端 `/jobs` 任务与队列运维台 | 2.3.4 / D-05, DR-05 | 新增 `apps/web-admin/src/api/jobs-api.ts`、`apps/web-admin/src/pages/jobs/{AdminJobsPage,QueueOverviewCards,QueueJobsTab,JobDetailDrawer,SchedulersTab,DlqTab,DlqBatchReplayModal}.tsx`、`use-polling.ts` 及单测；修改 `apps/web-admin/src/router/routes.tsx`、`apps/web-admin/src/App.tsx` | T1 | 权限校准（`admin.jobs.read`/`manage`）、自动轮询暂停/抛错恢复/清理单测、DLQ 50 条上限与部分失败明细、抽屉零裸 JSON 全部通过（AC-01 ~ AC-04） |
| T5：管理端 `/compliance` 平台合规与风控台 | 2.3.4 / D-01, D-02, DR-03, DR-06, DR-07 | 新增 `apps/web-admin/src/api/compliance-api.ts`、`apps/web-admin/src/pages/compliance/{AdminCompliancePage,PlatformDictionariesTab,PlatformDictModal,PlatformEntryDrawer,BatchImportModal,TenantWhitelistsTab,QualificationPreviewModal,RevokeWhitelistModal,EvolutionCandidatesTab}.tsx`、`csv-word-parser.ts`、`whitelist-status.ts` 及单测；修改 `apps/web-admin/src/router/routes.tsx`、`apps/web-admin/src/App.tsx` | T1, T2, T3 | 权限校准（`admin.compliance.manage`）、三层词库 Master-Detail（`Drawer size="sm"`）、CSV/文本双模式导入校验单测（含未闭合引号、布尔列校验、中文枚举别名与 >1000 行）、白名单 `tenantId` 预检/三态预览与撤回、进化候选审批全部通过（AC-05 ~ AC-08） |
| T6：商家端 `/settings/compliance` 合规与词库工作台 | 2.3.5 / D-02, D-04, DR-04, DR-06 | 新增 `apps/web-merchant/src/hooks/use-file-upload.ts`、`apps/web-merchant/src/api/compliance-api.ts`、`apps/web-merchant/src/pages/compliance/{MerchantCompliancePage,TenantEntriesTab,TenantEntryDrawer,ReachPolicyTab,CompliancePlaygroundTab}.tsx`、`highlight-segments.ts` 及单测；修改 `apps/web-merchant/src/pages/kyb/use-file-upload.ts`、`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx`、`apps/web-merchant/src/pages/SettingsLayout.tsx` | T1, T2, T3 | 角色权限入口（老板/店长可见，运营 403）、真实配额胶囊、白名单直传与 422 提示、触达时段 `00:00–23:45` 选择器与红线校验（AC-10）、双栏检测高亮（含多字段 `tags[i]` 映射）与改写反馈全部通过（AC-09 ~ AC-11） |
| T7：全局门禁、可访问性逐行审计与真机联调验收 | NFR-01 ~ NFR-05 | 视审计发现定点修复受影响 UI 文件 | T2 ~ T6 | `pnpm check:constraints` 全绿、`pnpm typecheck` 全绿、全部单测与真机 PG+Redis 集成测试通过、按 `.agents/skills/web-design-guidelines/references/command.md` 完成离线逐行审计且 P0/P1 清零（AC-12） |
