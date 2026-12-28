# 知识库商家端体验与真实 AI 试问全面重构 技术方案

> Feature：910 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 状态：已确认（已闭环架构评审 3 P0 / 6 P1 / 3 P2）

## 需求依据与验收

- 有效需求与验收标准唯一维护源：[spec/PRD.md](../spec/PRD.md)（FR-01 ~ FR-10、BR-01 ~ BR-05、NFR-01 ~ NFR-03、AC-01 ~ AC-10）。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零新建物理表、零破坏既有契约**：完全复用 `knowledge_bases`、`kb_documents`、`kb_parent_chunks`、`kb_child_chunks`、`kb_chunk_vectors`、`kb_chunk_assets`、`tenant_agent_bindings`、`agent_presets` 现有表结构；保留原有 `POST /kb/sandbox/search` 等全部端点向后兼容。
- **批量 I/O 在服务端收口**：严禁前端循环调用单条 `submitDocument`；后端新增 `POST /api/v1/merchant/kb/:kbId/documents/batch`（单次上限 10 份）并在服务层统一鉴权、逐项校验指纹与入队，返回结构化逐项回执。
- **真实 AI 试问与管家引用泡泡同源复用**：后端新增 `POST /api/v1/merchant/kb/sandbox/ask`，最前置只读积分预检 → 检索 → 0 命中短路（零 LLM 消耗）→ 有命中走 `modelRuntime.chat.invoke`（`CHAT_FAST` 路由）输出带 `[kb:N]` 标记的客服口吻回复；前端直接复用 `@lingshu/ui` 的 `AiMarkdown` + `SourceScope` + `InlineSource`，**不平铺切片列表**。
- **多租户绝对隔离与权限守恒**：全部 DB 查询显式传 `tenantId: TenantId` 并经 `withTenantTransaction` + `tenantWhere`；官方行业库未挂载预览严格限定 `scope = 'PLATFORM_SHARED' AND status = 'PUBLISHED'` 且恒只读；单条 QA 删除限定 `chunkType = 'QA'` + `assertCanWriteKb` + 级联清子切片/向量并原子扣减 `chunkCount`。
- **双 UI 门禁与文件体积守恒**：遵循 `lingshu-ui-ux`（零紫色、AI 主按钮纯明亮科技蓝 `variant="primary"` + `Sparkles`、零原生表单控件、业务层仅布局类 U4、全局禁用 `Drawer`）；拆分大文件使全部修改/新增生产文件 ≤ 300 行、单函数 ≤ 50 行；编码完成后执行 `web-design-guidelines` 离线逐行审计与 `pnpm check:constraints`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebMerchant["apps/web-merchant/src/pages/knowledge"]
        P["MerchantKnowledgePage<br/>4 Tab 去术语化 + URL 同步"]
        L["MerchantKbLibrary + KbFormModal<br/>整卡可点 / 关联员工 / 场景模板 / 中文分类"]
        D["KbDocumentsPanel + KbUploadModal<br/>批量提交 / 4态聚合 / 有效期标签 / 即时搜索"]
        C["KbChunksModal<br/>AI学习内容搜索/筛选/纠错 + 打开原件"]
        Q["KbQaPanel + KbQaBatchModal<br/>搜索 / 单删 / 折叠记录 / Excel三步导入"]
        S["KbSandboxTab + KbCitationInspectModal<br/>真实AI试问 + AiMarkdown/InlineSource泡泡"]
        PF["KbPlatformCatalogTab + KbPlatformPreviewModal<br/>先预览目录与问答再一键挂载"]
        A["KbAnalyticsTab<br/>业务化指标 + 点击跳转闭环"]
    end

    subgraph ApiAndKb["apps/api + packages/kb + packages/db"]
        R["merchant-kb.routes.ts<br/>新增 batch / ask / DELETE chunk<br/>扩展 documents/qa/chunks 筛选"]
        MS["kb-management.service.ts<br/>批量关联员工 / 批量文档提交<br/>未挂载官方库预览 / 删除QA切片"]
        SS["kb-search.service.ts<br/>askSandbox（余额预检→检索→0命中短路→LLM带[kb:N]）"]
        DB["kb-document.repository.ts<br/>聚合状态 / 切片搜索 / QA搜索 / 单删QA"]
    end

    WebMerchant --> R
    R --> MS
    R --> SS
    MS --> DB
    SS --> DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 |
|---|---|---|---|
| D1：批量上传走服务端原生接口 | 新增 `POST /kb/:kbId/documents/batch`（上限 10 份），服务端一次鉴权 + 批量回执，满足 AGENTS 铁律 #11 与用户明确要求 | 相比前端循环多 1 条路由与 Schema，但消除 N 次请求与重复鉴权 | 已确认 |
| D2：真实 AI 试问同步返回 + 0 命中短路 | 新增 `POST /kb/sandbox/ask`，先只读余额预检再检索，0 命中直接返回 `ZERO_HIT` 不调 LLM；有命中调 `modelRuntime.chat.invoke`（`CHAT_FAST`）返回带 `[kb:N]` 回复与脱敏引用元数据 | 相比 SSE 流式略多 1–2s 等待，但零新基础设施、状态管理简单稳定，且支持失败无残留 | 已确认 |
| D3：引用展示直接复用管家 `AiMarkdown` + `InlineSource` | 前端将 `ask` 返回的 `citations` 构造为 `InlineCitationIndex`，直接喂给 `AiMarkdown` + `SourceScope`，与总管家视觉/交互 100% 一致；不渲染切片列表 | 需在 `KbSandboxTab` 维护 `inspectCitationKey` 状态唤起居中微调 Modal | 已确认 |
| D4：官方行业库未挂载只读预览 | 在 `kb-management.service.ts` 抽出 `getReadableKb(ctx, kbId, { allowUnmountedPlatform?: boolean })`，仅在只读列表/详情接口允许访问已发布（`PUBLISHED`）官方库，写/检索/挂载边界不变 | 复用现有 `listDocuments` / `listQa` / `listDocChunks`，零重复路由 | 已确认 |
| D5：单条问答删除限制在 `QA` 切片 | 新增 `DELETE /kb/:kbId/chunks/:chunkId`，仅允许删除 `chunkType === 'QA'` 的父切片，同事务软删父/子切片、失活向量并原子 `chunkCount - 1` | 不允许删除普通文档切出的单段（文档段落继续使用「停用开关」，避免破坏文档版本完整性） | 已确认 |

## 2. 详细设计方案

### 2.1 接口与数据结构设计（`@lingshu/shared` + `apps/api`）

#### 2.1.1 共享契约变更（`packages/shared/src/kb.ts`）

1. **聚合状态筛选（向后兼容）**：
   - 新增 `KbDocumentStatusGroupSchema = z.enum(['PROCESSING', 'READY', 'ATTENTION'])`：
     - `PROCESSING` → `['QUEUED', 'PARSING', 'MODERATION', 'EMBEDDING']`
     - `READY` → `['READY']`
     - `ATTENTION` → `['FAILED', 'REJECTED_UNSAFE']`
   - `KbPaginationQuerySchema` 扩展可选字段：
     - `statusGroup?: KbDocumentStatusGroup`（与 `status` 并存，`status` 优先）
     - `enabled?: 'all' | 'enabled' | 'disabled'`（供 `listDocChunks` 筛选启用/停用切片）
2. **批量提交文档契约**：
   - `CreateKbDocumentsBatchBodySchema`：
     ```ts
     export const CreateKbDocumentsBatchBodySchema = z.object({
       items: z.array(CreateKbDocumentBodySchema).min(1).max(10),
     });
     ```
   - `BatchSubmitKbDocumentItemResultDto`：
     ```ts
     export interface BatchSubmitKbDocumentItemResultDto {
       readonly index: number;
       readonly title: string;
       readonly status: 'CREATED' | 'DUPLICATE' | 'FAILED';
       readonly document?: KbDocumentDto;
       readonly existingDocumentId?: KbDocumentId;
       readonly existingDocumentTitle?: string;
       readonly errorCode?: string;
       readonly errorMessage?: string;
     }
     ```
3. **真实 AI 试问契约（收敛 P1-4）**：
   - 独立定义精简 `KbSandboxAskBodySchema`（严禁复用暴露 `callerSource`/`bizScopes`/`metadataFilter` 的 `KbSearchBodySchema`）：
     ```ts
     export const KbSandboxAskBodySchema = z.object({
       query: z.string().trim().min(1).max(2000),
       kbIds: z.array(KbIdSchema).max(20).optional(),
       storeId: StoreIdSchema.optional(),
       includePlatformShared: z.boolean().default(true),
       topK: z.number().int().min(1).max(10).default(5),
       scoreThreshold: z.number().min(0).max(1).default(0.25),
       enableRerank: z.boolean().default(true),
     });
     ```
     服务端强制写死 `callerSource: 'sandbox'`。
   - `KbSandboxCitationDto`（**严禁含 `score`、`vectorScore`、`ftsScore`、`rrfScore`、`rerankScore`、`latencyMs`**）：
     ```ts
     export interface KbSandboxCitationDto {
       readonly index: number; // 1-based，对应正文 [kb:N]
       readonly citationKey: string;
       readonly kbId: KbId;
       readonly kbName: string;
       readonly scope: KbScope;
       readonly documentId: KbDocumentId;
       readonly documentTitle: string;
       readonly parentChunkId: KbParentChunkId;
       readonly chunkType: KbChunkType;
       readonly sectionPath: readonly string[];
       readonly pageNo?: number;
       readonly content: string;
       readonly matchLevel: 'HIGH' | 'MEDIUM' | 'LOW';
       readonly matchReasons: readonly string[];
       readonly attachments: readonly KbSearchHitAttachmentDto[];
     }
     export interface KbSandboxAskOutputDto {
       readonly status: 'ANSWERED' | 'ZERO_HIT';
       readonly answer: string | null;
       readonly citations: readonly KbSandboxCitationDto[];
     }
     ```
4. **知识库列表关联数字员工扩展**：
   - `KnowledgeBaseDto` 新增可选只读字段 `boundAgentNames?: readonly string[]`（向后兼容旧调用方）。

#### 2.1.2 路由变更（`apps/api/src/modules/kb/merchant-kb.routes.ts`）

| 方法与路径 | 权限守卫 | 说明 |
|---|---|---|
| `GET /kb` | `authRead` | 扩展返回每个 `ownKbs` / `mountedPlatformKbs` 的 `boundAgentNames: string[]`（单次查询 `tenant_agent_bindings` + 内存映射，零 N+1） |
| `POST /kb/:kbId/documents/batch` | `manageWrite` | 新增：单次提交 1–10 份资料，返回 `{ results, createdCount, duplicateCount, failedCount }` |
| `GET /kb/:kbId/documents` | `authRead` | 扩展支持 `statusGroup` 聚合状态筛选；支持预览未挂载的已发布官方行业库 |
| `GET /kb/:kbId/documents/:docId/chunks` | `authRead` | 扩展支持 `keyword` 与 `enabled`（`all/enabled/disabled`）筛选；支持预览未挂载官方行业库 |
| `GET /kb/:kbId/qa` | `authRead` | 扩展支持 `keyword` 模糊搜索（匹配标准问/相似问/标准答）；支持预览未挂载官方行业库 |
| `DELETE /kb/:kbId/chunks/:chunkId` | `manageWrite` | 新增：删除单条 `QA` 标准问答（校验写权限、软删父/子切片、失活向量、`chunkCount - 1`） |
| `POST /kb/sandbox/ask` | `manageWrite` | 新增：真实 AI 试问（最前置余额预检 → 检索 → 0 命中短路 → `modelRuntime.chat.invoke` 生成带 `[kb:N]` 回复） |

### 2.2 核心后端逻辑与边界设计

#### 2.2.1 `kb-document.repository.ts`（显式 `tenantId` + `tenantWhere`）
- `listDocuments`：当 `filter.status` 存在时按单态查；否则当 `filter.statusGroup` 存在时按 `inArray(kbDocuments.status, GROUP_MAP[statusGroup])` 查。
- `listParentChunksByDoc`：新增可选参数 `filter?: { keyword?: string; enabled?: 'all' | 'enabled' | 'disabled' }`；`keyword` 使用 `ilike(kbParentChunks.content, pattern)`（转义 `%/_/\`）；`enabled === 'enabled'` 加 `eq(isEnabled, true)`，`enabled === 'disabled'` 加 `eq(isEnabled, false)`。
- `listQaParentChunks`：新增可选参数 `keyword?: string`；匹配 `or(ilike(qaQuestion, pattern), ilike(qaAnswer, pattern), sql`array_to_string(${kbParentChunks.qaSimilarQuestions}, ' ') ILIKE ${pattern}`)`。
- 新增 `softDeleteQaParentChunk(tx, tenantId, kbId, chunkId)`（闭环 P1-1）：
  - 校验 `id = chunkId AND kb_id = kbId AND chunk_type = 'QA' AND deleted_at IS NULL`；
  - 同事务软删父切片（`deletedAt = now, isEnabled = false`）、软删关联子切片、软删关联 `kb_chunk_assets`（按 `parentChunkId`）、失活关联 `kb_chunk_vectors`；
  - 若父切片实际被软删（返回 1 行），调用 `kbRepository.adjustStats(tx, tenantId, kbId, { chunkCount: -1 })`（保留 `QA_SET` 批次导入记录、不扣减 `docCount`，`adjustStats` 内置 `GREATEST(0, ...)` 防负保护）。

#### 2.2.2 `kb-management.service.ts`
- **关联员工批量透出（闭环 P0-2）**：外层 `Promise.all` 并行执行 `withTenantTransaction`（内部**顺序**查询 `ownKbs`、`mountedIds`、`tenantAgentBindingRepository.listByTenant`）与 `withPlatformAdminTransaction(deps.db, (tx) => agentPresetRepository.listPresetsPlatform(tx, {}))`，按 `kbId` 归并出 `Map<KbId, string[]>` 附加 `boundAgentNames`；`getKbDetail` 同样同步附加 `boundAgentNames`，确保刷新直达详情页关联员工不丢失。
- **已发布官方库未挂载预览（闭环 P0-3）**：抽出 `resolveReadableKb(ctx, kbId, { allowUnmountedPlatform?: boolean })`：先查自有库 → 再查平台库：若已挂载放行；否则仅当 `allowUnmountedPlatform === true` 且平台库满足 `scope === 'PLATFORM_SHARED' && status === 'PUBLISHED'` 且行业可见性匹配（`industry === null` OR `tenantIndustry !== null && tenantIndustry !== 'general' && industry === tenantIndustry`）时放行只读；不匹配一律返回 `404 KB_NOT_FOUND`。`allowUnmountedPlatform: true` **仅限 `listDocuments` / `listQa` / `listDocChunks`**，`getDocumentDownloadUrl` 与 `kbAssetService` 保持必须已挂载才签发下载链接。`listQa` 与 `listDocChunks` 新增筛选参数为**可选尾参**，保持 `admin-kb.routes.ts` 零破坏（闭环 P1-5）。
- **批量提交文档 `submitDocumentsBatch(ctx, kbId, body)`（闭环 P1-2）**：
  - 前置统一校验目标知识库存在性与 `assertCanWriteKb(ctx, kb)`；
  - 进入逐项顺序处理循环后，捕获所有单条业务/校验/重复错误（含 `KB_DUPLICATE_DOCUMENT` 转为 `status: 'DUPLICATE'` 保留 `existingDocumentId`/`existingDocumentTitle`，其他错误转为 `status: 'FAILED'`）写入 `results[i]`，绝不中途上抛丢弃已成功项回执。

#### 2.2.3 `kb-search.service.ts`：`askSandbox` 真实 AI 试问（闭环 P0-1, P2-1, P2-3）
- **逾额预校验最前置**：在 `KbSearchServiceDeps` 注入只读余额预检回调 `checkCreditBalance?: (ctx: TenantContext, minCredits: number) => Promise<void>`（由 `apps/api` 复用 `creditQueryPort` 注入，检查账户未冻结且净可用余额 ≥ 预估积分）。`askSandbox` 入口先通过 `deps.modelRuntime.chat.estimateHold` 获取基础估算值（至少 1 积分），在调用 `searchSandbox` **之前**执行 `checkCreditBalance`，不足或冻结直接抛出 `BILLING_INSUFFICIENT_CREDITS` / `CREDIT_ACCOUNT_FROZEN`，杜绝白扣 embedding/rerank 积分。
- **0 命中短路**：`searchSandbox` 返回 `hits.length === 0` 时，直接返回 `{ status: 'ZERO_HIT', answer: null, citations: [] }`，不调用 `modelRuntime.chat.invoke`，零生成积分消耗；复用检索内部 `allKbs` 构建 `Map<KbId, string>` 直接填充每条引用的 `kbName`。
- **Prompt 与 `[kb:N]` 严格对齐**：
  - 用 `<reference id="kb:N">...</reference>` XML 标签隔离参考资料与用户提问，防止资料文本注入；
  - 调用 `deps.modelRuntime.chat.invoke(ctx, { target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST }, idempotencyKey: `kb_sandbox_ask:${ctx.traceId}`, messages: [...], temperature: 0.2, maxOutputTokens: 800 })`；
  - 若命中资料但模型回复不含任何 `[kb:N]` 标记，则在末尾追加 `[kb:1]` 保证用户总有句内泡泡可溯源。

### 2.3 前端模块设计与文件拆分（单文件 ≤ 300 行）

1. **`MerchantKnowledgePage.tsx`**（精简至 ≤ 300 行）：
   - 4 Tab 命名为「我的知识库 / 官方行业库 / 提问测试 / 使用效果」；
   - `useEffect` 将 `activeTab`、`selectedKbId`、`subView` 同步写入 `window.history.replaceState`；
   - 详情页头部展示关联数字员工胶囊（`boundAgentNames`）、中文 `bizScope` 标签、`X 份资料 · Y 条内容`、快捷「提问测试」纯明亮科技蓝按钮。
   - **删除遗留死代码** `apps/web-merchant/src/pages/knowledge/components/KbSidebarList.tsx`。
2. **`MerchantKbLibrary.tsx` & `KbFormModal.tsx`（闭环 P2-2）**：
   - `MerchantKbLibrary.tsx`：整卡采用 stretched-link 模式（标题 `<Button>` 使用 CSS 伪元素铺满整卡热区，避免交互元素嵌套交互元素，右上角 `···` `DropdownMenu` 设为 `relative z-10`）；`bizScope` 映射 `KB_BIZ_SCOPE_CATEGORY_LABELS`；卡片展示关联数字员工数量/名称；指标改为 `X 份资料 · Y 条内容`。
   - `KbFormModal.tsx`：新建态顶部增加 3 个场景模板一键填充按钮（产品与价目手册 / 门店服务与售后问答 / 促销活动与话术）。
3. **`KbDocumentsPanel.tsx` & `KbUploadModal.tsx`**：
   - `KbDocumentsPanel.tsx`：300ms 防抖即时搜索；4 项业务状态筛选（全部 / 学习中 / 已生效 / 需处理）；每行新增有效期状态标签函数（`即将生效 / 有效期至 YYYY-MM-DD / 已过期`）；操作收敛为「查看学习内容」+ 失败重试 + `···` 更多菜单（下载/打开原件、更新为新版本、编辑标题与有效期、删除）。
   - `KbUploadModal.tsx`：合并文档与图片为统一「上传文件或图片」模式（`maxCount={10}`，支持混合拖入 PDF/Word/Excel/MD/CSV/PNG/JPG/WEBP，自动推断 `FILE`/`IMAGE`，展示待上传队列支持逐项改标题或移除，点击「提交入库」单次调用 `merchantKbApi.submitDocumentsBatch`）；高级项（扫描件 OCR、图片解析模式、生效周期）折叠在「更多设置（可选）」；覆盖态文案改为「更新为新版本（更新期间 AI 照常接待）」。
4. **`KbChunksModal.tsx`**：
   - 标题改为「AI 学习内容」，内置关键词防抖搜索框 + 「仅看已停用」筛选，走后端 `listDocChunks(kbId, docId, page, pageSize, { keyword, enabled })`；顶部保留「打开原件文件」直达按钮。
5. **`KbQaPanel.tsx` & `KbQaBatchModal.tsx`**：
   - `KbQaPanel.tsx`：顶部新增即时搜索框（走后端 `listQa(..., keyword)`）；每条问答新增「删除」操作与 `AlertDialog` 二次确认（走 `deleteQaChunk`）；「导入记录」默认折叠（仅 `batchProcessing` 或存在失败批次时自动展开）。
   - `KbQaBatchModal.tsx`：批量模式默认 `csv`（文案「Excel / CSV 表格（推荐）」），清晰 3 步布局（① 下载表格模板 → ② 上传填好的表格 → ③ 核对预览并导入）；JSON 退居折叠/次要切换。
6. **`KbSandboxTab.tsx` + `KbCitationInspectModal.tsx`（闭环 P1-3, P1-6）**：
   - 权限对齐：对无 `kb.manage` 权限的 `store_operator` 展示只读说明并禁用提问提交，避免 403。
   - 左侧：模拟客户提问输入框 + 快捷试问芯片 + 测试范围（知识库/门店）+ 折叠的「高级设置」（返回条数/最低相关度/智能重排/包含官方库）+ `variant="primary"` `Sparkles`「开始试问」按钮。
   - 右侧：**彻底移除切片列表与 `KbSandboxHitCard`**，展示对话风格 AI 回复区：
     - `ANSWERED`：直接复用 `<AiMarkdown content={answer} citationIndex={citationIndex} onInspectKbCitation={...} />`（其内部已自带 `SourceScope`，不再重复嵌套；同时将 `packages/ui/src/ai/inline-source.tsx` 按钮文案去术语化为「查看完整内容」），悬停/点击句内 `[kb:N]` 泡泡弹出管家同款摘录 Popover，点击「查看完整内容」打开 `KbCitationInspectModal`（展示完整段落、附图、定性匹配标签、原位微调保存后自动复测、以及「转为标准问答」）。
     - `ZERO_HIT`：展示友好盲区说明 + 「立即补充为标准问答」按钮（自动预填当前提问）。
7. **`KbPlatformCatalogTab.tsx` + `KbPlatformPreviewModal.tsx`**：
   - 卡片修复 `bizScope` 中文标签；点击卡片或「预览内容」打开居中 `KbPlatformPreviewModal`（切换查看资料文档与标准问答清单，只读，顶部一键挂载/取消挂载）。
8. **`KbAnalyticsTab.tsx`**：
   - 指标带改为业务口径（去掉 `P95 检索耗时`，展示「累计回答引用」「知识命中率」「未答上来（盲区）」「已收录资料」）；高频引用资料行可点击跳转对应知识库资料页；高频未答问题「转为标准问答」保存后支持一键跳「提问测试」验证。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 官方行业库未挂载预览越权看到草稿/归档库 | 泄露未发布平台内容 | `resolveReadableKb` 严格校验 `scope === 'PLATFORM_SHARED' && status === 'PUBLISHED'` 及行业匹配，且任何写操作仍走 `assertCanWriteKb` | 真机 PG 集成测试（草稿库返回 404） |
| 删除单条 QA 切片后 `chunkCount` 变负或残留子切片/向量 | 统计失真或幽灵召回 | 同事务软删父/子切片 + 失活向量 + `GREATEST(chunk_count - 1, 0)` | 真机 PG 集成测试 |
| 真实 AI 试问在 0 命中或余额不足时浪费 LLM 费用 | 白扣积分或体验割裂 | 最前置余额预检；0 命中短路不调 LLM；`idempotencyKey` 防重 | 真机 PG + Redis 集成测试 |
| 前端引入原生 HTML 控件或颜色类破坏门禁 U4 | CI 门禁失败 | 全部复用 `@lingshu/ui` 组件与语义原语，编码后跑 `pnpm check:constraints` 与 `web-design-guidelines` | 静态门禁 + 离线审计 |

## 4. 任务分解

| 任务 | 关联模块 | 变更文件 | 前置依赖 | 验收条件 |
|---|---|---|---|---|
| T1：共享契约扩展 | `@lingshu/shared` | `packages/shared/src/kb.ts`、`kb-labels.ts` | 无 | 新增 Batch/Ask/StatusGroup/boundAgentNames 契约，typecheck 通过 |
| T2：数据库仓储补齐 | `@lingshu/db` | `packages/db/src/repositories/kb-document.repository.ts` | T1 | 聚合状态、切片搜索筛选、QA 搜索、单删 QA 切片（显式 `tenantId`） |
| T3：知识库服务与路由 | `@lingshu/kb`、`apps/api` | `kb-management.service.ts`、`kb-search.service.ts`、`merchant-kb.routes.ts` | T2 | 批量文档提交、关联员工透出、行业库预览、单删 QA、真实 AI 试问 `askSandbox` |
| T4：前端 API 与工具层 | `apps/web-merchant` | `api/kb-api.ts`、`kb-permissions.ts`、`kb-sandbox-helpers.ts` | T1, T3 | 补齐新接口与有效期状态计算工具 |
| T5：顶层壳、书架与新建模板 | `apps/web-merchant` | `MerchantKnowledgePage.tsx`、`MerchantKbLibrary.tsx`、`KbFormModal.tsx`、删除 `KbSidebarList.tsx` | T4 | AC-01, AC-02 |
| T6：资料批量上传与学习内容搜索 | `apps/web-merchant` | `KbDocumentsPanel.tsx`、`KbUploadModal.tsx`、`KbChunksModal.tsx` | T4 | AC-03, AC-04, AC-05 |
| T7：标准问答搜索/单删与 Excel 导入 | `apps/web-merchant` | `KbQaPanel.tsx`、`KbQaBatchModal.tsx` | T4 | AC-06 |
| T8：真实 AI 试问（管家泡泡）、行业库预览与使用效果 | `apps/web-merchant` | `KbSandboxTab.tsx`、`KbCitationInspectModal.tsx`（新增）、清理 `KbSandboxHitCard.tsx`、`KbPlatformCatalogTab.tsx`、`KbPlatformPreviewModal.tsx`（新增）、`KbAnalyticsTab.tsx` | T4 | AC-07, AC-08, AC-09 |
| T9：测试与全量验证 | `apps/api`、`apps/web-merchant` | 真机 PG+Redis 集成测试、前端单测、`pnpm check:constraints`、`web-design-guidelines` 离线审计 | T5~T8 | AC-10 全绿，零残留 |
