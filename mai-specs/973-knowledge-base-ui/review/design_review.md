# 技术方案评审报告：企业级知识库双端前端工作台（973）

> [返回需求简报](../BRIEF.md) | [产品规格 PRD](../spec/PRD.md) | [技术方案](../design/TECH_DESIGN.md)
>
> 评审日期：2026-12-08（一轮复评：2026-12-09；二轮增量复评：2026-12-09；终审复评：2026-12-09） | 评审对象：`mai-specs/973-knowledge-base-ui/design/TECH_DESIGN.md` | 代码基线：`main @ 879a7a0`（含本地未提交 `kb-management.service.ts` `existingDocumentTitle` 补齐） | 评审结论：**通过**（无 P0 阻断；P1-1 ~ P1-6 与 P2-3 已全部闭环，新增 D-08 Q&A JSON 导入模板下载设计核验通过）

---

## 1. 总体结论与依据

**结论：通过**（无 P0 阻断；历史 P1-1 ~ P1-4 与二轮新增 P1-5、P1-6 及 P2-3 已全部按真实代码契约修正并复核闭环；本次会话新增的 Q&A 批量导入 JSON 模板下载（D-08）已按 MVP 最小复杂度落位并通过核验；P2-1、P2-2 保留为实施阶段可选优化，不阻断进入编码）。

**终审复评判断依据（2026-12-09）**：
1. **P1-5 / P1-6 / P2-3 全部闭环**：
   - `TECH_DESIGN.md` §2.2.5 与 T-06 已补齐 `KbSandboxTab`「微调该片段」的 `canWriteKb` 权限守卫与按切片类型分流编辑（`chunkType === 'QA'` 严禁提交 `{ content }`，改为跳转 Tab 1 Q&A 视图编辑），彻底规避扣费丢修改与 403 风险；
   - `TECH_DESIGN.md` §2.2.3、§2.3.3、§2.2.6 及 T-01/T-03 已明确 `listDocumentsPlatform` 的 `count(*)` 与 `items` 同步 `leftJoin(tenants)`、`keyword` 通配符转义、`PLATFORM_TENANT_ID` 前端兜底「平台官方」，并将相关字段与集成测试断言补入任务清单；
   - `TECH_DESIGN.html` 已同步刷新并通过占位符与关键内容核验（含 `tenantName`、`existingDocumentTitle`、`为什么找到这条`、`KB_QA_IMPORT_TEMPLATE_ITEMS`）。
2. **新增小需求（D-08：Q&A 批量导入 JSON 模板下载）契约克制、零后端复杂度**：
   - 在 `@lingshu/shared`（`packages/shared/src/kb.ts`）集中导出 `KB_QA_IMPORT_TEMPLATE_ITEMS`（SSOT，单测断言 100% 通过 `KbQaItemInputSchema`）；
   - 商家端 `KbQaPanel` 与管理端 `AdminPlatformUploadDrawer` 均采用纯前端 `Blob` 下载 `kb-qa-import-template.json`（零后端路由、零网络往返），按钮采用 `variant="text"` 不与抽屉唯一 `variant="primary"` 主按钮冲突（符合 NFR-02），提交前按 `KbQaItemInputSchema` 提供行级可读校验。
3. **UI 门禁（`lingshu-ui-ux` v4）核对**：零紫色、U1–U4 语义原语边界、640px 抽屉 + 原位微调、同屏唯一 `variant="primary"`、宽表操作列 `sticky: 'right'`、人类可读名称为主展示、单/多店与角色只读自适应均符合规范；不新增 `@lingshu/ui` 导出符号（零 U5 回归面）。

---

## 2. 本次审查重点与未覆盖范围

- **一轮 + 二轮累计核验源码**：
  - `packages/shared/src/{kb.ts,errors.ts,ids.ts,model-runtime.ts}`
  - `packages/core-domains/src/file/{file.service.ts,file-scene-policy.registry.ts}`
  - `packages/kb/src/services/{kb-management.service.ts,kb-search.service.ts}`、`packages/kb/src/ingest/kb-ingest.pipeline.ts`、`packages/kb/src/kb-foundation.pg-redis.integration.test.ts`
  - `packages/db/src/schema/tenant.ts`、`packages/db/src/repositories/{kb.repository.ts,kb-document.repository.ts}`
  - `apps/api/src/{app.ts,modules/kb/admin-kb.routes.ts,modules/kb/merchant-kb.routes.ts,modules/file/merchant-file.routes.ts,modules/file/public-mock-storage.routes.ts}`
  - `packages/ui/src/file-uploader.tsx`、`apps/web-merchant/src/{api-client.ts,hooks/use-file-upload.ts,router/routes.tsx}`、`apps/web-admin/src/{api/model-gateway-api.ts,router/routes.tsx}`
- **未覆盖范围**：静态原型 `spec/prototype/index.html` 的逐行 CSS 样式审查、以及实际运行环境的真机 PG/Redis 压测（留待实施阶段验证）。

---

## 3. 关键发现与改进要求

### P1-5（已解决 · 2026-12-09 终审复评通过）：`KbSandboxTab`「微调该片段」对 `QA` 切片存在静默丢修改且扣费风险，且缺少只读权限守卫约定

- **原证据**：
  - 原方案 §2.2.5 在 `KbSandboxTab`「为什么找到这条？」新增「微调该片段」「转为标准 Q&A」快捷纠偏入口，未区分 `chunkType === 'QA'` 与非 QA 切片，也未写明权限显隐规则。
  - 核查真实代码 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L634-L662)：`chunk.chunkType === 'QA'` 时忽略 `body.content` 却仍触发 `kb.ingest` 扣费；且 [kb.ts](../../../packages/shared/src/kb.ts#L306-L320) 的 `KbSearchHitDto` 不含 `qaQuestion`/`qaAnswer`。
- **复核依据**：`TECH_DESIGN.md` §2.2.5 与 T-06 已明确按 `canWriteKb` 守卫隐藏只读库（`PLATFORM_SHARED` 及店长视角 `TENANT_GLOBAL`）按钮，`chunkType !== 'QA'` 提交 `{ content }`，`chunkType === 'QA'` 严禁提交 `{ content }` 改为跳转 Tab 1 Q&A 视图编辑；「转为标准 Q&A」固定 `sourceChannel: 'manual_upload'` 且过滤可写库，T-06 已纳入单测覆盖。

### P1-6（已解决 · 2026-12-09 终审复评通过）：`listDocumentsPlatform` 新增 `tenants` 关联与 `keyword` 筛选存在 `count(*)` 漏 JOIN、平台租户空值及任务遗漏

- **原证据**：
  - 原方案 §2.2.3 要求 `listDocumentsPlatform` 联表 `tenants`/`knowledgeBases` 并按 `tenants.name` 模糊筛选，但 [kb.repository.ts](../../../packages/db/src/repositories/kb.repository.ts#L300-L317) 的 `count(*)` 无 `leftJoin(tenants)`，直接加条件将报 SQL 错误；且 `PLATFORM_TENANT_ID`（`tn_platform`）左联后 `tenantName` 可能为 `null`，T-01/T-03 亦未同步纳入相关交付与测试。
- **复核依据**：`TECH_DESIGN.md` §2.2.3、§2.3.3（已补充 `listDocumentsPlatform` 完整代码示意）、§2.2.6 与 T-01/T-03/T-07 已明确 `count(*)` 与 `items` 同步 `leftJoin(tenants)`、`escapeLikePattern` 转义、`PLATFORM_TENANT_ID` 前端兜底「平台官方」，并补齐 `AdminListTenantKbDocsQuerySchema.keyword` 与 PG 集成测试断言。

### P2-3（已解决 · 2026-12-09 终审复评通过）：`TECH_DESIGN.html` 审阅版与 `TECH_DESIGN.md` 存在版本失步

- **复核依据**：[TECH_DESIGN.html](../design/TECH_DESIGN.html) 已同步刷新，核验无未替换占位符，已完整包含 409 `existingDocumentTitle`、召回测试去分值与 QA 纠偏分流、`listDocumentsPlatform` 双联表及 `KB_QA_IMPORT_TEMPLATE_ITEMS` 模板下载设计。

---

### 历史发现复核记录（一轮评审 · 保留）

#### P1-1（已解决 · 2026-12-09 一轮复评通过）：错误码契约与 `packages/shared/src/errors.ts` 不一致，将导致编译报错与算力降级失效

- **原证据**：
  - 方案 §2.1.3、§2.3.1 在 `admin-file.routes.ts` 中使用 `AppError.of({ code: 'FILE_SCENE_FORBIDDEN', httpStatus: 403, ... })`，但 [errors.ts](../../../packages/shared/src/errors.ts#L8-L38) 中**不存在 `FILE_SCENE_FORBIDDEN`**，且 T-01/T-02 未规划修改 `errors.ts`。
  - 方案 §2.2.5 规定前端拦截 `INSUFFICIENT_CREDITS`、`TENANT_FROZEN`、`ACCOUNT_FROZEN`，但 [errors.ts](../../../packages/shared/src/errors.ts#L20-L43) 中真实定义的错误码为 **`BILLING_INSUFFICIENT_CREDITS`**（L39，`action: 'TOPUP_CREDITS'`）、**`TENANT_FROZEN_READONLY`**（L20）、**`CREDIT_ACCOUNT_FROZEN`**（L43）。
- **复核依据**：
  - `TECH_DESIGN.md` D-02、§2.1.3、§2.2.2、§2.3.1 与 T-02 已统一改为 `AppError.forbidden('管理端仅允许直传平台官方行业知识库文档或图片')`（`403 AUTH_FORBIDDEN`），不新增冗余错误码；
  - §2.1.2 时序图与 §2.2.5 算力/配额/冻结降级已对齐 `KB_QUOTA_EXCEEDED`、`BILLING_INSUFFICIENT_CREDITS`、`TENANT_FROZEN_READONLY`、`CREDIT_ACCOUNT_FROZEN` 及 `action ∈ {'TOPUP_CREDITS', 'UPGRADE_PLAN'}`，与 [errors.ts](../../../packages/shared/src/errors.ts#L20-L43) 一致。

#### P1-2（已解决 · 2026-12-09 一轮复评通过）：`FileUploader` 对非图片非 PDF 文档必现裂图报错，且本地 Mock 上传上限与错误文案遗漏

- **原证据**：
  - [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L66-L68) 与 [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L301-L355) 仅以 `!isPdf` 判断是否渲染 `<img>` 预览；同时 [use-file-upload.ts](../../../apps/web-merchant/src/hooks/use-file-upload.ts#L128) 在上传成功后会为任意文件拉取 `previewUrl`。当上传 `.docx` / `.xlsx` / `.csv` / `.md` / `.txt` 时，`FileRow` 会把文档下载链接塞入 `<img src={imgUrl} />`，必然触发 `onError` 并展示误导性报错条「预览已失效，点击刷新重新加载」。
  - [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L353) 操作按钮硬编码为「查看原图」，且 `onPreview` 为必填 prop；管理端 `admin-file.routes.ts` 未暴露 `/files/:fileId/download-url`，管理端点击该按钮将失败。
  - [use-file-upload.ts](../../../apps/web-merchant/src/hooks/use-file-upload.ts#L27) 的 `parseXhrError` 在 413 时仍硬编码「请压缩至 10 MB 以内后重试」。
  - [public-mock-storage.routes.ts](../../../apps/api/src/modules/file/public-mock-storage.routes.ts#L4) 的 `MOCK_UPLOAD_BODY_LIMIT = 15 * 1024 * 1024`（15 MiB），小于知识库文档上限（50MB）与图片上限（20MB）。
- **复核依据**：
  - `TECH_DESIGN.md` D-04、§2.2.4 与 T-04 已明确将 `isPdfFile` 替换为正向图片白名单 `isImageFile(file)`，非图片按钮文案改为「查看文件」，并将 `FileUploaderProps.onPreview` 改为可选（未传时隐藏预览按钮）；
  - §2.2.5 与 T-04 已同步覆盖 `use-file-upload.ts` 的 `parseXhrError`(413) 移除 “10 MB” 硬编码；
  - §2.2.2 与 T-02 已纳入 `public-mock-storage.routes.ts` 将 `MOCK_UPLOAD_BODY_LIMIT` 放宽至 `52 * 1024 * 1024`。

#### P1-3（已解决 · 2026-12-09 一轮复评通过）：两处代码设计与真实代码字段/方法不一致

- **原证据**：
  1. [kb-document.repository.ts](../../../packages/db/src/repositories/kb-document.repository.ts#L637-L650) **已存在** `listAssetsByParentIds(tx, tenantId, parentIds)`，其排序字段为 `asc(kbChunkAssets.sortOrder)`；方案 §2.2.3 与 §2.3.2 误作新增方法并写了不存在的 `kbChunkAssets.assetIndex`。
  2. [model-runtime.ts](../../../packages/shared/src/model-runtime.ts#L265-L266) 中 `embedding` 模型的 `configJson` 字段为 `defaultDimensions` 与 `supportedDimensions`，而非方案 §2.2.6 写的 `configJson.dimensions`。
- **复核依据**：
  1. `TECH_DESIGN.md` D-03、§2.2.3、§2.3.2 与 T-03 已删除重复新增仓储方法与 `assetIndex`，明确直接复用既有 `kbDocumentRepository.listAssetsByParentIds`（按 `asc(kbChunkAssets.sortOrder)` 排序）；
  2. §2.2.6 与 T-07 已改为读取 `model.configJson.defaultDimensions ?? 1024` 与 `model.configJson.supportedDimensions`（回退 `[1024, 1536]`），与 [model-runtime.ts](../../../packages/shared/src/model-runtime.ts#L265-L266) 一致。

#### P1-4（已解决 · 2026-12-09 一轮复评通过）：管理端平台库 5 端点缺少 `scope === 'PLATFORM_SHARED'` 显式断言落位

- **原证据**：方案 D-01 / §2.2.3 / R-01 要求管理端 5 个平台库薄路由前置断言 `kb.scope === 'PLATFORM_SHARED'`，但核查 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L177-L198) 与 `listDocuments` / `listQa` / `updateChunk` / `deleteDocument` / `retryFailedDocument` 均仅按 `ctx.tenantId`（`PLATFORM_TENANT_ID`）查询，未校验 `kb.scope === 'PLATFORM_SHARED'`；方案 §2.3.2 亦未给出断言代码落位。
- **复核依据**：`TECH_DESIGN.md` D-01、§2.2.3、§2.3.2 与 T-03 已明确在 `KbManagementService` 新增公开方法 `assertPlatformSharedKb(kbId)`（在 `PLATFORM_TENANT_ID` 事务内校验 `kb && kb.scope === 'PLATFORM_SHARED'`，否则抛 `404 KB_NOT_FOUND`），并给出了 `admin-kb.routes.ts` 5 个平台库薄路由统一前置调用示意及 T-03 真机集成测试越权覆盖要求。

#### P2-1（保留 · 已证实既有底座边界）：`PLAIN_TEXT` / `QA_SET` 文档失败后不可直接调用 `retry` 端点

- **证据**：[kb-ingest.pipeline.ts](../../../packages/kb/src/ingest/kb-ingest.pipeline.ts#L311-L313) 解析 `PLAIN_TEXT` / `QA_SET` 依赖队列载荷 `payload.plainText` / `payload.qaItems`，但 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L511-L522)（`retryFailedDocument`）与 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L960-L971)（`retryTenantDocumentAdmin`）重跑入队时仅传入 `storageFileId`（因纯文本与 Q&A 原文未落盘在 `kb_documents`）。
- **影响与建议**：商家端与管理端文档列表仅对 `sourceType === 'FILE' | 'IMAGE'` 的 `FAILED` 行开放「重试」按钮；对 `PLAIN_TEXT` / `QA_SET` 的 `FAILED` 行禁用或隐藏重试并提示「请删除后重新提交」，避免点击后再次失败。

#### P2-2（保留 · 建议）：静默轮询与分页/筛选切换的竞态保护

- **证据**：方案 §2.3.4 `useKbSilentPolling` 已实现并发锁与页面可见性感知，但未约定知识库切换、页码切换或 `keyword` 搜索变更时如何丢弃在途的旧轮询响应。
- **建议**：在文档/任务列表加载逻辑中维护请求序号 `requestSeqRef`（或 `AbortController`），仅当响应对应最新请求序号时更新表格状态。

---

## 4. 减法与边界核对

| 分类 | 事项 | 依据 |
|---|---|---|
| **已完成闭环（一轮 + 终审复评）** | P1-1（错误码对齐）、P1-2（`FileUploader` 非图片预览兼容、413 文案与 52 MiB Mock 上限）、P1-3（复用既有 `listAssetsByParentIds` 与 `defaultDimensions`/`supportedDimensions`）、P1-4（`assertPlatformSharedKb` 显式断言）、P1-5（`KbSandboxTab` 权限守卫与 QA 切片分流编辑）、P1-6（`listDocumentsPlatform` `count(*)` 同步 `leftJoin(tenants)`、`PLATFORM_TENANT_ID` 兜底与 T-01/T-03 补齐）、P2-3（`TECH_DESIGN.html` 同步渲染） | 均已在 `TECH_DESIGN.md` 与 `TECH_DESIGN.html` 完整落位并核验通过 |
| **实施阶段可选优化（P2）** | P2-1（仅对 `FILE`/`IMAGE` 失败行开放「重试」）、P2-2（静默轮询维护 `requestSeqRef` 防旧响应覆盖） | 收益明确且改动小，建议在 T-05 / T-07 编码时顺手落实，不阻断方案通过 |
| **保持现状 / 延后** | 1）不新增 `@lingshu/ui` 导出组件（保持零 U5 风险）；<br>2）不新增后端模板下载接口（D-08 采用 `@lingshu/shared` SSOT + 纯前端 `Blob` 下载 `kb-qa-import-template.json`）；<br>3）不扩展 `KbSearchHitDto` 返回 QA 拆解字段（前端跳转 Q&A 视图即可满足 MVP）；<br>4）不引入文档解析 SSE 推送（4s 静默轮询足够）；<br>5）`PLAIN_TEXT`/`QA_SET` 失败原文落盘重跑留待后续需求 | 严守 MVP 边界，不提前建设 |

---

## 5. 业务测试缺口回传

当前 `mai-specs/973-knowledge-base-ui/` 尚未建立 `test/TEST_PLAN.md`。结合本次新增修订，除方案 §6 原有 3 组场景外，提测前建议由编排者安排 `my-create-test-plan` 一并补齐：
1. 重复文档 `409 KB_DUPLICATE_DOCUMENT` 按需弹窗显示 `existingDocumentTitle` → 一键免重传覆盖闭环（`AC-02`）；
2. 召回测试命中 `QA` 与非 `QA` 切片、以及平台库/店长看品牌通用库时的「微调该片段」权限与行为（`AC-06`）；
3. 管理端跨租户按租户名称模糊/租户 ID 精确筛选及平台官方库文档 `tenantName` 展示（`AC-09`）。
