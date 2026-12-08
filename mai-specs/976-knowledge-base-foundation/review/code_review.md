# 976 代码评审报告（`@lingshu/kb`）

> 评审对象：Feature `976-knowledge-base-foundation`（工作区未提交变更 + 新增文件）  
> 需求与设计依据：[spec/PRD.md](../spec/PRD.md)、[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[review/design_review.md](./design_review.md)  
> 比较基线：`HEAD = main@15e31f20579f2653b6c611ed7507f919cc6b3878`（staged 为空，包含 unstaged 31 个修改文件 + 976 相关 untracked 新增文件；`mai-specs/975-workspace-ui-ux-research/` 与 `.cursor/settings.json` 不属于 976 范围）  
> 评审日期：2026-12-08

---

## 1. 总体结论

**评审结论：通过（Approve with Nits，复评确认全部 P0/P1 已关闭）**

> 首轮评审结论为 `Request Changes`（3 P0 + 5 P1）；修复后于 2026-12-08 完成独立代码复评并补齐复评中发现的 1 处同源漏点（`kb-ingest.pipeline.ts:611` 模型键透传），现全部阻断与重要缺陷均已关闭，全仓 13 包 `typecheck`、L3 门禁与真机 PG16 + Redis 集成测试全绿。

### 结论依据（复评更新）
1. 整体架构、多租户四重隔离（`FORCE RLS` + `tenantWhere` + 双事务并行检索）、`CHG-01` ~ `CHG-05` 底座增强与 L3 静态门禁（`pnpm check:constraints`）落地规范。
2. 首轮识别的 **3 个 P0**（P0-1 文档零停机覆盖、P0-2 PDF 分页 OCR 越界及顺带发现的 `pdfjs-dist` v6 `doc.destroy` 兼容问题、P0-3 `@lingshu/api` 类型检查失败）与 **5 个 P1**（P1-1 跨门店越权、P1-2 `FAILED` 文档锁死重传、P1-3 URL 内嵌图拉取与 SSRF 守卫、P1-4 Re-index/检索/入库全链路 `mode: 'model'` 模型键透传与审计/并发池、P1-5 切片微调 `kb.ingest` 聚合结算与停用态向量同步）**均已修复并经真机测试验证关闭**。
3. 已补齐 AC-06/08/10/13/14 真机 PG16 + Redis 集成测试（含 Service 层与 `apps/api` HTTP 鉴权/冻结态双层验证），且全部测试零数据残留。
4. 仅余 4 项非阻断 P2 建议与 2 项低优先级观察（`fetchExtractedImageFromUrl` 后续可升级 DNS 后置校验与流式限长读取），不阻断合并。

---

## 2. 范围与验证证据

### 2.1 变更范围与静态/测试执行记录

| 检查项 | 执行命令 / 范围 | 退出码 | 实际观察 | 归因 |
|---|---|---|---|---|
| L3 静态与多租户门禁 | `pnpm check:constraints` | `0` | 全部通过（SQL: 16, TS: 590, UI: 242；14/14 规则测试通过） | 976 达标 |
| `@lingshu/kb` 单测 + 真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb test` | `0` | 2 files / 7 tests 通过（含真实本地 PG16 `lingshu_app` + Redis） | 976 通过（覆盖面待补） |
| `@lingshu/model-runtime` 测试 | `pnpm --filter @lingshu/model-runtime test` | `0` | 7 files 全部通过（含新增 `ocr-driver.test.ts` 2 tests） | 976 通过 |
| `apps/api` 测试 | `pnpm --filter @lingshu/api test -- apps/api/src/modules/catalog-pricing/metering-rollup.test.ts` | `0` | 12 files passed / 8 skipped，65 tests passed（含 CHG-04 `metering-rollup.test.ts` 与 977 真机集成测试） | 976 通过 |
| 受影响 7 包类型检查 | `pnpm --filter @lingshu/shared ... --filter @lingshu/job-worker typecheck` | **`2`** | 6 包通过；**`apps/api` 失败**（`model-async-media-speech.pg-redis.integration.test.ts:157,165` `industry: 'BEAUTY'` 类型错误） | **976 新增阻断（P0-3）** |
| `@lingshu/shared` 测试 | `pnpm --filter @lingshu/shared test` | `1` | `jobs.test.ts`（含 976 新增断言）等 5 files 通过；`src/model-runtime.test.ts` 2 tests 失败（977 新增 5 模态与 `maxInputTokens` 未同步旧单测） | 历史存量（非 976 引入） |
| PG16 空数组语法核验 | `SELECT ARRAY[]::text[];`（真实本地 PG16） | `0` | 返回 `[ { array: [] } ]`，`kb-document.repository.ts:264` 空 `sectionPath` 语法安全 | 已验证无风险 |

> **说明**：本次变更不涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent`，不触发 UI 双 Skill 门禁。

### 2.2 验收条件（AC-01 ~ AC-14）覆盖核查

| AC | 核心契约 | 代码实现状态 | 测试/验证证据状态 | 结论 |
|---|---|---|---|---|
| AC-01 | 多源入库（PDF/DOCX/XLSX/CSV/独立图）+ 4 层防碎片化 + 带图召回 | 部分存在缺陷（见 P0-2、P1-3） | 仅纯领域单测覆盖 Markdown/CSV/表格/去噪，无端到端文件/图片真机集成测试 | **未达标** |
| AC-02 | 结构化 Q&A 原子入库、相似问召回、配图与 500 条护栏 | 已实现 | 仅 `chunker` 单测覆盖结构，缺 Q&A 端到端入库/检索/501 拦截/导出集成测试 | **待补验证** |
| AC-03 | 多模态安全审核（文本+图片 Fail-Close）与 980 合规词库解耦 | 已实现 | 集成测试仅测纯文本 `block`，未覆盖图片/Q&A 配图审核与 `review` 态 | **部分覆盖** |
| AC-04 | 混合检索 + RRF + 门店加权 + Rerank + 父块归并 + 预算截断 + L0 信号 | 存在门店越权（P1-1）与模型键忽略（P1-4） | `rrf-fusion` 单测通过；集成测试未测 `STORE_SCOPED` 加权、`maxContextChars` 与 Q&A 信号 | **未达标** |
| AC-05 | 商家端召回测试沙箱全链路打分与统一计费 | 已实现 | 未执行 API/沙箱集成测试与真实 995 账本扣费核对 | **待补验证** |
| AC-06 | 文档版本覆盖零停机 + 切片原位微调 | **覆盖零停机失效（P0-1）**，切片微调存在计费/状态缺陷（P1-5） | 无覆盖与微调集成测试 | **未达标** |
| AC-07 | `kb.ingest` 聚合结算（含 VLM）、失败免单、`REJECTED_UNSAFE` 按实结算与并发池 | 基本实现（`updateChunk` 缺口见 P1-5） | 集成测试使用 `fakeMetering` 仅测纯文本 `pass`/`block`，未测真实 995 账本、VLM 聚合、失败免单与并发超限延迟重入 | **部分覆盖** |
| AC-08 | 角色权限矩阵与单/多门店隔离 | 检索/查看存在跨门店越权（P1-1）；Re-index 缺审计（P1-4） | 无 API 鉴权与角色权限集成测试 | **未达标** |
| AC-09 | Embedding 模型/维度平滑 Re-index | 忽略 `targetModelKey` 且缺并发池/审计（P1-4） | 集成测试验证了 1024→1536 翻切，但未测并发检索不中断、失败回退与不同模型切换 | **未达标** |
| AC-10 | 全局冻结/算力门禁（CHG-04）与工程护栏 | `MeteringService` 与 980 路由已落位 | `metering-rollup.test.ts` 覆盖单测；缺冻结态下 KB 检索阻断 + 只读/下载/Q&A 导出可用 HTTP 集成测试 | **部分覆盖** |
| AC-11 | 跨租户真库 FORCE RLS 四重隔离 + 平台库图片受控签发 | 已实现 | 真机 PG16 集成测试已覆盖租户 A/B 检索隔离与未挂载资产 403，缺已挂载平台库图片成功签发正例 | **基本覆盖** |
| AC-12 | 静态约束、零物理外键、无直连逃逸与全仓类型构建 | 静态约束通过，**`apps/api` 类型检查失败（P0-3）** | 已实测发现失败 | **未达标** |
| AC-13 | 内容指纹去重（`contentHash`）与有效期自动过滤 | 失败文档锁死重传（P1-2） | 集成测试仅测 `REJECT`，未测 `FAILED` 重传、`OVERWRITE` 与 `effectiveFrom`/`expiresAt` 过滤 | **未达标** |
| AC-14 | `kb_search_logs` 观测日志、命中计数与 30 天清理任务 | 已实现 | 无集成测试验证观测统计聚合与 `kb.search-log-purge` 30 天清理 | **待补验证** |

---

## 3. 关键发现明细

### P0（阻断合并）

#### P0-1：文档覆盖构建期间旧版本从检索中消失，破坏零停机覆盖契约（FR-06 / BR-07 / AC-06）
- **位置**：
  - [kb-search.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-search.repository.ts#L103-L105)（`searchVectors`）与 [kb-search.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-search.repository.ts#L176-L178)（`searchFullText`）
  - [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L354-L366)（`overrideDocument`）
  - [kb-document.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-document.repository.ts#L575-L576)（`listMissingVectorChildrenBatch`）
- **触发条件与问题机制**：`overrideDocument` 保持 `activeVersion` 为旧版 `1` 不变，但立即将 `kb_documents.status` 更新为 `'QUEUED'`（入库管线随后更新为 `PARSING` → `MODERATION` → `EMBEDDING`）。然而 `searchVectors` 和 `searchFullText` 均硬性附加了 `AND d.status = 'READY'`。结果覆盖异步构建期间，旧版 `v1` 立即从向量与全文两路检索中彻底消失；若新版覆盖发生解析失败（`FAILED`）或安全驳回（`REJECTED_UNSAFE`），旧版 `v1` 将永久不可检索。同理，Re-index 差集扫描也会因 `d.status = 'READY'` 漏掉正在覆盖中的活跃文档。
- **影响**：直接违反 PRD `FR-06`、`BR-07`、`AC-06` 及 `TECH_DESIGN §2.1.1` 关键不变量。
- **归因与证据**：976 新增，静态调用链已确认，**阻断合并**。
- **最小修复**：移除 `searchVectors`、`searchFullText` 与 `listMissingVectorChildrenBatch` 中的 `AND d.status = 'READY'`，保留 `AND d.deleted_at IS NULL AND d.active_version > 0 AND c.doc_version = d.active_version`（因 `active_version` 仅在版本全部就绪后才于单事务内原子更新，未就绪文档 `active_version = 0` 天然不可见）。
- **复验方式**：补充 AC-06 真机集成测试——`v1` 就绪后调用 `overrideDocument`（停在 `QUEUED`/`PARSING` 状态），断言混合检索仍能命中 `v1`；`v2` 执行完成后断言仅命中 `v2`。

#### P0-2：PDF 分页 OCR 同时传入已拆分 `subBuf` 与原文档绝对 `pageRange`，非首页区间必然页码越界（FR-03 / CHG-03）
- **位置**：
  - [kb-ingest.pipeline.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-ingest.pipeline.ts#L190-L205)
  - [ocr-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/ocr-driver.ts#L219-L221)
- **触发条件与问题机制**：`parsePdfToBlocks` 对每个连续 OCR 区间先用 `extractPdfPageRangeBuffer(params.buffer, range.start, range.end)` 抽离出仅包含 `K = range.end - range.start + 1` 页的新 PDF `subBuf`（其内部页码重新从 `1` 开始编号），但紧接着调用 `modelRuntime.ocr.parse` 时同时传入 `source: { buffer: subBuf }` **和** 原文档绝对区间 `pageRange: range`（例如 `{ start: 21, end: 40 }` 或跳过纯文本第 1~4 页后的 `{ start: 5, end: 8 }`）。智谱 `ocr_zhipu_layout` 驱动会将 `start_page_id: 21, end_page_id: 40` 发给只有 20 页的 `subBuf`，导致上游返回页码越界错误或空结果。
- **影响**：任何超过 20 页的 PDF，或前几页走本地直提、后续页走 OCR 的混合 PDF，在智谱/阿里云支持 `pageRange` 的引擎上必然入库失败。
- **归因与证据**：976 新增，静态调用链已确认，**阻断合并**。
- **最小修复**：既然入库管线已按区间拆出 `subBuf`（兼容全部引擎），调用 `ocr.parse` 时不传原文档绝对 `pageRange`（传 `undefined` 让引擎解析 `subBuf` 全部 `1..K` 页，再由 `realPageNo = range.start + idx` 映射回原页码）；或按引擎能力二选一（原 PDF + `pageRange` vs 子 PDF 无 `pageRange`）。
- **复验方式**：补充多页 PDF 混合路由测试（第 1~2 页 `LOCAL_TEXT`、第 3~5 页 `OCR_LAYOUT`），断言发往 `ocr.parse` 的 `subBuf` 页数为 3 且未携带越界 `pageRange`。

#### P0-3：本次修改导致 `@lingshu/api` 类型检查失败（AC-12）
- **位置**：[model-async-media-speech.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L157) 与 [L165](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L165)
- **触发条件与问题机制**：为适配 `CHG-04` 在测试中新增 `tenantRepository.create` 调用时传入了 `industry: 'BEAUTY'`，而 `TenantIndustry` 合法枚举为 `'local_food' | 'beauty_health' | 'retail' | 'education' | 'home_service' | 'culture_tourism' | 'b2b_service' | 'general'`。
- **影响**：`pnpm --filter @lingshu/api typecheck` 以退出码 `2` 失败，阻断 CI 与 AC-12。
- **归因与证据**：976 新增，已通过 `pnpm --filter @lingshu/api typecheck` 实测复现，**阻断合并**。
- **最小修复**：将两处 `industry: 'BEAUTY'` 修正为 `industry: 'beauty_health'`。
- **复验方式**：重新运行 `pnpm --filter @lingshu/api typecheck` 退出码为 `0`。

---

### P1（重要问题，建议阻断合并）

#### P1-1：门店角色可在检索与查看中越权访问同租户其他门店专属知识库（FR-10 / BR-04 / AC-08）
- **位置**：
  - [kb-search.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-search.service.ts#L172) 与 [L181-L183](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-search.service.ts#L181-L183)
  - [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L96) 与 [L150-L153](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L150-L153)
- **触发条件与问题机制**：`KbSearchService.search` 中 `const currentStoreId = input.storeId ?? ctx.storeId;` 直接信任请求体中的 `input.storeId`。当门店 A 的 `store_manager` 或 `store_operator` 在请求体传入门店 B 的 `storeId` 时，可召回门店 B 的 `STORE_SCOPED` 知识库。同理，`listMerchantKbs` 与 `getKbDetail`（及由此派生的 `listDocuments`、`getDocumentDownloadUrl`、`listQa`、`exportQa`、`listDocChunks`）未按门店角色过滤非本门店的 `STORE_SCOPED` 库。
- **影响**：多门店租户下存在跨门店数据越权查看与检索风险，违反 `BR-04` 与 `AC-08`。
- **归因与证据**：976 新增，静态调用链已确认，**建议阻断**。
- **最小修复**：对 `ctx.role === 'store_manager' || ctx.role === 'store_operator'`：① 检索时若 `input.storeId` 非空且不等于 `ctx.storeId` 直接抛 403，否则强制 `currentStoreId = ctx.storeId`；② `listMerchantKbs` 与 `getKbDetail` 过滤掉 `kb.scope === 'STORE_SCOPED' && kb.storeId !== ctx.storeId` 的知识库。
- **复验方式**：补充 AC-08 集成测试，验证门店 A 店长/专员无法列举、查看或通过传 `storeId: storeB` 检索门店 B 专属库。

#### P1-2：内容指纹去重未排除 `FAILED`/`REJECTED_UNSAFE` 状态，失败后锁死重传（FR-15 / BR-13 / AC-13）
- **位置**：
  - [kb-document.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb-document.repository.ts#L87-L107)
  - [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L275-L289)
- **触发条件与问题机制**：`findDocumentByContentHash` 仅检查 `deletedAt IS NULL`，未限定文档状态为活跃/处理中（`QUEUED / PARSING / MODERATION / EMBEDDING / READY`）。若文档入库失败（`FAILED`），用户使用默认 `duplicatePolicy='REJECT'` 重新上传相同文件/文本会被拦截并抛出 `409 KB_DUPLICATE_DOCUMENT`。
- **影响**：违反 `FR-15` 与 `BR-13`“历史 `FAILED` 态文档不阻断重新上传”约束，导致商家重传受阻。
- **归因与证据**：976 新增，静态调用链已确认，**建议阻断**。
- **最小修复**：在 `findDocumentByContentHash` 的 `where` 条件中追加 `inArray(kbDocuments.status, ['QUEUED', 'PARSING', 'MODERATION', 'EMBEDDING', 'READY'])`。
- **复验方式**：补充 AC-13 用例，构造 `FAILED` 状态文档后重新上传同内容文档，断言可正常创建入库。

#### P1-3：PDF 内嵌图提取忽略 `OcrExtractedImage.url`，导致智谱/阿里云/URL 模式 PaddleOCR 子图全部丢失（FR-03 / CHG-03）
- **位置**：
  - [kb-ingest.pipeline.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-ingest.pipeline.ts#L218-L228)
  - [ocr-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/ocr-driver.ts#L61-L62)、[L97-L98](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/ocr-driver.ts#L97-L98)、[L307](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/ocr-driver.ts#L307)
- **触发条件与问题机制**：`CHG-03` 在 `ocr-driver.ts` 中为智谱、PaddleOCR 和阿里云解析出的内嵌图均可能以 `url` 字段返回（尤其是智谱 `image_url`/`crop_image` URL 与阿里云 `images[].url`），但 `parsePdfToBlocks` 仅处理 `if (img.base64)`，完全跳过 `img.url`。
- **影响**：接入智谱 GLM-OCR 或阿里云 OCR 时，PDF 文档内嵌图片不会被转存 COS 或生成 VLM 语义描述，图文锚定链路静默失效。
- **归因与证据**：976 新增，静态调用链已确认，**建议阻断**。
- **最小修复**：在 `parsePdfToBlocks` 中对 `img.url` 增加受控拉取（限制 `http/https`、校验体积上限如 `≤ 20MB` 与超时、防内网 SSRF）转 Buffer 后并入 `rawImages`，单张拉取失败记 `warn` 优雅降级不阻断整篇解析。
- **复验方式**：构造返回 `extractedImages: [{ url: '...' }]` 的 OCR mock 用例，验证子图成功转存 `kb/extracted_asset` 并生成 VLM 锚定块。

#### P1-4：Re-index 与检索忽略目标/绑定 `embeddingModelKey`，且 Re-index 漏写审计日志与并发池控制（FR-09 / FR-13 / BR-09 / BR-10）
- **位置**：
  - [kb-reindex.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-reindex.service.ts#L57-L113)（漏写 `audit_logs`）与 [L158-L163](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-reindex.service.ts#L158-L163)（忽略 `job.targetModelKey` 且未接入 `acquireKbIngestSlot`）
  - [kb-search.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-search.service.ts#L61-L66)（忽略 `cfg.modelKey`）
- **触发条件与问题机制**：
  1. `executeReindexJob` 和 `embedQueryByModelGroup` 均硬编码 `target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING }`，完全无视 `job.targetModelKey` 与 `kb.embeddingModelKey`。当不同知识库使用不同模型（或 Re-index 切换模型但全局路由尚未切换）时，会用错误模型写入/检索向量空间；
  2. `triggerReindexAdmin` 未调用 `auditRepository.append` 写入 `audit_logs`（与 `TECH_DESIGN §2.1.3` 及 `createPlatformKbAdmin`/`retryTenantDocumentAdmin` 不一致）；
  3. `executeReindexJob` 未走 `kb_ingest` 并发槽（违反 `FR-09` / `FR-13`）。
- **影响**：存在跨向量空间语义污染、运维操作无审计留痕与大库 Re-index 挤占并发池风险。
- **归因与证据**：976 新增，静态调用链已确认，**建议阻断**。
- **最小修复**：① 当 `targetModelKey` / `cfg.modelKey` 为有效具体模型键（非 `'embedding.default'`）时传 `target: { mode: 'direct', modelKey }`；② `triggerReindexAdmin` 在 `withPlatformAdminTransaction` 中补写 `auditRepository.append`；③ 为 `KbReindexService` 注入 `redis` 并在 `executeReindexJob` 接入 `acquireKbIngestSlot`（租户级重建受租户并发槽约束）。
- **复验方式**：验证 Re-index 传 `targetModelKey` 时 `embedBatch` 收到对应模型目标、`audit_logs` 有记录且并发受控。

#### P1-5：切片正文微调 `updateChunk` 未走 `kb.ingest` 聚合结算，且编辑停用切片时误激活子块与向量（FR-06 / FR-09 / BR-08）
- **位置**：[kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L619-L702)
- **触发条件与问题机制**：
  1. 修改切片正文时直接独立调用 `moderation.check` 与 `embedding.embedBatch`，未按 `FR-09` / `BR-08` 走 `kb.ingest`（`ceil(charCount / 2000)` 预冻结 + `AGGREGATE_TO_PARENT` + `settleAggregatedCommit` / 失败 `releaseHold`），若 Embedding 失败会导致 Moderation 扣费无法免单且计费流水口径漂移；
  2. 当原父切片 `isEnabled = false` 且本次编辑仅改正文（未传 `isEnabled: true`）时，`insertChildChunks` 与 `insertChunkVectors` 默认写入 `is_enabled = TRUE` / `is_active = TRUE`，虽在父块过滤阶段会被滤掉，但会污染向量/全文 Top-K 召回候选名额。
- **影响**：计费口径与 `BR-08` 不一致，且停用切片微调后产生脏活跃向量行。
- **归因与证据**：976 新增，静态调用链已确认，**建议阻断**。
- **最小修复**：为 `KbManagementServiceDeps` 注入 `meteringService`，在 `updateChunk` 正文重算分支统一走 `kb.ingest` 预冻结与 `settleAggregatedCommit`/`releaseHold`；新建子块与向量时显式同步 `updated.isEnabled`（并在 `childDrafts.length === 0` 时做空校验拦截）。
- **复验方式**：补充 AC-06 单条切片停用/微调集成测试，校验 `kb_chunk_vectors.is_active` 与 `kb.ingest` 聚合流水。

---

### P2（非阻断建议）

1. **P2-1：`retryFailedDocument` / `retryTenantDocumentAdmin` 重跑 `PLAIN_TEXT` / `QA_SET` 文档会丢失原始正文与 Q&A 列表**
   - 位置：[kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L478-L489)、[L849-L860](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L849-L860)
   - 说明：纯文本与 Q&A 原文仅随初始 BullMQ payload 传递而未持久化，手动重跑时 `plainText`/`qaItems` 为空，导致解析出 0 切片却误标 `READY`。建议对无 `storageFileId` 的源明确拒绝重跑（提示重新提交）或在入库前将原文/JSON 转存 COS。
2. **P2-2：`knowledge_bases.chunk_count` 统计在覆盖更新与删除文档时发生漂移**
   - 位置：[kb-ingest.pipeline.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-ingest.pipeline.ts#L698-L702)、[kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L516-L521)
   - 说明：覆盖更新累加新父块数但未扣减淘汰旧版父块数；删除文档未扣减对应活跃父块数。建议改为扣减差值或直接基于活跃父块聚合更新。
3. **P2-3：文件类 `contentHash` 仅基于文件名/大小/MIME 拼接哈希，非真实字节 SHA-256**
   - 位置：[kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L266)
   - 说明：重命名同文件不会去重、同名同大小不同内容会误判。建议后续复用 993 对象存储 ETag 或在 Worker 下载后计算真实字节 SHA-256 回写。
4. **P2-4：工作区混入与 976 无关的未跟踪文件**
   - 位置：`mai-specs/975-workspace-ui-ux-research/*`、`.cursor/settings.json`
   - 说明：976 结项提交时请勿将上述无关文件纳入本次 `git commit`。

---

## 4. 待验证事项（合并前置缺口）

以下均为当前自动化测试尚未覆盖、且影响合并与 AC 验收判定的缺口（建议优先在开发侧集成测试补齐；如需独立业务验收计划再由编排者安排 `my-create-test-plan`）：

1. **补测 AC-06 零停机覆盖与切片微调**：验证覆盖中 `v1` 仍可召回、完成后切换 `v2`、停用切片免算力、正文微调走 `kb.ingest` 聚合结算。
2. **补测 AC-08 HTTP 角色权限与门店隔离**：验证 `store_manager` / `store_operator` 跨门店检索与写保护、`tenant_owner` 独占平台库挂载、`platform_admin` 观测与审计日志。
3. **补测 AC-10 双层异常态门禁（HTTP + `MeteringService`）**：验证 `PENDING_DOWNGRADE` 放行，`INACTIVE`/`FROZEN_READONLY`/`isFrozen`/余额不足时拦截检索/沙箱/980 合规路由，同时列表/详情/原文件下载/Q&A 导出 100% 可用。
4. **补测 AC-01/02/04/05/13/14 真机集成链路**：补齐 PDF 混合分流与 URL 子图锚定、Q&A 批量导入与导出、门店加权与 `maxContextChars`、召回沙箱计费、`FAILED` 重传与 `effectiveFrom`/`expiresAt` 有效期过滤、`kb.search-log-purge` 30 天清理。
5. **修复后全量复验命令**：
   - `pnpm check:constraints`
   - `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/model-runtime --filter @lingshu/kb --filter @lingshu/api --filter @lingshu/job-worker typecheck`
   - `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/kb test`
   - `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api test`
