# 线索中心商家端体验与交互全面重构 技术方案

> Feature：913 | 有效需求来源：[PRD](../spec/PRD.md)（AC-01~AC-08） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` | 状态：已评审通过（已合入 P0-1~P0-3 / P1-1~P1-4 / P2-1~P2-3）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案唯一有效需求来源为 [PRD](../spec/PRD.md)（FR-01~FR-12、BR-01~BR-06、NFR-01~NFR-04、AC-01~AC-08）与静态高保真原型 [prototype/index.html](../spec/prototype/index.html)。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零 DDL、零破坏兼容**：复用 944 既有数据库表与写契约，不新增物理表或迁移脚本；保留 `/leads/import-csv` 等既有接口向后兼容。
- **最小必要后端增量**：仅补齐筛选口径统一（`range` / `statuses` / `overdueOnly` / `needsAttentionOnly` / `assigneeScope`）、批量操作（`batch-update` / `batch-handoff`）以及基于仓库已有 `exceljs` 的 Excel 模板生成与预检解析接口。
- **严格遵守 UI 规范与文件体积红线**：遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` V4 规范（零紫色、明亮科技蓝 `#0073EB`、零 Drawer、零原生表单控件、操作列 `variant="text"` + `sticky: 'right'`、U1~U8 全绿），所有前端生产文件控制在 300 行以内，并纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph Web["apps/web-merchant/src/pages/crm"]
    Page[LeadCenterPage] --> Filter[LeadFilterBar]
    Page --> Batch[LeadBatchActionBar]
    Page --> Detail[LeadDetailModal + LeadDetailFollowPanel]
    Page --> Import[LeadCreateImportModal]
    Page --> Review[LeadAttributionReviewModal]
    Page --> Settings[LeadSettingsModal]
  end
  subgraph API["apps/api/src/modules/lead"]
    Routes[merchant-lead.routes.ts]
  end
  subgraph Core["packages/core-domains/src/lead"]
    Mgmt[lead-management.service.ts]
    Ingest[lead-ingest.service.ts]
    Excel[domain/lead-excel.domain.ts]
  end
  subgraph DB["packages/db"]
    Repo[lead.repository.ts]
  end
  Web -->|REST JSON / XLSX| Routes
  Routes --> Mgmt
  Routes --> Ingest
  Routes --> Excel
  Mgmt --> Repo
  Ingest --> Repo
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| Excel 解析上传方式 | 采用 `POST /leads/import-preview` 接收 JSON `{ fileName, fileBase64 }`（≤5MB），复用现有 JSON body 与认证中间件，零新增 multipart 插件依赖 | Base64 体积膨胀约 33%，限制原文件 ≤5MB（编码后 ≤7MB）在 Fastify 默认/路由 `bodyLimit`（8MB）内完全可控；备选为引入 `@fastify/multipart`（多引入依赖且需额外流清理） | 已确认 | 2.1.3 |
| Excel 库复用 | 在 `packages/core-domains/package.json` 复用 pnpm lockfile 已有的 `exceljs: ^4.4.0`（与 `packages/kb` 同版本），离线零新增第三方依赖 | 无新增风险，纯内存解析受 5MB 与 500 行双上限护栏保护 | 已确认 | 2.3.2 |
| 详情弹窗布局 | 居中 `Modal size="xl" viewport="stable"`（1040px）左看右办双栏（左 60% 信息/话术/时间轴，右 40% 固定跟进操作台），窄屏自动折叠为上下布局 | 严守全局零 Drawer 铁律；同时拆出 `LeadDetailFollowPanel.tsx` 保持单文件 ≤300 行 | 已确认 | 2.3.4 |
| 批量操作并发策略 | 单次上限 50 条；`batch-update` 与 `batch-handoff` 在服务/路由层按条有界串行执行并单条容错汇总 `succeededCount`/`failedItems`，复用既有单条状态机、门店权限与交接总线逻辑 | 50 条内存/DB 串行耗时约 150~400ms，避免大事务长锁与交接并发风暴；单条失败不污染其余成功项 | 已确认 | 2.3.2 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

- **无数据库表结构变更**。
- `@lingshu/db` 扩展 `LeadListFilter` 与 `aggregateAttributionSummary`：
  - `dateFrom?: Date`（匹配 `gte(leads.firstTouchAt, filter.dateFrom)`）
  - `statuses?: readonly LeadStatus[]`（匹配 `inArray(leads.status, [...filter.statuses])`）
  - `overdueOnly?: boolean`（匹配活跃态 `NEW|CONTACTING|QUALIFIED` 且 `lte(leads.nextFollowUpAt, now)`）
  - `needsAttentionOnly?: boolean`（匹配 `eq(leads.handoffState, 'DEGRADED')` OR 活跃态已逾期）
  - `aggregateAttributionSummary` 新增两项 SQL `FILTER` 聚合（同 `baseConds`）：`overdueCount` 与 `needsAttentionCount`（`handoff_state = 'DEGRADED' OR (status IN ('NEW','CONTACTING','QUALIFIED') AND next_follow_up_at <= NOW())`，SQL `OR` 去重计数防双算）。
- `@lingshu/shared` 增量扩展 `packages/shared/src/lead.ts`：
  - `ListLeadsQuerySchema` 新增可选 `range`、`statuses`（支持逗号分隔字符串自动转数组校验）、`overdueOnly`、`needsAttentionOnly`、`assigneeScope`（`'ALL' | 'ME'`）。
  - `LeadAttributionSummaryTotalsDto` 新增 `overdueCount` 与 `needsAttentionCount`。
  - 新增 `BatchUpdateLeadsBodySchema`、`BatchHandoffLeadsBodySchema`（含 `idempotencyPrefix?: string`）、`BatchLeadActionResponseDto`。
  - 新增 `ImportLeadsPreviewBodySchema`、`ImportLeadsConfirmBodySchema`、`LeadImportPreviewRowDto`、`LeadImportPreviewResponseDto`。
  - 导出公共纯函数 `resolveLeadRangeDateFrom(range, now)` 与 `resolveLeadSourceChannelCode(raw)`（支持去空格/别名归一化）。

#### 2.1.2 数据流设计

1. **列表与指标卡同步刷新**：
   - `LeadCenterPage` 将 `summary` 请求（仅依赖 `range`、`scopedStoreId`）与 `list` 请求（依赖全部筛选条件）拆分：
     - 首次挂载时并行请求并显示 `PageSkeleton`。
     - 切换快捷视角、搜索关键词、翻页或修改「更多筛选」时，仅触发 `list` 请求并设置 `refreshing = true`（列表保持旧数据并轻度降透，不闪白骨架屏，不重复拉 `summary`）。
     - 仅当 `range`、`scopedStoreId` 变更或完成写操作（新建/导入/详情保存/批量操作）时同步刷新 `summary` 与 `list`。
2. **Excel 预检导入双步流**：
   - 前端读取用户拖入/选择的 `.xlsx`/`.csv` 文件，先做前端大小校验（≤5MB）与扩展名校验，转 base64 调 `POST /leads/import-preview`。
   - 后端 `parseLeadImportFile` 解析并返回统计（`totalRows`/`validCount`/`invalidCount`）及前 50 行预览明细与全量有效行；前端展示标错预览表，用户点击「确认导入有效行」调 `POST /leads/import-confirm` 幂等落盘（`autoHandoff: false`）。

#### 2.1.3 接口设计

所有新增端点均挂载在 `/api/v1/merchant`，且位于 `/leads/:leadId` 之前：

| 方法与路径 | 权限 | 请求体 / 查询参数 | 响应摘要 | 错误与约束 |
|---|---|---|---|---|
| `GET /leads` | `lead.view` | 原参数 + `range?`, `statuses?`, `overdueOnly?`, `needsAttentionOnly?`, `assigneeScope?` | `LeadListResponseDto`（含 `items`/`total`/`storeCount`/`sourceChannels`/`assignees`） | `assigneeScope=ME` 自动收窄为 `ctx.userId`；`assignees` 按门店/在职过滤免除 `team.manage` 依赖 |
| `GET /leads/import-template` | `lead.follow` | 无 | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` 二进制流 | 文件名 `畅营家线索导入模板.xlsx`，前端通过带凭据 Blob 下载 |
| `POST /leads/import-preview` | `lead.follow` | `{ fileName: string, fileBase64: string }`（`bodyLimit: 8MB`） | `LeadImportPreviewResponseDto`（统计 + 预览行 + 有效行） | 仅支持 `.xlsx`/`.csv`（`.xls` 提示另存为 `.xlsx`）；解码后二次验 ≤5MB，超 502 行立即中断返回 400 |
| `POST /leads/import-confirm` | `lead.follow` | `{ storeId?, rows: ValidLeadImportRow[], idempotencyPrefix? }` | `ImportLeadsCsvResponseDto`（`totalRows`/`createdCount`/`mergedCount`/`failedRows`） | 独立执行完整 Zod 校验，1~500 条，固定 `autoHandoff=false` |
| `POST /leads/batch-update` | `lead.follow` | `{ leadIds: LeadId[], targetStatus?, intentLevel?, assigneeUserId?, lostReason?, invalidReason?, closeNote? }` | `BatchLeadActionResponseDto`（`totalCount`/`succeededCount`/`failedItems`） | `leadIds` 去重 1~50 条；校验 `assigneeUserId` 租户/在职/门店合法性；走 `mutateLeadProgressCore` 免多余回读 |
| `POST /leads/batch-handoff` | `lead.handoff` | `{ leadIds: LeadId[], targetAgentCode?, idempotencyPrefix? }` | `BatchLeadActionResponseDto` | `leadIds` 去重 1~50 条；派生 `batch_hnd:${prefix}:${leadId}` 保证重试幂等 |

### 2.3 分模块详细设计

#### 2.3.1 `@lingshu/shared` 与 `@lingshu/db`
- `packages/shared/src/lead.ts`：增量添加上述 Schema 与 DTO；导出 `resolveLeadSourceChannelCode(raw: string): { code: string; matched: boolean }` 支持按中文名（如“AI搜店名片”“手工录入”）或内置编码双向解析渠道。
- `packages/db/src/repositories/lead.repository.ts`：在 `list(tx, tenantId, filter)` 中补齐 `dateFrom`、`statuses`、`overdueOnly`、`needsAttentionOnly` 条件，全部基于 `createTenantScope(tx, tenantId)` 拼接。

#### 2.3.2 `@lingshu/core-domains` 与 `apps/api`
- 新增 `packages/core-domains/src/lead/domain/lead-excel.domain.ts`：
  - `generateLeadImportTemplateXlsx()`：使用 `ExcelJS.Workbook` 生成双 Sheet 或单 Sheet（Sheet 1「线索导入模板」含加粗冻结中文表头 + 2 条示例；Sheet 2「填写说明」列出全部可用中文渠道名与意向等级 A/B/C 说明）。
  - `parseLeadImportFile(fileName, buffer)`：根据后缀分别用 `exceljs` 解析 `.xlsx` 或用兼容引号/BOM 的解析器解析 `.csv`；单元格值统一安全转为纯文本（提取富文本/超链接/公式结果文本，防 `[object Object]` 与公式注入）；支持灵活表头匹配（识别「客户称呼/姓名」「手机号/电话」「意向标签/意图」「意向等级」「来源渠道/渠道」「备注/联系方式」），若首行无表头则按模板默认列序解析。
- `lead-management.service.ts`：
  - `listLeads` 透传 `dateFrom`、`statuses`、`overdueOnly`、`needsAttentionOnly`，并将 `assigneeScope === 'ME'` 映射为 `ctx.userId`。
  - 新增 `batchUpdateLeads(ctx, body)`：去重 `leadIds` 后逐条调用现有 `updateLeadProgress(ctx, leadId, patch)`，捕获 `AppError` 归集到 `failedItems`，保证单条越权/状态不合法不影响其余合法线索。
- `lead-ingest.service.ts`：
  - 新增 `importLeadsStructured(ctx, input)`：复用 `ingestLead` 逐条落盘，固定 `autoHandoff: false`，按行号汇总 `createdCount`/`mergedCount`/`failedRows`。
- `apps/api/src/modules/lead/merchant-lead.routes.ts`：注册 5 条新增路由，`/leads/import-preview` 显式配置 `{ bodyLimit: 8 * 1024 * 1024 }`。

#### 2.3.3 `apps/web-merchant/src/pages/crm/`
- `lead-ui-helpers.ts`：
  - 相对时间格式化 `formatRelativeActiveTime(iso)`（刚刚 / X 分钟前 / 今天 HH:mm / MM-DD HH:mm）。
  - 快捷下次跟进时间生成器 `computeQuickFollowUpPreset('1h' | 'today18' | 'tomorrow10' | '3d')`。
  - 口语化承接状态展示函数 `formatHandoffLabel(state)`（「需人工接手」替换「降级」等）。
- `LeadFilterBar.tsx`：
  - 首行：`SegmentedControl` 5 项快捷视角（全部 / 待跟进 / 已逾期 / 高意向 / 我的线索）+ 搜索框 + 「更多筛选」按钮（带激活条件数角标）+ 重置按钮。
  - 折叠展开区：来源类型、状态、来源渠道、数字员工承接态、跟进人、归属门店（多店可见）。
- `LeadBatchActionBar.tsx`：
  - 选中 ≥1 条时展示，包含「已选 N 条」、快速指派跟进人（`SelectInput` + 确认）、快速改状态（`SelectInput` + 确认）、批量重新派发（需 `lead.handoff`）及「取消选择」。
- `LeadCenterPage.tsx`：
  - 顶部 4 张 `MetricCapsule` 全可点联动（本期新增 / 高意向 / 需处理 / 已成交）+ 右侧时间范围 `SegmentedControl`（同步作用于汇总与列表）。
  - 拆分 `loadSummary` 与 `loadList` 实现无闪烁局部刷新。
  - 表格新增首列多选 `Checkbox`、新增「最近活跃」列、降噪徽章、支持整行点击打开详情、右侧操作列 `sticky: 'right'` + `variant="text"`（「详情」「重派」）。
- `LeadDetailModal.tsx` + `LeadDetailFollowPanel.tsx`：
  - `Modal size="xl" viewport="stable"`，桌面端 `lg:grid-cols-[minmax(0,1.45fr)_minmax(320px,1fr)]` 双栏，窄屏单列堆叠。
  - 左栏：客户基础信息与手机号（查看明文后出现「复制号码」按钮）+ 置顶《首响破冰建议》卡片（如有，一键复制）+ 地图拓客档案（如有）+ 软归因提醒（如有）+ 精简「首次获客来源 → 最近互动」条 + 跟进与承接记录时间轴 + 折叠式多触点明细。
  - 右栏（`LeadDetailFollowPanel`）：仅当 `canFollow` 时显示可编辑态（只读权限降级为只读状态摘要）；支持状态切换、意向等级 A/B/C 切换、跟进人指派下拉、快捷下次跟进时间胶囊 + 时间输入、成交/流失/无效动态字段、备注及底部固定「保存进度」（无脏态禁用）；有未保存变更关窗弹 `AlertDialog`。
- `packages/ui/src/data-table.tsx`：新增可选 `onRowClick?: (row: Row) => void`，自动过滤来自 `button, a, input, [role="checkbox"], [data-stop-row-click]` 的冒泡事件；悬停光标与交互态收口在 `packages/ui` 内。
- `LeadCreateImportModal.tsx` + `LeadExcelImportTab.tsx`：
  - `Modal size="lg" viewport="stable"`。
  - 单条录入补齐前端必填校验（手机号或补充联系方式至少填一项）。
  - 批量导入复用 `@lingshu/ui` `LocalFilePicker`（`variant="dropzone"`，彻底零原生 `<input type="file">`）+ 一键下载中文 `.xlsx` 模板（带凭据 Blob）+ 预览表格标错 + 确认导入有效行。
- `LeadDetailModal.tsx` + `LeadDetailInfoColumn.tsx` + `LeadDetailFollowPanel.tsx`：拆分左右双栏独立子组件，确保每个文件 ≤300 行且零视觉类（U4）。
- `LeadSettingsModal.tsx` + `LeadRuleForm.tsx`：默认折叠新建表单、支持编辑已有规则与口语化文案，保持单文件 ≤300 行。
- `LeadAttributionReviewModal.tsx`：
  - 增加 `groupBy` 切换（来源渠道 / 意向标签 / 来源内容 / 归属门店），流失/无效原因展示占比与点击下钻回调 `onDrillDownStatus(status)`。
- `LeadSettingsModal.tsx`：
  - 默认折叠新建规则表单（点「新增规则」展开），支持点击已有规则「编辑」原位修改并调用 `updateAttributionRule`，全页文案口语化。

### 2.4 供评审的代码设计（for review check）

以下是关键契约与核心逻辑骨架（设计示意，尚未写入生产源码）：

```ts
// 1. packages/shared/src/lead.ts — 批量更新与 Excel 预览契约
export const BatchUpdateLeadsBodySchema = z
  .object({
    leadIds: z.array(LeadIdSchema).min(1).max(50),
    targetStatus: LeadStatusSchema.optional(),
    intentLevel: LeadIntentLevelSchema.optional(),
    assigneeUserId: UserIdSchema.nullable().optional(),
    lostReason: LeadLostReasonSchema.nullable().optional(),
    invalidReason: LeadInvalidReasonSchema.nullable().optional(),
    closeNote: z.string().trim().max(400).optional(),
  })
  .refine(
    (d) =>
      d.targetStatus !== undefined ||
      d.intentLevel !== undefined ||
      d.assigneeUserId !== undefined,
    { message: '请至少选择一项要批量修改的内容' },
  );

// 2. packages/db/src/repositories/lead.repository.ts — needsAttentionOnly / overdueOnly 查询条件
if (filter.dateFrom) {
  conds.push(gte(leads.firstTouchAt, filter.dateFrom));
}
if (filter.statuses && filter.statuses.length > 0) {
  conds.push(inArray(leads.status, [...filter.statuses]));
}
if (filter.overdueOnly) {
  const now = new Date();
  conds.push(inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']));
  conds.push(lte(leads.nextFollowUpAt, now));
}
if (filter.needsAttentionOnly) {
  const now = new Date();
  conds.push(
    or(
      eq(leads.handoffState, 'DEGRADED'),
      and(inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']), lte(leads.nextFollowUpAt, now)),
    )!,
  );
}

// 3. packages/core-domains/src/lead/domain/lead-excel.domain.ts — 安全单元格提取与校验
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 500;
function extractCellText(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    if ('result' in rec && rec.result != null) return extractCellText(rec.result);
    if ('text' in rec && typeof rec.text === 'string') return rec.text.trim();
    if ('richText' in rec && Array.isArray(rec.richText)) {
      return rec.richText.map((p: { text?: string }) => p.text ?? '').join('').trim();
    }
  }
  return '';
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 上传恶意超大或畸形 `.xlsx` 文件导致内存暴涨 | API 进程 OOM 或响应超时 | 前后端双重校验 ≤5MB 与 ≤500 行；路由设 `bodyLimit: 8MB`；解析异常统一转 `AppError.validation` 返回可读提示 | 后端单测（超大/损坏文件反例） |
| 批量操作跨租户或跨店越权 | 误改他店或他租户线索 | `batchUpdateLeads` 复用 `updateLeadProgress` 内 `tenantId` 显式隔离与 `assertLeadStoreAccess`；`batch-handoff` 复用 `dispatchLeadHandoff` 鉴权 | 真机 PG 跨店/跨租户集成测试 |
| 文件选择 `<input type="file">` 触发 U4/原生控件门禁 | `pnpm check:constraints` 失败 | 检查 `@lingshu/ui` 已有上传触发组件或安全封装模式（与 `AssetUpload.tsx` / `ViralFeedComposer` 对齐），严禁在 `apps/*` 裸写违规原生控件 | `pnpm check:constraints` 静态校验 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 商家端既有 `/leads`、`POST /leads/import-csv`、工作台 A2UI 卡片 | 100% 向后兼容；新增参数均为可选，既有路由保留 | 无 breaking change | 建议先发后端再发前端（新前端依赖新增接口） |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：扩展共享契约与渠道中文映射 | `@lingshu/shared` | 修改 `packages/shared/src/lead.ts` | 无 | `ListLeadsQuery` 扩展、批量与 Excel 预览/确认 Schema、渠道中文双向解析通过 `typecheck` |
| T2：扩展 DB 列表筛选条件 | `@lingshu/db` | 修改 `packages/db/src/repositories/lead.repository.ts` | T1 | 支持 `dateFrom`/`statuses`/`overdueOnly`/`needsAttentionOnly`，通过 `typecheck` |
| T3：实现 Excel 模板/解析域与批量服务 | `@lingshu/core-domains` | 修改 `packages/core-domains/package.json`、`lead-management.service.ts`、`lead-ingest.service.ts`、`ports.ts`、`index.ts`；新增 `domain/lead-excel.domain.ts` 及单测 | T1, T2 | `.xlsx`/`.csv` 生成与预检解析、批量更新与结构化导入通过单测与真机 PG 集成测试 |
| T4：注册商家端新增 REST 路由 | `apps/api` | 修改 `apps/api/src/modules/lead/merchant-lead.routes.ts` | T3 | 5 条新路由挂载完成，权限与 `bodyLimit` 生效，通过 `typecheck` 与真机集成测试 |
| T5：重构商家端线索中心主列表与批量/筛选组件 | `apps/web-merchant` | 新增 `lead-ui-helpers.ts`、`LeadFilterBar.tsx`、`LeadBatchActionBar.tsx`；修改 `lead-api.ts`、`LeadCenterPage.tsx` | T4 | AC-01~AC-03、AC-05、FR-11~FR-12 落地，单文件 ≤300 行 |
| T6：升级双栏详情、Excel 导入、复盘与设置弹窗 | `apps/web-merchant` | 新增 `LeadDetailFollowPanel.tsx`；修改 `LeadDetailModal.tsx`、`LeadCreateImportModal.tsx`、`LeadAttributionReviewModal.tsx`、`LeadSettingsModal.tsx` | T5 | AC-04、AC-06~AC-08 落地，单文件 ≤300 行 |
| T7：补齐前端单测、离线逐行审计与全量门禁验证 | `apps/web-merchant` / 全仓 | 新增 `apps/web-merchant/src/pages/crm/LeadCenterPage.test.tsx` | T6 | `pnpm check:constraints` 全绿、`web-design-guidelines` 离线审计清零、前后端单测与本地真机 PG+Redis 集成测试全绿 |
