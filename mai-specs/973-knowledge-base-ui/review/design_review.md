# 技术方案评审报告：企业级知识库双端前端工作台（973）

> [返回需求简报](../BRIEF.md) | [产品规格 PRD](../spec/PRD.md) | [技术方案](../design/TECH_DESIGN.md)
>
> 评审日期：2026-12-08（复评：2026-12-09） | 评审对象：`mai-specs/973-knowledge-base-ui/design/TECH_DESIGN.md` | 代码基线：`main @ 05b7b59` | 评审结论：**通过**（初评 P1-1 ~ P1-4 已全部闭环）

---

## 1. 总体结论与依据

**结论：通过**（无 P0 阻断，初评 4 项 P1 问题已全部按真实代码契约修正并复核闭环；2 项 P2 建议保留为实施阶段注意事项，不阻断进入编码）。

**复评判断依据（2026-12-09）**：
1. **P1-1 ~ P1-4 全部闭环且与真实源码一致**：已逐条复核修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html)，并检索确认两份文档中已无 `FILE_SCENE_FORBIDDEN`、旧版算力/冻结错误码、`assetIndex`、`configJson.dimensions` 等陈旧残留。
2. **MVP 范围克制、复用充分**：不新增数据库表与迁移 SQL，不新增 `@lingshu/ui` 导出符号（零 U5 回归面），复用既有 `kbDocumentRepository.listAssetsByParentIds` 与 `AppError.forbidden`，3 项后端最小闭环补齐（`CHG-02` / `CHG-03` / `CHG-04`）均直接对应 PRD 已确认的 AC（`AC-02` / `AC-04` / `AC-08` / `AC-09`），无推测性扩展。
3. **UI 门禁（`lingshu-ui-ux` v4）对齐充分**：零紫色、U1–U4 语义原语边界、640px 抽屉 + 原位微调容器选型、同屏唯一 `variant="primary"`、宽表操作列 `sticky: 'right'`、单/多店与角色只读自适应均符合规范；`FileUploader` 内部改动对既有 KYB/合规场景 100% 向后兼容；T-08 显式纳入 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

---

## 2. 本次审查重点与未覆盖范围

- **本次重点核验**：
  - `packages/shared/src/kb.ts`、`packages/shared/src/errors.ts`、`packages/shared/src/model-runtime.ts`
  - `packages/core-domains/src/file/{file.service.ts,file-scene-policy.registry.ts}`
  - `packages/kb/src/services/kb-management.service.ts`、`packages/kb/src/ingest/kb-ingest.pipeline.ts`
  - `packages/db/src/repositories/{kb.repository.ts,kb-document.repository.ts}`
  - `apps/api/src/{app.ts,modules/kb/admin-kb.routes.ts,modules/kb/merchant-kb.routes.ts,modules/file/merchant-file.routes.ts,modules/file/public-mock-storage.routes.ts}`
  - `packages/ui/src/file-uploader.tsx`、`apps/web-merchant/src/{api-client.ts,hooks/use-file-upload.ts,router/routes.tsx}`、`apps/web-admin/src/{api/model-gateway-api.ts,router/routes.tsx}`
- **未覆盖范围**：静态原型 `spec/prototype/index.html` 的逐行 CSS 样式审查、以及实际运行环境的真机 PG/Redis 压测（留待实施阶段验证）。

---

## 3. 关键发现与改进要求

### P1-1（已解决 · 2026-12-09 复评通过）：错误码契约与 `packages/shared/src/errors.ts` 不一致，将导致编译报错与算力降级失效

- **原证据**：
  - 方案 §2.1.3、§2.3.1 在 `admin-file.routes.ts` 中使用 `AppError.of({ code: 'FILE_SCENE_FORBIDDEN', httpStatus: 403, ... })`，但 [errors.ts](../../../packages/shared/src/errors.ts#L8-L38) 中**不存在 `FILE_SCENE_FORBIDDEN`**，且 T-01/T-02 未规划修改 `errors.ts`。
  - 方案 §2.2.5（第 267 行）规定前端拦截 `INSUFFICIENT_CREDITS`、`TENANT_FROZEN`、`ACCOUNT_FROZEN`，但 [errors.ts](../../../packages/shared/src/errors.ts#L20-L43) 中真实定义的错误码为 **`BILLING_INSUFFICIENT_CREDITS`**（L39，`action: 'TOPUP_CREDITS'`）、**`TENANT_FROZEN_READONLY`**（L20）、**`CREDIT_ACCOUNT_FROZEN`**（L43）。
- **复核依据**：
  - `TECH_DESIGN.md` D-02、§2.1.3、§2.2.2、§2.3.1 与 T-02 已统一改为 `AppError.forbidden('管理端仅允许直传平台官方行业知识库文档或图片')`（`403 AUTH_FORBIDDEN`），不新增冗余错误码；
  - §2.1.2 时序图与 §2.2.5 算力/配额/冻结降级已对齐 `KB_QUOTA_EXCEEDED`、`BILLING_INSUFFICIENT_CREDITS`、`TENANT_FROZEN_READONLY`、`CREDIT_ACCOUNT_FROZEN` 及 `action ∈ {'TOPUP_CREDITS', 'UPGRADE_PLAN'}`，与 [errors.ts](../../../packages/shared/src/errors.ts#L20-L43) 一致。

### P1-2（已解决 · 2026-12-09 复评通过）：`FileUploader` 对非图片非 PDF 文档必现裂图报错，且本地 Mock 上传上限与错误文案遗漏

- **原证据**：
  - [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L66-L68) 与 [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L301-L355) 仅以 `!isPdf` 判断是否渲染 `<img>` 预览；同时 [use-file-upload.ts](../../../apps/web-merchant/src/hooks/use-file-upload.ts#L128) 在上传成功后会为任意文件拉取 `previewUrl`。当上传 `.docx` / `.xlsx` / `.csv` / `.md` / `.txt` 时，`FileRow` 会把文档下载链接塞入 `<img src={imgUrl} />`，必然触发 `onError` 并展示误导性报错条「预览已失效，点击刷新重新加载」。
  - [file-uploader.tsx](../../../packages/ui/src/file-uploader.tsx#L353) 操作按钮硬编码为「查看原图」，且 `onPreview` 为必填 prop；管理端 `admin-file.routes.ts` 未暴露 `/files/:fileId/download-url`，管理端点击该按钮将失败。
  - [use-file-upload.ts](../../../apps/web-merchant/src/hooks/use-file-upload.ts#L27) 的 `parseXhrError` 在 413 时仍硬编码「请压缩至 10 MB 以内后重试」（方案 §2.2.5 仅提及修改 `mapFileUploadError`）。
  - [public-mock-storage.routes.ts](../../../apps/api/src/modules/file/public-mock-storage.routes.ts#L4) 的 `MOCK_UPLOAD_BODY_LIMIT = 15 * 1024 * 1024`（15 MiB），小于知识库文档上限（50MB）与图片上限（20MB）。
- **复核依据**：
  - `TECH_DESIGN.md` D-04、§2.2.4 与 T-04 已明确将 `isPdfFile` 替换为正向图片白名单 `isImageFile(file)`，非图片按钮文案改为「查看文件」，并将 `FileUploaderProps.onPreview` 改为可选（未传时隐藏预览按钮）；
  - §2.2.5 与 T-04 已同步覆盖 `use-file-upload.ts` 的 `parseXhrError`(413) 移除 “10 MB” 硬编码；
  - §2.2.2 与 T-02 已纳入 `public-mock-storage.routes.ts` 将 `MOCK_UPLOAD_BODY_LIMIT` 放宽至 `52 * 1024 * 1024`。

### P1-3（已解决 · 2026-12-09 复评通过）：两处代码设计与真实代码字段/方法不一致

- **原证据**：
  1. [kb-document.repository.ts](../../../packages/db/src/repositories/kb-document.repository.ts#L637-L650) **已存在** `listAssetsByParentIds(tx, tenantId, parentIds)`，其排序字段为 `asc(kbChunkAssets.sortOrder)`；方案 §2.2.3 与 §2.3.2 误作新增方法并写了不存在的 `kbChunkAssets.assetIndex`。
  2. [model-runtime.ts](../../../packages/shared/src/model-runtime.ts#L265-L266) 中 `embedding` 模型的 `configJson` 字段为 `defaultDimensions` 与 `supportedDimensions`，而非方案 §2.2.6（第 296 行）写的 `configJson.dimensions`。
- **复核依据**：
  1. `TECH_DESIGN.md` D-03、§2.2.3、§2.3.2 与 T-03 已删除重复新增仓储方法与 `assetIndex`，明确直接复用既有 `kbDocumentRepository.listAssetsByParentIds`（按 `asc(kbChunkAssets.sortOrder)` 排序）；
  2. §2.2.6 与 T-07 已改为读取 `model.configJson.defaultDimensions ?? 1024` 与 `model.configJson.supportedDimensions`（回退 `[1024, 1536]`），与 [model-runtime.ts](../../../packages/shared/src/model-runtime.ts#L265-L266) 一致。

### P1-4（已解决 · 2026-12-09 复评通过）：管理端平台库 5 端点缺少 `scope === 'PLATFORM_SHARED'` 显式断言落位

- **原证据**：方案 D-01 / §2.2.3 / R-01 要求管理端 5 个平台库薄路由前置断言 `kb.scope === 'PLATFORM_SHARED'`，但核查 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L177-L198) 与 `listDocuments` / `listQa` / `updateChunk` / `deleteDocument` / `retryFailedDocument` 均仅按 `ctx.tenantId`（`PLATFORM_TENANT_ID`）查询，未校验 `kb.scope === 'PLATFORM_SHARED'`；方案 §2.3.2 亦未给出断言代码落位。
- **复核依据**：`TECH_DESIGN.md` D-01、§2.2.3、§2.3.2 与 T-03 已明确在 `KbManagementService` 新增公开方法 `assertPlatformSharedKb(kbId)`（在 `PLATFORM_TENANT_ID` 事务内校验 `kb && kb.scope === 'PLATFORM_SHARED'`，否则抛 `404 KB_NOT_FOUND`），并给出了 `admin-kb.routes.ts` 5 个平台库薄路由统一前置调用示意及 T-03 真机集成测试越权覆盖要求。

### P2-1（已证实 · 既有底座边界）：`PLAIN_TEXT` / `QA_SET` 文档失败后不可直接调用 `retry` 端点

- **证据**：[kb-ingest.pipeline.ts](../../../packages/kb/src/ingest/kb-ingest.pipeline.ts#L311-L313) 解析 `PLAIN_TEXT` / `QA_SET` 依赖队列载荷 `payload.plainText` / `payload.qaItems`，但 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L511-L522)（`retryFailedDocument`）与 [kb-management.service.ts](../../../packages/kb/src/services/kb-management.service.ts#L960-L971)（`retryTenantDocumentAdmin`）重跑入队时仅传入 `storageFileId`（因纯文本与 Q&A 原文未落盘在 `kb_documents`）。
- **影响与建议**：商家端与管理端文档列表仅对 `sourceType === 'FILE' | 'IMAGE'` 的 `FAILED` 行开放「重试」按钮；对 `PLAIN_TEXT` / `QA_SET` 的 `FAILED` 行禁用或隐藏重试并提示「请删除后重新提交」，避免点击后再次失败。

### P2-2（建议）：静默轮询与分页/筛选切换的竞态保护

- **证据**：方案 §2.3.4 `useKbSilentPolling` 已实现并发锁与页面可见性感知，但未约定知识库切换、页码切换或 `keyword` 搜索变更时如何丢弃在途的旧轮询响应。
- **建议**：在文档/任务列表加载逻辑中维护请求序号 `requestSeqRef`（或 `AbortController`），仅当响应对应最新请求序号时更新表格状态。

---

## 4. 减法与边界核对

| 分类 | 事项 | 依据 |
|---|---|---|
| **已完成闭环（原通过条件）** | P1-1（错误码对齐）、P1-2（`FileUploader` 非图片预览兼容、413 文案与 52 MiB Mock 上限）、P1-3（复用既有 `listAssetsByParentIds` 与 `defaultDimensions`/`supportedDimensions`）、P1-4（`assertPlatformSharedKb` 显式断言） | 均已在修订后的 `TECH_DESIGN.md` 与 `TECH_DESIGN.html` 完整落位并复评通过 |
| **实施阶段可选优化（P2）** | P2-1（仅对 `FILE`/`IMAGE` 失败行开放「重试」，`PLAIN_TEXT`/`QA_SET` 引导删除重提）、P2-2（静默轮询列表维护 `requestSeqRef` 防旧响应覆盖） | 收益明确且改动极小，建议在 T-05 / T-07 编码时顺手落实，不阻断方案通过 |
| **可以删除或简化** | 1）删除新增 `FILE_SCENE_FORBIDDEN` 错误码，复用 `AUTH_FORBIDDEN`；<br>2）删除 T-03 中重复新增 `listAssetsByParentIds` 的工作项（直接复用既有方法） | 避免冗余错误码与重复仓储代码 |
| **保持现状 / 延后** | 1）不新增 `@lingshu/ui` 导出组件（保持零 U5 风险）；<br>2）不引入文档解析 SSE 推送（4s 静默轮询足够满足 MVP）；<br>3）`PLAIN_TEXT`/`QA_SET` 失败原文落盘重跑留待后续需求，本期前端按 P2-1 引导重提 | 严守 MVP 边界，不提前建设 |

---

## 5. 业务测试缺口回传

当前 `mai-specs/973-knowledge-base-ui/` 尚未建立 `test/TEST_PLAN.md`。方案 §6 识别的 3 组核心验收场景（双角色/单多店权限矩阵、多源上传含 `.md` 空 MIME 与 4s 轮询/409/算力降级恢复、跨端联动与管理端隐私红线）覆盖了主要交付风险；建议由编排者在实施完成提测前按需安排 `my-create-test-plan` 补齐（不阻断当前进入实施）。
